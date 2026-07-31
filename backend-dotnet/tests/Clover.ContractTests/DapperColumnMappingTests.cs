using System.Data;
using Dapper;
using Xunit;

namespace Clover.ContractTests;

/// <summary>
/// 🩸 <b>Dapper does not strip underscores, and a column that does not map arrives as ZERO.</b>
///   dotnet test --filter "FullyQualifiedName~DapperColumnMappingTests"
///
/// <para>Written because it cost a real bug on a real money path (2026-08-01, Tournaments Phase 3
/// deploy). <c>TournamentDrawService.SealAsync</c> selected <c>t.min_players</c> into a property
/// called <c>MinPlayers</c>. Dapper matched nothing, left it at its default <b>0</b>, and the
/// undersubscribed branch — <c>if (entrants.Count &lt; t.MinPlayers)</c> — became unreachable: a
/// two-player field against a minimum of four was <i>sealed and drawn</i> instead of being cancelled
/// and refunded in full. The same query's <c>creator_id</c> did not map either, so the host's own
/// seal button could only ever have 404'd.</para>
///
/// <para><b>Nothing caught it.</b> The build was green, 1006 unit tests were green, and the SQL probe
/// was green — because the probe replays the statements in psql, where the columns are simply
/// columns. The bug lives exactly in the seam between the SQL and the C#, and the only thing that
/// found it was running a real tournament through the deployed sweeper and reading the log line:
/// <i>"sealed: 2 entrants"</i>.</para>
///
/// <para>So this file pins the behaviour rather than the incident. <b>The rule it enforces: alias
/// every snake_case column to its property name.</b></para>
/// </summary>
public class DapperColumnMappingTests
{
    /// <summary>Shaped like the row that broke: one plain column, one snake_case one.</summary>
    private sealed class Row
    {
        public string Status { get; init; } = "";
        public int MinPlayers { get; init; }
        public string? CreatorId { get; init; }
    }

    private static Row Parse(params (string Column, Type Type, object? Value)[] columns)
    {
        var table = new DataTable();
        foreach (var (name, type, _) in columns) table.Columns.Add(name, type);
        table.Rows.Add(columns.Select(c => c.Value ?? DBNull.Value).ToArray());

        using IDataReader reader = table.CreateDataReader();
        var parser = reader.GetRowParser<Row>();
        Assert.True(reader.Read());
        return parser(reader);
    }

    /// <summary>
    /// 🚨 The failure itself, pinned. <c>min_players</c> does NOT populate <c>MinPlayers</c>, and the
    /// property is left at 0 — <b>silently</b>. No exception, no warning, no null to trip over: just a
    /// number that makes a comparison quietly false.
    ///
    /// <para>That silence is what makes this worth a test. A mapping failure that threw would have
    /// been found by the first request.</para>
    /// </summary>
    [Fact]
    public void AnUnaliasedSnakeCaseColumnSilentlyArrivesAsZero()
    {
        var row = Parse(
            ("status", typeof(string), "registration"),
            ("min_players", typeof(int), 4),
            ("creator_id", typeof(string), "a-creator"));

        // The one without an underscore maps, which is exactly why this is easy to miss: the row is
        // half-populated and looks fine in a debugger.
        Assert.Equal("registration", row.Status);

        Assert.Equal(0, row.MinPlayers);      // 🚨 the database said 4
        Assert.Null(row.CreatorId);           // 🚨 the database said "a-creator"
    }

    /// <summary>The control, and the fix: aliased, it maps. Case does not matter; the underscore does.</summary>
    [Fact]
    public void AnAliasedColumnMaps()
    {
        var row = Parse(
            ("Status", typeof(string), "registration"),
            ("MinPlayers", typeof(int), 4),
            ("creatorid", typeof(string), "a-creator"));   // case-insensitive, so this is fine

        Assert.Equal("registration", row.Status);
        Assert.Equal(4, row.MinPlayers);
        Assert.Equal("a-creator", row.CreatorId);
    }

    /// <summary>
    /// The setting that would change all of this, asserted to be OFF — so that turning it on becomes a
    /// deliberate, visible decision rather than a quiet one.
    ///
    /// <para>Turning it on globally would fix the aliasing slips and would also change how EVERY query
    /// in a money platform maps, including ones whose current behaviour nobody has re-read. Aliasing at
    /// the call site is local and obviously correct; this is neither. If a future change decides
    /// otherwise, this test is where the argument should be had.</para>
    /// </summary>
    [Fact]
    public void UnderscoreMatchingIsDeliberatelyOff()
        => Assert.False(DefaultTypeMap.MatchNamesWithUnderscores);
}
