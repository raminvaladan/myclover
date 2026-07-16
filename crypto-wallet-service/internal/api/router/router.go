package router

import (
	"github.com/gin-gonic/gin"
	"github.com/yourusername/crypto-wallet-service/internal/api/handlers"
	"github.com/yourusername/crypto-wallet-service/internal/api/middleware"
	"github.com/yourusername/crypto-wallet-service/internal/config"
	"go.uber.org/zap"
)

func Setup(cfg *config.Config, handler *handlers.AuthHandler, guard middleware.NetworkChecker, logger *zap.Logger) *gin.Engine {
	if cfg.Server.Mode == "release" {
		gin.SetMode(gin.ReleaseMode)
	}

	r := gin.New()
	r.Use(middleware.LoggerMiddleware(logger))
	r.Use(middleware.CORSMiddleware())
	r.Use(gin.Recovery())

	// Health — public
	r.GET("/health", handler.Health)

	// Fail-safe network guard: blocks on-chain ops while the platform's active network
	// differs from the one this service bound to at startup (switch pending a restart).
	netGuard := middleware.NetworkGuardMiddleware(guard)

	// همه API routes نیاز به internal key دارن
	api := r.Group("/api/v1")
	api.Use(middleware.InternalAuthMiddleware(logger))
	{
		wallets := api.Group("/wallets")
		{
			wallets.POST("", handler.CreateWallet)
			wallets.POST("/import", handler.ImportWallet)
			wallets.GET("", handler.ListWallets)
			wallets.GET("/:id/balance", netGuard, handler.GetWalletBalance)
			wallets.GET("/address/:address/balance", netGuard, handler.GetAddressBalance)
			wallets.GET("/address/:address/trx-transactions", netGuard, handler.GetAddressTRXTransactions)
		}

		txs := api.Group("/transactions")
		{
			txs.POST("", handler.CreateTransaction)
			txs.GET("/:id", handler.GetTransaction)
		}

		// The chain's verdict on a broadcast tx — deliberately NOT under /transactions/, whose ":id"
		// wildcard already owns that level: a sibling static segment there is a routing-tree conflict
		// waiting to be a startup panic, and this service refusing to boot means no money moves at all.
		//
		// netGuard here blocks verdicts while this service is bound to a different network than the
		// platform's active one (a switch pending a restart) — the same fail-safe the transfer routes get.
		// It does NOT inspect ?network=; that is resolveAdapter's job.
		api.GET("/tx-outcome/:hash", netGuard, handler.HandleTransactionOutcome)

		// Transfer endpoints — guarded: never move funds on the wrong network.
		transfer := api.Group("/transfer")
		{
			transfer.POST("/check-balance", netGuard, handler.HandleCheckBalance)
			transfer.POST("/usdt", netGuard, handler.HandleTransferUSDT)
			transfer.POST("/trx", netGuard, handler.HandleTransferTRX)
		}
	}

	return r
}
