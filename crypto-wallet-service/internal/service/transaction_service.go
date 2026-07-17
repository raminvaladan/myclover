package service

import (
	"context"
	"fmt"
	"strconv"

	"github.com/google/uuid"
	"github.com/yourusername/crypto-wallet-service/internal/config"
	"github.com/yourusername/crypto-wallet-service/internal/domain"
	"github.com/yourusername/crypto-wallet-service/pkg/tron"
	"go.uber.org/zap"
)

// TransactionService handles transaction creation and broadcast.
type TransactionService struct {
	cfg    *config.Config
	txRepo TransactionRepository
	logger *zap.Logger
}

func NewTransactionService(cfg *config.Config, logger *zap.Logger) *TransactionService {
	return &TransactionService{cfg: cfg, logger: logger}
}

func (s *TransactionService) WithTxRepository(repo TransactionRepository) *TransactionService {
	s.txRepo = repo
	return s
}

// CreateTransactionRequest carries the fields to create a new transaction.
type CreateTransactionRequest struct {
	WalletID    uuid.UUID `json:"wallet_id"  binding:"required"`
	UserID      string    `json:"user_id"`
	ToAddress   string    `json:"to_address" binding:"required"`
	AmountUSDT  float64   `json:"amount"     binding:"required"`
	FeeUSDT     float64   `json:"fee"`
	Note        string    `json:"note"`
}

// isTronAddress was `len(addr) == 34 && strings.HasPrefix(addr, "T")` — the weakest of the three
// address checks this repository grew, weaker even than the shape check finding #5 complained about
// (it did not look at the alphabet, let alone the checksum). "TAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
// passed. There is one answer to this question now, in pkg/tron, and it verifies Base58Check.
func isTronAddress(addr string) bool {
	return tron.IsTronAddress(addr)
}

// usdtToSun converts USDT float to sun integer.
func usdtToSun(usdt float64) int64 {
	s, _ := strconv.ParseInt(fmt.Sprintf("%.0f", usdt*1e6), 10, 64)
	return s
}

// CreateUnsignedTransaction builds a pending transaction record.
//
// It deliberately leaves TxHash unset — nothing has been signed, so there is no hash. That row used to
// be unwritable twice for one user: the zero value went to the database as '', an empty string is not
// NULL, and so idx_transactions_tx_hash_user (UNIQUE (tx_hash, user_id) WHERE tx_hash IS NOT NULL)
// treated '' as a real hash and rejected the second one. The repository now maps "" to NULL on the way
// in (see nullIfEmpty) and NULL back to "" on the way out, so hashless rows are simply outside the
// index — which is what the partial predicate was always for.
func (s *TransactionService) CreateUnsignedTransaction(ctx context.Context, req *CreateTransactionRequest) (*domain.Transaction, error) {
	if !isTronAddress(req.ToAddress) {
		return nil, fmt.Errorf("invalid TRON address: %s", req.ToAddress)
	}
	// `binding:"required"` on a float64 rejects 0 and nothing else, so -1000 sailed through and
	// usdtToSun turned it into a withdrawal row for -1,000,000,000 sun (2026-07-06 Go review, #8). The
	// fee has the same shape and no binding tag at all.
	if req.AmountUSDT <= 0 {
		return nil, fmt.Errorf("amount must be positive, got %v", req.AmountUSDT)
	}
	if req.FeeUSDT < 0 {
		return nil, fmt.Errorf("fee cannot be negative, got %v", req.FeeUSDT)
	}

	tx := &domain.Transaction{
		ID:            uuid.New(),
		WalletID:      req.WalletID,
		UserID:        req.UserID,
		ToAddress:     req.ToAddress,
		Amount:        usdtToSun(req.AmountUSDT),
		Fee:           usdtToSun(req.FeeUSDT),
		Note:          req.Note,
		TxType:        "withdrawal",
		Status:        "pending",
		Confirmations: 0,
	}

	if s.txRepo != nil {
		if err := s.txRepo.Create(ctx, tx); err != nil {
			return nil, fmt.Errorf("persist transaction: %w", err)
		}
	}

	s.logger.Info("transaction created",
		zap.String("tx_id", tx.ID.String()),
		zap.String("to", req.ToAddress),
		zap.Int64("amount_sun", tx.Amount),
	)
	return tx, nil
}

// GetTransactionStatus returns the current status of a transaction.
func (s *TransactionService) GetTransactionStatus(ctx context.Context, txID string) (*domain.Transaction, error) {
	if s.txRepo != nil {
		return s.txRepo.GetByID(ctx, txID)
	}
	return &domain.Transaction{
		ID:     uuid.MustParse(txID),
		Status: "pending",
	}, nil
}
