package middleware

import (
	"net/http"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
	"go.uber.org/zap"
)

// IPWhitelistMiddleware validates that the request comes from an allowed IP
type IPWhitelistMiddleware struct {
	whitelist map[string]bool
	mu        sync.RWMutex
	logger    *zap.Logger
}

// NewIPWhitelistMiddleware creates a new IP whitelist middleware
func NewIPWhitelistMiddleware(allowedIPs []string, logger *zap.Logger) *IPWhitelistMiddleware {
	whitelist := make(map[string]bool)
	for _, ip := range allowedIPs {
		whitelist[ip] = true
	}
	return &IPWhitelistMiddleware{
		whitelist: whitelist,
		logger:    logger,
	}
}

// IsAllowed checks if an IP is in the whitelist
func (m *IPWhitelistMiddleware) IsAllowed(ip string) bool {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return m.whitelist[ip]
}

// Middleware returns the Gin middleware handler
func (m *IPWhitelistMiddleware) Middleware() gin.HandlerFunc {
	return func(c *gin.Context) {
		// Skip whitelist for localhost in development
		if c.Request.RemoteAddr == "::1" || c.Request.RemoteAddr == "127.0.0.1" {
			c.Next()
			return
		}

		ip := c.ClientIP()
		if !m.IsAllowed(ip) {
			m.logger.Warn("blocked IP access attempt",
				zap.String("ip", ip),
				zap.String("path", c.Request.URL.Path),
			)
			c.JSON(http.StatusForbidden, gin.H{"error": "access denied"})
			c.Abort()
			return
		}

		c.Next()
	}
}

// RateLimiter tracks request counts per key
type RateLimiter struct {
	requests map[string][]time.Time
	limit    int
	window   time.Duration
	mu       sync.Mutex
}

// NewRateLimiter creates a new rate limiter
func NewRateLimiter(limit int, window time.Duration) *RateLimiter {
	return &RateLimiter{
		requests: make(map[string][]time.Time),
		limit:    limit,
		window:   window,
	}
}

// IsAllowed checks if a request is allowed under the rate limit
func (rl *RateLimiter) IsAllowed(key string) bool {
	rl.mu.Lock()
	defer rl.mu.Unlock()

	now := time.Now()
	windowStart := now.Add(-rl.window)

	// Filter out old requests
	var validRequests []time.Time
	for _, t := range rl.requests[key] {
		if t.After(windowStart) {
			validRequests = append(validRequests, t)
		}
	}

	// Check if limit exceeded
	if len(validRequests) >= rl.limit {
		rl.requests[key] = validRequests
		return false
	}

	// Add current request
	rl.requests[key] = append(validRequests, now)
	return true
}

// RateLimitMiddleware returns the Gin middleware handler
func (rl *RateLimiter) RateLimitMiddleware() gin.HandlerFunc {
	return func(c *gin.Context) {
		key := c.ClientIP()

		if !rl.IsAllowed(key) {
			c.JSON(http.StatusTooManyRequests, gin.H{
				"error": "rate limit exceeded",
			})
			c.Abort()
			return
		}

		c.Next()
	}
}

// AuditLogger logs all security-relevant events
type AuditLogger struct {
	logger *zap.Logger
}

// NewAuditLogger creates a new audit logger
func NewAuditLogger(logger *zap.Logger) *AuditLogger {
	return &AuditLogger{logger: logger}
}

// AuditLogMiddleware logs all requests for audit purposes
func (al *AuditLogger) AuditLogMiddleware() gin.HandlerFunc {
	return func(c *gin.Context) {
		start := time.Now()
		path := c.Request.URL.Path
		method := c.Request.Method
		clientIP := c.ClientIP()
		userAgent := c.GetHeader("User-Agent")
		tenantID := c.GetString("tenantID")

		c.Next()

		status := c.Writer.Status()
		latency := time.Since(start)
		errorMsg := c.Errors.ByType(gin.ErrorTypePrivate).String()

		al.logger.Info("AUDIT",
			zap.String("timestamp", start.Format(time.RFC3339)),
			zap.String("method", method),
			zap.String("path", path),
			zap.String("client_ip", clientIP),
			zap.String("user_agent", userAgent),
			zap.String("tenant_id", tenantID),
			zap.Int("status", status),
			zap.Duration("latency", latency),
			zap.String("error", errorMsg),
		)
	}
}

// SecurityHeadersMiddleware adds security headers to responses
func SecurityHeadersMiddleware() gin.HandlerFunc {
	return func(c *gin.Context) {
		c.Header("X-Content-Type-Options", "nosniff")
		c.Header("X-Frame-Options", "DENY")
		c.Header("X-XSS-Protection", "1; mode=block")
		c.Header("Strict-Transport-Security", "max-age=31536000; includeSubDomains")
		c.Header("Content-Security-Policy", "default-src 'self'")
		c.Header("Referrer-Policy", "strict-origin-when-cross-origin")
		c.Header("Permissions-Policy", "geolocation=(), microphone=(), camera=()")

		c.Next()
	}
}

// SecureRequestMiddleware validates incoming requests for security
func SecureRequestMiddleware(logger *zap.Logger) gin.HandlerFunc {
	return func(c *gin.Context) {
		// Check Content-Type for non-GET requests
		if c.Request.Method != http.MethodGet && c.Request.Method != http.MethodOptions {
			contentType := c.GetHeader("Content-Type")
			if contentType != "application/json" {
				logger.Warn("invalid content type",
					zap.String("path", c.Request.URL.Path),
					zap.String("content_type", contentType),
				)
				c.JSON(http.StatusBadRequest, gin.H{"error": "content type must be application/json"})
				c.Abort()
				return
			}
		}

		// Validate Content-Length
		contentLength := c.Request.ContentLength
		if contentLength > 1<<20 { // 1MB limit
			c.JSON(http.StatusRequestEntityTooLarge, gin.H{"error": "request too large"})
			c.Abort()
			return
		}

		c.Next()
	}
}
