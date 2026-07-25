using Clover.Core.Games;
using Clover.Core.Games.Backgammon;
using Xunit;

namespace Clover.ContractTests;

/// <summary>
/// The match clock (Games Phase 3):
///   dotnet test --filter "FullyQualifiedName~MatchClockTests"
///
/// <para>This is the only thing in the system that takes a game away from someone who has not lost it on
/// the board, so it gets tested the way the rules engine does — at the boundary, from both seats, and
/// with the awkward cases stated as their own facts rather than assumed.</para>
///
/// <para>Every test can name an exact instant because <see cref="MatchClock"/> never reads a clock of its
/// own. "Flagged by one millisecond" and "acted with one millisecond left" are two ordinary assertions
/// here; against a type that called <c>UtcNow</c> internally they would be a sleep and a hope.</para>
/// </summary>
public class MatchClockTests
{
    private static readonly DateTimeOffset T0 = new(2026, 7, 25, 12, 0, 0, TimeSpan.Zero);

    public static TheoryData<Side> Sides => new() { Side.A, Side.B };

    private static MatchClock Fresh(int perMoveMs = 20_000, long reserveMs = 120_000)
        => MatchClock.Start(perMoveMs, reserveMs, T0);

    /* ════════════════════════ the grace floor (Phase 6) ════════════════════════ */
    //
    // The one kindness in a policy whose whole point is that only the clock takes a game away. It has to
    // be exactly bounded, because every millisecond of it is a millisecond the opponent waits — so these
    // tests pin both halves: that it rescues the case it is for, and that it cannot be milked.

    [Theory]
    [MemberData(nameof(Sides))]
    public void A_drop_with_almost_no_reserve_left_can_arm_the_grace(Side side)
    {
        var clock = Fresh(reserveMs: 10_000);
        Assert.True(clock.CanArmGrace(side, side, T0, triggerMs: 15_000));
    }

    [Theory]
    [MemberData(nameof(Sides))]
    public void A_drop_with_a_healthy_reserve_does_not_spend_it(Side side)
    {
        // A player with two minutes banked does not need thirty seconds, and handing it over anyway
        // would turn a rescue into a routine extension — and burn the match's one grace on nothing.
        var clock = Fresh(reserveMs: 120_000);
        Assert.False(clock.CanArmGrace(side, side, T0, triggerMs: 15_000));
    }

    [Fact]
    public void Dropping_on_the_opponents_turn_does_not_spend_the_grace()
    {
        // Nothing is at risk: the clock of a player who is not on roll is not running. Arming here
        // would consume the entitlement at a moment that could not have cost them anything.
        var clock = Fresh(reserveMs: 5_000);
        Assert.False(clock.CanArmGrace(Side.B, onRoll: Side.A, T0, triggerMs: 15_000));
    }

    [Fact]
    public void The_grace_pushes_the_deadline_out_and_only_forward()
    {
        var clock = Fresh(reserveMs: 5_000);                       // normally flags at T0 + 25s
        var armed = clock.ArmGrace(T0, floorMs: 30_000);           // floor to T0 + 30s

        Assert.Equal(T0.AddSeconds(30), armed.DeadlineFor(Side.A));
        Assert.False(armed.HasFlagged(Side.A, T0.AddSeconds(29.9)));
        Assert.True(armed.HasFlagged(Side.A, T0.AddSeconds(30.1)));
    }

    [Fact]
    public void A_grace_shorter_than_the_clock_already_allows_never_shortens_it()
    {
        // `DeadlineFor` takes the LATER of the two. If a floor could pull a deadline in, arming it would
        // be a way to flag an opponent early — the exact opposite of what it is for.
        var clock = Fresh(reserveMs: 120_000);                     // flags at T0 + 140s
        var armed = clock.ArmGrace(T0, floorMs: 30_000);

        Assert.Equal(clock.DeadlineFor(Side.A), armed.DeadlineFor(Side.A));
    }

    [Fact]
    public void The_grace_is_spent_once_per_match_and_cannot_be_re_armed()
    {
        // Otherwise a player losing on time drops, gets thirty seconds, reconnects, drops again — an
        // extension available on demand to precisely the person who should not have one.
        var armed = Fresh(reserveMs: 5_000).ArmGrace(T0, floorMs: 30_000);

        Assert.True(armed.GraceUsed);
        Assert.False(armed.CanArmGrace(Side.A, Side.A, T0.AddSeconds(31), triggerMs: 15_000));
    }

    [Fact]
    public void An_expired_grace_still_counts_as_spent()
    {
        // The floor EXPIRES; the entitlement does not. Reading "grace is over" off a past timestamp is
        // exactly how a once-per-match rule becomes once-per-drop.
        var armed = Fresh(reserveMs: 5_000).ArmGrace(T0, floorMs: 30_000);
        var later = T0.AddMinutes(5);

        Assert.Equal(0, armed.GraceRemainingMs(later));
        Assert.False(armed.CanArmGrace(Side.A, Side.A, later, triggerMs: 15_000));
    }

    [Fact]
    public void The_grace_survives_a_round_trip_through_the_stored_clock()
    {
        // A match in flight is read back from jsonb on every single action, so a floor that did not
        // persist would silently protect nobody.
        var armed = Fresh(reserveMs: 5_000).ArmGrace(T0, floorMs: 30_000);
        var read = MatchClock.FromJson(armed.ToJson());

        Assert.NotNull(read);
        Assert.True(read!.GraceUsed);
        Assert.Equal(armed.GraceUntil, read.GraceUntil);
        Assert.Equal(armed.DeadlineFor(Side.A), read.DeadlineFor(Side.A));
    }

    [Fact]
    public void A_clock_written_before_Phase_6_reads_back_with_its_grace_still_available()
    {
        // A match that was mid-game across the deploy has a v1 clock with no grace fields at all. It
        // must not read as "already used" — that would quietly deny the floor to exactly the players
        // whose connection the deploy just interrupted.
        var v1 = """{"v":1,"perMoveMs":20000,"reserveMsA":5000,"reserveMsB":5000,"turnStartedAt":"2026-07-25T12:00:00.0000000+00:00"}""";
        var read = MatchClock.FromJson(v1);

        Assert.NotNull(read);
        Assert.False(read!.GraceUsed);
        Assert.Null(read.GraceUntil);
        Assert.True(read.CanArmGrace(Side.A, Side.A, T0, triggerMs: 15_000));
    }

    /* ════════════════════════ the per-move budget ════════════════════════ */

    [Theory]
    [MemberData(nameof(Sides))]
    public void A_fresh_turn_has_the_whole_per_move_budget(Side side)
    {
        var clock = Fresh();
        Assert.Equal(20_000, clock.PerMoveRemainingMs(T0));
        Assert.Equal(120_000, clock.ReserveRemainingMs(side, side, T0));
    }

    [Fact]
    public void The_per_move_budget_counts_down_and_stops_at_zero()
    {
        var clock = Fresh();
        Assert.Equal(15_000, clock.PerMoveRemainingMs(T0.AddSeconds(5)));
        Assert.Equal(0, clock.PerMoveRemainingMs(T0.AddSeconds(20)));
        // Not negative. A "remaining" that goes below zero is a second way to say "flagged", and two
        // representations of one fact is how one of them ends up unchecked.
        Assert.Equal(0, clock.PerMoveRemainingMs(T0.AddSeconds(90)));
    }

    [Theory]
    [MemberData(nameof(Sides))]
    public void Ordinary_play_never_touches_the_reserve(Side side)
    {
        var clock = Fresh();
        // Nineteen seconds of a twenty-second budget: fast enough, so the bank is untouched.
        Assert.Equal(120_000, clock.ReserveRemainingMs(side, side, T0.AddSeconds(19)));
        Assert.Equal(120_000, clock.EndTurn(side, T0.AddSeconds(19)).Reserve(side));
    }

    [Theory]
    [MemberData(nameof(Sides))]
    public void Overtime_comes_out_of_the_reserve(Side side)
    {
        var after = Fresh().EndTurn(side, T0.AddSeconds(35));   // 20s free + 15s over
        Assert.Equal(105_000, after.Reserve(side));
        Assert.Equal(120_000, after.Reserve(side.Opponent()));  // the other bank is untouched
        Assert.Equal(T0.AddSeconds(35), after.TurnStartedAt);   // and the next turn starts now
    }

    [Theory]
    [MemberData(nameof(Sides))]
    public void Only_the_side_on_roll_is_spending(Side onRoll)
    {
        var clock = Fresh();
        var waiting = onRoll.Opponent();
        // Half a minute into a twenty-second turn: the mover is ten seconds into their bank, and the
        // player sitting there watching has lost nothing. Charging both is the classic version of this
        // bug and it is invisible until someone loses a game they were not playing.
        Assert.Equal(110_000, clock.ReserveRemainingMs(onRoll, onRoll, T0.AddSeconds(30)));
        Assert.Equal(120_000, clock.ReserveRemainingMs(waiting, onRoll, T0.AddSeconds(30)));
    }

    /* ════════════════════════ flagging ════════════════════════ */

    [Theory]
    [MemberData(nameof(Sides))]
    public void The_deadline_is_the_budget_plus_the_bank(Side side)
        => Assert.Equal(T0.AddSeconds(140), Fresh().DeadlineFor(side));

    [Theory]
    [MemberData(nameof(Sides))]
    public void One_millisecond_either_side_of_the_deadline_decides_the_game(Side side)
    {
        var clock = Fresh();
        Assert.False(clock.HasFlagged(side, T0.AddSeconds(140)));                    // exactly on it: safe
        Assert.False(clock.HasFlagged(side, T0.AddSeconds(140).AddMilliseconds(-1)));
        Assert.True(clock.HasFlagged(side, T0.AddSeconds(140).AddMilliseconds(1)));
    }

    [Theory]
    [MemberData(nameof(Sides))]
    public void A_drained_reserve_leaves_only_the_per_move_budget(Side side)
    {
        var clock = Fresh().WithReserve(side, 0);
        Assert.Equal(T0.AddSeconds(20), clock.DeadlineFor(side));
        Assert.False(clock.HasFlagged(side, T0.AddSeconds(20)));
        Assert.True(clock.HasFlagged(side, T0.AddSeconds(20).AddMilliseconds(1)));
    }

    [Theory]
    [MemberData(nameof(Sides))]
    public void The_reserve_floors_at_zero_rather_than_going_negative(Side side)
    {
        // Wildly over: an hour on a twenty-second turn with a two-minute bank.
        var after = Fresh().EndTurn(side, T0.AddHours(1));
        Assert.Equal(0, after.Reserve(side));
        Assert.Equal(0, after.ReserveRemainingMs(side, side, after.TurnStartedAt));
    }

    /* ════════════════════════ storage ════════════════════════ */

    [Fact]
    public void Round_trips_through_json()
    {
        var clock = Fresh().WithReserve(Side.A, 97_531).EndTurn(Side.B, T0.AddSeconds(42));
        var back = MatchClock.FromJson(clock.ToJson());

        Assert.NotNull(back);
        Assert.Equal(clock.PerMoveMs, back.PerMoveMs);
        Assert.Equal(clock.ReserveMsA, back.ReserveMsA);
        Assert.Equal(clock.ReserveMsB, back.ReserveMsB);
        // To the millisecond: the deadline is computed from this, so a serializer that rounded to the
        // second would move the moment a game is lost by up to a second in the loser's favour.
        Assert.Equal(clock.TurnStartedAt.ToUniversalTime(), back.TurnStartedAt.ToUniversalTime());
    }

    [Fact]
    public void The_stored_instant_is_utc_whatever_the_machine_thinks()
    {
        var local = new DateTimeOffset(2026, 7, 25, 12, 0, 0, new TimeSpan(3, 30, 0));
        var back = MatchClock.FromJson(MatchClock.Start(20_000, 120_000, local).ToJson());
        Assert.NotNull(back);
        Assert.Equal(TimeSpan.Zero, back.TurnStartedAt.Offset);
        Assert.Equal(local.ToUniversalTime(), back.TurnStartedAt);
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("{}")]
    [InlineData("not json at all")]
    [InlineData("""{"v":1,"perMoveMs":0,"reserveMsA":1,"reserveMsB":1,"turnStartedAt":"2026-07-25T12:00:00Z"}""")]
    [InlineData("""{"v":1,"perMoveMs":20000,"reserveMsA":1,"reserveMsB":1,"turnStartedAt":"whenever"}""")]
    public void An_unreadable_clock_is_null_and_never_a_fresh_one(string? json)
        // The tempting default is "start them again on a full clock". That hands two free minutes to
        // anyone who can corrupt the row, so an unreadable clock is reported and the caller decides.
        => Assert.Null(MatchClock.FromJson(json));
}
