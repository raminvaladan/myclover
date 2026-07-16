package tron

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
)

// What TransferTRXNative reports when the broadcast reply never arrives.
//
// The bug these lock down: the transfer's hash is fixed at signing, but a transport failure on the
// broadcast call used to throw it away and report a bare error. Callers read that as "definitely
// failed" and re-paid — except the transfer may well have landed, so the money moved twice. "We did
// not hear back" and "the node refused it" are different facts and must not collapse into one.

// fakeBroadcastNode serves /wallet/createtransaction and hands /wallet/broadcasttransaction to the
// caller's handler, so each test picks how the broadcast leg behaves.
func fakeBroadcastNode(t *testing.T, txID string, broadcast http.HandlerFunc) *httptest.Server {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/wallet/createtransaction":
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"txID":        txID,
				"raw_data_hex": "0a02deadbeef",
				"raw_data":    map[string]any{"expiration": 1893456000000},
			})
		case "/wallet/broadcasttransaction":
			broadcast(w, r)
		default:
			t.Errorf("unexpected node call: %s", r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	t.Cleanup(srv.Close)
	return srv
}

// A real 32-byte key — SignTransaction does actual secp256k1 signing over the txID.
const testPrivKeyHex = "1111111111111111111111111111111111111111111111111111111111111111"

// The txID must be valid hex: SignTransaction hex-decodes it as the digest to sign.
const testTxID = "9f2c0f5e7d4b3a2918273645546372819a0b1c2d3e4f5061728394a5b6c7d8e9"

// A genuinely lost reply: the connection dies mid-request, so we never learn whether the transfer was
// forwarded. This is the case the whole sentinel exists for.
func TestBroadcastTransportFailureIsAmbiguousAndKeepsTheHash(t *testing.T) {
	srv := fakeBroadcastNode(t, testTxID, func(w http.ResponseWriter, r *http.Request) {
		// Hijack and drop the connection — a real transport failure, not an HTTP status. The two are
		// different facts and the classifier must not confuse them.
		conn, _, err := w.(http.Hijacker).Hijack()
		if err != nil {
			t.Errorf("hijack: %v", err)
			return
		}
		_ = conn.Close()
	})
	c := NewClient(srv.URL, "test-key")

	hash, err := c.TransferTRXNative(context.Background(), "TFrom", "TTo", 1_000_000, testPrivKeyHex)
	if err == nil {
		t.Fatal("expected an error — the broadcast reply was lost, so success must not be claimed")
	}
	if hash != "" {
		t.Fatalf("hash must be reported through the error, not as a success value; got %q", hash)
	}

	var amb *AmbiguousBroadcastError
	if !errors.As(err, &amb) {
		t.Fatalf("a lost broadcast reply must be AMBIGUOUS, not a plain failure — callers re-pay on plain failures. got %T: %v", err, err)
	}
	if amb.TxID != testTxID {
		t.Fatalf("ambiguous broadcast must carry the hash so it can be resolved against the chain; got %q want %q", amb.TxID, testTxID)
	}
}

// A 5xx: the node may have taken the transaction and then failed to answer. Still unknown.
func TestBroadcastServerErrorIsAmbiguous(t *testing.T) {
	srv := fakeBroadcastNode(t, testTxID, func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusBadGateway)
	})
	c := NewClient(srv.URL, "test-key")

	_, err := c.TransferTRXNative(context.Background(), "TFrom", "TTo", 1_000_000, testPrivKeyHex)
	var amb *AmbiguousBroadcastError
	if !errors.As(err, &amb) {
		t.Fatalf("a 5xx may still have been processed by the node — that is unknown, not failed. got %T: %v", err, err)
	}
}

// A 4xx is the EDGE refusing the request: it was never forwarded, so the hash cannot exist on-chain.
// 429 matters most — TronGrid really does rate-limit this project, and calling that "maybe sent" would
// park every rate-limited transfer in unconfirmed limbo waiting on a hash that was never broadcast.
func TestBroadcastEdgeRejectionIsTerminalNotAmbiguous(t *testing.T) {
	for _, status := range []int{http.StatusTooManyRequests, http.StatusUnauthorized, http.StatusBadRequest} {
		t.Run(http.StatusText(status), func(t *testing.T) {
			srv := fakeBroadcastNode(t, testTxID, func(w http.ResponseWriter, r *http.Request) {
				w.WriteHeader(status)
			})
			c := NewClient(srv.URL, "test-key")

			_, err := c.TransferTRXNative(context.Background(), "TFrom", "TTo", 1_000_000, testPrivKeyHex)
			if err == nil {
				t.Fatal("a rejected broadcast must be an error")
			}
			var amb *AmbiguousBroadcastError
			if errors.As(err, &amb) {
				t.Fatalf("HTTP %d never reached a node — that is terminal and cleanly retryable, not unknown", status)
			}
		})
	}
}

// A node that ANSWERS and refuses the transaction is a different fact: nothing was broadcast, this hash
// will never exist on-chain, and a retry must build a new transaction. Reporting that as ambiguous would
// strand every genuinely-rejected transfer in "unconfirmed" forever.
func TestBroadcastRejectionIsTerminalNotAmbiguous(t *testing.T) {
	srv := fakeBroadcastNode(t, testTxID, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"result": false, "code": "SIGERROR", "message": "validate signature error",
		})
	})
	c := NewClient(srv.URL, "test-key")

	_, err := c.TransferTRXNative(context.Background(), "TFrom", "TTo", 1_000_000, testPrivKeyHex)
	if err == nil {
		t.Fatal("a rejected broadcast must be an error")
	}
	var amb *AmbiguousBroadcastError
	if errors.As(err, &amb) {
		t.Fatal("the node explicitly refused the transaction — that is terminal, not unknown")
	}
}

func TestBroadcastSuccessReturnsTheSignedHash(t *testing.T) {
	srv := fakeBroadcastNode(t, testTxID, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{"result": true, "txid": testTxID})
	})
	c := NewClient(srv.URL, "test-key")

	hash, err := c.TransferTRXNative(context.Background(), "TFrom", "TTo", 1_000_000, testPrivKeyHex)
	if err != nil {
		t.Fatalf("TransferTRXNative: %v", err)
	}
	if hash != testTxID {
		t.Fatalf("got hash %q, want the signed txID %q", hash, testTxID)
	}
}
