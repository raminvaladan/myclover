package tron

import (
	"crypto/subtle"
	"encoding/hex"
	"fmt"
	"strings"
)

// ── Addresses, checked rather than glanced at ─────────────────────────────────
//
// IsTronAddress used to ask three questions — 34 characters, leading 'T', base58 alphabet — and every
// one of them is about how the string LOOKS. Base58Check exists because that is not enough: the last
// four bytes are a hash of the first twenty-one, and they are what turns a typo into a rejected string
// instead of a real address belonging to nobody.
//
// Discarding them (2026-07-06 Go review, finding #5) let through essentially EVERY typo that kept the
// shape — measured: 1938 of 1938 single-character mutations of a real address. Not "1 in 4 billion",
// which is what an earlier draft of this comment said: 2⁻³² is the residual false-accept rate of the
// checksum, i.e. what the code below lets through, and quoting it as the OLD rate inverted the whole
// point of the change. A native TRX transfer to an address nobody holds the key to is gone.
// Permanently. There is no support ticket for it.
//
// This is also what finding #19 needs: /transfer/trx accepted any non-empty to_address at all.

// tronAddressPrefix is the mainnet/testnet address byte every TRON address starts with (base58 'T').
const tronAddressPrefix = 0x41

// tronAddressLen is the length of a decoded TRON address: 1 prefix byte + 20 address bytes.
const tronAddressLen = 21

// DecodeTronAddress decodes a TRON address to its 21 raw bytes (0x41 ‖ 20-byte address), rejecting
// anything whose Base58Check checksum does not verify.
//
// 🩸 It used to accept 41-prefixed hex too, behind the comment "carries no checksum — hex has no room
// to hide a typo, so there is nothing to verify". That was false, and it was load-bearing. Hex has
// exactly as much room to hide a typo as base58 — that is WHY base58 carries a checksum. Measured
// during review: 0 of 1938 single-character base58 typos got through, and 600 of 600 hex typos did. The
// checksum was not a gate, it was an OPT-IN — any caller spelling the address in hex skipped it. Same
// shape as Phase 3's `?refresh=1`: validating the key is worthless if the caller can opt out of the
// check.
//
// Node responses legitimately speak both spellings (visible:false answers in hex), and they read
// through decodeNodeAddress instead. Two callers, two different questions, and only one of them is a
// gate. Safe to tighten: every address in this system is base58 — asked the live DB 2026-07-17, 13/13
// wallet deposit_addresses, 36/36 transaction from_addresses, 33/33 real to_addresses. Zero hex.
func DecodeTronAddress(addr string) ([]byte, error) {
	if addr == "" {
		return nil, fmt.Errorf("empty address")
	}
	if len(addr) != 34 {
		return nil, fmt.Errorf("a base58 TRON address is 34 characters, got %d", len(addr))
	}
	decoded := base58Decode(addr)
	// 21 payload + 4 checksum. base58Decode returns nil on a character outside the alphabet, which
	// lands here as a length failure — the caller does not need the two told apart.
	if len(decoded) != tronAddressLen+4 {
		return nil, fmt.Errorf("not a valid base58 TRON address: %q", addr)
	}
	payload, checksum := decoded[:tronAddressLen], decoded[tronAddressLen:]
	if payload[0] != tronAddressPrefix {
		return nil, fmt.Errorf("address does not start with the TRON prefix byte 0x41")
	}
	want := doubleSHA256(payload)[:4]
	// Constant-time is not about secrecy — a destination address is public and this comparison leaks
	// nothing worth having. It costs nothing and keeps the habit intact for the comparisons where it
	// does matter.
	if subtle.ConstantTimeCompare(checksum, want) != 1 {
		return nil, fmt.Errorf("address checksum does not match: %q is not a real TRON address (mistyped?)", addr)
	}
	if isZeroTronAddress(payload) {
		return nil, fmt.Errorf("refusing the TRON zero address: coin sent there is burned")
	}
	return payload, nil
}

// decodeNodeAddress reads an address out of a TronGrid response, which spells it base58 for
// visible:true and 41-hex for visible:false. Both are accepted here — and only here — because this is
// not a gate. It is how we read what the node CLAIMS, so the claim can be compared byte-for-byte
// against what the caller asked for; the comparison is what decides, whatever spelling the node picked.
func decodeNodeAddress(addr string) ([]byte, error) {
	if addr == "" {
		return nil, fmt.Errorf("empty address")
	}
	if len(addr) == tronAddressLen*2 {
		b, err := hex.DecodeString(strings.ToLower(addr))
		if err != nil {
			return nil, fmt.Errorf("not a valid 41-hex TRON address: %q", addr)
		}
		if b[0] != tronAddressPrefix {
			return nil, fmt.Errorf("hex address must start with 0x41, got 0x%02x", b[0])
		}
		// The same refusals the base58 path makes, so the two spellings mean the same thing. The
		// intent comparison would catch a zero recipient anyway; a reader that disagrees with its own
		// sibling about what an address IS is a bug waiting for its second caller.
		if isZeroTronAddress(b) {
			return nil, fmt.Errorf("refusing the TRON zero address: coin sent there is burned")
		}
		return b, nil
	}
	return DecodeTronAddress(addr)
}

// isZeroTronAddress reports 0x41 followed by 20 zero bytes: well-formed, checksummable, and holding no
// key. EVM and Solana both refuse theirs; TRON's was the odd one out.
func isZeroTronAddress(payload []byte) bool {
	for _, b := range payload[1:] {
		if b != 0 {
			return false
		}
	}
	return true
}

// EncodeTronAddress renders 21 raw address bytes as base58check. Used to name an address in an error,
// so that a refusal says which address it refused rather than a hex blob.
func EncodeTronAddress(raw []byte) string {
	if len(raw) != tronAddressLen {
		return hex.EncodeToString(raw)
	}
	return base58Check(raw)
}

// IsTronAddress reports whether addr is a real, checksum-valid TRON address.
func IsTronAddress(addr string) bool {
	_, err := DecodeTronAddress(addr)
	return err == nil
}

// base58Decode decodes a base58 string, returning nil for any character outside the alphabet.
func base58Decode(s string) []byte {
	alphabetMap := make(map[byte]int, len(base58Alphabet))
	for i, c := range base58Alphabet {
		alphabetMap[byte(c)] = i
	}

	result := make([]byte, 0, len(s))
	for _, c := range []byte(s) {
		val, ok := alphabetMap[c]
		if !ok {
			return nil
		}
		carry := val
		for i := 0; i < len(result); i++ {
			carry += 58 * int(result[i])
			result[i] = byte(carry & 0xff)
			carry >>= 8
		}
		for carry > 0 {
			result = append(result, byte(carry&0xff))
			carry >>= 8
		}
	}

	// Leading '1's are leading zero bytes.
	for _, c := range s {
		if c != '1' {
			break
		}
		result = append(result, 0)
	}

	for i, j := 0, len(result)-1; i < j; i, j = i+1, j-1 {
		result[i], result[j] = result[j], result[i]
	}
	return result
}
