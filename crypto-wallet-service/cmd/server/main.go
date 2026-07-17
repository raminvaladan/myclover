package main

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/joho/godotenv"
	"github.com/yourusername/crypto-wallet-service/internal/api/handlers"
	"github.com/yourusername/crypto-wallet-service/internal/api/router"
	"github.com/yourusername/crypto-wallet-service/internal/chain"
	"github.com/yourusername/crypto-wallet-service/internal/config"
	"github.com/yourusername/crypto-wallet-service/internal/repository/postgres"
	"github.com/yourusername/crypto-wallet-service/internal/service"
	"go.uber.org/zap"
)

func main() {
	if err := godotenv.Load(); err != nil {
		log.Println(".env file not found, using system environment variables")
	}

	cfg := config.Load()

	logger, err := zap.NewProduction()
	if err != nil {
		log.Fatalf("failed to initialize logger: %v", err)
	}
	defer func() { _ = logger.Sync() }()

	// Retry the DB connection a few times so a transient pooler/network blip at
	// startup doesn't leave the service running degraded (which makes every wallet
	// op fail with "database not connected" until a manual restart).
	var db *sql.DB
	for attempt := 1; attempt <= 5; attempt++ {
		db, err = postgres.NewDB(cfg.Database)
		if err == nil {
			break
		}
		logger.Warn("database connect failed — retrying",
			zap.Int("attempt", attempt), zap.Error(err))
		time.Sleep(3 * time.Second)
	}
	if err != nil || db == nil {
		logger.Warn("database not connected — running without DB", zap.Error(err))
	}

	// ── Encryption keys from Supabase Vault ───────────────────────────────────
	// When encryption.source=vault, the wallet encryption key and the BIP39
	// passphrase live in Supabase Vault instead of config.yaml, so they never sit
	// in a plaintext file on the server. The key VALUE is unchanged — this only
	// moves where it is stored, so no wallet re-encryption is needed. Both secrets
	// are required in this mode: Vault is the source of truth, so a missing one is
	// a misconfiguration, never a cue to fall back to whatever config.yaml holds.
	if cfg.Security.Source == "vault" {
		if db == nil {
			logger.Fatal("encryption.source=vault but database not connected — cannot load keys")
		}
		vctx, vcancel := context.WithTimeout(context.Background(), 10*time.Second)
		encKey, kerr := postgres.LoadVaultSecret(vctx, db, "wallet_encryption_key")
		if kerr != nil {
			vcancel()
			logger.Fatal("failed to load wallet_encryption_key from Vault", zap.Error(kerr))
		}
		cfg.Security.EncryptionKey = encKey
		pass, perr := postgres.LoadVaultSecret(vctx, db, "wallet_mnemonic_passphrase")
		if perr != nil {
			vcancel()
			logger.Fatal("failed to load wallet_mnemonic_passphrase from Vault", zap.Error(perr))
		}
		cfg.Security.MnemonicPassphrase = pass
		vcancel()
		logger.Info("encryption key and mnemonic passphrase loaded from Supabase Vault")
	}

	// Refuse to run without an encryption key: encrypting with an empty key would
	// produce predictable ciphertext, and existing wallets could not be decrypted.
	if cfg.Security.EncryptionKey == "" {
		logger.Fatal("encryption key is empty — refusing to start")
	}

	// The BIP39 passphrase gets the same guard, for a sharper reason: it is an input
	// to seed derivation, not just a secret at rest. bip39.NewSeed(mnemonic, "")
	// yields a different — and perfectly valid-looking — address set, so starting
	// with an empty passphrase would hand out deposit addresses whose keys can never
	// be re-derived once the real value is restored, stranding every coin sent there.
	// An empty value is therefore always a config bug, never an intended setup.
	if cfg.Security.MnemonicPassphrase == "" {
		logger.Fatal("mnemonic passphrase is empty — refusing to start")
	}

	// ── Notification Service ──────────────────────────────────────────────────
	// از env بگیر: SUPABASE_URL و SUPABASE_SERVICE_ROLE_KEY
	supabaseURL := os.Getenv("SUPABASE_URL")
	supabaseKey := os.Getenv("SUPABASE_SERVICE_ROLE_KEY")
	notifSvc := service.NewNotificationService(supabaseURL, supabaseKey, logger)
	if supabaseURL != "" {
		logger.Info("notification service enabled", zap.String("supabase_url", supabaseURL))
	} else {
		logger.Warn("SUPABASE_URL not set — notifications disabled")
	}
	// ─────────────────────────────────────────────────────────────────────────

	// ── Active TRON network from the admin flag (network switcher, Phase 3) ───
	// The platform's network is chosen by the admin on /admin/network and stored in
	// platform_settings.current_network. The TRON client binds at startup, so we read
	// the flag here and override the config.yaml defaults (node / USDT contract /
	// network label) — a switch therefore takes effect on this service's next restart.
	if db != nil {
		netCtx, netCancel := context.WithTimeout(context.Background(), 10*time.Second)
		activeNet, nerr := postgres.LoadActiveNetwork(netCtx, db)
		netCancel()
		switch {
		case nerr != nil:
			logger.Warn("could not read current_network flag — using config.yaml network", zap.Error(nerr))
		case activeNet == "":
			logger.Info("current_network flag not set — using config.yaml network", zap.String("network", cfg.Tron.Network))
		default:
			if activeNet != cfg.Tron.Network {
				logger.Warn("TRON network overridden by admin flag",
					zap.String("from", cfg.Tron.Network), zap.String("to", activeNet))
			}
			cfg.ApplyNetwork(activeNet)
			logger.Info("active TRON network resolved",
				zap.String("network", cfg.Tron.Network),
				zap.String("rpc_url", cfg.Tron.RPCURL),
				zap.String("usdt_contract", cfg.Tron.USDTContract),
			)
		}
	}

	walletService := service.NewWalletService(cfg, logger)
	txService := service.NewTransactionService(cfg, logger)
	blockchainService := service.NewBlockchainService(cfg, logger)

	workerMgr := service.NewWorkerManager(blockchainService, txService, logger)

	var walletRepo *postgres.WalletRepository
	if db != nil {
		walletRepo = postgres.NewWalletRepository(db, logger)
		txRepo := postgres.NewTransactionRepository(db, logger)
		cursorRepo := postgres.NewDepositCursorRepository(db, logger)
		walletService.WithRepositories(walletRepo, txRepo)
		txService.WithTxRepository(txRepo)
		workerMgr.WithDepositMonitorRepos(walletRepo, txRepo, cursorRepo)
		logger.Info("database connected — Supabase PostgreSQL")
	}

	handler := handlers.NewAuthHandler(cfg, walletService, txService, blockchainService, logger)
	handler.WithNotificationService(notifSvc)

	// Multi-chain registry (Phase 3 seam): register the TRON adapter for the bound network. Handlers
	// resolve the adapter by the request's network; EVM/Solana adapters register here as they come online.
	boundNet := "tron_nile"
	if cfg.Tron.Network == "mainnet" {
		boundNet = "tron_mainnet"
	}
	chainRegistry := chain.NewRegistry()
	chainRegistry.Register(chain.NewTronAdapter(boundNet, cfg, walletService, blockchainService, logger), true)

	// EVM adapters (Phase 3b): one per ACTIVE EVM chain that also has an RPC endpoint in env
	// (EVM_RPC_<CODE_UPPER>, e.g. EVM_RPC_BSC_MAINNET). BOTH gates are required — a chain's is_active in
	// the registry AND its RPC in env — so this loop is a no-op (EVM dormant) until Ramin enables one.
	if db != nil && walletRepo != nil {
		evmCtx, evmCancel := context.WithTimeout(context.Background(), 10*time.Second)
		evmChains, eerr := chain.LoadEVMChains(evmCtx, db)
		evmCancel()
		if eerr != nil {
			logger.Warn("could not load EVM chains", zap.Error(eerr))
		}
		for _, ec := range evmChains {
			envKey := "EVM_RPC_" + strings.ToUpper(ec.Network)
			rpc := os.Getenv(envKey)
			if rpc == "" {
				logger.Warn("EVM chain is active but no RPC configured — skipping (set env to enable)",
					zap.String("network", ec.Network), zap.String("env", envKey))
				continue
			}
			adapter, aerr := chain.NewEvmAdapter(ec, rpc, walletRepo, cfg.Security.EncryptionKey, cfg.Security.MnemonicPassphrase, logger)
			if aerr != nil {
				logger.Error("failed to init EVM adapter", zap.String("network", ec.Network), zap.Error(aerr))
				continue
			}
			chainRegistry.Register(adapter, false)
			logger.Info("EVM adapter registered", zap.String("network", ec.Network), zap.Int64("chain_id", ec.ChainID.Int64()))
		}
	}

	// Solana adapters (Phase 4): one per ACTIVE Solana cluster that also has an RPC endpoint in env
	// (SOLANA_RPC_<CODE_UPPER>, e.g. SOLANA_RPC_SOLANA_MAINNET). Same two-gate pattern as EVM — a chain's
	// is_active in the registry AND its RPC in env — so this loop is a no-op (Solana dormant) until Ramin
	// enables one, funds the SOL gas + platform wallets on it, and runs a devnet E2E.
	if db != nil && walletRepo != nil {
		solCtx, solCancel := context.WithTimeout(context.Background(), 10*time.Second)
		solChains, serr := chain.LoadSolanaChains(solCtx, db)
		solCancel()
		if serr != nil {
			logger.Warn("could not load Solana chains", zap.Error(serr))
		}
		for _, sc := range solChains {
			envKey := "SOLANA_RPC_" + strings.ToUpper(sc.Network)
			rpcURL := os.Getenv(envKey)
			if rpcURL == "" {
				logger.Warn("Solana chain is active but no RPC configured — skipping (set env to enable)",
					zap.String("network", sc.Network), zap.String("env", envKey))
				continue
			}
			adapter := chain.NewSolanaAdapter(sc, rpcURL, walletRepo, cfg.Security.EncryptionKey, cfg.Security.MnemonicPassphrase, logger)
			chainRegistry.Register(adapter, false)
			logger.Info("Solana adapter registered", zap.String("network", sc.Network))
		}
	}

	handler.WithChainRegistry(chainRegistry)
	logger.Info("chain registry initialized", zap.Strings("networks", chainRegistry.Networks()))

	// Fail-safe network guard (network switcher): the service binds to cfg.Tron.Network at
	// startup; if an admin flips the active network while it runs, the guard detects the
	// mismatch and the HTTP layer blocks on-chain ops until this service is restarted —
	// so it never serves the wrong (e.g. testnet) network's balances or moves funds there.
	netGuard := service.NewNetworkGuard(cfg.Tron.Network, func(c context.Context) (string, error) {
		if db == nil {
			return "", nil
		}
		return postgres.LoadActiveNetwork(c, db)
	}, logger).WithNotificationService(notifSvc)

	r := router.Setup(cfg, handler, netGuard, logger)

	ctx, cancelWorkers := context.WithCancel(context.Background())
	workerMgr.Start(ctx)
	netGuard.Start(ctx)
	logger.Info("background workers started")

	port := cfg.Server.Port
	if port == 0 {
		port = 8080
	}

	srv := &http.Server{
		// Bind loopback only: this custodial wallet service is internal — the API reaches it
		// over localhost and nothing else should. Never expose it on a public interface.
		Addr:         fmt.Sprintf("127.0.0.1:%d", port),
		Handler:      r,
		ReadTimeout:  30 * time.Second,
		WriteTimeout: 30 * time.Second,
		IdleTimeout:  60 * time.Second,
	}

	go func() {
		logger.Info("wallet service started",
			zap.Int("port", port),
			zap.String("mode", cfg.Server.Mode),
			zap.String("network", cfg.Tron.Network),
		)
		if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			logger.Fatal("server error", zap.Error(err))
		}
	}()

	quit := make(chan os.Signal, 1)
	signal.Notify(quit, syscall.SIGINT, syscall.SIGTERM)
	<-quit

	logger.Info("shutting down…")
	cancelWorkers()
	workerMgr.Stop()

	shutCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if err := srv.Shutdown(shutCtx); err != nil {
		logger.Fatal("forced shutdown", zap.Error(err))
	}
	logger.Info("server stopped")
}
