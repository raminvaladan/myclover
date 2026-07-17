package postgres

import (
	"errors"
	"fmt"
	"testing"

	"github.com/lib/pq"
	"github.com/yourusername/crypto-wallet-service/internal/domain"
)

// What "already recorded" is allowed to mean.
//
// The deposit scanner reads domain.ErrDuplicateTransaction as a CONFIRMATION — the money is in the
// books, move the cursor on. That makes the translation from a Postgres error into that sentinel a
// money decision, and a generous translation is a silent one: anything wrongly labelled "already
// recorded" is a write we skipped and told nobody about.
//
// Two ways to be wrong, both live on this database:
//   - `transactions` has TWO unique indexes, and a transactions_pkey(id) collision is a UUID clash.
//   - CreateUnsignedTransaction leaves tx_hash unset, so Go's zero value writes an empty string — which
//     is NOT NULL, so the partial index applies to it, and a user's second unsigned withdrawal collides
//     with their first. Verified against the live database. Two different withdrawals, not a repeat.
func TestIsDuplicateTxForUser(t *testing.T) {
	dupIndex := &pq.Error{Code: "23505", Constraint: "idx_transactions_tx_hash_user"}

	cases := []struct {
		name   string
		err    error
		txHash string
		want   bool
		why    string
	}{
		{
			name: "a real hash colliding on the dedup index is a repeat",
			err:  dupIndex, txHash: "abc123", want: true,
			why: "this is the scanner re-reading a window; it must be told the deposit is settled",
		},
		{
			name: "an empty hash colliding on the same index is NOT a repeat",
			err:  dupIndex, txHash: "", want: false,
			why: "two different unsigned withdrawals collide on ('', user_id); calling that 'already recorded' is a lie",
		},
		{
			name: "a primary-key collision is not a duplicate deposit",
			err:  &pq.Error{Code: "23505", Constraint: "transactions_pkey"}, txHash: "abc123", want: false,
			why: "a UUID clash says nothing about whether the money is in the books",
		},
		{
			name: "some other unique index is not ours to interpret",
			err:  &pq.Error{Code: "23505", Constraint: "some_future_index"}, txHash: "abc123", want: false,
			why: "a constraint we have never heard of must stay an ordinary error",
		},
		{
			name: "a different SQLSTATE is not a duplicate",
			err:  &pq.Error{Code: "23503", Constraint: "idx_transactions_tx_hash_user"}, txHash: "abc123", want: false,
			why: "23503 is a foreign-key violation — a real failure",
		},
		{
			name: "a non-pq error is not a duplicate",
			err:  errors.New("connection reset"), txHash: "abc123", want: false,
			why: "the database never answered; that is the opposite of 'already recorded'",
		},
		{
			name: "a wrapped duplicate is still a duplicate",
			err:  fmt.Errorf("insert failed: %w", dupIndex), txHash: "abc123", want: true,
			why: "errors.As must see through wrapping, or a future refactor silently flips the meaning",
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := isDuplicateTxForUser(tc.err, tc.txHash); got != tc.want {
				t.Errorf("isDuplicateTxForUser(%v, %q) = %v, want %v — %s", tc.err, tc.txHash, got, tc.want, tc.why)
			}
		})
	}
}

// The sentinel has to survive the wrapping Create does, or the scanner's errors.Is check quietly stops
// matching and every re-read of a settled deposit starts holding the cursor instead of passing it.
func TestErrDuplicateTransactionSurvivesWrapping(t *testing.T) {
	err := fmt.Errorf("%w: tx_hash=%s user=%s", domain.ErrDuplicateTransaction, "abc123", "u1")
	if !errors.Is(err, domain.ErrDuplicateTransaction) {
		t.Fatal("errors.Is no longer sees ErrDuplicateTransaction through Create's wrapping")
	}
}
