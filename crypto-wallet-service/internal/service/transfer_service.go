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

// DELETED (Phase 4): TransferRequest / TransferResult / TransferService.TransferUSDT, and the pkg/tron
// TRC-20 primitives underneath them (BuildTRC20TransferTx, buildTRC20TransferData, TransferUSDT,
// USDTToSun, tronAddressToBytes). Unreachable since the native-coin-only pivot — /transfer/usdt has
// returned 410 Gone and every money path settles native coin via /transfer/trx — and the deprecation
// note here already said to remove them "when the token path is dropped for good". It was.
//
// Deleted rather than left as reference, for two reasons beyond tidiness. Three of the 2026-07-06 Go
// review's findings lived in that code and are now closed by its absence: the discarded Base58Check
// checksum, the TxHash read from the broadcast echo instead of the signed txID, and USDTToSun's
// truncation. And the #18 signer can only verify what it can name — holding a transaction against a
// stated intent means the signer signs ONE kind of transaction, so a second, unreachable caller that
// signs TriggerSmartContract is not something to keep warm. Token settlement, if it ever returns, gets
// a signer built to check itself rather than one that was left able to skip the check.
