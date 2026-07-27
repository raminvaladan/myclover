package tron

import (
	"context"
	"encoding/hex"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
)

// java-tron reports a refusal as HTTP 200 with an "Error" field. Ignoring that field cost this platform
// two stranded creator fees and five days of diagnosing the wrong component: `/wallet/createtransaction`
// refused for insufficient balance, post() reported success, and the signer — handed a body with no
// raw_data — refused with a message about ITS OWN input. The node's actual sentence never reached a log.
//
// These tests pin the three things that has to keep being true.

func newTestClient(t *testing.T, status int, body string) *Client {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(status)
		_, _ = w.Write([]byte(body))
	}))
	t.Cleanup(srv.Close)
	return &Client{rpcURL: srv.URL, httpClient: srv.Client()}
}

// 1. A 200 carrying an Error field is an ERROR, and the node's own words survive to the caller.
func TestPostSurfacesTronErrorField(t *testing.T) {
	reason := "Contract validate error : Validate TransferContract error, balance is not sufficient."
	body := `{"Error":"` + hex.EncodeToString([]byte(reason)) + `"}`

	var out map[string]any
	err := newTestClient(t, 200, body).post(context.Background(), "/wallet/createtransaction", map[string]any{}, &out)

	if err == nil {
		t.Fatal("a 200 with an Error field must be an error — this is the exact silence that stranded two fees")
	}
	var nr *NodeRefusedError
	if !errors.As(err, &nr) {
		t.Fatalf("want *NodeRefusedError, got %T: %v", err, err)
	}
	// The whole point: the reason is READABLE, so the next person reads "balance is not sufficient"
	// instead of a sentence about raw_data.
	if nr.Reason != reason {
		t.Fatalf("the node's reason was not decoded\n  want: %s\n  got:  %s", reason, nr.Reason)
	}
}

// 2. CONTROL — a normal transaction reply must still decode cleanly. A check that rejects everything
//    would "fix" the bug by breaking every transfer.
func TestPostAcceptsANormalReply(t *testing.T) {
	var out map[string]any
	err := newTestClient(t, 200, `{"txID":"abc","raw_data":{"timestamp":1}}`).
		post(context.Background(), "/wallet/createtransaction", map[string]any{}, &out)
	if err != nil {
		t.Fatalf("a normal reply must not error: %v", err)
	}
	if _, ok := out["raw_data"]; !ok {
		t.Fatal("raw_data should have decoded")
	}
}

// 3. A plain-text (un-hexed) Error is passed through rather than mangled — java-tron is not consistent
//    about hexing, and an unreadable reason is the failure this whole change exists to prevent.
func TestPostPassesThroughPlainTextError(t *testing.T) {
	var out map[string]any
	err := newTestClient(t, 200, `{"Error":"account not found"}`).
		post(context.Background(), "/wallet/x", map[string]any{}, &out)
	var nr *NodeRefusedError
	if !errors.As(err, &nr) || nr.Reason != "account not found" {
		t.Fatalf("want plain-text reason preserved, got %v", err)
	}
}

// 4. A refusal is DEFINITE: nothing was accepted, so the broadcast path must not file it as
//    "outcome unknown" and hand the reconciler a hash that was never sent.
func TestNodeRefusalIsNotAnAmbiguousBroadcast(t *testing.T) {
	if broadcastMayHaveLanded(&NodeRefusedError{Path: "/wallet/broadcasttransaction", Reason: "bad sig"}) {
		t.Fatal("a node refusal is a decision, not a maybe — it must never become an AmbiguousBroadcastError")
	}
	// CONTROL: genuine unknowns must still be unknown.
	if !broadcastMayHaveLanded(errors.New("dial tcp: connection reset")) {
		t.Fatal("a transport failure IS unknown and must stay ambiguous")
	}
	if !broadcastMayHaveLanded(&HTTPStatusError{StatusCode: 503}) {
		t.Fatal("a 5xx may have been processed before the node failed to answer")
	}
	if broadcastMayHaveLanded(&HTTPStatusError{StatusCode: 429}) {
		t.Fatal("a 429 is the edge declining to forward — it never reached a node")
	}
}
