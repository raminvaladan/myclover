package service

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"go.uber.org/zap"
)

// An admin alert must survive the request that raised it.
//
// The bug: AdminAlert is called from an HTTP handler with c.Request.Context(), and spawns the POST on a
// goroutine. net/http cancels a request's context the instant ServeHTTP returns — which is microseconds
// later — so the alert raced a cancellation it almost always lost and died as "context canceled"
// before leaving the box. The alert Phase 3 relies on most ("a transfer was signed and we never learned
// whether it landed") is raised immediately before the handler answers, so it was the most reliably
// lost of all.
func TestAdminAlertSurvivesTheRequestThatRaisedIt(t *testing.T) {
	arrived := make(chan string, 1)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		select {
		case arrived <- r.URL.Path:
		default:
		}
		w.WriteHeader(http.StatusOK)
	}))
	defer srv.Close()

	n := NewNotificationService(srv.URL, "service-key", zap.NewNop())

	// Exactly what gin hands a handler, and exactly what it does to it on the way out.
	ctx, cancel := context.WithCancel(context.Background())
	n.AdminAlert(ctx, "warn", "onchain", "On-chain transfer outcome unknown",
		"tx 0xdead may or may not have been sent", "dedup-key", map[string]any{"tx_hash": "0xdead"})
	cancel() // ← the handler returns here

	select {
	case path := <-arrived:
		if path != "/rest/v1/rpc/raise_admin_alert" {
			t.Errorf("alert went to %q", path)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("the alert never arrived — it was cancelled with the request that raised it, " +
			"which is how the ambiguous-broadcast alert silently never fired")
	}
}

// The detached context must still be bounded. Dropping cancellation without adding a deadline would
// trade a lost alert for a goroutine that can hang forever on a stalled Supabase.
func TestDetachedAlertContextStillHasADeadline(t *testing.T) {
	ctx, cancel := detachedAlertCtx(context.Background())
	defer cancel()
	if _, ok := ctx.Deadline(); !ok {
		t.Error("a detached alert with no deadline is a goroutine leak waiting for a slow endpoint")
	}
}

// Cancelling the parent must not reach the alert — that is the whole point — but the alert's own
// deadline must still apply.
func TestDetachedAlertIgnoresTheParentsCancellation(t *testing.T) {
	parent, cancelParent := context.WithCancel(context.Background())
	ctx, cancel := detachedAlertCtx(parent)
	defer cancel()

	cancelParent()
	select {
	case <-ctx.Done():
		t.Fatal("the parent's cancellation reached the detached alert")
	case <-time.After(50 * time.Millisecond):
	}
}
