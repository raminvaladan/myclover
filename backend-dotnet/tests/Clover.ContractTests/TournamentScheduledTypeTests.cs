using Clover.Core.Games;
using Xunit;

namespace Clover.ContractTests;

/// <summary>
/// The SCHEDULED (deadline) tournament type — Tournaments Phase 6:
///   dotnet test --filter "FullyQualifiedName~TournamentScheduledTypeTests"
///
/// <para><b>What earns a file.</b> Phase 6 adds a second format, and the thing that makes it a
/// format rather than a flag is that the ALLOW-LISTS FORK: a scheduled tournament may hold 1024
/// players where a live one may not, and only a scheduled one carries a round window. Both of those
/// are decisions a creator makes about other people's time and money, so both are resolved against
/// the platform's lists rather than taken from the request — the same discipline the clock, the
/// match length and the prize split already follow.</para>
///
/// <para>🚨 <b>Every refusal is paired with an acceptance.</b> A resolver that refused everything
/// would pass a suite that only checked refusals — the lesson <see cref="TournamentSettingsTests"/>
/// wrote down when its "reads the live blob" test turned out to prove nothing without a control.</para>
/// </summary>
public class TournamentScheduledTypeTests
{
    /* ═══════════════════════ the format is a NAME, resolved ═══════════════════════ */

    [Theory]
    [InlineData("live")]
    [InlineData("scheduled")]
    public void BothFormatsAreKnown(string type)
        => Assert.True(TournamentSettings.IsKnownType(type));

    [Theory]
    [InlineData("swiss")]        // a real format — just not one this platform plays yet
    [InlineData("Live")]         // callers lower-case before asking; this asserts the contract, not the caller
    [InlineData("")]
    [InlineData(null)]
    public void AnythingElseIsNotAFormat(string? type)
        => Assert.False(TournamentSettings.IsKnownType(type));

    /* ═══════════════════════ the capacity lists fork ═══════════════════════ */

    /// <summary>
    /// 🎯 The point of the whole split: a 512-player ONE-SITTING tournament is not something this
    /// platform offers, and one shared capacity list would offer it. If this test ever goes green
    /// after somebody merges the two lists, the live type has quietly grown a format nobody designed.
    /// </summary>
    [Theory]
    [InlineData(128)]
    [InlineData(256)]
    [InlineData(512)]
    [InlineData(1024)]
    public void TheBigBracketsAreScheduledOnly(int capacity)
    {
        var s = TournamentSettings.Defaults;
        Assert.True(s.AllowsCapacity(TournamentSettings.ScheduledType, capacity));
        Assert.False(s.AllowsCapacity(TournamentSettings.LiveType, capacity));
    }

    /// <summary>The acceptance half: the sizes both formats share really are on both lists.</summary>
    [Theory]
    [InlineData(8)]
    [InlineData(16)]
    [InlineData(32)]
    [InlineData(64)]
    public void TheSmallBracketsAreOnBothLists(int capacity)
    {
        var s = TournamentSettings.Defaults;
        Assert.True(s.AllowsCapacity(TournamentSettings.LiveType, capacity));
        Assert.True(s.AllowsCapacity(TournamentSettings.ScheduledType, capacity));
    }

    /// <summary>An unknown format must not be a wider list — it falls back to the LIVE one.</summary>
    [Fact]
    public void AnUnknownFormatGetsTheLiveCapacities()
    {
        var s = TournamentSettings.Defaults;
        Assert.Equal(s.Capacities, s.CapacitiesFor("swiss"));
        Assert.Equal(s.Capacities, s.CapacitiesFor(null));
    }

    /// <summary>Every offered capacity is bracket-shaped, on both lists. Single elimination has no other shape.</summary>
    [Fact]
    public void EveryOfferedCapacityIsAPowerOfTwoInsideTheSchemaBounds()
    {
        var s = TournamentSettings.Defaults;
        foreach (var c in s.Capacities.Concat(s.ScheduledCapacities))
        {
            Assert.InRange(c, TournamentSettings.MinCapacity, TournamentSettings.MaxCapacity);
            Assert.Equal(0, c & (c - 1));
        }
    }

    /* ═══════════════════════ the round window ═══════════════════════ */

    [Theory]
    [InlineData(12)]
    [InlineData(24)]
    [InlineData(48)]
    public void TheOfferedWindowsAreAccepted(int hours)
        => Assert.True(TournamentSettings.Defaults.AllowsRoundWindow(hours));

    /// <summary>
    /// The refusals that matter. 1 hour is a live tournament with extra waiting; 72 is not on the
    /// list even though it is a perfectly sensible number, which is the whole point of an allow-list;
    /// 0 and a negative are what a broken client sends.
    /// </summary>
    [Theory]
    [InlineData(0)]
    [InlineData(-24)]
    [InlineData(1)]
    [InlineData(72)]
    [InlineData(10_000)]
    public void EverythingElseIsRefused(int hours)
        => Assert.False(TournamentSettings.Defaults.AllowsRoundWindow(hours));

    /* ═══════════════════════ reading a real blob ═══════════════════════ */

    /// <summary>
    /// An operator's blob is honoured — the acceptance half of the fallback tests below.
    /// </summary>
    [Fact]
    public void AConfiguredBlobIsRead()
    {
        var s = TournamentSettings.FromPlatform("""
            {"tournaments": {"round_window_hours": [6, 36], "scheduled_capacities": [128, 512],
                             "reminder_lead_minutes": 90}}
            """);

        Assert.Equal([6, 36], s.RoundWindowHours);
        Assert.Equal([128, 512], s.ScheduledCapacities);
        Assert.Equal(90, s.ReminderLeadMinutes);

        // …and the configured list is the whole list, not an addition to the default one.
        Assert.False(s.AllowsRoundWindow(24));
        Assert.True(s.AllowsRoundWindow(36));
    }

    /// <summary>
    /// 🔬 <b>The control.</b> Phase 6's migration seeds exactly what <c>Defaults</c> holds — the same
    /// trap <see cref="TournamentSettingsTests"/> found in Phase 1, where a reader that silently fell
    /// back would pass a test asserting the production values. So the blob above deliberately
    /// configures values that are NOT the defaults: if the reader stopped working tomorrow, that test
    /// goes red. This one only checks the other direction — that nonsense degrades rather than
    /// throwing, one field at a time.
    /// </summary>
    [Theory]
    [InlineData("""{"tournaments": {"round_window_hours": []}}""")]
    [InlineData("""{"tournaments": {"round_window_hours": [0, -5, 99999]}}""")]
    [InlineData("""{"tournaments": {"round_window_hours": "24"}}""")]
    [InlineData("""{"tournaments": {}}""")]
    [InlineData("{}")]
    [InlineData("not json at all")]
    [InlineData(null)]
    public void NonsenseFallsBackToTheDefaultWindows(string? blob)
        => Assert.Equal(TournamentSettings.DefaultRoundWindowHours,
                        TournamentSettings.FromPlatform(blob).RoundWindowHours);

    [Theory]
    [InlineData("""{"tournaments": {"scheduled_capacities": [7, 100, 3000]}}""")]   // none bracket-shaped
    [InlineData("""{"tournaments": {"scheduled_capacities": []}}""")]
    [InlineData("{}")]
    public void NonsenseFallsBackToTheDefaultScheduledCapacities(string? blob)
        => Assert.Equal(TournamentSettings.DefaultScheduledCapacities,
                        TournamentSettings.FromPlatform(blob).ScheduledCapacities);

    /// <summary>
    /// 🚨 A reminder lead of 0 would be a reminder that arrives with the forfeit, and one longer than
    /// the shortest window would fire before the round it is reminding about had opened. Both are
    /// typos, and neither is an instruction.
    /// </summary>
    [Theory]
    [InlineData(0)]
    [InlineData(-60)]
    [InlineData(1)]                                       // below MinReminderLeadMinutes
    [InlineData(TournamentSettings.MaxReminderLeadMinutes + 1)]
    public void AnUnusableReminderLeadFallsBack(int minutes)
    {
        var blob = $$$"""{"tournaments": {"reminder_lead_minutes": {{{minutes}}}}}""";
        var s = TournamentSettings.FromPlatform(blob);
        Assert.Equal(TournamentSettings.Defaults.ReminderLeadMinutes, s.ReminderLeadMinutes);
    }

    /// <summary>
    /// The lead must fit inside the shortest window the platform offers, or a "reminder" would be due
    /// before the round that schedules it exists. Stated as a property of the two defaults together,
    /// because the day somebody adds a 2-hour window is the day this becomes a live question.
    /// </summary>
    [Fact]
    public void TheReminderLeadFitsInsideTheShortestOfferedWindow()
    {
        var s = TournamentSettings.Defaults;
        var shortestWindowMinutes = s.RoundWindowHours.Min() * 60;
        Assert.True(s.ReminderLeadMinutes < shortestWindowMinutes,
            $"a {s.ReminderLeadMinutes}-minute lead does not fit inside a {shortestWindowMinutes}-minute window");
        Assert.True(TournamentSettings.MaxReminderLeadMinutes <= shortestWindowMinutes,
            "the CEILING on the lead must fit too — otherwise an operator can configure the impossible");
    }

    /* ═══════════════════════ what a scheduled event costs in wall-clock ═══════════════════════ */

    /// <summary>
    /// The arithmetic a creator is shown before committing a field to it: rounds × window. Not a
    /// business rule, but the number that makes 1024-at-48-hours visibly three weeks rather than a
    /// surprise discovered at round four — so it is pinned rather than left to a UI helper.
    /// </summary>
    [Theory]
    [InlineData(8, 12, 36)]
    [InlineData(64, 24, 144)]
    [InlineData(1024, 48, 480)]
    public void TheEventLengthIsRoundsTimesTheWindow(int bracketSize, int windowHours, int expectedHours)
        => Assert.Equal(expectedHours, TournamentSettings.RoundsFor(bracketSize) * windowHours);

    /// <summary>
    /// 🎯 The scheduled type is the one that reaches the schema's ceiling — and its deepest bracket is
    /// exactly ten rounds. If <c>MaxCapacity</c> ever moves, this is the test that notices.
    /// </summary>
    [Fact]
    public void TheDeepestOfferedBracketIsTenRounds()
    {
        var deepest = TournamentSettings.Defaults.ScheduledCapacities.Max();
        Assert.Equal(TournamentSettings.MaxCapacity, deepest);
        Assert.Equal(10, TournamentSettings.RoundsFor(deepest));
    }
}
