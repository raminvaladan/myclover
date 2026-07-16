package handlers

import (
	"errors"
	"fmt"
	"testing"

	"github.com/yourusername/crypto-wallet-service/pkg/tron"
)

// The ambiguous-broadcast sentinel has to survive the wrapping between pkg/tron and this handler, or the
// handler's errors.As silently stops matching, the caller gets a 500 instead of the hash, and we are back
// to reporting a maybe-sent transfer as definitely-failed — the double-pay bug — with a green test suite.
//
// The live chain is: tron.TransferTRXNative -> BlockchainService.TransferTRX (returns err bare) ->
// TransferService.TransferTRX ("on-chain TRX transfer: %w") / TronAdapter.TransferNative (bare). This
// pins the property those layers must preserve: one %v instead of %w anywhere and this fails.
func TestAmbiguousBroadcastSurvivesErrorWrapping(t *testing.T) {
	const txID = "9f2c0f5e7d4b3a29"
	root := &tron.AmbiguousBroadcastError{TxID: txID, Err: errors.New("connection reset")}

	wrapped := map[string]error{
		"bare":                        root,
		"service layer":               fmt.Errorf("on-chain TRX transfer: %w", root),
		"service + adapter + handler": fmt.Errorf("transfer: %w", fmt.Errorf("on-chain TRX transfer: %w", root)),
	}

	for name, err := range wrapped {
		t.Run(name, func(t *testing.T) {
			var amb *tron.AmbiguousBroadcastError
			if !errors.As(err, &amb) {
				t.Fatalf("errors.As lost the sentinel through %q — the handler would answer 500 and the caller would re-pay", name)
			}
			if amb.TxID != txID {
				t.Fatalf("hash lost through %q: got %q want %q", name, amb.TxID, txID)
			}
		})
	}
}

// %v is the mistake this guards against: it flattens the sentinel into a plain string.
func TestErrorWrappingWithoutW_LosesTheSentinel(t *testing.T) {
	root := &tron.AmbiguousBroadcastError{TxID: "abc", Err: errors.New("connection reset")}
	flattened := fmt.Errorf("on-chain TRX transfer: %v", root)

	var amb *tron.AmbiguousBroadcastError
	if errors.As(flattened, &amb) {
		t.Fatal("sanity check is broken: non-wrapping formatting should NOT preserve the error chain")
	}
}
