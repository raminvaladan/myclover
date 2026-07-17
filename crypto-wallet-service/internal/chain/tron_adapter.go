package chain

import (
	"context"
	"fmt"

	"github.com/yourusername/crypto-wallet-service/internal/config"
	"github.com/yourusername/crypto-wallet-service/internal/domain"
	"github.com/yourusername/crypto-wallet-service/internal/service"
	"github.com/yourusername/crypto-wallet-service/pkg/tron"
	"go.uber.org/zap"
)

// TronAdapter drives a TRON network by DELEGATING to the existing TRON services. It adds no on-chain
// logic of its own, so the battle-tested TRON money path is unchanged — this is purely the seam that lets
// handlers resolve a chain by code and call a uniform contract.
type TronAdapter struct {
	network    string
	cfg        *config.Config
	wallets    *service.WalletService
	blockchain *service.BlockchainService
	transfers  *service.TransferService
}

// NewTronAdapter binds an adapter to one TRON network code (e.g. "tron_nile"), reusing the already-built
// wallet + blockchain services and a transfer service over them (same construction the handler used).
func NewTronAdapter(network string, cfg *config.Config, wallets *service.WalletService, blockchain *service.BlockchainService, logger *zap.Logger) *TronAdapter {
	return &TronAdapter{
		network:    network,
		cfg:        cfg,
		wallets:    wallets,
		blockchain: blockchain,
		transfers:  service.NewTransferService(wallets, blockchain, logger),
	}
}

func (a *TronAdapter) Network() string        { return a.network }
func (a *TronAdapter) Family() Family          { return FamilyTron }
func (a *TronAdapter) ConfirmationTarget() int { return a.cfg.Tron.Confirmations }

func (a *TronAdapter) CreateWallet(ctx context.Context, userID string) (*domain.Wallet, error) {
	return a.wallets.CreateWallet(ctx, userID, service.CoinTypeTRON, a.network)
}

func (a *TronAdapter) GenerateLotteryWallet(ctx context.Context, lotteryID string) (*domain.Wallet, error) {
	return a.wallets.GenerateLotteryWallet(ctx, lotteryID, a.network)
}

func (a *TronAdapter) Balance(ctx context.Context, address, _ string) (Balance, error) {
	// Native-coin-only: the settlement coin IS the native coin (TRX). Report the native balance in BOTH
	// the Token and Native fields so every consumer of the back-compat usdt_balance/token_* response keys
	// (user dashboard, lottery-wallet pool, admin balances) shows the native balance, never a dead USDT
	// figure. The token (USDT) balance is no longer read.
	//
	// A read failure is an ERROR, never a zero balance. "We could not ask the chain" and "the wallet is
	// empty" are different answers, and only the caller can decide what to do with the first — .NET's
	// three balance readers each pick their own (degrade to zero / return null / refuse to delete an
	// unverifiable wallet). Inventing a zero here silently made that choice for all of them, so a
	// TronGrid blip read as a genuinely empty wallet and the delete gate never fired.
	trxSun, err := a.blockchain.GetTRXBalance(ctx, address)
	if err != nil {
		return Balance{}, fmt.Errorf("read TRX balance for %s: %w", address, err)
	}
	native := float64(trxSun) / 1_000_000
	return Balance{
		Token:          native,
		TokenSymbol:    "TRX",
		Native:         native,
		NativeSymbol:   "TRX",
		NativeSmallest: trxSun,
	}, nil
}

func (a *TronAdapter) CheckBalance(ctx context.Context, address string, requiredToken float64, _ string) (*service.BalanceCheckResult, error) {
	return a.transfers.CheckBalance(ctx, address, requiredToken)
}

// TransferToken is RETIRED under native-coin-only. Token (USDT/USDC) settlement has been removed —
// every money path now settles the native coin via TransferNative. The method stays to satisfy the
// Adapter interface but must never move funds: it fails loudly if any caller still reaches it.
func (a *TronAdapter) TransferToken(_ context.Context, _, _, _ string, _ float64, _ string) (string, error) {
	return "", fmt.Errorf("token transfers are disabled (native-coin-only); use TransferNative")
}

func (a *TronAdapter) TransferNative(ctx context.Context, fromWalletID, fromAddress, toAddress string, amountSmallest int64) (string, error) {
	res, err := a.transfers.TransferTRX(ctx, &service.TransferTRXRequest{
		FromWalletID:      fromWalletID,
		FromWalletAddress: fromAddress,
		ToAddress:         toAddress,
		AmountSun:         amountSmallest,
	})
	if err != nil {
		return "", err
	}
	return res.TxHash, nil
}

func (a *TronAdapter) Confirmations(ctx context.Context, txHash string) (int64, error) {
	return a.blockchain.GetTransactionConfirmations(ctx, txHash)
}

// TransactionOutcome delegates to the TRON service, which reads the receipt as well as the depth.
func (a *TronAdapter) TransactionOutcome(ctx context.Context, txHash string) (service.TxOutcome, error) {
	return a.blockchain.GetTransactionOutcome(ctx, txHash)
}

// ValidateAddress checks the Base58Check checksum, so a mistyped address is a 400 rather than a
// permanent donation to nobody. (It replaces ValidateTronAddress, which returned a bare bool, had no
// callers, and — like the IsTronAddress it wrapped — only looked at the string's shape.)
func (a *TronAdapter) ValidateAddress(addr string) error {
	if _, err := tron.DecodeTronAddress(addr); err != nil {
		return fmt.Errorf("not a valid TRON address: %w", err)
	}
	return nil
}
