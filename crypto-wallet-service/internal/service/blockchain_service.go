package service

import (
	"context"
	"fmt"

	"github.com/yourusername/crypto-wallet-service/internal/config"
	"github.com/yourusername/crypto-wallet-service/pkg/tron"
	"go.uber.org/zap"
)

// BlockchainService handles all TRON blockchain interactions via TronGrid.
type BlockchainService struct {
	cfg    *config.Config
	client *tron.Client
	logger *zap.Logger
}

// NewBlockchainService creates a BlockchainService with a live TronGrid client.
func NewBlockchainService(cfg *config.Config, logger *zap.Logger) *BlockchainService {
	client := tron.NewClient(cfg.Tron.RPCURL, cfg.Tron.APIKey)
	return &BlockchainService{
		cfg:    cfg,
		client: client,
		logger: logger,
	}
}

// GetUSDTBalance returns the USDT balance for a TRON address.
func (s *BlockchainService) GetUSDTBalance(ctx context.Context, address string) (float64, error) {
	balance, err := s.client.GetUSDTBalance(ctx, address, s.cfg.Tron.USDTContract)
	if err != nil {
		s.logger.Error("GetUSDTBalance failed",
			zap.String("address", address),
			zap.Error(err),
		)
		return 0, fmt.Errorf("get USDT balance: %w", err)
	}
	s.logger.Debug("USDT balance fetched",
		zap.String("address", address),
		zap.Float64("balance", balance),
	)
	return balance, nil
}

// GetTRXBalance returns the TRX balance (in sun) for a TRON address.
// TRX needed for energy/bandwidth fees.
func (s *BlockchainService) GetTRXBalance(ctx context.Context, address string) (int64, error) {
	balance, err := s.client.GetTRXBalance(ctx, address)
	if err != nil {
		s.logger.Error("GetTRXBalance failed",
			zap.String("address", address),
			zap.Error(err),
		)
		return 0, fmt.Errorf("get TRX balance: %w", err)
	}
	return balance, nil
}

// TransferTRX native TRX رو روی blockchain منتقل میکنه
func (s *BlockchainService) TransferTRX(ctx context.Context, fromAddress, toAddress string, amountSun int64, privateKeyHex string) (string, error) {
	txHash, err := s.client.TransferTRXNative(ctx, fromAddress, toAddress, amountSun, privateKeyHex)
	if err != nil {
		s.logger.Error("TransferTRX failed",
			zap.String("from", fromAddress),
			zap.String("to", toAddress),
			zap.Int64("amount_sun", amountSun),
			zap.Error(err),
		)
		return "", err
	}
	return txHash, nil
}

// TransferUSDT is DELETED (Phase 4) along with the TRC-20 primitives it called — see the note in
// transfer_service.go. Its only caller was TransferService.TransferUSDT, itself unreachable since
// /transfer/usdt started answering 410 Gone. Native settlement goes through TransferTRX above.

// EstimateTransferFee reports what a native TRX transfer will cost the sender — 0, ~0.268 or ~1.1 TRX
// depending on the sender's bandwidth and whether the recipient exists. See pkg/tron/fee.go.
func (s *BlockchainService) EstimateTransferFee(ctx context.Context, from, to string) (*tron.FeeEstimate, error) {
	return s.client.EstimateTransferFee(ctx, from, to, 0)
}

// GetLatestBlock returns the latest TRON block info.
func (s *BlockchainService) GetLatestBlock(ctx context.Context) (*tron.BlockInfo, error) {
	block, err := s.client.GetLatestBlock(ctx)
	if err != nil {
		return nil, fmt.Errorf("get latest block: %w", err)
	}
	return block, nil
}

// GetBlockByNumber returns block info for a specific block number.
func (s *BlockchainService) GetBlockByNumber(ctx context.Context, blockNumber uint64) (*BlockInfo, error) {
	block, err := s.client.GetLatestBlock(ctx)
	if err != nil {
		return nil, fmt.Errorf("get block: %w", err)
	}
	return &BlockInfo{
		Number:     block.Number,
		Hash:       block.Hash,
		ParentHash: block.ParentHash,
		TxCount:    block.TxCount,
		Time:       uint64(block.Timestamp / 1000),
	}, nil
}

// GetTransactionConfirmations returns how many blocks have passed since a tx.
func (s *BlockchainService) GetTransactionConfirmations(ctx context.Context, txHash string) (int64, error) {
	txInfo, err := s.client.GetTransactionInfo(ctx, txHash)
	if err != nil {
		return 0, fmt.Errorf("get tx info: %w", err)
	}
	if txInfo.BlockNumber == 0 {
		return 0, nil // not yet confirmed
	}

	latestBlock, err := s.client.GetLatestBlock(ctx)
	if err != nil {
		return 0, fmt.Errorf("get latest block: %w", err)
	}

	confirmations := int64(latestBlock.Number) - txInfo.BlockNumber
	if confirmations < 0 {
		return 0, nil
	}
	return confirmations, nil
}

// TxOutcome is the chain's verdict on a broadcast transaction. Depth alone is not a verdict: a
// transaction can sit in a block and still have moved nothing.
type TxOutcome string

const (
	// TxPending — not in a block yet. It may still land, or it may have been dropped; this call
	// cannot tell those apart, so the caller must keep checking (and eventually time out).
	TxPending TxOutcome = "pending"
	// TxSuccess — in a block, buried deep enough, and the chain does not report a failure.
	TxSuccess TxOutcome = "success"
	// TxReverted — in a block, but the chain says it failed (REVERT / OUT_OF_ENERGY / …). The money did
	// NOT move and this hash will never succeed. Terminal: retry needs a NEW transaction, not this one.
	TxReverted TxOutcome = "reverted"
)

// GetTransactionOutcome asks the chain what actually happened to a transaction.
//
// The receipt matters as much as the depth. `receipt.result` is only populated for smart-contract
// executions (TRC-20 and friends); a plain native TRX transfer has no result field at all, so an empty
// value means "nothing to report" — NOT failure. Treating empty as a failure would reject every native
// payout; ignoring a non-empty failure would book a reverted transfer as money delivered. Hence:
// empty → judge on depth, non-empty → it must say SUCCESS.
func (s *BlockchainService) GetTransactionOutcome(ctx context.Context, txHash string) (TxOutcome, error) {
	txInfo, err := s.client.GetTransactionInfo(ctx, txHash)
	if err != nil {
		return TxPending, fmt.Errorf("get tx info: %w", err)
	}
	if txInfo.BlockNumber == 0 {
		return TxPending, nil // not mined yet — or dropped; depth cannot distinguish them
	}

	if r := txInfo.Receipt.Result; r != "" && r != "SUCCESS" {
		s.logger.Warn("transaction reverted on-chain — funds did NOT move",
			zap.String("tx_hash", txHash),
			zap.String("receipt_result", r),
			zap.Int64("block", txInfo.BlockNumber),
		)
		return TxReverted, nil
	}

	latestBlock, err := s.client.GetLatestBlock(ctx)
	if err != nil {
		return TxPending, fmt.Errorf("get latest block: %w", err)
	}
	confirmations := int64(latestBlock.Number) - txInfo.BlockNumber
	if confirmations < int64(s.cfg.Tron.Confirmations) {
		return TxPending, nil
	}
	return TxSuccess, nil
}

// IsTransactionConfirmed reports whether a tx is buried deep enough AND actually succeeded.
// A reverted transaction is not confirmed — it is finished, and false is the safe reading of it.
// Callers that must distinguish "not yet" from "never" should use GetTransactionOutcome.
func (s *BlockchainService) IsTransactionConfirmed(ctx context.Context, txHash string) (bool, error) {
	outcome, err := s.GetTransactionOutcome(ctx, txHash)
	if err != nil {
		return false, err
	}
	return outcome == TxSuccess, nil
}

// GetIncomingUSDTTransfers was the USDT AddressMonitor's only read, and is deleted with it (Phase 2).
// Nothing credits TRC-20 balances any more — the native-coin-only pivot ended token settlement — so a
// live reader for incoming USDT is a path to a deposit this platform could not spend. pkg/tron still
// carries the underlying client method; Phase 4 triages that layer.

// EstimateFee is DELETED. It returned invented constants — 5 / 8 / 15 TRX, "fixed for USDT TRC-20" —
// for a token path that no longer exists, and it had zero callers. Same trap as the fake signing stubs
// Phase 4 removed: exported, plausibly named, and wrong by an order of magnitude, so the next person
// reaching for "estimate a fee" would have found it and believed it. The real answer is
// EstimateTransferFee above, which asks the chain (0 / ~0.268 / ~1.1 TRX — measured, see pkg/tron/fee.go).

// ─── Value objects ────────────────────────────────────────────────────────────

// TransactionReceipt contains on-chain transaction details.
type TransactionReceipt struct {
	TxHash      string `json:"tx_hash"`
	BlockNumber uint64 `json:"block_number"`
	Status      uint64 `json:"status"`
	GasUsed     uint64 `json:"gas_used"`
	From        string `json:"from"`
	To          string `json:"to"`
	IsPending   bool   `json:"is_pending"`
}

// GasPrice is DELETED with EstimateFee, its only producer. It also described a model TRON does not
// have: standard/fast/instant tiers are an EVM idea, and TRON has no fee market to bid into — a
// transfer costs bandwidth, and bandwidth is either free or burned at a governance-set price. A type
// that cannot be right is worse than no type. tron.FeeEstimate is the shape that matches the chain.

// BlockInfo contains high-level metadata for a block.
type BlockInfo struct {
	Number     uint64 `json:"number"`
	Hash       string `json:"hash"`
	ParentHash string `json:"parent_hash"`
	TxCount    int    `json:"tx_count"`
	GasUsed    uint64 `json:"gas_used"`
	GasLimit   uint64 `json:"gas_limit"`
	Time       uint64 `json:"time"`
}
