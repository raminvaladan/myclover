package postgres

import (
	"context"
	"database/sql"
	"fmt"
)

// LoadVaultSecret reads a decrypted secret from Supabase Vault by name.
//
// Supabase Vault stores secrets encrypted at rest with a root key held by the
// Supabase platform (outside the SQL-accessible data), so a raw database dump
// only ever exposes ciphertext. We use it to keep the wallet encryption key off
// the application server's config file. The connecting role (postgres, via the
// session pooler) must have SELECT on vault.decrypted_secrets.
func LoadVaultSecret(ctx context.Context, db *sql.DB, name string) (string, error) {
	var secret string
	err := db.QueryRowContext(ctx,
		`SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = $1`, name,
	).Scan(&secret)
	if err == sql.ErrNoRows {
		return "", fmt.Errorf("vault secret %q not found", name)
	}
	if err != nil {
		return "", fmt.Errorf("read vault secret %q: %w", name, err)
	}
	// A present-but-empty secret is never legitimate for the values read through
	// here — an encryption key or a derivation passphrase. Returning it with a nil
	// error would let an empty string quietly stand in for the real secret.
	if secret == "" {
		return "", fmt.Errorf("vault secret %q is empty", name)
	}
	return secret, nil
}
