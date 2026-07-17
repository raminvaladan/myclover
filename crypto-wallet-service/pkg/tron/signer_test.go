package tron

import (
	"encoding/hex"
	"strings"
	"testing"

	"github.com/btcsuite/btcd/btcec/v2"
	"github.com/btcsuite/btcd/btcec/v2/ecdsa"
)

// A real 32-byte key. The signer does actual secp256k1 signing, so these tests do too.
const signerTestKey = "1111111111111111111111111111111111111111111111111111111111111111"

func honestIntent() *TransferIntent {
	return &TransferIntent{OwnerAddress: goldenOwnerB58, ToAddress: goldenToB58, AmountSun: goldenAmount}
}

// An honest transaction signs, and the hash it reports is its own — not a value copied out of the
// node's reply.
func TestSignTransactionSignsAnHonestTransaction(t *testing.T) {
	tx := decodeGolden(t, goldenVisibleTrue)
	signed, txID, err := SignTransaction(tx, signerTestKey, honestIntent())
	if err != nil {
		t.Fatalf("an honest transaction must sign: %v", err)
	}
	if txID != tx["txID"].(string) {
		t.Errorf("reported hash %s != the transaction's real hash %s", txID, tx["txID"])
	}
	sigs, ok := signed["signature"].([]string)
	if !ok || len(sigs) != 1 {
		t.Fatalf("signed transaction must carry exactly one signature, got %v", signed["signature"])
	}
	if len(sigs[0]) != 130 {
		t.Errorf("a TRON signature is 65 bytes / 130 hex chars, got %d", len(sigs[0]))
	}
	// The unsigned fields must survive untouched — the node rebuilds the transaction from raw_data, so
	// mangling it here would change what is executed.
	if signed["raw_data"] == nil || signed["raw_data_hex"] != tx["raw_data_hex"] {
		t.Error("signing must not alter the transaction body")
	}
}

// The signature must recover to the signing key's own address over OUR digest. This is the property the
// network checks, and the one that says the digest and the signature belong to the same transaction.
func TestSignatureRecoversToTheSigningKeyOverOurDigest(t *testing.T) {
	tx := decodeGolden(t, goldenVisibleTrue)
	signed, txID, err := SignTransaction(tx, signerTestKey, honestIntent())
	if err != nil {
		t.Fatalf("sign: %v", err)
	}

	sigHex := signed["signature"].([]string)[0]
	sigBytes, _ := hex.DecodeString(sigHex)
	// TRON stores [R][S][V]; SignCompact wants [V+27][R][S].
	compact := make([]byte, 65)
	compact[0] = sigBytes[64] + 27
	copy(compact[1:], sigBytes[:64])

	digest, _ := hex.DecodeString(txID)
	pub, _, err := ecdsa.RecoverCompact(compact, digest)
	if err != nil {
		t.Fatalf("the signature must recover over the digest we signed: %v", err)
	}

	keyBytes, _ := hex.DecodeString(signerTestKey)
	want, _ := btcec.PrivKeyFromBytes(keyBytes)
	if !pub.IsEqual(want.PubKey()) {
		t.Error("the signature recovers to a different key than the one that signed it")
	}
}

// The case that makes verifying the body insufficient on its own.
//
// raw_data is honest — it says exactly what we asked for, and any check of the body passes. The txID
// beside it hashes a completely different transaction. Sign that, and we have handed out a valid
// signature over a transaction we never saw: the node discards our broadcast and sends the other one,
// carrying our signature. The digest and the body must be tied together, not merely each be plausible.
func TestSignTransactionRefusesAnHonestBodyWithAForeignHash(t *testing.T) {
	tx := decodeGolden(t, goldenVisibleTrue)
	const otherTxID = "63f0eb8ea5045924a37b51640b5acd316f6a9c023feeecb0db72da92a40ce7ab"
	tx["txID"] = otherTxID

	_, _, err := SignTransaction(tx, signerTestKey, honestIntent())
	if err == nil {
		t.Fatal("signed a transaction whose hash belongs to a different transaction")
	}
	if !strings.Contains(err.Error(), "is not the body it hashed") {
		t.Errorf("refused for the wrong reason: %v", err)
	}
}

// A signer with no intent has nothing to check the node's answer against except the node's answer.
func TestSignTransactionRefusesWithoutAnIntent(t *testing.T) {
	tx := decodeGolden(t, goldenVisibleTrue)
	if _, _, err := SignTransaction(tx, signerTestKey, nil); err == nil {
		t.Error("signing with no stated intent must be refused — there would be nothing to verify against")
	}
}

// A refusal must be a refusal: no signature, no hash, nothing a caller could mistake for a result.
func TestARefusalReturnsNothingUsable(t *testing.T) {
	tx := tamper(t, goldenVisibleTrue, func(_, _, value map[string]any) {
		value["to_address"] = "TWd4WrZ9wn84f5x1hZhL4DHvk738ns5jwb"
	})
	signed, txID, err := SignTransaction(tx, signerTestKey, honestIntent())
	if err == nil {
		t.Fatal("expected a refusal")
	}
	if signed != nil {
		t.Error("a refused transaction must not come back signed")
	}
	if txID != "" {
		t.Errorf("a refusal must not report a hash — a caller could record it as a real transfer; got %q", txID)
	}
}

func TestSignTransactionRejectsAMalformedKey(t *testing.T) {
	for name, key := range map[string]string{
		"not hex":   "zzzz",
		"too short": "1111",
		"empty":     "",
	} {
		t.Run(name, func(t *testing.T) {
			tx := decodeGolden(t, goldenVisibleTrue)
			if _, _, err := SignTransaction(tx, key, honestIntent()); err == nil {
				t.Error("expected a malformed private key to be rejected")
			}
		})
	}
}
