package postgres

import (
	"context"
	"database/sql"
	"fmt"
	"time"

	"github.com/google/uuid"
	"github.com/yourusername/crypto-wallet-service/internal/config"
	"github.com/yourusername/crypto-wallet-service/internal/domain"
	_ "github.com/lib/pq"
	"go.uber.org/zap"
)

// ─── DB Connection ────────────────────────────────────────────────────────────

// NewDB opens and validates a PostgreSQL connection to Supabase.
func NewDB(cfg config.DatabaseConfig) (*sql.DB, error) {
	db, err := sql.Open("postgres", cfg.DSN())
	if err != nil {
		return nil, fmt.Errorf("open database: %w", err)
	}

	db.SetMaxOpenConns(cfg.MaxOpenConns)
	db.SetMaxIdleConns(cfg.MaxIdleConns)
	db.SetConnMaxLifetime(cfg.ConnMaxLifetime)

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	if err := db.PingContext(ctx); err != nil {
		return nil, fmt.Errorf("ping database: %w", err)
	}

	return db, nil
}

// ─── Wallet Repository ────────────────────────────────────────────────────────

// WalletRepository implements service.WalletRepository backed by Supabase/PostgreSQL.
type WalletRepository struct {
	db     *sql.DB
	logger *zap.Logger
}

// NewWalletRepository creates a new WalletRepository.
func NewWalletRepository(db *sql.DB, logger *zap.Logger) *WalletRepository {
	return &WalletRepository{db: db, logger: logger}
}

// Create persists a new wallet.
func (r *WalletRepository) Create(ctx context.Context, wallet *domain.Wallet) error {
	const q = `
		INSERT INTO wallets
			(id, user_id, network, encrypted_seed, hd_index,
			 deposit_address, coin_type, is_active, created_at, updated_at)
		VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
	`
	now := time.Now().UTC()
	if wallet.ID == (uuid.UUID{}) {
		wallet.ID = uuid.New()
	}
	wallet.CreatedAt = now
	wallet.UpdatedAt = now

	// user_id رو NULL میکنیم اگه خالی باشه (lottery wallet)
	var userID interface{}
	if wallet.UserID == "" {
		userID = nil
	} else {
		userID = wallet.UserID
	}

	_, err := r.db.ExecContext(ctx, q,
		wallet.ID,
		userID,
		wallet.Network,
		wallet.EncryptedSeed,
		wallet.HDIndex,
		wallet.MasterPublicKey, // deposit_address
		wallet.CoinType,
		wallet.IsActive,
		wallet.CreatedAt,
		wallet.UpdatedAt,
	)
	if err != nil {
		r.logger.Error("create wallet failed", zap.Error(err))
		return fmt.Errorf("create wallet: %w", err)
	}
	return nil
}

// GetByID returns a wallet by primary key.
func (r *WalletRepository) GetByID(ctx context.Context, id string) (*domain.Wallet, error) {
	const q = `
		SELECT id, COALESCE(user_id::text, ''), network, encrypted_seed, hd_index,
		       deposit_address, coin_type, is_active, created_at, updated_at
		FROM wallets WHERE id = $1
	`
	w := &domain.Wallet{}
	err := r.db.QueryRowContext(ctx, q, id).Scan(
		&w.ID, &w.UserID, &w.Network, &w.EncryptedSeed, &w.HDIndex,
		&w.MasterPublicKey, &w.CoinType, &w.IsActive, &w.CreatedAt, &w.UpdatedAt,
	)
	if err == sql.ErrNoRows {
		return nil, fmt.Errorf("wallet not found")
	}
	if err != nil {
		return nil, fmt.Errorf("get wallet: %w", err)
	}
	return w, nil
}

// GetByDepositAddress returns a wallet by its TRON deposit address.
func (r *WalletRepository) GetByDepositAddress(ctx context.Context, address string) (*domain.Wallet, error) {
	const q = `
		SELECT id, COALESCE(user_id::text, ''), network, encrypted_seed, hd_index,
		       deposit_address, coin_type, is_active, created_at, updated_at
		FROM wallets WHERE deposit_address = $1
	`
	w := &domain.Wallet{}
	err := r.db.QueryRowContext(ctx, q, address).Scan(
		&w.ID, &w.UserID, &w.Network, &w.EncryptedSeed, &w.HDIndex,
		&w.MasterPublicKey, &w.CoinType, &w.IsActive, &w.CreatedAt, &w.UpdatedAt,
	)
	if err == sql.ErrNoRows {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("get wallet by address: %w", err)
	}
	return w, nil
}

// Update persists changes to an existing wallet.
func (r *WalletRepository) Update(ctx context.Context, wallet *domain.Wallet) error {
	const q = `
		UPDATE wallets
		SET network=$1, is_active=$2, updated_at=$3
		WHERE id=$4
	`
	wallet.UpdatedAt = time.Now().UTC()
	_, err := r.db.ExecContext(ctx, q,
		wallet.Network, wallet.IsActive, wallet.UpdatedAt, wallet.ID,
	)
	if err != nil {
		return fmt.Errorf("update wallet: %w", err)
	}
	return nil
}

// ListByUserID returns paginated wallets for a user.
func (r *WalletRepository) ListByUserID(ctx context.Context, userID string, p domain.Pagination) ([]domain.Wallet, int64, error) {
	offset := (p.Page - 1) * p.PageSize
	const q = `
		SELECT id, user_id, network, encrypted_seed, hd_index,
		       deposit_address, coin_type, is_active, created_at, updated_at
		FROM wallets WHERE user_id=$1
		ORDER BY created_at DESC LIMIT $2 OFFSET $3
	`
	rows, err := r.db.QueryContext(ctx, q, userID, p.PageSize, offset)
	if err != nil {
		return nil, 0, fmt.Errorf("list wallets: %w", err)
	}
	defer rows.Close()

	var wallets []domain.Wallet
	for rows.Next() {
		var w domain.Wallet
		if err := rows.Scan(
			&w.ID, &w.UserID, &w.Network, &w.EncryptedSeed, &w.HDIndex,
			&w.MasterPublicKey, &w.CoinType, &w.IsActive, &w.CreatedAt, &w.UpdatedAt,
		); err != nil {
			return nil, 0, fmt.Errorf("scan wallet: %w", err)
		}
		wallets = append(wallets, w)
	}

	var total int64
	_ = r.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM wallets WHERE user_id=$1`, userID).Scan(&total)
	return wallets, total, rows.Err()
}

// NextHDIndex returns the next available HD index for wallet derivation.
func (r *WalletRepository) NextHDIndex(ctx context.Context) (int, error) {
	var maxIndex sql.NullInt64
	err := r.db.QueryRowContext(ctx, `SELECT MAX(hd_index) FROM wallets`).Scan(&maxIndex)
	if err != nil {
		return 0, fmt.Errorf("get max hd_index: %w", err)
	}
	if !maxIndex.Valid {
		return 0, nil
	}
	return int(maxIndex.Int64) + 1, nil
}

// ListActiveDepositAddresses returns all active deposit addresses (for monitoring).
func (r *WalletRepository) ListActiveDepositAddresses(ctx context.Context) ([]string, error) {
	const q = `SELECT deposit_address FROM wallets WHERE is_active=true`
	rows, err := r.db.QueryContext(ctx, q)
	if err != nil {
		return nil, fmt.Errorf("list deposit addresses: %w", err)
	}
	defer rows.Close()

	var addrs []string
	for rows.Next() {
		var addr string
		if err := rows.Scan(&addr); err != nil {
			return nil, err
		}
		addrs = append(addrs, addr)
	}
	return addrs, rows.Err()
}

// ─── Transaction Repository ───────────────────────────────────────────────────

// TransactionRepository implements service.TransactionRepository.
type TransactionRepository struct {
	db     *sql.DB
	logger *zap.Logger
}

// NewTransactionRepository creates a new TransactionRepository.
func NewTransactionRepository(db *sql.DB, logger *zap.Logger) *TransactionRepository {
	return &TransactionRepository{db: db, logger: logger}
}

// Create persists a new transaction.
func (r *TransactionRepository) Create(ctx context.Context, tx *domain.Transaction) error {
	const q = `
		INSERT INTO transactions
			(id, user_id, wallet_id, type, status, amount, fee,
			 from_address, to_address, tx_hash, block_number,
			 confirmations, note, created_at, updated_at)
		VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
	`
	now := time.Now().UTC()
	if tx.ID == (uuid.UUID{}) {
		tx.ID = uuid.New()
	}
	tx.CreatedAt = now
	tx.UpdatedAt = now

	_, err := r.db.ExecContext(ctx, q,
		tx.ID, tx.UserID, tx.WalletID,
		tx.TxType, tx.Status,
		tx.Amount, tx.Fee,
		tx.FromAddress, tx.ToAddress,
		tx.TxHash, tx.BlockNumber,
		tx.Confirmations, tx.Note,
		tx.CreatedAt, tx.UpdatedAt,
	)
	if err != nil {
		r.logger.Error("create transaction failed", zap.Error(err))
		return fmt.Errorf("create transaction: %w", err)
	}
	return nil
}

// GetByID returns a transaction by primary key.
func (r *TransactionRepository) GetByID(ctx context.Context, id string) (*domain.Transaction, error) {
	const q = `
		SELECT id, user_id, wallet_id, type, status, amount, fee,
		       from_address, to_address, tx_hash, block_number,
		       confirmations, note, created_at, updated_at
		FROM transactions WHERE id=$1
	`
	tx := &domain.Transaction{}
	err := r.db.QueryRowContext(ctx, q, id).Scan(
		&tx.ID, &tx.UserID, &tx.WalletID,
		&tx.TxType, &tx.Status,
		&tx.Amount, &tx.Fee,
		&tx.FromAddress, &tx.ToAddress,
		&tx.TxHash, &tx.BlockNumber,
		&tx.Confirmations, &tx.Note,
		&tx.CreatedAt, &tx.UpdatedAt,
	)
	if err == sql.ErrNoRows {
		return nil, fmt.Errorf("transaction not found")
	}
	if err != nil {
		return nil, fmt.Errorf("get transaction: %w", err)
	}
	return tx, nil
}

// GetByTxHash returns a transaction by blockchain hash.
func (r *TransactionRepository) GetByTxHash(ctx context.Context, txHash string) (*domain.Transaction, error) {
	const q = `
		SELECT id, user_id, wallet_id, type, status, amount, fee,
		       from_address, to_address, tx_hash, block_number,
		       confirmations, note, created_at, updated_at
		FROM transactions WHERE tx_hash=$1
	`
	tx := &domain.Transaction{}
	err := r.db.QueryRowContext(ctx, q, txHash).Scan(
		&tx.ID, &tx.UserID, &tx.WalletID,
		&tx.TxType, &tx.Status,
		&tx.Amount, &tx.Fee,
		&tx.FromAddress, &tx.ToAddress,
		&tx.TxHash, &tx.BlockNumber,
		&tx.Confirmations, &tx.Note,
		&tx.CreatedAt, &tx.UpdatedAt,
	)
	if err == sql.ErrNoRows {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("get transaction by hash: %w", err)
	}
	return tx, nil
}

// GetByWalletID returns paginated transactions for a wallet.
func (r *TransactionRepository) GetByWalletID(ctx context.Context, walletID string, p domain.Pagination) ([]domain.Transaction, int64, error) {
	offset := (p.Page - 1) * p.PageSize
	const q = `
		SELECT id, user_id, wallet_id, type, status, amount, fee,
		       from_address, to_address, tx_hash, block_number,
		       confirmations, note, created_at, updated_at
		FROM transactions WHERE wallet_id=$1
		ORDER BY created_at DESC LIMIT $2 OFFSET $3
	`
	rows, err := r.db.QueryContext(ctx, q, walletID, p.PageSize, offset)
	if err != nil {
		return nil, 0, fmt.Errorf("list transactions: %w", err)
	}
	defer rows.Close()

	var txs []domain.Transaction
	for rows.Next() {
		var tx domain.Transaction
		if err := rows.Scan(
			&tx.ID, &tx.UserID, &tx.WalletID,
			&tx.TxType, &tx.Status,
			&tx.Amount, &tx.Fee,
			&tx.FromAddress, &tx.ToAddress,
			&tx.TxHash, &tx.BlockNumber,
			&tx.Confirmations, &tx.Note,
			&tx.CreatedAt, &tx.UpdatedAt,
		); err != nil {
			return nil, 0, fmt.Errorf("scan transaction: %w", err)
		}
		txs = append(txs, tx)
	}

	var total int64
	_ = r.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM transactions WHERE wallet_id=$1`, walletID).Scan(&total)
	return txs, total, rows.Err()
}

// UpdateStatus updates the status of a transaction.
func (r *TransactionRepository) UpdateStatus(ctx context.Context, id, status string) error {
	const q = `UPDATE transactions SET status=$1, updated_at=$2 WHERE id=$3`
	_, err := r.db.ExecContext(ctx, q, status, time.Now().UTC(), id)
	if err != nil {
		return fmt.Errorf("update transaction status: %w", err)
	}
	return nil
}

// UpdateConfirmations updates block_number and confirmations for a tx.
func (r *TransactionRepository) UpdateConfirmations(ctx context.Context, txHash string, blockNumber int64, confirmations int) error {
	const q = `
		UPDATE transactions
		SET block_number=$1, confirmations=$2, updated_at=$3
		WHERE tx_hash=$4
	`
	_, err := r.db.ExecContext(ctx, q, blockNumber, confirmations, time.Now().UTC(), txHash)
	if err != nil {
		return fmt.Errorf("update confirmations: %w", err)
	}
	return nil
}

// ListPending returns all pending transactions.
func (r *TransactionRepository) ListPending(ctx context.Context) ([]domain.Transaction, error) {
	const q = `
		SELECT id, user_id, wallet_id, type, status, amount, fee,
		       from_address, to_address, tx_hash, block_number,
		       confirmations, note, created_at, updated_at
		FROM transactions WHERE status='pending'
		ORDER BY created_at ASC
	`
	rows, err := r.db.QueryContext(ctx, q)
	if err != nil {
		return nil, fmt.Errorf("list pending: %w", err)
	}
	defer rows.Close()

	var txs []domain.Transaction
	for rows.Next() {
		var tx domain.Transaction
		if err := rows.Scan(
			&tx.ID, &tx.UserID, &tx.WalletID,
			&tx.TxType, &tx.Status,
			&tx.Amount, &tx.Fee,
			&tx.FromAddress, &tx.ToAddress,
			&tx.TxHash, &tx.BlockNumber,
			&tx.Confirmations, &tx.Note,
			&tx.CreatedAt, &tx.UpdatedAt,
		); err != nil {
			return nil, fmt.Errorf("scan tx: %w", err)
		}
		txs = append(txs, tx)
	}
	return txs, rows.Err()
}
