package crypto

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"io"

	"golang.org/x/crypto/argon2"
)

const (
	saltLength  = 16
	argonTime   = 1
	argonMemory = 64 * 1024
	argonThreads = 4
	keyBytes    = 32
)

// GenerateSecureKey generates a random 32-byte key encoded as hex string.
func GenerateSecureKey() string {
	key := make([]byte, keyBytes)
	if _, err := io.ReadFull(rand.Reader, key); err != nil {
		panic(fmt.Sprintf("failed to generate random key: %v", err))
	}
	return hex.EncodeToString(key)
}

// deriveKey derives an AES-256 key from keyString + salt using Argon2id.
func deriveKey(keyString string, salt []byte) []byte {
	return argon2.IDKey([]byte(keyString), salt, argonTime, argonMemory, argonThreads, keyBytes)
}

// Encrypt encrypts plaintext using AES-256-GCM with Argon2id key derivation.
// Output format: hex( salt[16] | nonce[12] | ciphertext+tag )
func Encrypt(data string, key string) (string, error) {
	// 1. random salt for key derivation
	salt := make([]byte, saltLength)
	if _, err := io.ReadFull(rand.Reader, salt); err != nil {
		return "", fmt.Errorf("generate salt: %w", err)
	}

	// 2. derive AES key
	aesKey := deriveKey(key, salt)

	// 3. AES-GCM cipher
	block, err := aes.NewCipher(aesKey)
	if err != nil {
		return "", fmt.Errorf("create cipher: %w", err)
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return "", fmt.Errorf("create GCM: %w", err)
	}

	// 4. random nonce
	nonce := make([]byte, gcm.NonceSize()) // always 12 bytes for standard GCM
	if _, err := io.ReadFull(rand.Reader, nonce); err != nil {
		return "", fmt.Errorf("generate nonce: %w", err)
	}

	// 5. encrypt — Seal appends ciphertext+tag to dst (nil here)
	ciphertext := gcm.Seal(nil, nonce, []byte(data), nil)

	// 6. pack: salt | nonce | ciphertext+tag
	out := make([]byte, saltLength+len(nonce)+len(ciphertext))
	copy(out[:saltLength], salt)
	copy(out[saltLength:saltLength+len(nonce)], nonce)
	copy(out[saltLength+len(nonce):], ciphertext)

	return hex.EncodeToString(out), nil
}

// Decrypt decrypts data produced by Encrypt.
func Decrypt(encrypted string, key string) (string, error) {
	data, err := hex.DecodeString(encrypted)
	if err != nil {
		return "", fmt.Errorf("decode hex: %w", err)
	}

	// Need at least salt + nonce + GCM tag (16 bytes minimum)
	if len(data) < saltLength+12+16 {
		return "", fmt.Errorf("encrypted data too short")
	}

	// Derive the same key using the stored salt
	salt := data[:saltLength]
	aesKey := deriveKey(key, salt)

	block, err := aes.NewCipher(aesKey)
	if err != nil {
		return "", fmt.Errorf("create cipher: %w", err)
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return "", fmt.Errorf("create GCM: %w", err)
	}

	nonceSize := gcm.NonceSize()
	if len(data) < saltLength+nonceSize+gcm.Overhead() {
		return "", fmt.Errorf("encrypted data too short")
	}

	nonce := data[saltLength : saltLength+nonceSize]
	ciphertext := data[saltLength+nonceSize:]

	plaintext, err := gcm.Open(nil, nonce, ciphertext, nil)
	if err != nil {
		return "", fmt.Errorf("failed to decrypt: %w", err)
	}

	return string(plaintext), nil
}
