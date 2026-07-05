package chain

import (
	"context"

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
	usdt, err := a.blockchain.GetUSDTBalance(ctx, address)
	if err != nil {
		usdt = 0
	}
	trxSun, err := a.blockchain.GetTRXBalance(ctx, address)
	if err != nil {
		trxSun = 0
	}
	return Balance{
		Token:          usdt,
		TokenSymbol:    "USDT",
		Native:         float64(trxSun) / 1_000_000,
		NativeSymbol:   "TRX",
		NativeSmallest: trxSun,
	}, nil
}

func (a *TronAdapter) CheckBalance(ctx context.Context, address string, requiredToken float64, _ string) (*service.BalanceCheckResult, error) {
	return a.transfers.CheckBalance(ctx, address, requiredToken)
}

func (a *TronAdapter) TransferToken(ctx context.Context, fromWalletID, fromAddress, toAddress string, amount float64, _ string) (string, error) {
	res, err := a.transfers.TransferUSDT(ctx, &service.TransferRequest{
		FromWalletID:      fromWalletID,
		FromWalletAddress: fromAddress,
		ToAddress:         toAddress,
		AmountUSDT:        amount,
	})
	if err != nil {
		return "", err
	}
	return res.TxHash, nil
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

// ValidateTronAddress is exposed for callers that want a quick format check without an adapter instance.
func ValidateTronAddress(addr string) bool { return tron.IsTronAddress(addr) }
