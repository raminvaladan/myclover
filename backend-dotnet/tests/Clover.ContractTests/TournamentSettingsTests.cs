using Clover.Core.Games;
using Xunit;

namespace Clover.ContractTests;

/// <summary>
/// The tournament allow-lists (Tournaments Phase 1):
///   dotnet test --filter "FullyQualifiedName~TournamentSettingsTests"
///
/// <para><b>What is under test, and why it earns a file.</b> Every term a creator picks — the bracket
/// size, the clock, the match lengths and the division of the prize pool — is resolved against a list
/// the platform owns, never taken from the request. That is the same discipline the clock and the
/// match length already follow (<see cref="MatchSpeedPresetTests"/>, <see cref="MatchLengthTests"/>),
/// extended to the one term that divides other people's money.</para>
///
/// <para>🚨 <b>The first test is the important one.</b> <c>LiveBlob</c> below is the ACTUAL
/// <c>games_settings</c> row from production, copied verbatim. Without it, "the allow-lists come from
/// the database" is a claim about code that has only ever been fed its own defaults: a reader that
/// silently fell back to <see cref="TournamentSettings.Defaults"/> would pass every other test in
/// this file and the whole settings mechanism would be theatre. Every refusal here is paired with an
/// acceptance, because a resolver that refused everything would pass a suite that only checked
/// refusals.</para>
/// </summary>
public class TournamentSettingsTests
{
    /// <summary>
    /// The production <c>platform_settings['games_settings']</c> row, re-read from the box 2026-08-01
    /// after the Phase 3 migration added the two window knobs, verbatim. If this file and the box
    /// disagree, the box is right and this string is stale — but a test that reads a blob nobody has
    /// ever seen in production tests nothing worth knowing.
    /// </summary>
    private const string LiveBlob = """
        {"clock": {"presets": {"speed": {"reserve_seconds": 60, "per_move_seconds": 10}, "casual": {"reserve_seconds": 180, "per_move_seconds": 30}}, "reserve_seconds": 120, "per_move_seconds": 20, "grace_floor_seconds": 30, "grace_trigger_seconds": 15}, "match": {"cube": true, "lengths": [1, 3, 5, 7, 9, 11, 13, 15]}, "enabled": true, "matchmaking": {"queue_timeout_seconds": 120, "challenge_expiry_seconds": 900}, "tournaments": {"enabled": false, "rake_bps": 500, "capacities": [8, 16, 32, 64], "prize_splits": {"top_2": [{"bps": 6500, "place": 1}, {"bps": 3500, "place": 2}], "top_3": [{"bps": 5000, "place": 1}, {"bps": 3000, "place": 2}, {"bps": 2000, "place": 3}], "top_4": [{"bps": 4000, "place": 1}, {"bps": 2500, "place": 2}, {"bps": 2000, "place": 3}, {"bps": 1500, "place": 4}], "winner_takes_all": [{"bps": 10000, "place": 1}]}, "max_buy_in_sun": 0, "max_creator_fee_bps": 1000, "round_break_seconds": 60, "registration_max_days": 30, "presence_window_seconds": 300, "registration_min_minutes": 15}, "default_rake_bps": 500, "abuse_window_hours": 24, "abuse_timeout_limit": 3, "daily_stake_cap_sun": 2000000000, "abandon_matched_seconds": 300}
        """;

    /// <summary>
    /// 🔬 <b>The control, and it is the test that actually proves anything.</b>
    ///
    /// <para><see cref="ReadsTheLiveProductionBlob"/> below cannot tell a working reader from a broken
    /// one on its own, and saying so is more useful than pretending otherwise: the migration seeds
    /// exactly the values <see cref="TournamentSettings.Defaults"/> holds — deliberately, so an
    /// unconfigured platform behaves like a configured one — so a reader that silently fell back to
    /// the defaults would return the same numbers and pass. Every assertion there would be green
    /// while the settings row was never read at all.</para>
    ///
    /// <para>So this one takes the live blob, CHANGES one value away from the default, and requires
    /// the change to come back. A fallback returns 500 here and fails. Same idea as mutating a probe
    /// before trusting it: if the test cannot fail in the broken world, it is only testing itself.</para>
    /// </summary>
    [Fact]
    public void TheBlobIsActuallyRead_NotSilentlyFallenBackFrom()
    {
        var mutated = LiveBlob
            .Replace("\"rake_bps\": 500", "\"rake_bps\": 700")
            .Replace("\"capacities\": [8, 16, 32, 64]", "\"capacities\": [16, 32]")
            .Replace("\"registration_min_minutes\": 15", "\"registration_min_minutes\": 45")
            // Phase 3's two window knobs get the same treatment, for the same reason: the migration
            // seeds them at exactly the defaults, so only a value moved AWAY from the default can tell
            // a reader that works from one that never looked.
            .Replace("\"presence_window_seconds\": 300", "\"presence_window_seconds\": 420")
            .Replace("\"round_break_seconds\": 60", "\"round_break_seconds\": 90");

        // The replacements must have actually matched something, or this test degrades into a second
        // copy of the one below without anyone noticing.
        Assert.NotEqual(LiveBlob, mutated);

        var s = TournamentSettings.FromPlatform(mutated);

        Assert.Equal(700, s.RakeBps);                       // Defaults would say 500
        Assert.Equal([16, 32], s.Capacities);               // Defaults would say [8,16,32,64]
        Assert.Equal(45, s.RegistrationMinMinutes);         // Defaults would say 15
        Assert.False(s.AllowsCapacity(8));                  // ...and 8 is no longer on offer
        Assert.Equal(420, s.PresenceWindowSeconds);         // Defaults would say 300
        Assert.Equal(90, s.RoundBreakSeconds);              // Defaults would say 60
    }

    /// <summary>
    /// The real row parses without throwing and lands on the values the migration seeded.
    ///
    /// <para>⚠️ On its own this is a smoke test, not a proof — see
    /// <see cref="TheBlobIsActuallyRead_NotSilentlyFallenBackFrom"/> for why. It earns its place by
    /// catching the other failure: a production blob whose SHAPE this reader cannot handle at all
    /// (a renamed key, a string where a number belongs, a nested object that moved).</para>
    /// </summary>
    [Fact]
    public void ReadsTheLiveProductionBlob()
    {
        var s = TournamentSettings.FromPlatform(LiveBlob);

        Assert.False(s.Enabled);                       // the surface ships dark
        Assert.Equal(0, s.MaxBuyInSun);                // 🚨 the money gate
        Assert.Equal([8, 16, 32, 64], s.Capacities);
        Assert.Equal(500, s.RakeBps);
        Assert.Equal(1000, s.MaxCreatorFeeBps);
        Assert.Equal(15, s.RegistrationMinMinutes);
        Assert.Equal(30, s.RegistrationMaxDays);
        Assert.Equal(300, s.PresenceWindowSeconds);    // Phase 3: five minutes to take your seat
        Assert.Equal(60, s.RoundBreakSeconds);

        Assert.Equal(4, s.PrizeSplits.Count);
        var top3 = s.ResolvePrizeSplit("top_3");
        Assert.NotNull(top3);
        Assert.Equal([5000, 3000, 2000], top3!.Select(p => p.Bps));
        Assert.Equal([1, 2, 3], top3.Select(p => p.Place));
    }

    /// <summary>
    /// 🚨 The money gate fails CLOSED. Every other knob here falls back to something permissive; this
    /// is the one where "I could not read the setting" must never mean "so anything goes".
    /// </summary>
    [Theory]
    [InlineData("""{"tournaments":{}}""")]                          // key absent
    [InlineData("""{"tournaments":{"max_buy_in_sun":-1}}""")]        // negative
    [InlineData("""{"tournaments":{"max_buy_in_sun":0}}""")]         // explicitly closed
    [InlineData("not json at all")]                                  // unreadable
    [InlineData(null)]                                               // no row
    public void BuyInCeilingFailsClosed(string? blob)
        => Assert.Equal(0, TournamentSettings.FromPlatform(blob).MaxBuyInSun);

    /// <summary>...and opens when, and only when, an operator says a positive number.</summary>
    [Fact]
    public void BuyInCeilingOpensWhenAnOperatorRaisesIt()
        => Assert.Equal(100_000_000,
            TournamentSettings.FromPlatform("""{"tournaments":{"max_buy_in_sun":100000000}}""").MaxBuyInSun);

    /// <summary>A capacity that is not bracket-shaped is dropped; the survivors are offered.</summary>
    [Fact]
    public void KeepsOnlyPowerOfTwoCapacities()
    {
        var s = TournamentSettings.FromPlatform(
            """{"tournaments":{"capacities":[8,12,16,3,2048,64,16]}}""");

        Assert.Equal([8, 16, 64], s.Capacities);   // 12 and 3 are not powers of two, 2048 is over the bound
        Assert.True(s.AllowsCapacity(16));
        Assert.False(s.AllowsCapacity(12));
    }

    /// <summary>A configured list with nothing usable in it is a mistake, not an instruction to offer
    /// nothing — the same reading <see cref="MatchSettings.MatchLengthsFrom"/> gives an empty list.</summary>
    [Fact]
    public void AnUnusableCapacityListFallsBackRatherThanOfferingNone()
        => Assert.Equal(TournamentSettings.DefaultCapacities,
            TournamentSettings.FromPlatform("""{"tournaments":{"capacities":[7,13,99999]}}""").Capacities);

    /// <summary>
    /// A split that does not close is refused, and this is worth being strict about: 9900 bps is not
    /// "nearly all of it", it is 1% of a prize pool with no owner.
    /// </summary>
    [Theory]
    [InlineData("""{"tournaments":{"prize_splits":{"bad":[{"place":1,"bps":9900}]}}}""")]              // sums to 9900
    [InlineData("""{"tournaments":{"prize_splits":{"bad":[{"place":1,"bps":11000}]}}}""")]             // sums to 11000
    [InlineData("""{"tournaments":{"prize_splits":{"bad":[{"place":1,"bps":5000},{"place":1,"bps":5000}]}}}""")] // repeats a place
    [InlineData("""{"tournaments":{"prize_splits":{"bad":[{"place":1,"bps":0},{"place":2,"bps":10000}]}}}""")]   // a zero share
    public void RefusesASplitThatIsNotPayable(string blob)
    {
        // The whole map is unusable, so the reader falls back to the defaults — and `bad` is not among
        // them. Checking the fallback rather than a null keeps the guarantee honest: an operator's
        // typo takes the platform's own splits, never no splits at all.
        var s = TournamentSettings.FromPlatform(blob);
        Assert.Null(s.ResolvePrizeSplit("bad"));
        Assert.NotNull(s.ResolvePrizeSplit("top_3"));
    }

    /// <summary>The paired acceptance: a hand-written split that DOES close is offered.</summary>
    [Fact]
    public void AcceptsACustomSplitThatCloses()
    {
        var s = TournamentSettings.FromPlatform(
            """{"tournaments":{"prize_splits":{"half_half":[{"place":1,"bps":5000},{"place":2,"bps":5000}]}}}""");

        var split = s.ResolvePrizeSplit("HALF_HALF");   // resolved case-insensitively, like a speed name
        Assert.NotNull(split);
        Assert.Equal(10000, split!.Sum(p => p.Bps));
    }

    [Fact]
    public void AnUnknownSplitNameIsRefusedRatherThanGuessed()
    {
        var s = TournamentSettings.FromPlatform(LiveBlob);
        Assert.Null(s.ResolvePrizeSplit("top_9"));
        Assert.Null(s.ResolvePrizeSplit(""));
        Assert.Null(s.ResolvePrizeSplit(null));
    }

    /* ───────────────────────── the bracket, and the byes ───────────────────────── */

    /// <summary>
    /// 🎯 The rule the whole "no refunds for people who paid" decision rests on:
    /// <b>the smallest power of two ≥ entries</b>, never the largest ≤.
    /// </summary>
    [Theory]
    [InlineData(2, 2)]
    [InlineData(5, 8)]
    [InlineData(8, 8)]
    [InlineData(13, 16)]     // Ramin's case: a 16 bracket with 3 byes, nobody turned away
    [InlineData(31, 32)]     // the variant that trims would have refused 15 payers here
    [InlineData(513, 1024)]
    public void BracketIsTheSmallestPowerOfTwoAtLeastTheField(int entries, int expected)
        => Assert.Equal(expected, TournamentSettings.BracketSizeFor(entries));

    /// <summary>
    /// The structural guarantee, stated correctly: byes are always fewer than the round-1 slots, so
    /// <b>no round-1 node is ever empty</b> — there are no phantom matches at any field size.
    ///
    /// <para>🩸 This test used to be called <c>ByesAlwaysFitInRoundOneWithoutTwoEverMeeting</c>, and
    /// both it and the Phase 0b migration claimed that two byes can never meet in round two. That
    /// part was <b>wrong</b> — see <c>TournamentDrawTests.TwoByesCanMeetInRoundTwo</c> for the
    /// counterexample. The assertion below never checked it; only the name did, which is the worst
    /// place for a false claim to live.</para>
    /// </summary>
    [Fact]
    public void ByesAlwaysFitInRoundOneSoNoNodeIsEverEmpty()
    {
        for (var n = TournamentSettings.MinCapacity; n <= TournamentSettings.MaxCapacity; n++)
        {
            var b = TournamentSettings.BracketSizeFor(n);
            Assert.True(b >= n, $"bracket {b} smaller than the field {n}");
            Assert.Equal(0, b & (b - 1));                       // a power of two
            Assert.True(b - n < b / 2, $"field {n}: {b - n} byes into {b / 2} round-1 slots");
        }
    }

    /// <summary>A split may pay at most half the field: paying someone knocked out in round one turns
    /// a tournament into a partial refund with extra steps.</summary>
    [Theory]
    [InlineData(8, 4)]
    [InlineData(16, 8)]
    [InlineData(64, 32)]
    public void PaidPlacesNeverExceedHalfTheField(int capacity, int expected)
        => Assert.Equal(expected, TournamentSettings.MaxPaidPlaces(capacity));

    [Theory]
    [InlineData(8, 3)]
    [InlineData(16, 4)]
    [InlineData(1024, 10)]
    public void RoundsForKnowsHowDeepABracketIs(int bracket, int rounds)
        => Assert.Equal(rounds, TournamentSettings.RoundsFor(bracket));

    /* ───────────────────────── the ladder ───────────────────────── */

    /// <summary>
    /// The ladder is named by DEPTH, not by round number, so one description reads correctly at every
    /// field size. This is the test that would catch someone "simplifying" it into round indexes.
    /// </summary>
    [Fact]
    public void TheLadderReadsTheSameAtEveryFieldSize()
    {
        var ladder = new TournamentSettings.Ladder(Final: 11, Semi: 7, Quarter: 5, Default: 3);

        // a 16-player bracket: 4 rounds
        Assert.Equal(3, TournamentSettings.ResolveRound(ladder, round: 1, rounds: 4));
        Assert.Equal(5, TournamentSettings.ResolveRound(ladder, round: 2, rounds: 4));
        Assert.Equal(7, TournamentSettings.ResolveRound(ladder, round: 3, rounds: 4));
        Assert.Equal(11, TournamentSettings.ResolveRound(ladder, round: 4, rounds: 4));

        // a 4-player bracket: 2 rounds. The final and the semi are still the final and the semi, and
        // the quarter rung is simply never reached — which is the whole point of naming by depth.
        Assert.Equal(7, TournamentSettings.ResolveRound(ladder, round: 1, rounds: 2));
        Assert.Equal(11, TournamentSettings.ResolveRound(ladder, round: 2, rounds: 2));
    }
}
