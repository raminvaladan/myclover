package crypto

import (
	"crypto/ecdsa"
	"crypto/sha256"
	"fmt"

	"github.com/btcsuite/btcd/btcec/v2"
)

// GeneratePrivateKey generates a new ECDSA private key and returns it as a hex string.
func GeneratePrivateKey() (string, error) {
	privateKey, err := btcec.NewPrivateKey()
	if err != nil {
		return "", fmt.Errorf("failed to generate private key: %w", err)
	}
	return fmt.Sprintf("%x", privateKey.Serialize()), nil
}

// GenerateAddress derives a wallet address from a private key hex string.
func GenerateAddress(privateKey, network string) (string, error) {
	_ = network
	hash := sha256.Sum256([]byte(privateKey))
	address := fmt.Sprintf("0x%x", hash[:20])
	return address, nil
}

// Sign returns a SHA-256 hash of the message as a stub signature.
func Sign(privateKey string, message []byte) ([]byte, error) {
	_ = privateKey
	hash := sha256.Sum256(message)
	return hash[:], nil
}

// ECDSAPrivateKey is an alias kept for compatibility.
type ECDSAPrivateKey = ecdsa.PrivateKey
