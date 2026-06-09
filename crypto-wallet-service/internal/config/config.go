package config

import (
	"fmt"
	"log"
	"time"

	"github.com/spf13/viper"
)

// Config holds all application configuration.
type Config struct {
	Server   ServerConfig
	Database DatabaseConfig
	Redis    RedisConfig
	Security SecurityConfig
	Tron     TronConfig
}

type ServerConfig struct {
	Port int
	Mode string
}

type DatabaseConfig struct {
	Host            string
	Port            string
	User            string
	Password        string
	DBName          string
	SSLMode         string
	MaxOpenConns    int
	MaxIdleConns    int
	ConnMaxLifetime time.Duration
}

// DSN returns a PostgreSQL connection string for Supabase.
func (d DatabaseConfig) DSN() string {
	return fmt.Sprintf(
		"host=%s port=%s user=%s password=%s dbname=%s sslmode=%s",
		d.Host, d.Port, d.User, d.Password, d.DBName, d.SSLMode,
	)
}

type RedisConfig struct {
	Host     string
	Port     string
	Password string
	DB       int
}

type SecurityConfig struct {
	JWTSecret          string
	JWTExpiry          time.Duration
	EncryptionKey      string
	MnemonicPassphrase string
	Source             string // "vault" → load EncryptionKey/MnemonicPassphrase from Supabase Vault at startup
}

type TronConfig struct {
	Network       string
	RPCURL        string
	APIKey        string
	USDTContract  string
	Confirmations int
}

const MainnetUSDTContract = "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t"
const NileUSDTContract = "TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf"

// TronGrid full-node endpoints per network (mirror pkg/tron's constants).
const MainnetRPCURL = "https://api.trongrid.io"
const NileRPCURL = "https://nile.trongrid.io"

// ApplyNetwork overrides the TRON node + USDT contract + network label to match the
// given network code ("nile" | "mainnet"). The wallet service calls this at startup
// with the admin flag (platform_settings.current_network) so flipping the network on
// /admin/network takes effect on this service's next restart. APIKey + Confirmations
// are preserved.
func (c *Config) ApplyNetwork(network string) {
	switch network {
	case "mainnet":
		c.Tron.Network = "mainnet"
		c.Tron.RPCURL = MainnetRPCURL
		c.Tron.USDTContract = MainnetUSDTContract
	default:
		c.Tron.Network = "nile"
		c.Tron.RPCURL = NileRPCURL
		c.Tron.USDTContract = NileUSDTContract
	}
}

// Load reads configuration from config.yaml and environment variables.
func Load() *Config {
	viper.SetConfigName("config")
	viper.SetConfigType("yaml")
	viper.AddConfigPath(".")
	viper.AutomaticEnv()

	if err := viper.ReadInConfig(); err != nil {
		log.Println("config.yaml not found, using environment variables")
	}

	cfg := &Config{
		Server: ServerConfig{
			Port: viper.GetInt("server.port"),
			Mode: viper.GetString("server.mode"),
		},
		Database: DatabaseConfig{
			Host:            viper.GetString("database.host"),
			Port:            viper.GetString("database.port"),
			User:            viper.GetString("database.user"),
			Password:        viper.GetString("database.password"),
			DBName:          viper.GetString("database.dbname"),
			SSLMode:         viper.GetString("database.sslmode"),
			MaxOpenConns:    viper.GetInt("database.max_open_conns"),
			MaxIdleConns:    viper.GetInt("database.max_idle_conns"),
			ConnMaxLifetime: viper.GetDuration("database.conn_max_lifetime"),
		},
		Redis: RedisConfig{
			Host:     viper.GetString("redis.host"),
			Port:     viper.GetString("redis.port"),
			Password: viper.GetString("redis.password"),
			DB:       viper.GetInt("redis.db"),
		},
		Security: SecurityConfig{
			JWTSecret:          viper.GetString("jwt.secret"),
			JWTExpiry:          viper.GetDuration("jwt.expiry"),
			EncryptionKey:      viper.GetString("encryption.key"),
			MnemonicPassphrase: viper.GetString("encryption.mnemonic_passphrase"),
			Source:             viper.GetString("encryption.source"),
		},
		Tron: TronConfig{
			Network:       viper.GetString("tron.network"),
			RPCURL:        viper.GetString("tron.rpc_url"),
			APIKey:        viper.GetString("tron.api_key"),
			USDTContract:  viper.GetString("tron.usdt_contract"),
			Confirmations: viper.GetInt("tron.confirmations"),
		},
	}

	if cfg.Tron.Confirmations == 0 {
		cfg.Tron.Confirmations = 19
	}
	if cfg.Tron.USDTContract == "" {
		if cfg.Tron.Network == "mainnet" {
			cfg.Tron.USDTContract = MainnetUSDTContract
		} else {
			cfg.Tron.USDTContract = NileUSDTContract
		}
	}

	return cfg
}

