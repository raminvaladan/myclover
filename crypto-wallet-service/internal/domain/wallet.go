package domain

import (
	"errors"
	"time"

	"github.com/google/uuid"
)

// ErrDuplicateTransaction is returned by TransactionRepository.Create when the database already holds
// a row with this transaction's (tx_hash, user_id) — rejected by the unique index
// idx_transactions_tx_hash_user.
//
// It means "already in the books", which for an idempotent writer like the deposit scanner is a
// CONFIRMATION, not a failure: the money is accounted for, so the caller may move on. Mistaking it for
// a failure is what stalls a scan cursor on a transaction that is already recorded, retrying a doomed
// insert forever. It is a distinct error rather than a silent nil because "we wrote it" and "someone
// else already had" are different facts, and only the caller knows whether the difference matters.
//
// It is deliberately NARROW, and the repository is careful about what it translates: this error means
// a genuine repeat of a genuine transaction, never merely "some unique index said no". A collision on
// transactions_pkey(id), or on the empty tx_hash that unsigned transactions carry, is NOT this — see
// isDuplicateTxForUser in internal/repository/postgres.
var ErrDuplicateTransaction = errors.New("transaction already recorded")

// Wallet represents an HD wallet belonging to a user.
type Wallet struct {
	ID              uuid.UUID `json:"id"`
	UserID          string    `json:"user_id"`
	Network         string    `json:"network"`         // tron_mainnet | tron_nile
	EncryptedSeed   string    `json:"-"`               // encrypted mnemonic
	HDIndex         int       `json:"hd_index"`        // index در master HD tree
	MasterPublicKey string    `json:"deposit_address"` // اولین آدرس = deposit address
	CoinType        uint32    `json:"coin_type"`       // 195 = TRON
	IsActive        bool      `json:"is_active"`
	CreatedAt       time.Time `json:"created_at"`
	UpdatedAt       time.Time `json:"updated_at"`
}

// Transaction represents a financial transaction.
type Transaction struct {
	ID            uuid.UUID  `json:"id"`
	UserID        string     `json:"user_id"`
	WalletID      uuid.UUID  `json:"wallet_id"`
	TxType        string     `json:"type"`     // deposit | withdrawal | ticket_purchase | prize_payout | refund
	Status        string     `json:"status"`   // pending | confirming | completed | failed | refunded
	Amount        int64      `json:"amount"`   // in sun (1 USDT = 1,000,000)
	Fee           int64      `json:"fee"`      // in sun
	FeeTRX        int64      `json:"fee_trx"`  // TRX fee paid for network
	Currency      string     `json:"currency"` // USDT | TRX
	Network       string     `json:"network"`  // tron_nile | tron_mainnet
	FromAddress   string     `json:"from_address"`
	ToAddress     string     `json:"to_address"`
	TxHash        string     `json:"tx_hash"`
	BlockNumber   int64      `json:"block_number"`
	Confirmations int        `json:"confirmations"`
	Note          string     `json:"note"`
	BalanceBefore int64      `json:"balance_before"` // balance قبل از تراکنش
	BalanceAfter  int64      `json:"balance_after"`  // balance بعد از تراکنش
	LotteryID     string     `json:"lottery_id,omitempty"`
	TicketID      string     `json:"ticket_id,omitempty"`
	Metadata      string     `json:"metadata,omitempty"` // JSON
	CreatedAt     time.Time  `json:"created_at"`
	UpdatedAt     time.Time  `json:"updated_at"`
	ConfirmedAt   *time.Time `json:"confirmed_at,omitempty"`
	RefundedAt    *time.Time `json:"refunded_at,omitempty"`
}

// Pagination holds pagination query parameters.
type Pagination struct {
	Page     int
	PageSize int
}
