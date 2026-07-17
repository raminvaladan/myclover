package tron

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

// What TransferTRXNative reports when the broadcast reply never arrives.
//
// The bug these lock down: the transfer's hash is fixed at signing, but a transport failure on the
// broadcast call used to throw it away and report a bare error. Callers read that as "definitely
// failed" and re-paid — except the transfer may well have landed, so the money moved twice. "We did
// not hear back" and "the node refused it" are different facts and must not collapse into one.

// The addresses these tests move coin between. They are real, checksum-valid TRON addresses because the
// signer now insists on that — see the note on fakeBroadcastNode.
const (
	testFrom = "TJRabPrwbZy45sbavfcjinPJC18kjpRTv8"
	testTo   = "TQjaZ9FD473QBTdUzMLmSyoGB6Yz1CGpux"
)

// A real 32-byte key — SignTransaction does actual secp256k1 signing.
const testPrivKeyHex = "1111111111111111111111111111111111111111111111111111111111111111"

// fakeNode is a stand-in TronGrid that builds COHERENT transactions, and remembers which one it built
// so a test can check the hash the client reports against it.
//
// 🩸 It did not use to. It answered with a fabricated txID beside `raw_data: {"expiration": …}` — no
// contract, no addresses, no relationship between the hash and the body — and the old signer signed it
// without complaint, because it signed whatever hash it was handed. That fake was more permissive than
// any real node, which is exactly the shape Phase 2's deposit fakes had: a fake looser than the real
// thing quietly tests itself, and the difference it hides is the bug. Rebuilding it to behave like
// java-tron is what makes these tests mean anything.
//
// It does use encodeTransferRaw to build the body — the code under test. That is not circular HERE: the
// encoder's agreement with the real network is pinned separately, and by an external arbiter, in
// TestEncoderReproducesRealNodeBodies (real bodies captured from Nile). These tests are about how a
// broadcast's OUTCOME is classified, and they need a node that is coherent, not one that is authoritative.
type fakeNode struct {
	*httptest.Server
	txID string // the hash of the transaction it last built
}

func fakeBroadcastNode(t *testing.T, broadcast http.HandlerFunc) *fakeNode {
	t.Helper()
	node := &fakeNode{}
	node.Server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/wallet/createtransaction":
			var req map[string]any
			_ = json.NewDecoder(r.Body).Decode(&req)
			owner, err := DecodeTronAddress(req["owner_address"].(string))
			if err != nil {
				t.Errorf("fake node got a bad owner address: %v", err)
			}
			to, err := DecodeTronAddress(req["to_address"].(string))
			if err != nil {
				t.Errorf("fake node got a bad recipient address: %v", err)
			}
			amount := int64(req["amount"].(float64))

			// A real node dates the transaction now and expires it ~60s later. Anchoring to the wall
			// clock is deliberate: TransferTRXNative reads time.Now(), and a fixture frozen in the past
			// would be refused as expired — correctly.
			ts := time.Now().UnixMilli()
			exp := ts + 60_000
			refBlockBytes := []byte{0xb6, 0x0c}
			refBlockHash := []byte{0x41, 0xfe, 0x7b, 0x00, 0x00, 0xb2, 0x20, 0x07}
			body := encodeTransferRaw(refBlockBytes, refBlockHash, exp, ts, owner, to, amount)
			sum := sha256.Sum256(body)
			node.txID = hex.EncodeToString(sum[:])

			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"visible":      true,
				"txID":         node.txID,
				"raw_data_hex": hex.EncodeToString(body),
				"raw_data": map[string]any{
					"ref_block_bytes": hex.EncodeToString(refBlockBytes),
					"ref_block_hash":  hex.EncodeToString(refBlockHash),
					"expiration":      exp,
					"timestamp":       ts,
					"contract": []any{map[string]any{
						"type": "TransferContract",
						"parameter": map[string]any{
							"type_url": transferContractTypeURL,
							"value": map[string]any{
								"owner_address": req["owner_address"],
								"to_address":    req["to_address"],
								"amount":        amount,
							},
						},
					}},
				},
			})
		case "/wallet/broadcasttransaction":
			broadcast(w, r)
		default:
			t.Errorf("unexpected node call: %s", r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	t.Cleanup(node.Server.Close)
	return node
}

// A genuinely lost reply: the connection dies mid-request, so we never learn whether the transfer was
// forwarded. This is the case the whole sentinel exists for.
func TestBroadcastTransportFailureIsAmbiguousAndKeepsTheHash(t *testing.T) {
	srv := fakeBroadcastNode(t, func(w http.ResponseWriter, r *http.Request) {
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

	hash, err := c.TransferTRXNative(context.Background(), testFrom, testTo, 1_000_000, testPrivKeyHex)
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
	if amb.TxID != srv.txID {
		t.Fatalf("ambiguous broadcast must carry the hash so it can be resolved against the chain; got %q want %q", amb.TxID, srv.txID)
	}
}

// A 5xx: the node may have taken the transaction and then failed to answer. Still unknown.
func TestBroadcastServerErrorIsAmbiguous(t *testing.T) {
	srv := fakeBroadcastNode(t, func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusBadGateway)
	})
	c := NewClient(srv.URL, "test-key")

	_, err := c.TransferTRXNative(context.Background(), testFrom, testTo, 1_000_000, testPrivKeyHex)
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
			srv := fakeBroadcastNode(t, func(w http.ResponseWriter, r *http.Request) {
				w.WriteHeader(status)
			})
			c := NewClient(srv.URL, "test-key")

			_, err := c.TransferTRXNative(context.Background(), testFrom, testTo, 1_000_000, testPrivKeyHex)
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
	srv := fakeBroadcastNode(t, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"result": false, "code": "SIGERROR", "message": "validate signature error",
		})
	})
	c := NewClient(srv.URL, "test-key")

	_, err := c.TransferTRXNative(context.Background(), testFrom, testTo, 1_000_000, testPrivKeyHex)
	if err == nil {
		t.Fatal("a rejected broadcast must be an error")
	}
	var amb *AmbiguousBroadcastError
	if errors.As(err, &amb) {
		t.Fatal("the node explicitly refused the transaction — that is terminal, not unknown")
	}
}

func TestBroadcastSuccessReturnsTheSignedHash(t *testing.T) {
	srv := fakeBroadcastNode(t, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{"result": true, "txid": "an echo the client must ignore"})
	})
	c := NewClient(srv.URL, "test-key")

	hash, err := c.TransferTRXNative(context.Background(), testFrom, testTo, 1_000_000, testPrivKeyHex)
	if err != nil {
		t.Fatalf("TransferTRXNative: %v", err)
	}
	// The hash must be the one WE computed and signed, never the `txid` the broadcast reply echoed back
	// — hence the deliberate nonsense in the reply above. The echo can be empty or wrong; the signed
	// hash is fixed before the transaction ever leaves this process.
	if hash != srv.txID {
		t.Fatalf("got hash %q, want the signed txID %q", hash, srv.txID)
	}
}
