package router

import (
	"github.com/gin-gonic/gin"
	"github.com/yourusername/crypto-wallet-service/internal/api/handlers"
	"github.com/yourusername/crypto-wallet-service/internal/api/middleware"
	"github.com/yourusername/crypto-wallet-service/internal/config"
	"go.uber.org/zap"
)

func Setup(cfg *config.Config, handler *handlers.AuthHandler, logger *zap.Logger) *gin.Engine {
	if cfg.Server.Mode == "release" {
		gin.SetMode(gin.ReleaseMode)
	}

	r := gin.New()
	r.Use(middleware.LoggerMiddleware(logger))
	r.Use(middleware.CORSMiddleware())
	r.Use(gin.Recovery())

	// Health — public
	r.GET("/health", handler.Health)

	// همه API routes نیاز به internal key دارن
	api := r.Group("/api/v1")
	api.Use(middleware.InternalAuthMiddleware(logger))
	{
		wallets := api.Group("/wallets")
		{
			wallets.POST("", handler.CreateWallet)
			wallets.POST("/import", handler.ImportWallet)
			wallets.GET("", handler.ListWallets)
			wallets.GET("/:id/balance", handler.GetWalletBalance)
			wallets.GET("/address/:address/balance", handler.GetAddressBalance)
			wallets.GET("/address/:address/trx-transactions", handler.GetAddressTRXTransactions)
		}

		txs := api.Group("/transactions")
		{
			txs.POST("", handler.CreateTransaction)
			txs.GET("/:id", handler.GetTransaction)
		}

		// Transfer endpoints
		transfer := api.Group("/transfer")
		{
			transfer.POST("/check-balance", handler.HandleCheckBalance)
			transfer.POST("/usdt", handler.HandleTransferUSDT)
			transfer.POST("/trx", handler.HandleTransferTRX)
		}
	}

	return r
}
