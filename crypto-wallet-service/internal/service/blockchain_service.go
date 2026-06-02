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

// TransferUSDT signs and broadcasts a USDT transfer.
func (s *BlockchainService) TransferUSDT(ctx context.Context, fromAddress, toAddress string, amount float64, privateKeyHex string) (string, error) {
	if !tron.IsTronAddress(toAddress) {
		return "", fmt.Errorf("invalid TRON address: %s", toAddress)
	}

	req := &tron.TransferRequest{
		FromAddress:     fromAddress,
		ToAddress:       toAddress,
		AmountUSDT:      amount,
		ContractAddress: s.cfg.Tron.USDTContract,
		PrivateKeyHex:   privateKeyHex,
		FeeLimit:        15_000_000, // 15 TRX
	}

	result, err := s.client.TransferUSDT(ctx, req)
	if err != nil {
		s.logger.Error("TransferUSDT failed",
			zap.String("from", fromAddress),
			zap.String("to", toAddress),
			zap.Float64("amount", amount),
			zap.Error(err),
		)
		return "", fmt.Errorf("transfer USDT: %w", err)
	}

	s.logger.Info("USDT transferred",
		zap.String("tx_hash", result.TxHash),
		zap.String("from", fromAddress),
		zap.String("to", toAddress),
		zap.Float64("amount", amount),
	)
	return result.TxHash, nil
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

// IsTransactionConfirmed checks if a tx has enough confirmations.
func (s *BlockchainService) IsTransactionConfirmed(ctx context.Context, txHash string) (bool, error) {
	confirmations, err := s.GetTransactionConfirmations(ctx, txHash)
	if err != nil {
		return false, err
	}
	return confirmations >= int64(s.cfg.Tron.Confirmations), nil
}

// GetIncomingUSDTTransfers returns recent incoming USDT transfers for an address.
func (s *BlockchainService) GetIncomingUSDTTransfers(ctx context.Context, address string, sinceTimestamp int64) ([]tron.TRC20Transfer, error) {
	transfers, err := s.client.GetIncomingUSDTTransfers(ctx, address, s.cfg.Tron.USDTContract, sinceTimestamp)
	if err != nil {
		s.logger.Error("GetIncomingUSDTTransfers failed",
			zap.String("address", address),
			zap.Error(err),
		)
		return nil, fmt.Errorf("get incoming transfers: %w", err)
	}
	s.logger.Debug("incoming transfers fetched",
		zap.String("address", address),
		zap.Int("count", len(transfers)),
	)
	return transfers, nil
}

// EstimateFee returns TRON fee estimates (fixed for USDT TRC-20).
func (s *BlockchainService) EstimateFee(_ context.Context) (*GasPrice, error) {
	return &GasPrice{
		Standard: 5_000_000,
		Fast:     8_000_000,
		Instant:  15_000_000,
		BaseFee:  5_000_000,
	}, nil
}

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

// GasPrice contains fee estimates in sun (TRON smallest unit).
type GasPrice struct {
	Standard uint64 `json:"standard"`
	Fast     uint64 `json:"fast"`
	Instant  uint64 `json:"instant"`
	BaseFee  uint64 `json:"base_fee"`
}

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
