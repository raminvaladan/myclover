package middleware

import (
	"net/http"

	"github.com/gin-gonic/gin"
)

// MaxBodyBytes is the largest request body this service will read.
//
// Every endpoint here takes a handful of ids, an address and an amount; the biggest legitimate body is
// a few hundred bytes. 1 MiB is three orders of magnitude of headroom and still nowhere near enough to
// hurt the process.
const MaxBodyBytes = 1 << 20

// BodyLimitMiddleware bounds how much of a request body can be read (2026-07-06 Go review, #4).
//
// Every handler calls ShouldBindJSON, which reads until EOF. Unbounded, one request could hold the
// custody process's heap open for as long as the sender kept typing — on the one process on the box
// that holds wallet keys in memory. It needs the internal key and the port is not public, so this is
// depth rather than a hole; it is also two lines.
//
// 🩸 NOT SecureRequestMiddleware, which was written for this, has sat unmounted since, and would have
// been worth very little if mounted: it tests `c.Request.ContentLength` — a number the SENDER writes.
// A chunked request declares no length at all (ContentLength is -1, which is happily less than 1 MiB)
// and streams as much as it likes straight past the check. That is Phase 3's x-forwarded-for lesson in
// a different costume: a guard keyed on attacker-controlled input is not a weak guard, it is a
// decoration. MaxBytesReader bounds THE READ ITSELF, so the declared length is irrelevant — the body
// simply stops arriving at the limit and the bind fails.
//
// (SecureRequestMiddleware also demands Content-Type: application/json exactly, which would 400 every
// existing caller that sends a charset parameter. Another reason mounting it was never the fix.)
func BodyLimitMiddleware() gin.HandlerFunc {
	return func(c *gin.Context) {
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, MaxBodyBytes)
		c.Next()
	}
}
