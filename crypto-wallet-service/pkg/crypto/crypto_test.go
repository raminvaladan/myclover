package crypto

import (
	"testing"
)

func TestGenerateSecureKey(t *testing.T) {
	key1 := GenerateSecureKey()
	key2 := GenerateSecureKey()

	if key1 == key2 {
		t.Error("Generated keys should be different")
	}

	if len(key1) != 64 { // 32 bytes = 64 hex chars
		t.Errorf("Expected key length 64, got %d", len(key1))
	}
}

func TestEncryptDecrypt(t *testing.T) {
	key := GenerateSecureKey()
	plaintext := "Hello, World! This is a secret message."

	encrypted, err := Encrypt(plaintext, key)
	if err != nil {
		t.Fatalf("Encrypt failed: %v", err)
	}

	if encrypted == plaintext {
		t.Error("Encrypted text should be different from plaintext")
	}

	decrypted, err := Decrypt(encrypted, key)
	if err != nil {
		t.Fatalf("Decrypt failed: %v", err)
	}

	if decrypted != plaintext {
		t.Errorf("Expected '%s', got '%s'", plaintext, decrypted)
	}
}

func TestDecryptWithWrongKey(t *testing.T) {
	key := GenerateSecureKey()
	plaintext := "Secret message"

	encrypted, err := Encrypt(plaintext, key)
	if err != nil {
		t.Fatalf("Encrypt failed: %v", err)
	}

	wrongKey := GenerateSecureKey()
	_, err = Decrypt(encrypted, wrongKey)
	if err == nil {
		t.Error("Decrypt with wrong key should fail")
	}
}

func TestEncryptEmptyPlaintext(t *testing.T) {
	key := GenerateSecureKey()
	plaintext := ""

	encrypted, err := Encrypt(plaintext, key)
	if err != nil {
		t.Fatalf("Encrypt failed: %v", err)
	}

	decrypted, err := Decrypt(encrypted, key)
	if err != nil {
		t.Fatalf("Decrypt failed: %v", err)
	}

	if decrypted != plaintext {
		t.Errorf("Expected empty string, got '%s'", decrypted)
	}
}
