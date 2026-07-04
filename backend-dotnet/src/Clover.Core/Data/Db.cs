using Npgsql;

namespace Clover.Core.Data;

/// <summary>
/// Thin accessor over a pooled <see cref="NpgsqlDataSource"/>. Dapper queries run on the connections
/// it opens. Today the data source points at the Supabase Postgres (session pooler); when/if the DB
/// moves local this is a connection-string change only — no call-site changes.
/// </summary>
public sealed class Db(NpgsqlDataSource dataSource)
{
    public NpgsqlDataSource DataSource => dataSource;

    /// <summary>Opens a pooled connection. Caller disposes (use <c>await using</c>).</summary>
    public ValueTask<NpgsqlConnection> OpenAsync(CancellationToken ct = default)
        => dataSource.OpenConnectionAsync(ct);
}
