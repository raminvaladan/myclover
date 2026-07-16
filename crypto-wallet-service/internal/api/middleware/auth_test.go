package middleware

import (
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"testing"

	"github.com/gin-gonic/gin"
	"go.uber.org/zap"
)

// The X-Internal-Key header is the whole authorization for "move funds from any wallet to any address",
// so these lock down the two properties that matter: no key means no service, and a wrong key never
// gets through. Both used to fail — the middleware fell back to a literal published in this repo, and
// compared with != .

// A missing INTERNAL_API_KEY must stop the process, not silently fall back to a default. logger.Fatal
// exits the process, so the guard is exercised in a subprocess and asserted on its exit status.
func TestInternalAuthRefusesToStartWithoutKey(t *testing.T) {
	if os.Getenv("PROBE_MISSING_KEY") == "1" {
		// Child: build the middleware with no key. Expected to exit(1) and never reach the return.
		InternalAuthMiddleware(zap.NewNop())
		return
	}

	cmd := exec.Command(os.Args[0], "-test.run=TestInternalAuthRefusesToStartWithoutKey")
	cmd.Env = append(os.Environ(), "PROBE_MISSING_KEY=1", "INTERNAL_API_KEY=")
	err := cmd.Run()

	if err == nil {
		t.Fatal("middleware started with no INTERNAL_API_KEY — the startup guard did not fire")
	}
	if _, ok := err.(*exec.ExitError); !ok {
		t.Fatalf("expected a non-zero exit from the guard, got %v", err)
	}
}

func newAuthRouter(t *testing.T, key string) *gin.Engine {
	t.Helper()
	t.Setenv("INTERNAL_API_KEY", key)
	gin.SetMode(gin.TestMode)
	r := gin.New()
	r.Use(InternalAuthMiddleware(zap.NewNop()))
	r.GET("/guarded", func(c *gin.Context) { c.String(http.StatusOK, "moved the money") })
	return r
}

func TestInternalAuthRejectsBadKeys(t *testing.T) {
	const real = "the-real-internal-key"

	for name, sent := range map[string]string{
		"no header":               "",
		"the published dev key":   "dev-internal-key-change-in-production",
		"the leaked literal":      "lottery-internal-secret-2026",
		"a correct prefix":        "the-real-internal-ke",
		"the key plus a suffix":   real + "x",
		"right length, wrong key": "the-real-internal-keX",
	} {
		t.Run(name, func(t *testing.T) {
			r := newAuthRouter(t, real)
			req := httptest.NewRequest(http.MethodGet, "/guarded", nil)
			if sent != "" {
				req.Header.Set("X-Internal-Key", sent)
			}
			w := httptest.NewRecorder()
			r.ServeHTTP(w, req)

			if w.Code != http.StatusUnauthorized {
				t.Fatalf("key %q reached the handler (status %d) — it must be rejected", sent, w.Code)
			}
		})
	}
}

func TestInternalAuthAcceptsTheRealKey(t *testing.T) {
	const real = "the-real-internal-key"
	r := newAuthRouter(t, real)

	req := httptest.NewRequest(http.MethodGet, "/guarded", nil)
	req.Header.Set("X-Internal-Key", real)
	req.Header.Set("X-User-ID", "user-123")
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)

	if w.Code != http.StatusOK {
		t.Fatalf("the correct key was rejected (status %d) — the service would be bricked", w.Code)
	}
	if w.Body.String() != "moved the money" {
		t.Fatalf("unexpected body %q", w.Body.String())
	}
}
