using System.Globalization;
using System.Text;

namespace Clover.Core.Games.Backgammon;

/// <summary>
/// Why the cube may not be turned right now. <see cref="None"/> is the only value that means "go
/// ahead"; every other one is a REASON, because Phase 9 shows the double affordance disabled with an
/// explanation rather than hiding it. A control that vanishes teaches a player nothing — a control
/// that says "not during the Crawford game" teaches them the rule.
/// </summary>
public enum CubeVeto
{
    /// <summary>Legal. The double may be offered.</summary>
    None = 0,
    /// <summary>The cube is switched off for this match — a platform setting, snapshotted at creation.</summary>
    Disabled,
    /// <summary>A match to one point. Doubling cannot change a match that one game decides.</summary>
    SingleGame,
    /// <summary>The match is already decided.</summary>
    MatchOver,
    /// <summary>This game is finished; the cube belongs to a game in progress.</summary>
    GameOver,
    /// <summary>A double is already on the table and is waiting for an answer.</summary>
    DecisionPending,
    /// <summary>The Crawford game: the one game after either player reached match point, played without the cube.</summary>
    CrawfordGame,
    /// <summary>Only the side on roll may double.</summary>
    NotOnRoll,
    /// <summary>The dice are in hand. A double comes BEFORE the roll, never after seeing it.</summary>
    AlreadyRolled,
    /// <summary>The opponent owns the cube, or the offer is not this player's to answer.</summary>
    NotYourCube,
    /// <summary>64 is the last face the cube has.</summary>
    AtCeiling,
    /// <summary>Nothing has been offered, so there is nothing to take or drop.</summary>
    NoOffer,
}

/// <summary>
/// Everything OUTSIDE the cube that decides whether it may be turned: the match, the turn, and the
/// operator's switch. Passed in rather than held, because every one of these already has exactly one
/// home — the score is <c>game_matches</c>' columns, the turn is the live state, the switch is the
/// settings blob — and a cube that cached copies of them would be a second truth that can drift. That
/// is the mistake Phase 2 avoided when it kept the series out of the state blob.
/// </summary>
public sealed record CubeContext
{
    /// <summary>The match as its columns have it: target, scores, and whether Crawford has been played.</summary>
    public required BackgammonMatchScore Score { get; init; }

    /// <summary>Whose turn it is — the only side that may double.</summary>
    public required Side OnRoll { get; init; }

    /// <summary>
    /// Whether this match was created with the cube. <b>Required, deliberately.</b> A default of "on"
    /// would mean a caller that forgot the platform switch silently enables the cube on a staked match;
    /// a default of "off" would mean the same mistake silently disables it. Neither is a state anyone
    /// should reach by omission, so there is no default at all.
    /// </summary>
    public required bool Enabled { get; init; }

    /// <summary>The side on roll has already rolled. A double after seeing the dice is not a double.</summary>
    public bool DiceInHand { get; init; }

    /// <summary>The game on the board is finished — the points are settled, the cube is done.</summary>
    public bool GameOver { get; init; }
}

/// <summary>
/// The doubling cube: what the game in progress is worth, and who may turn it. Match play, Phase 7.
///
/// <para><b>The cube multiplies POINTS, never MONEY.</b> This is the decision the entire match-play
/// initiative rests on and the reason the cube was affordable at all. A stake buys a seat in the
/// MATCH; the pot is flat, held once at the start and settled once at the end. The cube decides how
/// many points a GAME is worth inside that match, and points decide who wins the match. So
/// <c>settle_game_match</c>, <c>claim_game_stakes</c>, <c>refund_game_match</c> and
/// <c>game_ledger</c> are untouched by this type — see <c>docs/games-match-play-plan.md</c>. A cube at
/// 64 moves exactly the same coin a cube at 1 does.</para>
///
/// <para><b>Where it is stored, and why not in the canonical stream.</b> The cube lives in COLUMNS on
/// <c>game_matches</c> — the same place the series lives, for the same reason
/// (<see cref="BackgammonMatchScore"/> explains it). Writing it into
/// <see cref="BackgammonGame.Canonical"/> instead would be a <see cref="BackgammonGame.CanonicalVersion"/>
/// bump, and that is retroactive: <c>game_moves.state_hash_after</c> is the hash of the emitted text,
/// so emitting new bytes for the same position invalidates every hash ever recorded — in
/// <see cref="BackgammonReplay"/> and in the public verifier's <c>backgammon-rules.ts</c>, at once. It
/// would also make <see cref="BackgammonMatchState.FromJson"/> throw on every match in flight at the
/// moment of deploy, which the platform answers by voiding and refunding them. The cube changes
/// neither file.</para>
///
/// <para>Immutable, like the rest of the engine: every transition returns a new cube, and an INVALID
/// cube cannot be constructed — the private constructor is the only door and it checks the invariants
/// (see <see cref="Resume"/>).</para>
/// </summary>
public sealed record BackgammonCube
{
    /// <summary>
    /// Where every game starts: value 1, owned by nobody, so either player may turn it. A game that
    /// nobody doubles is played and scored at this cube, which is what makes the whole type inert on a
    /// platform with the cube switched off.
    /// </summary>
    public static readonly BackgammonCube Centred = new(BackgammonMatchScore.MinCube, null, null);

    /// <summary>What the game is worth right now: 1, 2, 4, 8, 16, 32 or 64.</summary>
    public int Value { get; }

    /// <summary>Who may turn it next. <b>Null means centred</b> — nobody owns it and either side may double.</summary>
    public Side? Owner { get; }

    /// <summary>
    /// The side that has doubled and is waiting for an answer, or null when no decision is on the
    /// table. It is the cube's own business rather than the turn's: a player who reconnects mid-offer
    /// must find the offer still there, and the answer is the opponent's action, not the offerer's.
    /// </summary>
    public Side? Offered { get; }

    private BackgammonCube(int value, Side? owner, Side? offered)
    {
        // The one door in. Every factory and every transition below comes through here, so an
        // impossible cube — a value no doubling could produce, an owned cube at 1, a centred cube at 8
        // — cannot exist anywhere in the system rather than being caught wherever someone remembered
        // to look. FormatException because the only untrusted caller is Resume, reading a row: an
        // unreadable match is a match the platform surfaces, voids and refunds, never one it guesses at.
        if (value < BackgammonMatchScore.MinCube || value > BackgammonMatchScore.MaxCube || (value & (value - 1)) != 0)
            throw new FormatException(
                $"A cube shows a power of two from {BackgammonMatchScore.MinCube} to {BackgammonMatchScore.MaxCube}, not {value}.");

        // Centred and turned are the same fact stated twice, so they must agree. A cube at 1 has not
        // been turned and belongs to nobody; a cube above 1 was accepted by somebody, and that somebody
        // owns it.
        if (owner is null && value != BackgammonMatchScore.MinCube)
            throw new FormatException($"A cube at {value} was taken by somebody, so it cannot be centred.");
        if (owner is not null && value == BackgammonMatchScore.MinCube)
            throw new FormatException("A cube at 1 has not been turned, so nobody owns it.");

        // An offer had to be legal to exist: you double what you own or what nobody owns.
        if (offered is not null && owner is not null && owner != offered)
            throw new FormatException($"Side {offered.Value.Token()} cannot have doubled a cube owned by {owner.Value.Token()}.");
        // …and it has to be answerable. Taking at 64 would need a 128 face.
        if (offered is not null && value >= BackgammonMatchScore.MaxCube)
            throw new FormatException($"A cube at {BackgammonMatchScore.MaxCube} cannot be doubled, so it cannot be pending.");

        Value = value;
        Owner = owner;
        Offered = offered;
    }

    /// <summary>
    /// The cube as the database has it — <c>cube_value</c>, <c>cube_owner</c>, <c>cube_offer</c>, read
    /// back. Throws on a row no legal sequence of doubles could have produced, which is the same
    /// posture <see cref="BackgammonMatchScore.Resume"/> takes and for the same reason: a repaired
    /// cube is a game worth a number nobody played for.
    /// </summary>
    public static BackgammonCube Resume(int value, Side? owner, Side? offered = null)
        => new(value, owner, offered);

    /// <summary>Nobody has taken it; either side may double. Every game begins here.</summary>
    public bool IsCentred => Owner is null;

    /// <summary>A double is on the table and the answer decides the game's value.</summary>
    public bool IsPending => Offered is not null;

    /// <summary>Whose decision it is, or null when nothing has been offered.</summary>
    public Side? Answerer => Offered?.Opponent();

    /// <summary>What the game becomes worth if the offer on the table is taken. Equal to
    /// <see cref="Value"/> when there is no offer.</summary>
    public int OfferedValue => IsPending ? Value * 2 : Value;

    /// <summary>May this side turn the cube, ownership aside? True while it is centred.</summary>
    public bool Owns(Side side) => Owner is null || Owner == side;

    /// <summary>The <c>'a'</c>/<c>'b'</c>/null tokens the columns store, so the caller binds a value
    /// rather than re-deriving one.</summary>
    public string? OwnerToken => Owner?.Token();
    public string? OfferToken => Offered?.Token();

    /* ───────────────────────── legality ───────────────────────── */

    /// <summary>
    /// May <paramref name="side"/> double right now, and if not, why not.
    ///
    /// <para>The order of the checks is the order the answers are USEFUL in. Match-level reasons —
    /// the switch, a one-point match, Crawford — come first because they hold for the whole game and
    /// are what a disabled button should say; turn-level ones come after. During the Crawford game
    /// both players are told it is the Crawford game, rather than the player waiting being told it is
    /// not their turn.</para>
    /// </summary>
    public CubeVeto MayDouble(Side side, CubeContext ctx)
    {
        ArgumentNullException.ThrowIfNull(ctx);

        if (!ctx.Enabled) return CubeVeto.Disabled;
        // Not "pointless" — impossible. One game decides the match, so there is no later game for a
        // doubled score to matter in. This is also why the lobby never shows a cube on a 1-point match.
        if (!ctx.Score.IsMatchPlay) return CubeVeto.SingleGame;
        if (ctx.Score.IsOver) return CubeVeto.MatchOver;
        if (ctx.GameOver) return CubeVeto.GameOver;
        if (IsPending) return CubeVeto.DecisionPending;
        if (ctx.Score.IsCrawfordGame) return CubeVeto.CrawfordGame;

        if (side != ctx.OnRoll) return CubeVeto.NotOnRoll;
        // Before the roll, never after. A double once the dice are on the table is a bet on a number
        // you have already seen, which is not the wager the cube is.
        if (ctx.DiceInHand) return CubeVeto.AlreadyRolled;
        if (!Owns(side)) return CubeVeto.NotYourCube;
        if (Value >= BackgammonMatchScore.MaxCube) return CubeVeto.AtCeiling;

        return CubeVeto.None;
    }

    /// <summary>May this side answer the offer on the table, and if not, why not.</summary>
    public CubeVeto MayAnswer(Side side)
    {
        if (!IsPending) return CubeVeto.NoOffer;
        return side == Answerer ? CubeVeto.None : CubeVeto.NotYourCube;
    }

    /* ───────────────────────── the three actions ───────────────────────── */

    /// <summary>
    /// Offer a double. The value does NOT change here — a cube on the table is worth what it was worth
    /// until the answer comes, which is exactly why a dropped double scores at the old value.
    /// </summary>
    public BackgammonCube Double(Side side, CubeContext ctx)
    {
        var veto = MayDouble(side, ctx);
        if (veto != CubeVeto.None)
            throw new InvalidOperationException($"Side {side.Token()} may not double: {veto}.");
        return new BackgammonCube(Value, Owner, side);
    }

    /// <summary>
    /// Take: the value doubles and <b>ownership passes to the taker</b>, who alone may turn it next.
    /// That transfer is the whole strategic content of the cube — accepting costs you the option.
    /// </summary>
    public BackgammonCube Take(Side side)
    {
        var veto = MayAnswer(side);
        if (veto != CubeVeto.None)
            throw new InvalidOperationException($"Side {side.Token()} may not answer: {veto}.");
        return new BackgammonCube(Value * 2, side, null);
    }

    /// <summary>
    /// Drop: the game ends immediately and the doubler wins it at the value BEFORE the double — a
    /// dropped double at 2 is worth 2, not 4. Getting this backwards is the classic cube bug and it
    /// hands out a point that was never played for.
    ///
    /// <para>Scored as an ordinary win, never a gammon: a game nobody finished cannot have produced a
    /// gammon, whatever the position looked like. The next game starts from <see cref="Centred"/> —
    /// there is no cube to carry, which is why nothing is returned but the result.</para>
    /// </summary>
    public (Side Winner, int Points) Drop(Side side)
    {
        var veto = MayAnswer(side);
        if (veto != CubeVeto.None)
            throw new InvalidOperationException($"Side {side.Token()} may not answer: {veto}.");
        return (Offered!.Value, BackgammonMatchScore.PointsFor(BackgammonResult.Normal, Value));
    }

    /* ───────────────────────── canonical text ───────────────────────── */

    /// <summary>
    /// <c>cube=1</c>, <c>cube=2|owner=a</c>, <c>cube=2|owner=a|offer=a</c> — the same field-per-pipe
    /// shape <see cref="BackgammonGame.Canonical"/> uses, so a reader written for one parses the other.
    /// Absent fields mean centred and no offer, so a game nobody doubled reads as <c>cube=1</c>.
    ///
    /// <para>Deliberately NOT part of the game's canonical string: see this type's remarks. It exists
    /// for the transcript payloads and the log line, both of which are new text rather than text
    /// something already hashed.</para>
    /// </summary>
    public string Canonical()
    {
        var sb = new StringBuilder("cube=").Append(Value.ToString(CultureInfo.InvariantCulture));
        if (Owner is not null) sb.Append("|owner=").Append(Owner.Value.Token());
        if (Offered is not null) sb.Append("|offer=").Append(Offered.Value.Token());
        return sb.ToString();
    }

    /// <summary>Read <see cref="Canonical"/> back. Throws on anything else — including a cube whose
    /// fields contradict each other, which the constructor catches.</summary>
    public static BackgammonCube ParseCanonical(string canonical)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(canonical);

        var fields = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (var field in canonical.Split('|'))
        {
            var eq = field.IndexOf('=');
            if (eq < 0) throw new FormatException($"Malformed cube field '{field}'.");
            fields[field[..eq]] = field[(eq + 1)..];
        }

        if (!fields.TryGetValue("cube", out var value))
            throw new FormatException("Missing cube value.");
        if (!int.TryParse(value, NumberStyles.None, CultureInfo.InvariantCulture, out var parsed))
            throw new FormatException($"Unreadable cube value '{value}'.");

        return new BackgammonCube(parsed, ParseSide(fields.GetValueOrDefault("owner")), ParseSide(fields.GetValueOrDefault("offer")));
    }

    private static Side? ParseSide(string? token) => token switch
    {
        null => null,
        "a" => Side.A,
        "b" => Side.B,
        _ => throw new FormatException($"Unknown side token '{token}'."),
    };

    public override string ToString() => Canonical();
}
