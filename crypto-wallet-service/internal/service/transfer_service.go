package service

import (
	"context"
	"fmt"

	"go.uber.org/zap"
)

// TransferService handles on-chain USDT transfers between wallets.
type TransferService struct {
	walletSvc  *WalletService
	blockchain *BlockchainService
	logger     *zap.Logger
}

// Constants برای کارمزد شبکه TRON
const (
	// MinTRXForFee حداقل TRX مورد نیاز برای یه تراکنش USDT (در sun)
	// یه تراکنش TRC-20 معمولاً 1-5 TRX کارمزد داره
	// ما 10 TRX نگه میداریم برای safety margin
	MinTRXForFee int64 = 10_000_000 // 10 TRX in sun

	// TRXPerSun ضریب تبدیل
	TRXPerSun float64 = 1_000_000

	// USDTDecimals تعداد اعشار USDT TRC-20
	USDTDecimals = 1_000_000
)

func NewTransferService(walletSvc *WalletService, blockchain *BlockchainService, logger *zap.Logger) *TransferService {
	return &TransferService{
		walletSvc:  walletSvc,
		blockchain: blockchain,
		logger:     logger,
	}
}

// BalanceCheckResult نتیجه بررسی موجودی کاربر
type BalanceCheckResult struct {
	HasEnoughUSDT bool    `json:"has_enough_usdt"`
	HasEnoughTRX  bool    `json:"has_enough_trx"`
	USDTBalance   float64 `json:"usdt_balance"`
	TRXBalance    float64 `json:"trx_balance"`
	RequiredUSDT  float64 `json:"required_usdt"`
	RequiredTRX   float64 `json:"required_trx"`
	ShortUSDT     float64 `json:"short_usdt,omitempty"`
	ShortTRX      float64 `json:"short_trx,omitempty"`
}

// CheckBalance reports whether an address holds enough of the chain's NATIVE coin for a purchase
// (native-coin-only). The buyer pays the ticket in native coin and burns a little native as the transfer
// fee (topped up separately by the platform), so the gate is purely on the native value amount. Response
// fields keep their historical names for wire compatibility: under native-coin-only the "usdt" and "trx"
// balances are the SAME native balance (value coin and gas coin are one coin), and requiredUSDT carries the
// required NATIVE amount.
func (s *TransferService) CheckBalance(ctx context.Context, walletAddress string, requiredNative float64) (*BalanceCheckResult, error) {
	trxSun, err := s.blockchain.GetTRXBalance(ctx, walletAddress)
	if err != nil {
		return nil, fmt.Errorf("get native balance: %w", err)
	}
	nativeBalance := float64(trxSun) / TRXPerSun

	result := &BalanceCheckResult{
		USDTBalance:  nativeBalance, // value coin = native
		TRXBalance:   nativeBalance, // gas coin = native (same coin)
		RequiredUSDT: requiredNative,
		RequiredTRX:  0, // no separate gas requirement — a native transfer pays its own gas
	}

	result.HasEnoughUSDT = nativeBalance >= requiredNative
	result.HasEnoughTRX = true // gas is the same coin; the platform tops up the burn separately

	if !result.HasEnoughUSDT {
		result.ShortUSDT = requiredNative - nativeBalance
	}

	return result, nil
}

// DEPRECATED (native-coin-only, P5): TransferRequest / TransferResult / TransferService.TransferUSDT are
// UNREACHABLE. The /transfer/usdt route now returns 410 Gone; every money path (ticket purchase, prize
// payout, fee sweep, withdrawal) settles the chain's NATIVE coin via /transfer/trx (TransferTRX with
// amount_smallest). Retained as reference for the token model only — do not wire new callers. Remove
// together with the pkg/tron TRC-20 primitives when the token path is dropped for good.

// TransferRequest درخواست انتقال USDT
type TransferRequest struct {
	FromWalletID      string  `json:"from_wallet_id"`
	FromWalletAddress string  `json:"from_wallet_address"`
	ToAddress         string  `json:"to_address"`
	AmountUSDT        float64 `json:"amount_usdt"`
}

// TransferResult نتیجه انتقال
type TransferResult struct {
	TxHash     string  `json:"tx_hash"`
	AmountUSDT float64 `json:"amount_usdt"`
	From       string  `json:"from"`
	To         string  `json:"to"`
}

// TransferUSDT انتقال واقعی USDT روی blockchain — DEPRECATED / unreachable (see note above).
func (s *TransferService) TransferUSDT(ctx context.Context, req *TransferRequest) (*TransferResult, error) {
	// wallet رو از DB بگیر تا hd_index درست رو داشته باشی
	wallet, err := s.walletSvc.GetWalletByID(ctx, req.FromWalletID)
	if err != nil {
		return nil, fmt.Errorf("get wallet: %w", err)
	}

	// private key با hd_index درست
	privKey, err := s.walletSvc.GetPrivateKey(ctx, req.FromWalletID, uint32(wallet.HDIndex))
	if err != nil {
		return nil, fmt.Errorf("get private key: %w", err)
	}

	// انتقال on-chain
	txHash, err := s.blockchain.TransferUSDT(ctx, req.FromWalletAddress, req.ToAddress, req.AmountUSDT, privKey)
	if err != nil {
		return nil, fmt.Errorf("on-chain transfer: %w", err)
	}

	s.logger.Info("USDT transfer completed",
		zap.String("tx_hash", txHash),
		zap.String("from", req.FromWalletAddress),
		zap.String("to", req.ToAddress),
		zap.Float64("amount", req.AmountUSDT),
	)

	return &TransferResult{
		TxHash:     txHash,
		AmountUSDT: req.AmountUSDT,
		From:       req.FromWalletAddress,
		To:         req.ToAddress,
	}, nil
}
