package middleware

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
)

// bodyLimitRouter mounts the cap in front of a handler shaped like every real one in this service: it
// binds JSON and answers 400 when the bind fails. That shape is the point — an earlier version of this
// file used an io.Copy handler that returned 413 itself, so the status it asserted was the fixture's
// invention rather than anything a caller would ever see.
func bodyLimitRouter() *gin.Engine {
	gin.SetMode(gin.TestMode)
	r := gin.New()
	r.Use(BodyLimitMiddleware())
	r.POST("/", func(c *gin.Context) {
		var req struct {
			AmountSun int64  `json:"amount_sun"`
			Filler    string `json:"filler"`
		}
		if err := c.ShouldBindJSON(&req); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
			return
		}
		c.JSON(http.StatusOK, gin.H{"amount_sun": req.AmountSun})
	})
	return r
}

func TestBodyLimitAllowsARealRequest(t *testing.T) {
	w := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(`{"amount_sun":1000000}`))
	bodyLimitRouter().ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("an ordinary body must pass; got %d: %s", w.Code, w.Body)
	}
}

// A real endpoint's answer to an oversized body: the bind fails with "http: request body too large",
// so the caller sees 400. What matters is that the read STOPS — the status is gin's business.
func TestBodyLimitStopsAnOversizedBody(t *testing.T) {
	w := httptest.NewRecorder()
	body := `{"filler":"` + strings.Repeat("A", MaxBodyBytes+1024) + `"}`
	req := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(body))
	bodyLimitRouter().ServeHTTP(w, req)
	if w.Code == http.StatusOK {
		t.Fatalf("a body past the cap must not be read to the end; got %d: %s", w.Code, w.Body)
	}
	if !strings.Contains(w.Body.String(), "too large") {
		t.Errorf("the refusal should name the cause; got %s", w.Body)
	}
}

// The case that made SecureRequestMiddleware worthless, and the reason this is a MaxBytesReader.
//
// A chunked request declares no Content-Length: r.ContentLength is -1, which passes any `> 1MB` test
// trivially, and the sender then streams whatever it likes. The cap has to bound the READ, not the
// sender's description of it.
func TestBodyLimitStopsAnOversizedBodyThatDeclaresNoLength(t *testing.T) {
	w := httptest.NewRecorder()
	body := `{"filler":"` + strings.Repeat("A", MaxBodyBytes+1024) + `"}`
	req := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(body))
	req.ContentLength = -1 // chunked: "I am not telling you how big this is"
	req.TransferEncoding = []string{"chunked"}

	bodyLimitRouter().ServeHTTP(w, req)
	if w.Code == http.StatusOK {
		t.Fatalf("a body that hides its size must still be cut off at the cap; got %d — "+
			"this is exactly what the ContentLength check would have let through", w.Code)
	}
	if !strings.Contains(w.Body.String(), "too large") {
		t.Errorf("the refusal should name the cause; got %s", w.Body)
	}
}
