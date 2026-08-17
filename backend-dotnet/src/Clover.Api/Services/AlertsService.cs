using System.Text.Json;
using Clover.Core.Data;
using Dapper;

namespace Clover.Api.Services;

/// <summary>
/// Port of NestJS <c>AlertsService</c> — a thin, best-effort wrapper over the DB alert primitives
/// (<c>raise_admin_alert</c> / <c>resolve_admin_alert</c> / <c>admin_run_alert_checks</c> /
/// <c>expire_stale_action_requests</c>). Writes to <c>admin_alerts</c> (NOT the user-facing
/// <c>notifications</c> table); the admin panel reads/acks them at /admin/alerts. Every method swallows
/// its own errors so alerting never breaks the caller (a draw, a sweep, a scheduler tick).
/// </summary>
public sealed class AlertsService(Db db, ILogger<AlertsService> logger)
{
    /// <summary>Raise (or coalesce) an admin alert. Best-effort — never throws into the caller.</summary>
    public async Task RaiseAsync(RaiseAlert a, CancellationToken ct = default)
    {
        try
        {
            await using var conn = await db.OpenAsync(ct);
            await conn.ExecuteAsync(new CommandDefinition(
                """
                select raise_admin_alert(@level, @category, @title, @detail, @data::jsonb, @dedupKey, @source)
                """,
                new
                {
                    level = a.Level,
                    category = a.Category,
                    title = a.Title,
                    detail = a.Detail,
                    data = JsonSerializer.Serialize(a.Data ?? new { }),
                    dedupKey = a.DedupKey,
                    source = a.Source,
                }, cancellationToken: ct));
        }
        catch (Exception e)
        {
            logger.LogWarning("raise_admin_alert failed: {Message}", e.Message);
        }
    }

    /// <summary>Resolve every non-resolved alert for a dedup key (the condition has cleared). Best-effort.</summary>
    public async Task ResolveAsync(string dedupKey, CancellationToken ct = default)
    {
        try
        {
            await using var conn = await db.OpenAsync(ct);
            await conn.ExecuteAsync(new CommandDefinition(
                "select resolve_admin_alert(@dedupKey)", new { dedupKey }, cancellationToken: ct));
        }
        catch (Exception e)
        {
            logger.LogWarning("resolve_admin_alert({DedupKey}) failed: {Message}", dedupKey, e.Message);
        }
    }

    /// <summary>Run the DB-derived health checks (raise/auto-resolve). Driven by the alerts scheduler.</summary>
    public async Task RunDbChecksAsync(CancellationToken ct = default)
    {
        try
        {
            await using var conn = await db.OpenAsync(ct);
            await conn.ExecuteAsync(new CommandDefinition("select admin_run_alert_checks()", cancellationToken: ct));

            // Marketplace M3 (escrow + shipping). A SEPARATE function called alongside, deliberately not
            // merged into the one above: that body is 5 KB of rules this phase did not write, and a
            // CREATE OR REPLACE on a function you did not last write is a silent revert waiting to
            // happen — it has already happened once on this database. Its own try/catch for the same
            // reason: a marketplace check that throws must not take the platform's health checks with it.
            try
            {
                await conn.ExecuteAsync(new CommandDefinition("select marketplace_run_alert_checks()", cancellationToken: ct));
            }
            catch (Exception e)
            {
                logger.LogWarning("marketplace_run_alert_checks failed: {Message}", e.Message);
            }
        }
        catch (Exception e)
        {
            logger.LogWarning("admin_run_alert_checks failed: {Message}", e.Message);
        }
    }

    /// <summary>Expire stale RBAC approval-queue rows (piggybacks on the alerts scheduler). Best-effort.</summary>
    public async Task ExpireStaleRequestsAsync(CancellationToken ct = default)
    {
        try
        {
            await using var conn = await db.OpenAsync(ct);
            await conn.ExecuteAsync(new CommandDefinition("select expire_stale_action_requests()", cancellationToken: ct));
        }
        catch (Exception e)
        {
            logger.LogWarning("expire_stale_action_requests failed: {Message}", e.Message);
        }
    }
}

/// <summary>Input for <see cref="AlertsService.RaiseAsync"/> — mirrors the NestJS <c>RaiseAlertInput</c>.</summary>
public sealed record RaiseAlert
{
    /// <summary>'info' | 'warn' | 'crit'.</summary>
    public required string Level { get; init; }

    /// <summary>'health' | 'gas' | 'treasury' | 'withdrawal' | 'payout' | 'onchain' | 'network' | 'security'.</summary>
    public required string Category { get; init; }

    public required string Title { get; init; }
    public string? Detail { get; init; }

    /// <summary>Structured payload → jsonb (defaults to <c>{}</c>).</summary>
    public object? Data { get; init; }

    /// <summary>Coalesces a recurring condition into one open row; omit for one-off event alerts.</summary>
    public string? DedupKey { get; init; }

    /// <summary>Alert origin label (NestJS default when unset = <c>backend</c>).</summary>
    public string Source { get; init; } = "backend";
}
