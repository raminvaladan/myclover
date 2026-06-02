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
		addr  string
		valid bool
	}{
		{"TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t", true},  // mainnet USDT contract
		{"TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf", true},  // nile USDT contract
		{"invalid", false},
		{"0x1234567890123456789012345678901234567890", false},
		{"", false},
	}
	for _, tt := range tests {
		got := IsTronAddress(tt.addr)
		if got != tt.valid {
			t.Errorf("IsTronAddress(%q) = %v, want %v", tt.addr, got, tt.valid)
		}
	}
}

func TestUSDTConversion(t *testing.T) {
	if USDTToSun(1.0) != 1_000_000 {
		t.Errorf("1 USDT should be 1,000,000 sun, got %d", USDTToSun(1.0))
	}
	if USDTToSun(10.5) != 10_500_000 {
		t.Errorf("10.5 USDT should be 10,500,000 sun, got %d", USDTToSun(10.5))
	}
	if SunToUSDT(1_000_000) != 1.0 {
		t.Errorf("1,000,000 sun should be 1.0 USDT, got %f", SunToUSDT(1_000_000))
	}
}
