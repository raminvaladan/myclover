package tron

import (
	"encoding/hex"
	"fmt"

	"github.com/btcsuite/btcd/btcec/v2"
	"github.com/btcsuite/btcd/btcec/v2/ecdsa"
)

// SignTransaction signs the unsigned TRON transaction the node built for us — but only after proving
// it is the transfer `intent` asked for. It returns the signed transaction and the hash WE computed,
// which is the hash the caller must record.
//
// See rawdata.go for why the verification is shaped the way it is, and why it is not the check finding
// #18 literally asked for.
func SignTransaction(unsignedTx map[string]any, privateKeyHex string, intent *TransferIntent) (map[string]any, string, error) {
	// The digest is ours: computed from the transaction body the network will execute, and equal to
	// nothing we were handed. Everything the signature authorises is decided here.
	digest, err := VerifyAndHashRawData(unsignedTx, intent)
	if err != nil {
		return nil, "", fmt.Errorf("refusing to sign: %w", err)
	}
	ourTxID := hex.EncodeToString(digest)

	// The node's own txID must agree with ours. Safety does not depend on this — we sign `digest`
	// whatever the node claims — but a node that disagrees with us about what this transaction IS is
	// either lying or has changed a serialisation rule under us, and a custodial signer answers both by
	// stopping. It is also the canary for the second case: if TRON ever alters how raw_data is
	// serialised, this fires on the first transfer instead of every broadcast failing as SIGERROR with
	// nothing to point at.
	if nodeTxID, _ := unsignedTx["txID"].(string); nodeTxID != ourTxID {
		return nil, "", fmt.Errorf(
			"refusing to sign: the node calls this transaction %s, we make it %s — the body it showed us is not the body it hashed (or our serialisation has drifted from the network's)",
			nodeTxID, ourTxID)
	}

	privKeyBytes, err := hex.DecodeString(privateKeyHex)
	if err != nil {
		return nil, "", fmt.Errorf("decode private key: %w", err)
	}
	// Wipe the raw private-key bytes once signing is done (defense in depth — limits how long key
	// material lingers on the heap after use).
	defer func() {
		for i := range privKeyBytes {
			privKeyBytes[i] = 0
		}
	}()
	if len(privKeyBytes) != 32 {
		return nil, "", fmt.Errorf("private key must be 32 bytes, got %d", len(privKeyBytes))
	}

	privKey, _ := btcec.PrivKeyFromBytes(privKeyBytes)
	defer privKey.Zero()

	sig, err := ecdsa.SignCompact(privKey, digest, false)
	if err != nil {
		return nil, "", fmt.Errorf("sign transaction: %w", err)
	}

	// SignCompact returns [recovery_byte][R][S]; TRON wants [R][S][V].
	tronSig := make([]byte, 65)
	copy(tronSig[0:32], sig[1:33])
	copy(tronSig[32:64], sig[33:65])
	tronSig[64] = sig[0] - 27

	signedTx := make(map[string]any, len(unsignedTx)+1)
	for k, val := range unsignedTx {
		signedTx[k] = val
	}
	signedTx["signature"] = []string{hex.EncodeToString(tronSig)}

	return signedTx, ourTxID, nil
}
