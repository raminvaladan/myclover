using Clover.Api.Games;
using Clover.Api.Services;

namespace Clover.ContractTests;

/// <summary>
/// Whose clock the sweeper is watching. Match play, Phase 10.
///
/// <para><b>The rule under test is one sentence: the side ON THE CLOCK is the answerer while a double
/// is pending, and the side on roll otherwise.</b> Phase 8 established it and routed every server path
/// through <c>GameMatchService.OnClock</c> — but <see cref="MatchClockSweeper"/> reads a
/// <see cref="MatchSnapshot"/> rather than the state, so it asked <c>snapshot.Turn</c> and was missed
/// by a grep for the thing that was being fixed.</para>
///
/// <para>Both directions cost something real, which is why both are asserted rather than just the
/// "correct seat" one:</para>
/// <list type="bullet">
///   <item>doubler's reserve SMALLER ⇒ the cached deadline is already past ⇒ the sweeper flags, the
///     database refuses, the snapshot re-registers the same past deadline, and the two of them repeat
///     every 500 ms for as long as the double sits unanswered.</item>
///   <item>doubler's reserve LARGER ⇒ the answerer is never flagged on their own clock. They get their
///     opponent's bank as extra thinking time, on a match with money on it, and the once-a-minute
///     resync cannot correct it because it only fills gaps.</item>
/// </list>
/// </summary>
public class MatchClockDeadlineTests
{
    private const string Now = "2026-07-29T12:00:00.0000000+00:00";
    private static readonly DateTimeOffset At = DateTimeOffset.Parse(Now);

    /// <summary>A running match with lopsided reserves, so which seat is read is visible in the answer.</summary>
    private static MatchSnapshot Running(string turn, CubeView? cube) => new()
    {
        MatchId = "11111111-1111-4111-8111-111111111111",
        GameSlug = "backgammon",
        Status = "in_progress",
        StakeSun = 0,
        Board = "start",
        Turn = turn,
        Cube = cube,
        Clock = new MatchClockView(
            PerMoveMs: 20_000,
            PerMoveRemainingMs: 5_000,
            ReserveMsA: 120_000,
            ReserveMsB: 3_000,
            TurnStartedAt: Now,
            ServerNow: Now),
    };

    /// <summary>A double A has offered and B has not answered: <c>Turn</c> is A, the clock is B's.</summary>
    private static CubeView Pending(string offer) =>
        new(Value: 2, Owner: null, Offer: offer, Answerer: offer == "a" ? "b" : "a",
            OfferedValue: 4, CanDoubleA: false, CanDoubleB: false, Veto: "decisionPending", Crawford: false);

    [Fact]
    public void With_no_cube_the_deadline_belongs_to_the_side_on_roll()
    {
        // The behaviour every match played before Phase 8 had, and the one this must not change.
        Assert.Equal(At.AddMilliseconds(5_000 + 120_000), MatchClockSweeper.DeadlineOf(Running("a", null)));
        Assert.Equal(At.AddMilliseconds(5_000 + 3_000), MatchClockSweeper.DeadlineOf(Running("b", null)));
    }

    [Fact]
    public void With_a_double_pending_the_deadline_belongs_to_the_ANSWERER()
    {
        // A doubled and B must answer. A is still on roll — they will roll if it is taken — but it is
        // B's 3s bank that decides the flag, not A's 120s one.
        var deadline = MatchClockSweeper.DeadlineOf(Running("a", Pending("a")));
        Assert.Equal(At.AddMilliseconds(5_000 + 3_000), deadline);

        // And the mirror, which is the expensive direction: B doubled, A must answer, so the sweeper
        // must now wait for A's 120s rather than firing on B's 3s and looping.
        Assert.Equal(At.AddMilliseconds(5_000 + 120_000), MatchClockSweeper.DeadlineOf(Running("b", Pending("b"))));
    }

    [Fact]
    public void A_cube_that_nobody_has_offered_leaves_the_side_on_roll_on_the_clock()
    {
        // A cube exists on the match — it has even been turned — but there is no decision outstanding,
        // so `Answerer` is null and the ordinary rule applies. This is the state a match spends almost
        // all of its life in, and reading `Offer` instead of `Answerer` would break it.
        var owned = new CubeView(Value: 2, Owner: "b", Offer: null, Answerer: null, OfferedValue: 4,
            CanDoubleA: false, CanDoubleB: true, Veto: "none", Crawford: false);

        Assert.Equal(At.AddMilliseconds(5_000 + 3_000), MatchClockSweeper.DeadlineOf(Running("b", owned)));
    }

    [Fact]
    public void The_answerers_reserve_is_what_moves_the_deadline()
    {
        // The assertion above would still pass if DeadlineOf ignored the reserve entirely, so: change
        // only B's bank and the deadline of a double B must answer has to move by exactly that much.
        var before = MatchClockSweeper.DeadlineOf(Running("a", Pending("a")));
        var after = MatchClockSweeper.DeadlineOf(Running("a", Pending("a")) with
        {
            Clock = Running("a", Pending("a")).Clock! with { ReserveMsB = 63_000 },
        });

        Assert.Equal(TimeSpan.FromMilliseconds(60_000), after - before);
    }
}
