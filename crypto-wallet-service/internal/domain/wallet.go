package domain

import (
	"time"

	"github.com/google/uuid"
)

// Wallet represents an HD wallet belonging to a user.
type Wallet struct {
	ID              uuid.UUID `json:"id"`
	UserID          string    `json:"user_id"`
	Network         string    `json:"network"`           // tron_mainnet | tron_nile
	EncryptedSeed   string    `json:"-"`                 // encrypted mnemonic
	HDIndex         int       `json:"hd_index"`          // index در master HD tree
	MasterPublicKey string    `json:"deposit_address"`   // اولین آدرس = deposit address
	CoinType        uint32    `json:"coin_type"`         // 195 = TRON
	IsActive        bool      `json:"is_active"`
	CreatedAt       time.Time `json:"created_at"`
	UpdatedAt       time.Time `json:"updated_at"`
}

// Transaction represents a financial transaction.
type Transaction struct {
	ID            uuid.UUID  `json:"id"`
	UserID        string     `json:"user_id"`
	WalletID      uuid.UUID  `json:"wallet_id"`
	TxType        string     `json:"type"`           // deposit | withdrawal | ticket_purchase | prize_payout | refund
	Status        string     `json:"status"`         // pending | confirming | completed | failed | refunded
	Amount        int64      `json:"amount"`         // in sun (1 USDT = 1,000,000)
	Fee           int64      `json:"fee"`            // in sun
	FeeTRX        int64      `json:"fee_trx"`        // TRX fee paid for network
	Currency      string     `json:"currency"`       // USDT | TRX
	Network       string     `json:"network"`        // tron_nile | tron_mainnet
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
