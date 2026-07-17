package crypto

import (
	"crypto/ecdsa"
	"fmt"
	"strings"

	"github.com/btcsuite/btcd/btcutil"
	"github.com/btcsuite/btcd/btcutil/hdkeychain"
	"github.com/btcsuite/btcd/chaincfg"
	ethcrypto "github.com/ethereum/go-ethereum/crypto"
	bip39 "github.com/tyler-smith/go-bip39"
)

const (
	// HardenedBit is the BIP32 hardened-key flag (bit 31).
	HardenedBit uint32 = 0x80000000

	// purposeBIP44 is the hardened purpose index (44').
	purposeBIP44 uint32 = HardenedBit + 44

	// BitcoinCoinType is the hardened BIP44 coin-type for Bitcoin (0').
	BitcoinCoinType uint32 = HardenedBit + 0

	// EthereumCoinType is the hardened BIP44 coin-type for Ethereum (60').
	EthereumCoinType uint32 = HardenedBit + 60
)

// HDWallet provides hierarchical-deterministic wallet functionality
// based on BIP39 (mnemonic) and BIP44 (derivation paths).
type HDWallet struct{}

// NewHDWallet returns a new HDWallet instance.
func NewHDWallet() *HDWallet {
	return &HDWallet{}
}

// GenerateMnemonic generates a new 12-word BIP39 mnemonic phrase.
func (hw *HDWallet) GenerateMnemonic() (string, error) {
	entropy, err := bip39.NewEntropy(128)
	if err != nil {
		return "", fmt.Errorf("failed to generate entropy: %w", err)
	}

	mnemonic, err := bip39.NewMnemonic(entropy)
	if err != nil {
		return "", fmt.Errorf("failed to generate mnemonic: %w", err)
	}

	return mnemonic, nil
}

// ValidateMnemonic reports whether the given phrase is a valid BIP39 mnemonic.
func (hw *HDWallet) ValidateMnemonic(mnemonic string) bool {
	return bip39.IsMnemonicValid(mnemonic)
}

// GenerateSeed derives a BIP39 seed from a mnemonic and optional passphrase.
func (hw *HDWallet) GenerateSeed(mnemonic, passphrase string) []byte {
	return bip39.NewSeed(mnemonic, passphrase)
}

// DeriveBitcoinAddress derives a Bitcoin P2PK address at the given index.
// Path: m/44'/0'/0'/0/index
func (hw *HDWallet) DeriveBitcoinAddress(seed []byte, index uint32) (string, error) {
	path := []uint32{purposeBIP44, BitcoinCoinType, HardenedBit, 0, index}

	key, err := hw.deriveFromSeed(seed, path)
	if err != nil {
		return "", err
	}

	ecPubKey, err := key.ECPubKey()
	if err != nil {
		return "", fmt.Errorf("failed to get public key: %w", err)
	}

	address, err := btcutil.NewAddressPubKey(ecPubKey.SerializeCompressed(), &chaincfg.MainNetParams)
	if err != nil {
		return "", fmt.Errorf("failed to create Bitcoin address: %w", err)
	}

	return address.EncodeAddress(), nil
}

// DeriveEthereumAddress derives an Ethereum address at the given index.
// Path: m/44'/60'/0'/0/index
func (hw *HDWallet) DeriveEthereumAddress(seed []byte, index uint32) (string, error) {
	path := []uint32{purposeBIP44, EthereumCoinType, HardenedBit, 0, index}

	key, err := hw.deriveFromSeed(seed, path)
	if err != nil {
		return "", err
	}

	ecPrivKey, err := key.ECPrivKey()
	if err != nil {
		return "", fmt.Errorf("failed to get private key: %w", err)
	}

	address := ethcrypto.PubkeyToAddress(ecPrivKey.ToECDSA().PublicKey)
	return address.Hex(), nil
}

// DerivePath derives an extended key from a BIP44 path string such as
// "m/44'/60'/0'/0/0".
func (hw *HDWallet) DerivePath(seed []byte, path string) (*hdkeychain.ExtendedKey, error) {
	masterKey, err := hdkeychain.NewMaster(seed, &chaincfg.MainNetParams)
	if err != nil {
		return nil, fmt.Errorf("failed to create master key: %w", err)
	}

	indices := parsePath(path)
	key := masterKey
	for i, idx := range indices {
		key, err = key.Derive(idx)
		if err != nil {
			return nil, fmt.Errorf("failed to derive path step %d (index 0x%x): %w", i, idx, err)
		}
	}

	return key, nil
}

// GetEthereumPrivateKey derives an Ethereum ECDSA private key at the given index.
// Path: m/44'/60'/0'/0/index
func (hw *HDWallet) GetEthereumPrivateKey(seed []byte, index uint32) (*ecdsa.PrivateKey, error) {
	key, err := hw.DerivePath(seed, fmt.Sprintf("m/44'/60'/0'/0/%d", index))
	if err != nil {
		return nil, err
	}

	ecPrivKey, err := key.ECPrivKey()
	if err != nil {
		return nil, fmt.Errorf("failed to get EC private key: %w", err)
	}

	return ecPrivKey.ToECDSA(), nil
}

// GetBitcoinPublicKey derives a compressed Bitcoin public key at the given index.
// Path: m/44'/0'/0'/0/index
func (hw *HDWallet) GetBitcoinPublicKey(seed []byte, index uint32) ([]byte, error) {
	key, err := hw.DerivePath(seed, fmt.Sprintf("m/44'/0'/0'/0/%d", index))
	if err != nil {
		return nil, err
	}

	ecPubKey, err := key.ECPubKey()
	if err != nil {
		return nil, fmt.Errorf("failed to get public key: %w", err)
	}

	return ecPubKey.SerializeCompressed(), nil
}

// GetBitcoinPrivateKey derives a Bitcoin ECDSA private key at the given index.
// Path: m/44'/0'/0'/0/index
func (hw *HDWallet) GetBitcoinPrivateKey(seed []byte, index uint32) (*ecdsa.PrivateKey, error) {
	key, err := hw.DerivePath(seed, fmt.Sprintf("m/44'/0'/0'/0/%d", index))
	if err != nil {
		return nil, err
	}

	ecPrivKey, err := key.ECPrivKey()
	if err != nil {
		return nil, fmt.Errorf("failed to get EC private key: %w", err)
	}

	return ecPrivKey.ToECDSA(), nil
}

// SignBitcoin is DELETED (Phase 4), with the fake signing stubs in the old crypto.go.
//
// It had no callers, and would have been wrong if it ever got one: it hashed the message with
// Keccak256 and signed that with go-ethereum's Sign — Ethereum's scheme under a Bitcoin name, over a
// key derived on Bitcoin's path. Its neighbours were worse. `crypto.Sign(privateKey, message)` took a
// private key, IGNORED IT, and returned sha256(message) as the "signature"; `crypto.GenerateAddress`
// returned sha256 of the private-key STRING dressed up as an 0x address.
//
// All three were exported, plausibly named, and correctly shaped for the job they did not do — which is
// the whole hazard. Nothing calls them, so nothing breaks; the reason to delete rather than annotate is
// that the next person reaching for "sign a message" in this package must not find one that compiles.
// The signer this service actually uses is pkg/tron, and it verifies what it signs (#18).

// deriveFromSeed creates a master key from seed and derives the given path.
func (hw *HDWallet) deriveFromSeed(seed []byte, path []uint32) (*hdkeychain.ExtendedKey, error) {
	masterKey, err := hdkeychain.NewMaster(seed, &chaincfg.MainNetParams)
	if err != nil {
		return nil, fmt.Errorf("failed to create master key: %w", err)
	}

	key := masterKey
	for i, idx := range path {
		key, err = key.Derive(idx)
		if err != nil {
			return nil, fmt.Errorf("failed to derive path step %d (index 0x%x): %w", i, idx, err)
		}
	}

	return key, nil
}

// parsePath parses a BIP44 path string (e.g., "m/44'/60'/0'/0/0") into
// a slice of uint32 derivation indices with hardened bits already set.
func parsePath(path string) []uint32 {
	path = strings.TrimPrefix(path, "m/")

	var indices []uint32
	for _, seg := range strings.Split(path, "/") {
		if seg == "" {
			continue
		}

		hardened := false
		if strings.HasSuffix(seg, "'") || strings.HasSuffix(seg, "h") {
			hardened = true
			seg = seg[:len(seg)-1]
		}

		var value uint32
		fmt.Sscanf(seg, "%d", &value) //nolint:errcheck
		if hardened {
			value |= HardenedBit
		}

		indices = append(indices, value)
	}

	return indices
}
