package tron

import (
	"crypto/sha256"
	"fmt"

	"github.com/btcsuite/btcd/btcec/v2"
	"github.com/btcsuite/btcd/btcutil/hdkeychain"
	"github.com/btcsuite/btcd/chaincfg"
	"github.com/tyler-smith/go-bip39"
	"golang.org/x/crypto/ripemd160"
)

// TRON BIP44 coin type is 195.
const tronCoinType uint32 = 0x80000000 + 195

// base58Alphabet is the Bitcoin/TRON base58 alphabet.
const base58Alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"

// GenerateMnemonic generates a new 12-word BIP39 mnemonic.
func GenerateMnemonic() (string, error) {
	entropy, err := bip39.NewEntropy(128)
	if err != nil {
		return "", fmt.Errorf("generate entropy: %w", err)
	}
	mnemonic, err := bip39.NewMnemonic(entropy)
	if err != nil {
		return "", fmt.Errorf("generate mnemonic: %w", err)
	}
	return mnemonic, nil
}

// ValidateMnemonic reports whether the phrase is a valid BIP39 mnemonic.
func ValidateMnemonic(mnemonic string) bool {
	return bip39.IsMnemonicValid(mnemonic)
}

// MnemonicToSeed derives a BIP39 seed from a mnemonic and optional passphrase.
func MnemonicToSeed(mnemonic, passphrase string) []byte {
	return bip39.NewSeed(mnemonic, passphrase)
}

// DeriveAddress derives a TRON address at the given index from seed.
// Path: m/44'/195'/0'/0/{index}
func DeriveAddress(seed []byte, index uint32) (address string, privateKeyHex string, err error) {
	master, err := hdkeychain.NewMaster(seed, &chaincfg.MainNetParams)
	if err != nil {
		return "", "", fmt.Errorf("create master key: %w", err)
	}

	// m/44'
	purpose, err := master.Derive(0x80000000 + 44)
	if err != nil {
		return "", "", fmt.Errorf("derive purpose: %w", err)
	}
	// m/44'/195'
	coinType, err := purpose.Derive(tronCoinType)
	if err != nil {
		return "", "", fmt.Errorf("derive coin type: %w", err)
	}
	// m/44'/195'/0'
	account, err := coinType.Derive(0x80000000)
	if err != nil {
		return "", "", fmt.Errorf("derive account: %w", err)
	}
	// m/44'/195'/0'/0
	change, err := account.Derive(0)
	if err != nil {
		return "", "", fmt.Errorf("derive change: %w", err)
	}
	// m/44'/195'/0'/0/{index}
	child, err := change.Derive(index)
	if err != nil {
		return "", "", fmt.Errorf("derive child: %w", err)
	}

	ecPrivKey, err := child.ECPrivKey()
	if err != nil {
		return "", "", fmt.Errorf("get private key: %w", err)
	}

	privKey, _ := btcec.PrivKeyFromBytes(ecPrivKey.Serialize())
	pubKey := privKey.PubKey()

	addr := publicKeyToTronAddress(pubKey.SerializeUncompressed())
	privHex := fmt.Sprintf("%x", privKey.Serialize())

	return addr, privHex, nil
}

// publicKeyToTronAddress converts an uncompressed public key to a TRON address.
// TRON addresses = Base58Check( 0x41 + Keccak256(pubkey[1:])[12:] )
func publicKeyToTronAddress(pubKeyUncompressed []byte) string {
	// Remove the 0x04 prefix
	pubKeyBytes := pubKeyUncompressed[1:]

	// Keccak256 hash
	hash := keccak256(pubKeyBytes)

	// Take last 20 bytes
	addrBytes := hash[12:]

	// Prepend TRON prefix 0x41
	rawAddr := make([]byte, 21)
	rawAddr[0] = 0x41
	copy(rawAddr[1:], addrBytes)

	// Base58Check encode
	return base58Check(rawAddr)
}

// keccak256 computes the Keccak-256 hash (Ethereum/TRON style, not SHA3).
func keccak256(data []byte) []byte {
	// Use golang.org/x/crypto/sha3 Keccak (legacy, not FIPS SHA3)
	h := newKeccak256()
	h.Write(data)
	return h.Sum(nil)
}

// base58Check encodes data with a 4-byte checksum.
//
// 🩸 It used to say `full := append(data, checksum...)`, which writes INTO THE CALLER'S ARRAY whenever
// that array has spare capacity — four bytes past the address, in a buffer this function does not own.
// It was caught by an adversarial reviewer whose own test data it silently corrupted, four bytes at a
// time, while every test here stayed green: our only callers hand it a slice from DecodeTronAddress,
// where the four bytes it clobbers are the checksum it is about to write back unchanged. Saved by
// coincidence, in a path that returns immediately. An exported function that scribbles past its
// argument is a trap for the caller who arrives without that coincidence.
func base58Check(data []byte) string {
	checksum := doubleSHA256(data)[:4]
	full := make([]byte, 0, len(data)+len(checksum))
	full = append(full, data...)
	full = append(full, checksum...)
	return base58Encode(full)
}

// doubleSHA256 computes SHA256(SHA256(data)).
func doubleSHA256(data []byte) []byte {
	first := sha256.Sum256(data)
	second := sha256.Sum256(first[:])
	return second[:]
}

// base58Encode encodes bytes using the Bitcoin/TRON base58 alphabet.
func base58Encode(data []byte) string {
	// Count leading zeros
	leadingZeros := 0
	for _, b := range data {
		if b != 0 {
			break
		}
		leadingZeros++
	}

	// Convert to big integer via simple byte arithmetic
	digits := make([]byte, 0, len(data)*136/100)
	for _, b := range data {
		carry := int(b)
		for i := 0; i < len(digits); i++ {
			carry += int(digits[i]) << 8
			digits[i] = byte(carry % 58)
			carry /= 58
		}
		for carry > 0 {
			digits = append(digits, byte(carry%58))
			carry /= 58
		}
	}

	// Build result string
	result := make([]byte, leadingZeros+len(digits))
	for i := 0; i < leadingZeros; i++ {
		result[i] = base58Alphabet[0]
	}
	for i, d := range digits {
		result[len(result)-1-i] = base58Alphabet[d]
	}
	return string(result)
}

// Hash160 computes RIPEMD160(SHA256(data)) — used for P2PKH addresses.
func hash160(data []byte) []byte {
	sha := sha256.Sum256(data)
	r := ripemd160.New()
	r.Write(sha[:])
	return r.Sum(nil)
}

// IsTronAddress lives in address.go now, and answers a different question: it verifies the
// Base58Check checksum instead of only inspecting the string's shape. The version that used to sit
// here checked length, leading 'T' and the alphabet — all three of which a mistyped address passes.
