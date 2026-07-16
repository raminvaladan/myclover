package middleware

import (
	"crypto/subtle"
	"net/http"
	"os"
	"time"

	"github.com/gin-gonic/gin"
	"go.uber.org/zap"
)

// InternalAuthMiddleware validates requests from backend service via X-Internal-Key header.
//
// This one header is the entire authorization for "move funds from any wallet to any address", so it
// gets the same treatment as the encryption key and the mnemonic passphrase in main.go: no value means
// no start. It used to fall back to a literal published in this repo, which meant a deploy that forgot
// INTERNAL_API_KEY came up serving custody endpoints behind a password anyone could read off GitHub —
// and came up looking healthy. Refusing to boot is loud, and loud is the only safe failure here.
func InternalAuthMiddleware(logger *zap.Logger) gin.HandlerFunc {
	internalKey := os.Getenv("INTERNAL_API_KEY")
	if internalKey == "" {
		logger.Fatal("INTERNAL_API_KEY is not set — refusing to start (it authorizes every fund transfer)")
	}
	expected := []byte(internalKey)

	return func(c *gin.Context) {
		key := c.GetHeader("X-Internal-Key")
		userID := c.GetHeader("X-User-ID")

		// Constant-time: a plain != leaks the key a byte at a time to anyone who can time the loopback.
		if subtle.ConstantTimeCompare([]byte(key), expected) != 1 {
			logger.Warn("invalid internal key",
				zap.String("path", c.Request.URL.Path),
				zap.String("ip", c.ClientIP()),
			)
			c.JSON(http.StatusUnauthorized, gin.H{"error": "unauthorized"})
			c.Abort()
			return
		}

		if userID != "" {
			c.Set("userID", userID)
		}

		c.Next()
	}
}

// CORSMiddleware adds permissive CORS headers.
func CORSMiddleware() gin.HandlerFunc {
	return func(c *gin.Context) {
		c.Header("Access-Control-Allow-Origin", "*")
		c.Header("Access-Control-Allow-Methods", "GET,POST,PUT,DELETE,OPTIONS")
		c.Header("Access-Control-Allow-Headers", "Content-Type,Authorization,X-Internal-Key,X-User-ID")

		if c.Request.Method == http.MethodOptions {
			c.AbortWithStatus(http.StatusNoContent)
			return
		}
		c.Next()
	}
}

// LoggerMiddleware logs every incoming request.
func LoggerMiddleware(logger *zap.Logger) gin.HandlerFunc {
	return func(c *gin.Context) {
		start := time.Now()
		path := c.Request.URL.Path
		c.Next()
		logger.Info("HTTP request",
			zap.String("method", c.Request.Method),
			zap.String("path", path),
			zap.Int("status", c.Writer.Status()),
			zap.Duration("latency", time.Since(start)),
		)
	}
}

// safePrefix returns up to n characters of s.
func safePrefix(s string, n int) string {
	if len(s) <= n {
		return s
	}
	return s[:n] + "..."
}
