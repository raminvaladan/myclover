using Clover.Core.Games;
using Xunit;

namespace Clover.ContractTests;

/// <summary>
/// The two pure rules the tournament ENGINE runs on (Tournaments Phase 3):
///   dotnet test --filter "FullyQualifiedName~TournamentEngineRulesTests"
///
/// <para>The engine itself is SQL against live rows and is proven by
/// <c>supabase/probes/games_tournaments_p3_engine_sql.sql</c>, which replays every one of its
/// statements against the real schema. What is left here is the arithmetic that decides two things
/// nobody can see until it is too late to fix: <b>where a winner goes</b> and <b>where a loser
/// finished</b>.</para>
///
/// <para>Both are worth their own file because both fail silently. A topology slip pairs the wrong two
/// people in a semifinal and looks perfectly normal until somebody who lost is playing; a placement
/// slip is invisible until Phase 4 pays it.</para>
/// </summary>
public class TournamentEngineRulesTests
{
    /* ═══════════════════════ where a winner goes ═══════════════════════ */

    /// <summary>
    /// Node (r, s) feeds (r+1, s/2); an EVEN slot lands in <c>player_a</c>, an odd one in
    /// <c>player_b</c>. Spelled out rather than computed in the assertion, because a test that
    /// re-derives the rule it is testing agrees with any implementation including a wrong one.
    /// </summary>
    [Theory]
    [InlineData(1, 0, 2, 0, true)]
    [InlineData(1, 1, 2, 0, false)]
    [InlineData(1, 2, 2, 1, true)]
    [InlineData(1, 3, 2, 1, false)]
    [InlineData(2, 0, 3, 0, true)]
    [InlineData(2, 1, 3, 0, false)]
    [InlineData(9, 510, 10, 255, true)]    // a 1024 bracket's last-but-one round
    [InlineData(9, 511, 10, 255, false)]
    public void FeedFromSendsAWinnerToTheRightSeat(int round, int slot, int toRound, int toSlot, bool intoA)
    {
        var feed = TournamentDraw.FeedFrom(round, slot);

        Assert.Equal(toRound, feed.Round);
        Assert.Equal(toSlot, feed.Slot);
        Assert.Equal(intoA, feed.IntoPlayerA);
        Assert.Equal(intoA ? "player_a" : "player_b", feed.Column);
    }

    /// <summary>
    /// The structural property the whole bracket rests on: the two nodes that feed one node are
    /// exactly the consecutive pair <c>(2s, 2s+1)</c>, and they fill DIFFERENT seats.
    ///
    /// <para>If two slots ever fed the same seat, one winner would silently overwrite the other and a
    /// player who had won their match would vanish from the tree. Checked across every round of a
    /// 1024 bracket, which is the largest the schema allows.</para>
    /// </summary>
    [Fact]
    public void EveryNodeIsFedByExactlyTwoSlotsIntoTwoDifferentSeats()
    {
        const int bracket = 1024;
        var rounds = TournamentDraw.RoundsFor(bracket);

        for (var round = 1; round < rounds; round++)
        {
            var slots = bracket >> round;
            var seats = new Dictionary<(int Round, int Slot, bool A), int>();

            for (var slot = 0; slot < slots; slot++)
            {
                var feed = TournamentDraw.FeedFrom(round, slot);

                Assert.Equal(round + 1, feed.Round);
                Assert.InRange(feed.Slot, 0, (bracket >> (round + 1)) - 1);

                var key = (feed.Round, feed.Slot, feed.IntoPlayerA);
                Assert.False(seats.ContainsKey(key),
                    $"round {round} slot {slot} collides with slot {seats.GetValueOrDefault(key)} on {feed.Column}");
                seats[key] = slot;
            }

            // Every seat of the next round is filled exactly once: two feeders per node, no gaps.
            Assert.Equal(slots, seats.Count);
        }
    }

    /// <summary>
    /// 🔒 The rule the Phase 2 draw uses to walk BYES forward is this same call — that is why it was
    /// extracted. This pins the two together: a bye in round-1 slot <c>s</c> must reach round 2 in the
    /// seat the engine would later read it from, or a bye player would disappear between the draw and
    /// the first round the engine touches.
    /// </summary>
    [Fact]
    public void TheDrawsByeAdvanceAndTheEnginesRoundAdvanceAreTheSameRule()
    {
        // An 11-player field in a 16 bracket: seeds 1–5 get byes, and 4 and 5 feed the SAME round-2
        // node — the case the Phase 0b migration wrongly claimed was impossible.
        var seedOrder = Enumerable.Range(1, 11).Select(i => $"player-{i}").ToList();
        var firstRound = TournamentDraw.FirstRound(seedOrder, 16);
        var byes = firstRound.Where(p => p.IsBye).ToList();

        Assert.Equal(5, byes.Count);

        var landings = byes
            .Select(p => TournamentDraw.FeedFrom(1, p.Slot))
            .Select(f => (f.Round, f.Slot, f.Column))
            .ToList();

        Assert.All(landings, l => Assert.Equal(2, l.Round));
        // Five byes, five distinct seats — two of them in the SAME node, which is exactly the shape
        // the corrected claim admits and the engine has to survive.
        Assert.Equal(5, landings.Distinct().Count());
        Assert.Equal(4, landings.Select(l => l.Slot).Distinct().Count());
    }

    /* ═══════════════════════ where a loser finished ═══════════════════════ */

    /// <summary>
    /// Everyone knocked out in round <c>r</c> shares <c>bracketSize / 2^r + 1</c>. The champion is 1
    /// and the loser of the final is 2, with no special case for either.
    /// </summary>
    [Theory]
    [InlineData(8, 1, 5)]      // eight-bracket, round 1: =5th
    [InlineData(8, 2, 3)]      // the two semifinal losers: =3rd
    [InlineData(8, 3, 2)]      // the final: runner-up
    [InlineData(16, 1, 9)]
    [InlineData(16, 4, 2)]
    [InlineData(1024, 1, 513)]
    [InlineData(1024, 10, 2)]
    public void PlacementIsOneWorseThanTheNumberStillAlive(int bracket, int round, int expected)
        => Assert.Equal(expected, TournamentSettings.PlacementForRoundLoser(bracket, round));

    /// <summary>
    /// 🚨 <b>Placements TIE, and Phase 4 inherits an obligation from that.</b> Both semifinal losers
    /// are 3rd, so a <c>top_4</c> split has two players at placement 3 and NOBODY at 4. Paying "the
    /// player whose placement = 4" would pay nobody and strand a quarter of the pool.
    ///
    /// <para>Pinned as a test rather than left in a comment because it is the kind of fact a later
    /// phase discovers by writing the payout code and getting it wrong.</para>
    /// </summary>
    [Fact]
    public void TwoPlayersShareThirdAndNobodyIsEverFourth()
    {
        const int bracket = 8;
        var semiLosers = TournamentSettings.PlacementForRoundLoser(bracket, 2);

        Assert.Equal(3, semiLosers);
        // There is no round whose losers are placed 4th, at any bracket size — the bands are
        // 1, 2, 3, 5, 9, 17 … and the gaps are where the ties sit.
        for (var b = 4; b <= 1024; b *= 2)
            for (var r = 1; r <= TournamentSettings.RoundsFor(b); r++)
                Assert.NotEqual(4, TournamentSettings.PlacementForRoundLoser(b, r));
    }

    /// <summary>
    /// The band is correct when the field is NOT a power of two — the case byes exist for, and the one
    /// where "bracket_size / 2^r + 1" could plausibly have been the wrong formula.
    ///
    /// <para>Exactly <c>bracketSize / 2^r</c> players come out of round <c>r</c> whether a node was
    /// played or was a bye, so the band is always "one worse than the number still alive". Checked
    /// against a count derived from the actual pairings rather than from the same arithmetic.</para>
    /// </summary>
    [Theory]
    [InlineData(6)]
    [InlineData(11)]
    [InlineData(13)]
    [InlineData(31)]
    public void TheBandMatchesTheNumberOfPlayersActuallyStillAlive(int field)
    {
        var bracket = TournamentSettings.BracketSizeFor(field);
        var seedOrder = Enumerable.Range(1, field).Select(i => $"player-{i}").ToList();
        var firstRound = TournamentDraw.FirstRound(seedOrder, bracket);

        // One winner per node, byes included — counted from the pairings, not from a power of two.
        var advancing = firstRound.Count;
        Assert.Equal(bracket / 2, advancing);
        Assert.Equal(advancing + 1, TournamentSettings.PlacementForRoundLoser(bracket, 1));

        // ...and the people that band covers are the ones who lost a real round-1 match. With `field`
        // players and `advancing` survivors, they occupy the last (field − advancing) places, which
        // is where the band starts only because a bye eliminates nobody.
        var realMatches = firstRound.Count(p => !p.IsBye);
        Assert.Equal(field - advancing, realMatches);
    }
}
