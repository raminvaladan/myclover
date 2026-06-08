# Crypto Wallet Service

A Go-based microservice for managing cryptocurrency wallets and transactions.

## Architecture

```
crypto-wallet-service/
├── cmd/server/           # Main application entry point
├── internal/
│   ├── api/
│   │   ├── handlers/     # HTTP request handlers
│   │   └── middleware/   # Auth, CORS, Logger middleware
│   ├── config/           # Configuration loading
│   ├── domain/           # Domain models and DTOs
│   ├── repository/       # Data access layer
│   │   └── postgres/     # PostgreSQL repository implementation
│   └── service/          # Business logic layer
├── pkg/
│   ├── crypto/           # Cryptographic utilities
│   └── blockchain/       # Blockchain client
├── migrations/           # SQL migrations
├── config.yaml           # Configuration file
├── .env.example          # Environment variables template
└── go.mod                # Go module definition
```

## Features

- **Wallet Management**: Create, list, and retrieve wallets
- **Transaction Processing**: Create withdrawals, submit to blockchain
- **Security**: ECDSA key generation, encrypted private key storage
- **REST API**: Gin-based HTTP API with JWT authentication
- **Database**: PostgreSQL with proper indexing
- **Logging**: Structured logging with Zap

## API Endpoints

| Method | Endpoint | Description |
|--------|----------|-------------|
| POST | `/api/v1/wallets` | Create a new wallet |
| GET | `/api/v1/wallets` | List user wallets |
| GET | `/api/v1/wallets/:id` | Get wallet by ID |
| POST | `/api/v1/wallets/:id/withdrawals` | Create withdrawal |
| GET | `/api/v1/wallets/:id/transactions` | List transactions |
| POST | `/api/v1/transactions/:id/submit` | Submit to blockchain |
| GET | `/api/v1/transactions/:id` | Get transaction |
| GET | `/health` | Health check |

## Getting Started

### Prerequisites

- Go 1.22+
- PostgreSQL 14+
- Redis (optional, for caching)

### Setup

1. Clone the repository
2. Copy `.env.example` to `.env` and configure
3. Copy `config.yaml` and configure
4. Set up database:

```bash
createdb wallet_db
migrate -path migrations -database "postgresql://localhost:5432/wallet_db" -up
```

5. Install dependencies:

```bash
go mod download
```

6. Run the server:

```bash
go run ./cmd/server/
```

### Encryption key storage

The wallet encryption key (`encryption.key`) and optional BIP39 passphrase can be
kept out of `config.yaml` and loaded from **Supabase Vault** at startup:

- Set `encryption.source: vault` in `config.yaml`.
- Store the values in Vault as secrets named `wallet_encryption_key` and
  (optionally) `wallet_mnemonic_passphrase`.

The key value is identical either way, so switching the source needs **no wallet
re-encryption**. The service refuses to start if no encryption key is available.
Keep a secure offline backup of the key — if it is lost, existing wallets cannot
be decrypted.

## Project Rules

- No hardcoded secrets - use `.env` files
- Use TypeScript strict mode (for other apps)
- Keep modular structure
- Production-grade code only
