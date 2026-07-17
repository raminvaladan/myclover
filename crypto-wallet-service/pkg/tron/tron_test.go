package tron

import (
	"strings"
	"testing"
)

func TestGenerateMnemonic(t *testing.T) {
	mnemonic, err := GenerateMnemonic()
	if err != nil {
		t.Fatalf("GenerateMnemonic failed: %v", err)
	}
	words := strings.Fields(mnemonic)
	if len(words) != 12 {
		t.Errorf("expected 12 words, got %d", len(words))
	}
}

func TestDeriveAddress(t *testing.T) {
	mnemonic, _ := GenerateMnemonic()
	seed := MnemonicToSeed(mnemonic, "")

	addr0, privKey0, err := DeriveAddress(seed, 0)
	if err != nil {
		t.Fatalf("DeriveAddress(0) failed: %v", err)
	}

	// TRON address must start with T and be 34 chars
	if len(addr0) != 34 {
		t.Errorf("expected address length 34, got %d: %s", len(addr0), addr0)
	}
	if addr0[0] != 'T' {
		t.Errorf("TRON address must start with T, got: %s", addr0)
	}
	if privKey0 == "" {
		t.Error("private key should not be empty")
	}

	// Different index = different address
	addr1, _, err := DeriveAddress(seed, 1)
	if err != nil {
		t.Fatalf("DeriveAddress(1) failed: %v", err)
	}
	if addr0 == addr1 {
		t.Error("different indices should produce different addresses")
	}

	t.Logf("Address[0]: %s", addr0)
	t.Logf("Address[1]: %s", addr1)
}

func TestSameMnemonicSameAddress(t *testing.T) {
	mnemonic := "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about"
	seed := MnemonicToSeed(mnemonic, "")

	addr1, _, err := DeriveAddress(seed, 0)
	if err != nil {
		t.Fatalf("first derive failed: %v", err)
	}
	addr2, _, err := DeriveAddress(seed, 0)
	if err != nil {
		t.Fatalf("second derive failed: %v", err)
	}

	if addr1 != addr2 {
		t.Errorf("same mnemonic should produce same address: %s != %s", addr1, addr2)
	}
	t.Logf("Deterministic address: %s", addr1)
}

func TestIsTronAddress(t *testing.T) {
	tests := []struct {
		name  string
		addr  string
		valid bool
	}{
		{"mainnet USDT contract", "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t", true},
		{"nile USDT contract", "TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf", true},
		// 41-hex is what a NODE answers with; it is not something a caller may hand this gate. Accepting
		// it here is how the checksum became opt-out — see DecodeTronAddress.
		{"41-hex form is not caller input", "415cbdd86a2fa8dc4bddd8a8f69dba48572eec07fb", false},
		{"not an address", "invalid", false},
		{"an EVM address", "0x1234567890123456789012345678901234567890", false},
		{"empty", "", false},

		// The cases the old shape-only check let through, and the whole reason for the rewrite. Each is
		// 34 characters, starts with 'T', and is pure base58 — so the previous IsTronAddress called all
		// three valid. A native TRX transfer to any of them is gone for good.
		{"one character changed", "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6u", false},
		{"two characters swapped", "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLjt6", false},
		{"right shape, pure invention", "TAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", false},

		{"wrong length", "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6", false},
		{"hex without the 0x41 prefix", "005cbdd86a2fa8dc4bddd8a8f69dba48572eec07fb", false},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := IsTronAddress(tt.addr); got != tt.valid {
				t.Errorf("IsTronAddress(%q) = %v, want %v", tt.addr, got, tt.valid)
			}
		})
	}
}

// A decoded address must round-trip back to the string it came from — otherwise "we checked the
// address" and "we send to that address" are two different addresses.
func TestTronAddressRoundTrip(t *testing.T) {
	const addr = "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t"
	raw, err := DecodeTronAddress(addr)
	if err != nil {
		t.Fatalf("decode: %v", err)
	}
	if len(raw) != 21 {
		t.Fatalf("decoded address must be 21 bytes (0x41 + 20), got %d", len(raw))
	}
	if got := EncodeTronAddress(raw); got != addr {
		t.Errorf("round trip changed the address: %s → %s", addr, got)
	}
}

// The base58 and 41-hex spellings of one address must decode to the same bytes — the signer compares
// what it asked for against what the node answered, and the NODE picks the spelling. Only the
// node-facing reader takes hex; DecodeTronAddress (the caller-facing gate) does not.
func TestTronAddressFormsAgree(t *testing.T) {
	base58, err := decodeNodeAddress("TJRabPrwbZy45sbavfcjinPJC18kjpRTv8")
	if err != nil {
		t.Fatalf("decode base58: %v", err)
	}
	hexForm, err := decodeNodeAddress("415cbdd86a2fa8dc4bddd8a8f69dba48572eec07fb")
	if err != nil {
		t.Fatalf("decode hex: %v", err)
	}
	if !bytesEqual(base58, hexForm) {
		t.Errorf("the two spellings of one address decoded differently: %x vs %x", base58, hexForm)
	}
}

// The TRON zero address: 0x41 followed by twenty zero bytes. It carries a perfectly valid Base58Check
// checksum, so the checksum has nothing to say about it — and coin sent there is burned.
func TestDecodeRefusesTheZeroAddress(t *testing.T) {
	for _, addr := range []string{
		"T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb",         // base58
		"410000000000000000000000000000000000000000", // hex, as a node would spell it
	} {
		if _, err := DecodeTronAddress(addr); err == nil {
			t.Errorf("DecodeTronAddress accepted the zero address %q", addr)
		}
		if _, err := decodeNodeAddress(addr); err == nil {
			t.Errorf("decodeNodeAddress accepted the zero address %q", addr)
		}
	}
}

// EncodeTronAddress must not write outside the slice it was handed.
//
// base58Check used to say `full := append(data, checksum...)`, which writes IN PLACE whenever the
// caller's slice has spare capacity — four bytes past the address, in a buffer this package does not
// own. It was found by an adversarial reviewer whose own test data it silently corrupted while every
// test here stayed green: the production callers pass slices from DecodeTronAddress, where the four
// bytes clobbered are the checksum it writes back unchanged. Saved by coincidence.
func TestEncodeDoesNotWritePastItsArgument(t *testing.T) {
	// One address sitting inside a larger buffer with recognisable bytes right behind it — exactly the
	// shape a protobuf sub-slice has.
	buf := make([]byte, 0, 64)
	buf = append(buf, 0x41)
	buf = append(buf, []byte{0x5c, 0xbd, 0xd8, 0x6a, 0x2f, 0xa8, 0xdc, 0x4b, 0xdd, 0xd8,
		0xa8, 0xf6, 0x9d, 0xba, 0x48, 0x57, 0x2e, 0xec, 0x07, 0xfb}...)
	buf = append(buf, 0xaa, 0xbb, 0xcc, 0xdd) // the neighbour
	addr := buf[:21]                          // len 21, cap 64 — spare capacity
	neighbour := [4]byte{buf[21], buf[22], buf[23], buf[24]}

	if got := EncodeTronAddress(addr); got != "TJRabPrwbZy45sbavfcjinPJC18kjpRTv8" {
		t.Fatalf("encoded the wrong address: %s", got)
	}
	if now := ([4]byte{buf[21], buf[22], buf[23], buf[24]}); now != neighbour {
		t.Errorf("EncodeTronAddress wrote past its argument: the four bytes after the address went %x → %x",
			neighbour, now)
	}
}
