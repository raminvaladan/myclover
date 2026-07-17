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
// Two ways to be wrong:
//   - `transactions` has TWO unique indexes, and a transactions_pkey(id) collision is a UUID clash.
//   - An empty tx_hash is not a hash, and two hashless rows are two different withdrawals rather than
//     a repeat of one. (Phase 2 found that Create wrote '' for those, which IS indexed, so a user's
//     second unsigned withdrawal really did collide with their first. Phase 3 fixed the write — see
//     nullIfEmpty — so this guard now describes a property we keep rather than a bug we dodge.)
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

// "No hash yet" must reach Postgres as NULL, not as ''.
//
// This is a one-line function guarding a distinction Go cannot make for us: domain.Transaction.TxHash
// is a string, so the zero value is indistinguishable from a real empty hash, while to Postgres '' is
// an ordinary indexed value and NULL is not indexed at all. Which one Create binds decides whether a
// user may withdraw twice.
//
// The property this asserts was verified where it actually lives — the live index, in a rolled-back
// probe: two rows with tx_hash='' for one user → unique_violation; two rows with tx_hash=NULL → both
// insert; and the same REAL hash twice → still a violation, which is the deposit scanner's dedup and
// must not be weakened by any of this. This test only pins the mapping that feeds it.
func TestNullIfEmpty(t *testing.T) {
	if got := nullIfEmpty(""); got != nil {
		t.Fatalf(`nullIfEmpty("") = %#v, want nil — an empty string is indexed, and a second hashless withdrawal would collide with the first`, got)
	}
	if got := nullIfEmpty("abc123"); got != "abc123" {
		t.Fatalf(`nullIfEmpty("abc123") = %#v, want "abc123" — a real hash must stay indexed, or the deposit dedup stops working`, got)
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
