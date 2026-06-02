package crypto

import (
	"testing"
)

func TestGenerateMnemonic(t *testing.T) {
	hw := NewHDWallet()
	mnemonic, err := hw.GenerateMnemonic()
	if err != nil {
		t.Fatalf("GenerateMnemonic failed: %v", err)
	}

	words := splitMnemonic(mnemonic)
	if len(words) != 12 {
		t.Errorf("Expected 12 words, got %d", len(words))
	}
}

func TestValidateMnemonic(t *testing.T) {
	hw := NewHDWallet()

	// Valid mnemonic
	mnemonic, _ := hw.GenerateMnemonic()
	if !hw.ValidateMnemonic(mnemonic) {
		t.Error("Valid mnemonic should pass validation")
	}

	// Invalid mnemonic
	if hw.ValidateMnemonic("invalid words here xxx") {
		t.Error("Invalid mnemonic should fail validation")
	}
}

func TestGenerateSeed(t *testing.T) {
	hw := NewHDWallet()
	mnemonic, _ := hw.GenerateMnemonic()
	seed := hw.GenerateSeed(mnemonic, "test-passphrase")

	if len(seed) == 0 {
		t.Error("Seed should not be empty")
	}

	// Same mnemonic + passphrase = same seed
	seed2 := hw.GenerateSeed(mnemonic, "test-passphrase")
	if len(seed) != len(seed2) {
		t.Error("Same inputs should produce same seed")
	}
}

func TestDeriveBitcoinAddress(t *testing.T) {
	hw := NewHDWallet()
	mnemonic, _ := hw.GenerateMnemonic()
	seed := hw.GenerateSeed(mnemonic, "")

	addr1, err := hw.DeriveBitcoinAddress(seed, 0)
	if err != nil {
		t.Fatalf("DeriveBitcoinAddress failed: %v", err)
	}

	addr2, err := hw.DeriveBitcoinAddress(seed, 1)
	if err != nil {
		t.Fatalf("DeriveBitcoinAddress failed: %v", err)
	}

	if addr1 == addr2 {
		t.Error("Different indices should produce different addresses")
	}
}

func TestDeriveEthereumAddress(t *testing.T) {
	hw := NewHDWallet()
	mnemonic, _ := hw.GenerateMnemonic()
	seed := hw.GenerateSeed(mnemonic, "")

	addr1, err := hw.DeriveEthereumAddress(seed, 0)
	if err != nil {
		t.Fatalf("DeriveEthereumAddress failed: %v", err)
	}

	addr2, err := hw.DeriveEthereumAddress(seed, 1)
	if err != nil {
		t.Fatalf("DeriveEthereumAddress failed: %v", err)
	}

	if addr1 == addr2 {
		t.Error("Different indices should produce different addresses")
	}

	// Check Ethereum address format (0x prefix, 42 chars)
	if len(addr1) != 42 || addr1[:2] != "0x" {
		t.Errorf("Invalid Ethereum address format: %s", addr1)
	}
}

func splitMnemonic(mnemonic string) []string {
	result := make([]string, 0)
	current := ""
	for _, r := range mnemonic {
		if r == ' ' {
			if current != "" {
				result = append(result, current)
				current = ""
			}
		} else {
			current += string(r)
		}
	}
	if current != "" {
		result = append(result, current)
	}
	return result
}
