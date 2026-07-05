using Clover.Api.Infrastructure;
using Clover.Core.Data;
using Dapper;
using Npgsql;

namespace Clover.Api.Services;

/// <summary>
/// Port of NestJS <c>WalletService</c> — read-only wallet surface for clients that can't reach the Go
/// service directly. DB reads build their JSON in Postgres and ship verbatim (parity technique);
/// the balance endpoint blends a DB address lookup with a best-effort Go balance call.
/// </summary>
public sealed class WalletService(Db db, WalletServiceClient walletClient)
{
    // GET /wallets/me → the active wallet as a 6-key object, or literal JSON null (PostgREST .maybeSingle()).
    public async Task<string> GetMyWalletJsonAsync(string userId, CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);
        try
        {
            return await conn.ExecuteScalarAsync<string>(new CommandDefinition(
                """
                select coalesce(
                  (select json_build_object(
                     'id', w.id,
                     'deposit_address', w.deposit_address,
                     'network', w.network,
                     'coin_type', w.coin_type,
                     'is_active', w.is_active,
                     'created_at', w.created_at
                   )
                   from wallets w
                   where w.user_id = @userId::uuid and w.is_active = true
                   limit 1)::text,
                  'null')
                """,
                new { userId }, cancellationToken: ct)) ?? "null";
        }
        catch (PostgresException e)
        {
            throw new BadRequestException(e.MessageText);
        }
    }

    // GET /wallets/me/balance → { usdt_balance, trx_balance, address }. Never throws for a Go failure.
    public async Task<object> GetBalanceAsync(string userId, CancellationToken ct = default)
    {
        var address = await GetActiveDepositAddressAsync(userId, ct);
        if (address is null)
            return new { usdt_balance = 0d, trx_balance = 0d, address = (string?)null };

        var go = await walletClient.GetAddressBalanceAsync(address, userId, ct: ct);
        if (go is null)
            return new { usdt_balance = 0d, trx_balance = 0d, address };

        return new { usdt_balance = go.UsdtBalance ?? 0d, trx_balance = go.TrxBalance ?? 0d, address };
    }

    // GET /wallets/me/transactions → full rows, newest first, max 100 (bare JSON array, [] when none).
    public async Task<string> GetMyTransactionsJsonAsync(string userId, CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);
        try
        {
            return await conn.ExecuteScalarAsync<string>(new CommandDefinition(
                """
                select coalesce(json_agg(to_jsonb(t) order by t.created_at desc), '[]'::json)::text
                from (
                  select * from transactions
                  where user_id = @userId::uuid
                  order by created_at desc
                  limit 100
                ) t
                """,
                new { userId }, cancellationToken: ct)) ?? "[]";
        }
        catch (PostgresException e)
        {
            throw new BadRequestException(e.MessageText);
        }
    }

    // The active wallet's deposit address (feeds the balance call). Same filter as getMyWallet.
    private async Task<string?> GetActiveDepositAddressAsync(string userId, CancellationToken ct)
    {
        await using var conn = await db.OpenAsync(ct);
        try
        {
            return await conn.ExecuteScalarAsync<string?>(new CommandDefinition(
                "select deposit_address from wallets where user_id = @userId::uuid and is_active = true limit 1",
                new { userId }, cancellationToken: ct));
        }
        catch (PostgresException e)
        {
            throw new BadRequestException(e.MessageText);
        }
    }
}
