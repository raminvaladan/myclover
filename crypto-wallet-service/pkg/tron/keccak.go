package tron

import (
	"hash"

	"golang.org/x/crypto/sha3"
)

// newKeccak256 returns a new Keccak-256 hash (legacy, pre-FIPS SHA3).
// This is what Ethereum and TRON use for address derivation.
func newKeccak256() hash.Hash {
	return sha3.NewLegacyKeccak256()
}
