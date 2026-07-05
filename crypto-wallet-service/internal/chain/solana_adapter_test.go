package chain

import (
	"testing"

	"github.com/gagliardetto/solana-go"
)

// TestSolanaDerivationKnownVector proves the SLIP-0010 ed25519 derivation (m/44'/501'/0'/0') matches the
// Phantom/solana-keygen standard for the canonical BIP39 test mnemonic — the money-critical guarantee
// that a wallet we mint is the address we fund and can sign for. MUST pass before any Solana wallet is
// funded. Address cross-verified against solana-go, solana-keygen, and an independent implementation.
func TestSolanaDerivationKnownVector(t *testing.T) {
	const mnemonic = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about"
	const wantAddr = "HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk" // account 0, empty passphrase

	priv, err := solana.PrivateKeyFromMnemonicAtPath(mnemonic, "", solanaPath(0))
	if err != nil {
		t.Fatalf("derive: %v", err)
	}
	if got := priv.PublicKey().String(); got != wantAddr {
		t.Fatalf("account 0 address mismatch:\n got  %s\n want %s", got, wantAddr)
	}
}

// TestSolanaPathFormat locks the per-HD-index derivation path formula. Changing it after wallets are
// funded would strand balances at old addresses, so it is a frozen, versioned contract.
func TestSolanaPathFormat(t *testing.T) {
	cases := map[int]string{
		0:  "m/44'/501'/0'/0'",
		7:  "m/44'/501'/7'/0'",
		42: "m/44'/501'/42'/0'",
	}
	for idx, want := range cases {
		if got := solanaPath(idx); got != want {
			t.Fatalf("solanaPath(%d) = %q, want %q", idx, got, want)
		}
	}
}

// TestToSmallestRounding locks the money-critical amount conversion (shared by the EVM + Solana adapters):
// a token-unit float must convert to the NEAREST smallest unit, never floor a float64 representation error
// into a one-unit underpayment. decimals=6 (USDT/USDC).
func TestToSmallestRounding(t *testing.T) {
	cases := map[float64]uint64{
		1.23:       1230000,       // was 1229999 before the round-half-up fix
		2.675:      2675000,       // was 2674999
		999999.99:  999999990000,  // was 999999989999
		0.29:       290000,        // was 289999
		8.61:       8610000,       // was 8609999
		0.000001:   1,             // one smallest unit
		10.5:       10500000,      // terminating binary — unchanged
		100:        100000000,     // integer — unchanged
		20:         20000000,      // a Pro subscription
	}
	for amount, want := range cases {
		if got := toSmallest(amount, 6).Uint64(); got != want {
			t.Errorf("toSmallest(%v, 6) = %d, want %d", amount, got, want)
		}
	}
}

// TestSolanaDistinctAddressesPerIndex guards against a derivation that ignores the HD index (which would
// collapse every wallet onto one address).
func TestSolanaDistinctAddressesPerIndex(t *testing.T) {
	const mnemonic = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about"
	seen := map[string]int{}
	for idx := 0; idx < 5; idx++ {
		priv, err := solana.PrivateKeyFromMnemonicAtPath(mnemonic, "", solanaPath(idx))
		if err != nil {
			t.Fatalf("derive idx %d: %v", idx, err)
		}
		addr := priv.PublicKey().String()
		if prev, dup := seen[addr]; dup {
			t.Fatalf("index %d and %d derived the same address %s", prev, idx, addr)
		}
		seen[addr] = idx
	}
}
