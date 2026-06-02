package service

import (
	"context"
	"fmt"

	"go.uber.org/zap"
)

// TransferTRXRequest درخواست انتقال TRX
type TransferTRXRequest struct {
	FromWalletID      string `json:"from_wallet_id"`
	FromWalletAddress string `json:"from_wallet_address"`
	ToAddress         string `json:"to_address"`
	AmountSun         int64  `json:"amount_sun"` // در sun (1 TRX = 1,000,000 sun)
}

// TransferTRXResult نتیجه انتقال TRX
type TransferTRXResult struct {
	TxHash    string `json:"tx_hash"`
	AmountSun int64  `json:"amount_sun"`
	AmountTRX float64 `json:"amount_trx"`
	From      string `json:"from"`
	To        string `json:"to"`
}

// TransferTRX انتقال native TRX روی blockchain
func (s *TransferService) TransferTRX(ctx context.Context, req *TransferTRXRequest) (*TransferTRXResult, error) {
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

	// انتقال TRX on-chain
	txHash, err := s.blockchain.TransferTRX(ctx, req.FromWalletAddress, req.ToAddress, req.AmountSun, privKey)
	if err != nil {
		return nil, fmt.Errorf("on-chain TRX transfer: %w", err)
	}

	s.logger.Info("TRX transfer completed",
		zap.String("tx_hash", txHash),
		zap.String("from", req.FromWalletAddress),
		zap.String("to", req.ToAddress),
		zap.Int64("amount_sun", req.AmountSun),
	)

	return &TransferTRXResult{
		TxHash:    txHash,
		AmountSun: req.AmountSun,
		AmountTRX: float64(req.AmountSun) / 1_000_000,
		From:      req.FromWalletAddress,
		To:        req.ToAddress,
	}, nil
}
