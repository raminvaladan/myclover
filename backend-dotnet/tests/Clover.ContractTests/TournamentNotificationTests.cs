using Clover.Core.Games;
using Xunit;

namespace Clover.ContractTests;

/// <summary>
/// The rest of the tournament notification suite — Tournaments Phase 7:
///   dotnet test --filter "FullyQualifiedName~TournamentNotificationTests"
///
/// <para><b>What earns a file.</b> Two of the three new messages describe a player's position in a
/// bracket — which round they went out in, which round they are into, how much of the field is left —
/// and every one of those numbers is derived arithmetic that reads plausibly when it is wrong. A body
/// that says "you are into the semifinal — 8 players left" is not caught by a green build, by a SQL
/// probe, or by a live run; it is caught by somebody who knows how many players a semifinal has.</para>
///
/// <para>🚨 <b>Every claim is paired with its opposite.</b> A namer that returned "the final" for
/// everything would pass a suite that only checked finals — the control discipline
/// <see cref="TournamentSettingsTests"/> wrote down.</para>
/// </summary>
public class TournamentNotificationTests
{
    /* ═══════════════════════ what a round is CALLED ═══════════════════════ */

    /// <summary>
    /// The three named depths, at every bracket size the platform offers. This is the property that
    /// makes one rule work everywhere: an 8-player and a 1024-player tournament have different numbers
    /// of rounds and both have a final, a semifinal and a quarterfinal.
    /// </summary>
    [Theory]
    [InlineData(8, 3)]
    [InlineData(16, 4)]
    [InlineData(64, 6)]
    [InlineData(1024, 10)]
    public void TheLastThreeRoundsAreNamedByDepth(int bracketSize, int rounds)
    {
        Assert.Equal(rounds, TournamentSettings.RoundsFor(bracketSize));
        Assert.Equal("the final", TournamentSettings.RoundName(rounds, rounds));
        Assert.Equal("the semifinal", TournamentSettings.RoundName(rounds - 1, rounds));
        Assert.Equal("the quarterfinal", TournamentSettings.RoundName(rounds - 2, rounds));
    }

    /// <summary>
    /// Anything earlier is named by how big the field is at that point, never by an ordinal. A player
    /// knows what "the round of 64" means; nobody knows what "round 5" means without also knowing the
    /// bracket size, which is exactly the number the name is supposed to save them looking up.
    /// </summary>
    [Theory]
    [InlineData(1024, 1, "the round of 1024")]
    [InlineData(1024, 2, "the round of 512")]
    [InlineData(1024, 7, "the round of 16")]
    [InlineData(64, 1, "the round of 64")]
    [InlineData(16, 1, "the round of 16")]
    public void EarlierRoundsAreNamedByHowManyAreInThem(int bracketSize, int round, string expected)
        => Assert.Equal(expected, TournamentSettings.RoundName(round, TournamentSettings.RoundsFor(bracketSize)));

    /// <summary>
    /// 🎯 The name has to agree with the arithmetic, or the message contradicts itself: "you are into
    /// the round of 16" must be sent to a player when 16 players are left. Checked across every
    /// offered bracket rather than at one size, because the two are computed by different code and
    /// only line up if both are right.
    /// </summary>
    [Theory]
    [InlineData(8)]
    [InlineData(16)]
    [InlineData(64)]
    [InlineData(256)]
    [InlineData(1024)]
    public void TheNameOfARoundMatchesHowManyPlayersAreInIt(int bracketSize)
    {
        var rounds = TournamentSettings.RoundsFor(bracketSize);
        for (var round = 1; round <= rounds; round++)
        {
            // Players contesting round `round` = those still alive after round-1 was played.
            var contesting = TournamentSettings.RemainingAfterRound(bracketSize, round - 1);
            var name = TournamentSettings.RoundName(round, rounds);

            var expected = contesting switch
            {
                2 => "the final",
                4 => "the semifinal",
                8 => "the quarterfinal",
                _ => $"the round of {contesting}",
            };
            Assert.Equal(expected, name);
        }
    }

    /// <summary>A four-round bracket has no round the quarterfinal rule and the "round of" rule both claim.</summary>
    [Fact]
    public void ASmallBracketNeverReachesTheRoundOfRule()
    {
        // 8 players: round 1 IS the quarterfinal, so "the round of 8" must never be produced for it.
        Assert.Equal("the quarterfinal", TournamentSettings.RoundName(1, TournamentSettings.RoundsFor(8)));
        Assert.Equal("the semifinal", TournamentSettings.RoundName(2, TournamentSettings.RoundsFor(8)));
        Assert.Equal("the final", TournamentSettings.RoundName(3, TournamentSettings.RoundsFor(8)));
    }

    /* ═══════════════════════ how many are left ═══════════════════════ */

    [Theory]
    [InlineData(64, 0, 64)]
    [InlineData(64, 1, 32)]
    [InlineData(64, 5, 2)]
    [InlineData(64, 6, 1)]
    [InlineData(4, 1, 2)]
    [InlineData(4, 2, 1)]
    public void RemainingHalvesEveryRound(int bracketSize, int round, int expected)
        => Assert.Equal(expected, TournamentSettings.RemainingAfterRound(bracketSize, round));

    /// <summary>
    /// The number in the "you advanced" message and the number in the "you were eliminated" one are two
    /// halves of the same field, and they must add up: after round r, the survivors plus everyone
    /// eliminated so far is the whole bracket.
    /// </summary>
    [Theory]
    [InlineData(8)]
    [InlineData(16)]
    [InlineData(1024)]
    public void SurvivorsAndTheEliminatedAccountForTheWholeBracket(int bracketSize)
    {
        var rounds = TournamentSettings.RoundsFor(bracketSize);
        var eliminated = 0;
        for (var round = 1; round <= rounds; round++)
        {
            // Losers in round r are exactly the survivors of round r — half of those who contested it.
            eliminated += TournamentSettings.RemainingAfterRound(bracketSize, round);
            Assert.Equal(bracketSize, TournamentSettings.RemainingAfterRound(bracketSize, round) + eliminated);
        }

        // Stated plainly as well as inductively: everybody but the champion is eliminated exactly once.
        Assert.Equal(bracketSize - 1, eliminated);
        Assert.Equal(1, TournamentSettings.RemainingAfterRound(bracketSize, rounds));
    }

    /* ═══════════════════════ the placement a round produces ═══════════════════════ */

    /// <summary>
    /// 🚨 The band, restated from the notification's side. The eliminated message names a placement,
    /// and that placement TIES: everyone knocked out in one round shares it. The message therefore has
    /// to read honestly for a whole group, which is why it says "you finished 3rd" and never
    /// "position 3 of 4".
    /// </summary>
    [Theory]
    [InlineData(4, 1, 3)]
    [InlineData(4, 2, 2)]
    [InlineData(8, 1, 5)]
    [InlineData(8, 2, 3)]
    [InlineData(8, 3, 2)]
    [InlineData(1024, 1, 513)]
    public void EliminationInARoundGivesOnePlacementToEveryoneItKnockedOut(
        int bracketSize, int round, int expected)
        => Assert.Equal(expected, TournamentSettings.PlacementForRoundLoser(bracketSize, round));

    /// <summary>
    /// 🎯 The reason the elimination message asks the BAND rather than the placement whether the place
    /// is paid. A band of n players at placement p covers places p … p+n−1, so a split naming place 4
    /// pays both players sitting at placement 3 — and a reader that asked only "does the split name 3?"
    /// would be right by accident here and wrong the moment a split names 4 but not 3.
    /// </summary>
    [Fact]
    public void ABandCoversEveryPlaceItsMembersOccupy()
    {
        // A 4-bracket: two semifinal losers, both placement 3, between them covering places 3 and 4.
        const int bracketSize = 4, round = 1;
        var placement = TournamentSettings.PlacementForRoundLoser(bracketSize, round);
        var band = TournamentSettings.RemainingAfterRound(bracketSize, round);   // 2 losers

        Assert.Equal(3, placement);
        Assert.Equal(2, band);
        Assert.Equal(4, placement + band - 1);

        // top_4 names place 4 and place 3; either one makes this band a paid one.
        var top4 = TournamentSettings.DefaultPrizeSplits["top_4"];
        Assert.Contains(top4, s => s.Place >= placement && s.Place <= placement + band - 1);

        // winner_takes_all names only place 1, and must NOT make it one. The control.
        var wta = TournamentSettings.DefaultPrizeSplits["winner_takes_all"];
        Assert.DoesNotContain(wta, s => s.Place >= placement && s.Place <= placement + band - 1);
    }
}
