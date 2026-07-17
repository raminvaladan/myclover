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
	// Before anything reads a body. Every handler binds JSON by reading to EOF, and this is the process
	// that holds the wallet keys — see BodyLimitMiddleware for why it is not the SecureRequestMiddleware
	// that has been sitting in this package unmounted since the review that asked for it.
	r.Use(middleware.BodyLimitMiddleware())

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
			// Read-only: quotes the chain's own fee, moves nothing. netGuard anyway — a quote from the
			// wrong network is a wrong quote.
			transfer.GET("/estimate-fee", netGuard, handler.HandleEstimateFee)
		}
	}

	return r
}
