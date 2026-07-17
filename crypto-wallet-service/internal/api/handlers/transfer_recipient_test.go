package handlers

import (
	"strings"
	"testing"

	"github.com/yourusername/crypto-wallet-service/internal/chain"
)

// Finding #19 at the surface it names: POST /api/v1/transfer/trx.
//
// `to_address` carried `binding:"required"` and nothing else, and "required" only asks whether the
// field is present. Everything past this point is irreversible, so the refusal has to happen here.

// stubAdapter stands in for a chain that says yes to everything — the shape a newly added adapter has
// before someone writes its validator.
type stubAdapter struct {
	chain.Adapter
	err error
}

func (s stubAdapter) ValidateAddress(string) error { return s.err }

func TestValidateRecipientUsesTheRoutedChainsRules(t *testing.T) {
	h := &AuthHandler{}

	// An EVM address is real on EVM and meaningless on TRON. The point of putting this on the adapter is
	// that the answer comes from the network the transfer is actually going to.
	const evmAddr = "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed"
	if err := h.validateRecipient(&chain.EvmAdapter{}, true, evmAddr); err != nil {
		t.Errorf("EVM must accept its own address: %v", err)
	}
	if err := h.validateRecipient(&chain.TronAdapter{}, true, evmAddr); err == nil {
		t.Error("TRON must not accept an EVM address just because it is non-empty")
	}
}

// The fallback is the interesting half. When the registry is not wired, the handler transfers via the
// direct TRON path — so if the check does not fall back with it, the fallback IS the hole.
func TestValidateRecipientStillChecksWhenNoAdapterIsRouted(t *testing.T) {
	h := &AuthHandler{}
	cases := map[string]struct {
		addr  string
		valid bool
	}{
		"a real TRON address":            {"TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t", true},
		"one character off":              {"TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6u", false},
		"right shape, pure invention":    {"TAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", false},
		"empty (what `required` caught)": {"", false},
		"prose":                          {"hello", false},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			err := h.validateRecipient(nil, false, tc.addr)
			if tc.valid && err != nil {
				t.Errorf("%q must pass on the direct TRON path: %v", tc.addr, err)
			}
			if !tc.valid && err == nil {
				t.Errorf("%q must be refused — the unrouted path signs through the same key", tc.addr)
			}
		})
	}
}

// The handler must not second-guess the adapter: whatever the chain says, goes.
func TestValidateRecipientReportsTheAdaptersRefusal(t *testing.T) {
	h := &AuthHandler{}
	err := h.validateRecipient(stubAdapter{err: errTestRefused}, true, "anything")
	if err == nil || !strings.Contains(err.Error(), "refused by the chain") {
		t.Errorf("the adapter's verdict must reach the caller unchanged; got %v", err)
	}
	if err := h.validateRecipient(stubAdapter{err: nil}, true, "anything"); err != nil {
		t.Errorf("an adapter that accepts must be believed: %v", err)
	}
}

var errTestRefused = &testErr{"refused by the chain"}

type testErr struct{ s string }

func (e *testErr) Error() string { return e.s }
