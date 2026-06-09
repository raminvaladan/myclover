package middleware

import (
	"net/http"

	"github.com/gin-gonic/gin"
)

// NetworkChecker is satisfied by *service.NetworkGuard. Declared here as a local
// interface so this package does not import the service package.
type NetworkChecker interface {
	Mismatch() (mismatched bool, bound string, active string)
}

// NetworkGuardMiddleware blocks on-chain wallet operations (balance reads, transfers)
// whenever the platform's active network no longer matches the network this service is
// bound to — i.e. an admin switched networks but the service has not been restarted yet.
//
// Failing closed (HTTP 409) guarantees the service never serves the wrong network's data
// or moves funds on the wrong chain during the switch window. The webapp already treats a
// non-OK balance response as "no balance", so the user sees nothing rather than a stale
// testnet figure, and transfers surface the restart instruction.
func NetworkGuardMiddleware(g NetworkChecker) gin.HandlerFunc {
	return func(c *gin.Context) {
		if mismatched, bound, active := g.Mismatch(); mismatched {
			c.AbortWithStatusJSON(http.StatusConflict, gin.H{
				"error": "wallet service is bound to network '" + bound + "' but the platform switched to '" + active + "' — restart the wallet service to apply the new network",
				"code":  "network_mismatch",
			})
			return
		}
		c.Next()
	}
}
