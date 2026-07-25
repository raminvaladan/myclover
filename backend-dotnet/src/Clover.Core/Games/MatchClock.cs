using System.Globalization;
using System.Text.Json;
using Clover.Core.Games.Backgammon;

namespace Clover.Core.Games;

/// <summary>
/// The match clock, and the only thing in this system allowed to decide that a player has run out of
/// time. Pure and immutable, exactly like the rules engine: given a clock, a seat and an instant it
/// returns a new clock, and it reads no wall clock of its own.
///
/// <para><b>Why it takes <c>now</c> as a parameter instead of calling <c>DateTimeOffset.UtcNow</c>.</b>
/// A clock that reads the time itself cannot be tested at the boundary — and the boundary is the
/// entire product here, because the one thing this type does is take a game away from someone. Every
/// method is a function of its arguments, so "you flagged with 1ms left" and "you flagged by 1ms" are
/// both ordinary unit tests rather than a sleep and a prayer.</para>
///
/// <para><b>The model: a per-move budget plus a reserve bank.</b> The side on roll gets
/// <see cref="PerMoveMs"/> for the whole turn — rolling and moving together, because a turn is one
/// decision and splitting the budget across its two halves only punishes a slow connection. Whatever
/// they spend beyond that comes out of their reserve. The reserve never refills, so a game always
/// terminates; the per-move budget always does, so ordinary play never touches the reserve at all.</para>
///
/// <para><see cref="Side"/> here is a SEAT, not a colour: A is <c>game_matches.player_a</c>. That is
/// why a game-agnostic clock can name its two sides with the backgammon engine's enum — the letters
/// come from the match schema, which chess will share.</para>
/// </summary>
public sealed record MatchClock
{
    /// <summary>
    /// Bumped if the serialized shape changes, so a match in flight during a deploy is still readable.
    /// v2 added the grace floor; a v1 clock reads back with no grace armed and none used, which is
    /// exactly right — a match that predates the feature has not consumed it.
    /// </summary>
    public const int Version = 2;

    /// <summary>The free budget for one turn, before the reserve is touched.</summary>
    public required int PerMoveMs { get; init; }
    public required long ReserveMsA { get; init; }
    public required long ReserveMsB { get; init; }

    /// <summary>
    /// The reconnection floor: the earliest instant the side on roll may be flagged, regardless of what
    /// their reserve says. Null unless it has been armed. Games Phase 6.
    /// </summary>
    public DateTimeOffset? GraceUntil { get; init; }

    /// <summary>
    /// Whether this match has spent its one grace. Separate from <see cref="GraceUntil"/> because the
    /// floor EXPIRES and the entitlement does not — reading "grace is over" off a past timestamp would
    /// hand out a fresh 30 seconds on every subsequent drop, which is precisely the exploit the
    /// once-per-match rule exists to prevent.
    /// </summary>
    public bool GraceUsed { get; init; }

    /// <summary>
    /// When the side now on roll received the turn. Server time, always — the client's clock is a
    /// display, and a claim about how long something took that came from the browser is a claim by an
    /// interested party.
    /// </summary>
    public required DateTimeOffset TurnStartedAt { get; init; }

    public static MatchClock Start(int perMoveMs, long reserveMs, DateTimeOffset now) => new()
    {
        PerMoveMs = perMoveMs,
        ReserveMsA = reserveMs,
        ReserveMsB = reserveMs,
        TurnStartedAt = now,
    };

    public long Reserve(Side side) => side == Side.A ? ReserveMsA : ReserveMsB;

    public MatchClock WithReserve(Side side, long ms) => side == Side.A
        ? this with { ReserveMsA = ms }
        : this with { ReserveMsB = ms };

    /// <summary>
    /// The instant <paramref name="side"/> runs out, if they are the side on roll and never act — or
    /// the end of the grace floor, whichever is later.
    ///
    /// <para>The floor is applied HERE rather than at each call site, so every path that can flag a
    /// player asks the same question: the sweeper, the mutation guard, and the resync all read this one
    /// method. A grace honoured by only some of them would be a grace that depends on who looked first.</para>
    /// </summary>
    public DateTimeOffset DeadlineFor(Side side)
    {
        var normal = TurnStartedAt.AddMilliseconds(PerMoveMs + Math.Max(0, Reserve(side)));
        return GraceUntil is { } floor && floor > normal ? floor : normal;
    }

    /// <summary>
    /// May this match still spend its grace on <paramref name="side"/>?
    ///
    /// <para>Two conditions, and both matter. The player must be the one ON ROLL — a disconnect during
    /// the opponent's turn puts nothing at risk, and arming the floor then would burn the match's one
    /// grace on a moment that could not have cost anybody anything. And their reserve must already be
    /// under <paramref name="triggerMs"/>: a player with two minutes banked does not need thirty
    /// seconds, and handing it to them anyway would make the floor a routine extension rather than a
    /// rescue.</para>
    /// </summary>
    public bool CanArmGrace(Side side, Side onRoll, DateTimeOffset now, int triggerMs)
        => !GraceUsed && side == onRoll && ReserveRemainingMs(side, onRoll, now) < triggerMs;

    /// <summary>
    /// Spend the grace: no flag before <paramref name="now"/> + <paramref name="floorMs"/>.
    ///
    /// <para>Marked used in the same operation that arms it, so a player who drops, returns, and drops
    /// again gets the floor once — which is what makes it kind to a flaky connection without being an
    /// extra half-minute available on demand to anyone losing on time.</para>
    /// </summary>
    public MatchClock ArmGrace(DateTimeOffset now, int floorMs)
        => this with { GraceUntil = now.AddMilliseconds(Math.Max(0, floorMs)), GraceUsed = true };

    /// <summary>Milliseconds of grace still protecting the side on roll, for the UI. 0 when none is active.</summary>
    public long GraceRemainingMs(DateTimeOffset now)
        => GraceUntil is { } floor && floor > now ? (long)(floor - now).TotalMilliseconds : 0;

    /// <summary>Milliseconds left in the per-move budget — the number the UI counts down. Never negative.</summary>
    public long PerMoveRemainingMs(DateTimeOffset now)
        => Math.Max(0, PerMoveMs - (long)(now - TurnStartedAt).TotalMilliseconds);

    /// <summary>
    /// Reserve left for <paramref name="side"/> right now. Only the side ON ROLL is spending: the other
    /// player's bank is whatever it was when they handed the turn over. Taking <paramref name="onRoll"/>
    /// explicitly means a caller cannot accidentally draw down both clocks at once, which is what a
    /// "just subtract the elapsed time" version does to the player who is sitting there waiting.
    /// </summary>
    public long ReserveRemainingMs(Side side, Side onRoll, DateTimeOffset now)
        => side == onRoll ? Math.Max(0, Reserve(side) - Overflow(now)) : Math.Max(0, Reserve(side));

    /// <summary>Has the side on roll run out of both budget and reserve?</summary>
    public bool HasFlagged(Side side, DateTimeOffset now) => now > DeadlineFor(side);

    /// <summary>
    /// Hand the turn over. Whatever <paramref name="mover"/> spent beyond the per-move budget is taken
    /// out of their reserve, and the new turn's stopwatch starts at <paramref name="now"/>.
    ///
    /// <para>The reserve is floored at zero rather than allowed to go negative. A negative reserve would
    /// be a second, silent way to represent "flagged" — and two representations of the same fact is how
    /// one of them ends up not being checked.</para>
    /// </summary>
    public MatchClock EndTurn(Side mover, DateTimeOffset now)
        => WithReserve(mover, Math.Max(0, Reserve(mover) - Overflow(now))) with { TurnStartedAt = now };

    /// <summary>Milliseconds spent on the current turn beyond the free per-move budget.</summary>
    private long Overflow(DateTimeOffset now)
        => Math.Max(0, (long)(now - TurnStartedAt).TotalMilliseconds - PerMoveMs);

    /* ───────────────────────── persistence ───────────────────────── */

    /// <summary>
    /// The <c>game_matches.clock</c> jsonb. Integers and an ISO-8601 UTC instant — no floats, no local
    /// time, nothing a different machine would read differently.
    /// </summary>
    public string ToJson() => GameJson.Serialize(new ClockDto(
        Version, PerMoveMs, ReserveMsA, ReserveMsB,
        TurnStartedAt.ToUniversalTime().ToString("O", CultureInfo.InvariantCulture),
        GraceUntil?.ToUniversalTime().ToString("O", CultureInfo.InvariantCulture),
        GraceUsed));

    /// <summary>
    /// Read a clock back. A row whose clock is missing or unreadable is not silently "fresh" — the
    /// caller gets null and decides, because defaulting a corrupt clock to full time is a free extra
    /// two minutes to anyone who can corrupt it.
    /// </summary>
    public static MatchClock? FromJson(string? json)
    {
        if (string.IsNullOrWhiteSpace(json) || json == "{}") return null;
        try
        {
            var dto = GameJson.Deserialize<ClockDto>(json);
            if (dto is null || dto.PerMoveMs <= 0 || string.IsNullOrEmpty(dto.TurnStartedAt)) return null;
            return new MatchClock
            {
                PerMoveMs = dto.PerMoveMs,
                ReserveMsA = dto.ReserveMsA,
                ReserveMsB = dto.ReserveMsB,
                TurnStartedAt = DateTimeOffset.Parse(dto.TurnStartedAt, CultureInfo.InvariantCulture,
                    DateTimeStyles.RoundtripKind | DateTimeStyles.AdjustToUniversal),
                GraceUntil = string.IsNullOrEmpty(dto.GraceUntil) ? null
                    : DateTimeOffset.Parse(dto.GraceUntil, CultureInfo.InvariantCulture,
                        DateTimeStyles.RoundtripKind | DateTimeStyles.AdjustToUniversal),
                GraceUsed = dto.GraceUsed,
            };
        }
        catch (Exception e) when (e is JsonException or FormatException or ArgumentException)
        {
            return null;
        }
    }

    /// <summary>
    /// The stored shape. The two Phase 6 fields are appended, so a v1 clock — a match that was in
    /// flight across the deploy — deserializes with them at their defaults and simply has its grace
    /// still available. Adding them anywhere but the end would change how an existing row reads.
    /// </summary>
    private sealed record ClockDto(
        int V,
        int PerMoveMs,
        long ReserveMsA,
        long ReserveMsB,
        string TurnStartedAt,
        string? GraceUntil = null,
        bool GraceUsed = false);
}
