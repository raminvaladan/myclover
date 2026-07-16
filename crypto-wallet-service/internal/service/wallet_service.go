package service

import (
	"context"
	"fmt"
	"time"

	"github.com/google/uuid"
	"github.com/yourusername/crypto-wallet-service/internal/config"
	"github.com/yourusername/crypto-wallet-service/internal/domain"
	pkgcrypto "github.com/yourusername/crypto-wallet-service/pkg/crypto"
	"github.com/yourusername/crypto-wallet-service/pkg/tron"
	"go.uber.org/zap"
)

type WalletRepository interface {
	Create(ctx context.Context, wallet *domain.Wallet) error
	GetByID(ctx context.Context, id string) (*domain.Wallet, error)
	Update(ctx context.Context, wallet *domain.Wallet) error
	ListByUserID(ctx context.Context, userID string, pagination domain.Pagination) ([]domain.Wallet, int64, error)
}

type TransactionRepository interface {
	Create(ctx context.Context, tx *domain.Transaction) error
	GetByID(ctx context.Context, id string) (*domain.Transaction, error)
	GetByWalletID(ctx context.Context, walletID string, pagination domain.Pagination) ([]domain.Transaction, int64, error)
	UpdateStatus(ctx context.Context, id, status string) error
}

const CoinTypeTRON uint32 = 195

func networkEnum(network string) string {
	switch network {
	case "mainnet":
		return "tron_mainnet"
	default:
		return "tron_nile"
	}
}

// resolveNetwork validates a requested network code (chains.code, e.g. "tron_nile") against the network
// this service is bound to at startup. The wallet service is single-network by design (Phase 2): an empty
// request → the bound network; a non-empty request MUST equal it, otherwise the caller asked for a chain
// this instance does not serve (multi-network routing lands with the EVM/Solana adapters in Phase 3+).
func (s *WalletService) resolveNetwork(requested string) (string, error) {
	bound := networkEnum(s.cfg.Tron.Network)
	if requested == "" || requested == bound {
		return bound, nil
	}
	return "", fmt.Errorf("network %q not served by this instance (active: %s)", requested, bound)
}

type WalletService struct {
	cfg        *config.Config
	walletRepo WalletRepository
	txRepo     TransactionRepository
	logger     *zap.Logger
}

func NewWalletService(cfg *config.Config, logger *zap.Logger) *WalletService {
	return &WalletService{cfg: cfg, logger: logger}
}

func (s *WalletService) WithRepositories(walletRepo WalletRepository, txRepo TransactionRepository) *WalletService {
	s.walletRepo = walletRepo
	s.txRepo = txRepo
	return s
}

// CreateWallet — برای user wallet (با foreign key به users)
func (s *WalletService) CreateWallet(ctx context.Context, userID string, coinType uint32, network string) (*domain.Wallet, error) {
	net, err := s.resolveNetwork(network)
	if err != nil {
		return nil, err
	}

	mnemonic, err := tron.GenerateMnemonic()
	if err != nil {
		return nil, fmt.Errorf("generate mnemonic: %w", err)
	}

	hdIndex := 0
	if s.walletRepo != nil {
		if repo, ok := s.walletRepo.(interface {
			NextHDIndex(context.Context) (int, error)
		}); ok {
			hdIndex, err = repo.NextHDIndex(ctx)
			if err != nil {
				return nil, fmt.Errorf("get hd index: %w", err)
			}
		}
	}

	seed := tron.MnemonicToSeed(mnemonic, s.cfg.Security.MnemonicPassphrase)
	depositAddress, _, err := tron.DeriveAddress(seed, uint32(hdIndex))
	if err != nil {
		return nil, fmt.Errorf("derive address: %w", err)
	}

	encryptedSeed, err := pkgcrypto.Encrypt(mnemonic, s.cfg.Security.EncryptionKey)
	if err != nil {
		return nil, fmt.Errorf("encrypt mnemonic: %w", err)
	}

	wallet := &domain.Wallet{
		ID:              uuid.New(),
		UserID:          userID,
		Network:         net,
		EncryptedSeed:   encryptedSeed,
		HDIndex:         hdIndex,
		MasterPublicKey: depositAddress,
		CoinType:        CoinTypeTRON,
		IsActive:        true,
		CreatedAt:       now(),
		UpdatedAt:       now(),
	}

	if s.walletRepo != nil {
		if err := s.walletRepo.Create(ctx, wallet); err != nil {
			return nil, fmt.Errorf("persist wallet: %w", err)
		}
	}

	s.logger.Info("TRON wallet created",
		zap.String("wallet_id", wallet.ID.String()),
		zap.String("user_id", userID),
		zap.String("deposit_address", depositAddress),
		zap.Int("hd_index", hdIndex),
	)
	return wallet, nil
}

// GenerateLotteryWallet — lottery wallet رو میسازه و در DB ذخیره میکنه
// user_id = "" → NULL در DB (wallet_repository.go این رو handle میکنه)
func (s *WalletService) GenerateLotteryWallet(ctx context.Context, lotteryID string, network string) (*domain.Wallet, error) {
	net, err := s.resolveNetwork(network)
	if err != nil {
		return nil, err
	}

	mnemonic, err := tron.GenerateMnemonic()
	if err != nil {
		return nil, fmt.Errorf("generate mnemonic: %w", err)
	}

	hdIndex := 0
	if s.walletRepo != nil {
		if repo, ok := s.walletRepo.(interface {
			NextHDIndex(context.Context) (int, error)
		}); ok {
			if idx, err2 := repo.NextHDIndex(ctx); err2 == nil {
				hdIndex = idx
			}
		}
	}

	seed := tron.MnemonicToSeed(mnemonic, s.cfg.Security.MnemonicPassphrase)
	depositAddress, _, err := tron.DeriveAddress(seed, uint32(hdIndex))
	if err != nil {
		return nil, fmt.Errorf("derive address: %w", err)
	}

	encryptedSeed, err := pkgcrypto.Encrypt(mnemonic, s.cfg.Security.EncryptionKey)
	if err != nil {
		return nil, fmt.Errorf("encrypt mnemonic: %w", err)
	}

	wallet := &domain.Wallet{
		ID:              uuid.New(),
		UserID:          "", // ← NULL در DB (wallet_repository NULL insert میکنه)
		Network:         net,
		EncryptedSeed:   encryptedSeed,
		HDIndex:         hdIndex,
		MasterPublicKey: depositAddress,
		CoinType:        CoinTypeTRON,
		IsActive:        true,
		CreatedAt:       now(),
		UpdatedAt:       now(),
	}

	// A lottery/platform wallet MUST be persisted — otherwise its encrypted seed is
	// lost and any funds later sent to this address can never be signed for (a money
	// trap). Fail hard instead of returning an unsaveable wallet, so lottery creation
	// is refused cleanly when the DB is unavailable rather than silently broken.
	if s.walletRepo == nil {
		return nil, fmt.Errorf("database not connected — refusing to create an unsaveable lottery wallet")
	}
	if err := s.walletRepo.Create(ctx, wallet); err != nil {
		return nil, fmt.Errorf("persist lottery wallet: %w", err)
	}

	s.logger.Info("Lottery TRON wallet generated & stored",
		zap.String("wallet_id", wallet.ID.String()),
		zap.String("lottery_id", lotteryID),
		zap.String("deposit_address", depositAddress),
		zap.Int("hd_index", hdIndex),
	)

	return wallet, nil
}

func (s *WalletService) ImportWallet(ctx context.Context, userID, mnemonic string) (*domain.Wallet, error) {
	if !tron.ValidateMnemonic(mnemonic) {
		return nil, fmt.Errorf("invalid mnemonic phrase")
	}

	seed := tron.MnemonicToSeed(mnemonic, s.cfg.Security.MnemonicPassphrase)
	depositAddress, _, err := tron.DeriveAddress(seed, 0)
	if err != nil {
		return nil, fmt.Errorf("derive address: %w", err)
	}

	encryptedSeed, err := pkgcrypto.Encrypt(mnemonic, s.cfg.Security.EncryptionKey)
	if err != nil {
		return nil, fmt.Errorf("encrypt mnemonic: %w", err)
	}

	wallet := &domain.Wallet{
		ID:              uuid.New(),
		UserID:          userID,
		Network:         networkEnum(s.cfg.Tron.Network),
		EncryptedSeed:   encryptedSeed,
		HDIndex:         0,
		MasterPublicKey: depositAddress,
		CoinType:        CoinTypeTRON,
		IsActive:        true,
		CreatedAt:       now(),
		UpdatedAt:       now(),
	}

	if s.walletRepo != nil {
		if err := s.walletRepo.Create(ctx, wallet); err != nil {
			return nil, fmt.Errorf("persist wallet: %w", err)
		}
	}

	s.logger.Info("TRON wallet imported",
		zap.String("wallet_id", wallet.ID.String()),
		zap.String("user_id", userID),
		zap.String("deposit_address", depositAddress),
	)
	return wallet, nil
}

func (s *WalletService) GetWalletByID(ctx context.Context, walletID string) (*domain.Wallet, error) {
	if s.walletRepo == nil {
		return nil, fmt.Errorf("database not connected")
	}
	return s.walletRepo.GetByID(ctx, walletID)
}

func (s *WalletService) GetPrivateKey(ctx context.Context, walletID string, index uint32) (string, error) {
	if s.walletRepo == nil {
		return "", fmt.Errorf("database not connected")
	}
	wallet, err := s.walletRepo.GetByID(ctx, walletID)
	if err != nil {
		return "", fmt.Errorf("get wallet: %w", err)
	}
	mnemonic, err := pkgcrypto.Decrypt(wallet.EncryptedSeed, s.cfg.Security.EncryptionKey)
	if err != nil {
		return "", fmt.Errorf("decrypt mnemonic: %w", err)
	}
	seed := tron.MnemonicToSeed(mnemonic, s.cfg.Security.MnemonicPassphrase)
	addr, privKeyHex, err := tron.DeriveAddress(seed, index)
	if err != nil {
		return "", fmt.Errorf("derive key: %w", err)
	}
	// The derived key must actually control this wallet's recorded address. Callers
	// sign with the wallet's own hd_index, so a mismatch at that index means the
	// derivation inputs drifted — a changed BIP39 passphrase being the realistic
	// cause — and the key belongs to some unrelated address. Signing with it would
	// broadcast a transfer from an address holding nothing, so fail loudly here
	// rather than hand back a plausible, wrong key.
	if index == uint32(wallet.HDIndex) && addr != wallet.MasterPublicKey {
		s.logger.Error("derived address does not match the wallet's stored address — refusing to sign",
			zap.String("wallet_id", walletID),
			zap.String("stored_address", wallet.MasterPublicKey),
			zap.String("derived_address", addr),
			zap.Int("hd_index", wallet.HDIndex),
		)
		return "", fmt.Errorf("derived address does not match wallet %s — refusing to sign (check the mnemonic passphrase)", walletID)
	}
	return privKeyHex, nil
}

func (s *WalletService) GetWalletsByUser(ctx context.Context, userID string) ([]domain.Wallet, error) {
	if s.walletRepo == nil {
		return []domain.Wallet{}, nil
	}
	wallets, _, err := s.walletRepo.ListByUserID(ctx, userID, domain.Pagination{Page: 1, PageSize: 100})
	return wallets, err
}

func (s *WalletService) GetWalletBalance(ctx context.Context, walletID string) (string, error) {
	s.logger.Debug("balance query", zap.String("wallet_id", walletID))
	return "0", nil
}

func now() time.Time { return time.Now().UTC() }
