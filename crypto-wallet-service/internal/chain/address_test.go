package chain

import (
	"strings"
	"testing"

	"github.com/gagliardetto/solana-go"
)

// ── Finding #19: an address nobody can spend from is not an error, it is a loss ──
//
// Every case below is a string /transfer/trx used to accept, because `binding:"required"` only asks
// whether the field is present. What each chain then did with it differed, and only one of the three
// was safe.

func TestTronAdapterValidateAddress(t *testing.T) {
	a := &TronAdapter{}
	cases := []struct {
		name  string
		addr  string
		valid bool
	}{
		{"a real address", "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t", true},

		// 34 characters, leading 'T', pure base58 — everything the old shape check asked. TRX sent here
		// is gone: the address is well-formed and nobody holds its key.
		{"one character off", "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6u", false},
		{"invented", "TAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", false},

		// 41-hex is a spelling a NODE uses in its replies, never something a caller hands this gate —
		// and it carries no checksum, so accepting it here made the checksum an opt-in. Measured: 0 of
		// 1938 base58 typos got through, and 600 of 600 hex typos did.
		{"41-hex is not caller input", "415cbdd86a2fa8dc4bddd8a8f69dba48572eec07fb", false},
		{"a mistyped 41-hex address", "41a614f803b6fd780986a42c78ec9c7f77e6ded13d", false},

		{"empty", "", false},
		{"an EVM address", "0x1234567890123456789012345678901234567890", false},
		{"prose", "hello", false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			err := a.ValidateAddress(tc.addr)
			if tc.valid && err != nil {
				t.Errorf("%q is a real TRON address: %v", tc.addr, err)
			}
			if !tc.valid && err == nil {
				t.Errorf("%q must be refused — a transfer to it cannot be undone", tc.addr)
			}
		})
	}
}

func TestEvmAdapterValidateAddress(t *testing.T) {
	a := &EvmAdapter{}
	t.Run("a real address passes", func(t *testing.T) {
		for _, addr := range []string{
			"0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed",   // EIP-55 checksummed
			"0x5aaeb6053f3e94c9b9a09f33669435e7ef1beaed",   // all lower: no checksum claimed, legal
			"0x5AAEB6053F3E94C9B9A09F33669435E7EF1BEAED",   // all upper: same
		} {
			if err := a.ValidateAddress(addr); err != nil {
				t.Errorf("%q is a valid EVM address: %v", addr, err)
			}
		}
	})

	// The finding, exactly. common.HexToAddress does not parse — it takes what hex it finds and pads to
	// 20 bytes, so the coin goes somewhere real and unowned rather than nowhere.
	//
	// Most of these become the ZERO address ("", "0x", "hello", "0xZZZZ", "not-an-address" — the hex
	// scanner finds nothing usable). "0x123" is the one that does not: it becomes
	// 0x0000000000000000000000000000000000000123, which the zero-address check would NOT have caught.
	// It is refused on length by IsHexAddress. Worth the distinction — an earlier draft of this comment
	// said "each of these" becomes zero, and the one exception is precisely the case that shows why
	// IsHexAddress, not the zero check, is what does the work here.
	t.Run("what HexToAddress would have coerced", func(t *testing.T) {
		for _, addr := range []string{"", "0x", "hello", "0xZZZZ", "0x123", "not-an-address"} {
			if err := a.ValidateAddress(addr); err == nil {
				t.Errorf("%q must be refused — HexToAddress turns it into a real, unowned address and the coin is burned", addr)
			}
		}
	})

	t.Run("the zero address is refused outright", func(t *testing.T) {
		err := a.ValidateAddress("0x0000000000000000000000000000000000000000")
		if err == nil || !strings.Contains(err.Error(), "burned") {
			t.Errorf("the zero address is well-formed and unspendable; it must be named, not accepted: %v", err)
		}
	})

	// Mixed case IS a checksum on EVM. A caller that supplies one has asked to be checked.
	t.Run("a mixed-case address failing EIP-55", func(t *testing.T) {
		err := a.ValidateAddress("0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAeD") // final d→D
		if err == nil || !strings.Contains(err.Error(), "EIP-55") {
			t.Errorf("a mixed-case address is claiming a checksum; a failing one is a typo: %v", err)
		}
	})
}

func TestSolanaAdapterValidateAddress(t *testing.T) {
	a := &SolanaAdapter{}
	if err := a.ValidateAddress("9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM"); err != nil {
		t.Errorf("a real Solana address must pass: %v", err)
	}

	// Asserting the REASON, not just the refusal. Both checks below reject these strings — a failed
	// base58 decode hands back the zero key, so the zero-address check catches them too — which means a
	// test that only asked "was it refused?" passed identically with the decode error ignored. Mutation
	// testing found exactly that. The two are not interchangeable: the message is what someone reads
	// when a payout stops, and "refusing the system-program address" would send them looking for a
	// config bug that does not exist.
	for _, addr := range []string{"", "hello", "0x1234567890123456789012345678901234567890"} {
		err := a.ValidateAddress(addr)
		if err == nil {
			t.Errorf("%q must be refused as a Solana address", addr)
			continue
		}
		if !strings.Contains(err.Error(), "not a valid Solana address") {
			t.Errorf("%q is malformed, and must be refused as malformed rather than as something else: %v", addr, err)
		}
	}

	if err := a.ValidateAddress("11111111111111111111111111111111"); err == nil {
		t.Error("the all-zero (system program) address must be refused")
	} else if !strings.Contains(err.Error(), "system-program") {
		t.Errorf("the zero address decodes perfectly — it must be refused for being unspendable: %v", err)
	}
}

// Every adapter answers for its own format. The point of putting this on the interface is that a chain
// waking up cannot inherit TRON's answer — or, worse, no answer at all.
func TestEveryAdapterValidatesAddresses(t *testing.T) {
	adapters := map[string]Adapter{
		"tron":   &TronAdapter{},
		"evm":    &EvmAdapter{},
		"solana": &SolanaAdapter{},
	}
	for name, a := range adapters {
		t.Run(name, func(t *testing.T) {
			if err := a.ValidateAddress(""); err == nil {
				t.Error("an empty recipient must be refused on every chain")
			}
			// An address from a DIFFERENT family must not be accepted. Cross-family is the realistic
			// mistake once several chains are live and a caller passes the wrong wallet.
			foreign := map[string]string{
				"tron":   "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed",
				"evm":    "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t",
				"solana": "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed",
			}
			if err := a.ValidateAddress(foreign[name]); err == nil {
				t.Errorf("%s accepted an address from another chain family (%q)", name, foreign[name])
			}
		})
	}
}

// TRON's own burn address. EVM and Solana both refuse theirs; TRON accepted its own — and TRON is the
// live chain while the other two are dormant. It is 0x41 + 20 zero bytes, which carries a perfectly
// valid Base58Check checksum, so every checksum in the world says yes to it.
func TestTronRefusesItsBurnAddress(t *testing.T) {
	a := &TronAdapter{}
	for _, addr := range []string{
		"T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb",         // base58 form
		"410000000000000000000000000000000000000000", // the same thing in hex
	} {
		if err := a.ValidateAddress(addr); err == nil {
			t.Errorf("%q is the TRON zero address — well-formed, checksum-valid, and holding no key", addr)
		}
	}
}

// Solana has no checksum, so IsOnCurve is the closest thing it has to one — and this measures that it
// does real work rather than asserting it.
//
// A single-character typo of a real address still decodes: base58 carries no integrity bits here, and
// PublicKeyFromBase58 enforces one thing, that the result is 32 bytes. Roughly half of those 32-byte
// values are not points on the ed25519 curve at all, which means no private key can exist for them —
// the coin is provably unrecoverable, not merely probably.
func TestSolanaOffCurveCatchesHalfOfAllTypos(t *testing.T) {
	const real = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM"
	const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"
	a := &SolanaAdapter{}

	var decoded, refused int
	for i := 0; i < len(real); i++ {
		for _, c := range alphabet {
			if byte(c) == real[i] {
				continue
			}
			typo := real[:i] + string(c) + real[i+1:]
			if _, err := solana.PublicKeyFromBase58(typo); err != nil {
				continue // malformed — the decoder already had this one
			}
			decoded++
			if a.ValidateAddress(typo) != nil {
				refused++
			}
		}
	}
	// Measured 2026-07-17: 2466 typos decode, 1202 of them (48.7%) are off-curve. The check that shipped
	// first — IsZero only — refused exactly ZERO of these, since a typo is never the zero key.
	if decoded < 2000 {
		t.Fatalf("expected the base58 decoder to wave through most typos (that is the point); only %d did", decoded)
	}
	if refused < decoded/3 {
		t.Errorf("IsOnCurve should refuse roughly half of all typos; it refused %d of %d", refused, decoded)
	}
	t.Logf("of %d typos that decode as valid 32-byte keys, %d (%.1f%%) are provably keyless and now refused",
		decoded, refused, 100*float64(refused)/float64(decoded))
}

// EIP-55 is checked on the HEX, not on the string. common.IsHexAddress accepts a bare 40-hex address
// and a "0X" prefix, while .Hex() always returns a lowercase "0x" — so comparing the raw strings called
// these correct addresses typos and printed a "correction" identical to the input. The tell was the
// asymmetry: bare LOWERCASE passed, bare CHECKSUMMED was refused, i.e. supplying the checksum was the
// only way to fail.
func TestEvmAcceptsEveryFormIsHexAddressDoes(t *testing.T) {
	a := &EvmAdapter{}
	for _, addr := range []string{
		"5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed",   // bare, EIP-55 checksummed
		"5aaeb6053f3e94c9b9a09f33669435e7ef1beaed",   // bare, lowercase
		"0X5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed", // "0X" prefix, checksummed
	} {
		if err := a.ValidateAddress(addr); err != nil {
			t.Errorf("%q is a correct address in a form IsHexAddress accepts; refusing it names a typo that does not exist: %v", addr, err)
		}
	}
	// ...and a genuine checksum failure in the same bare form must still be caught.
	if err := a.ValidateAddress("5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAeD"); err == nil {
		t.Error("a bare mixed-case address still claims a checksum, and a failing one is still a typo")
	}
}
