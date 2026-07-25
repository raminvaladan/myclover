namespace Clover.Core.Games.Backgammon;

/// <summary>
/// A live backgammon turn in progress — the contents of <c>game_matches.state</c>.
///
/// <para>The engine models a turn as one atomic thing: you hand it a roll and a complete play and it
/// hands back the next position. A human plays a turn one checker at a time and expects to be able to
/// take a move back. This type is the bridge, and the way it bridges is the important part:</para>
///
/// <list type="bullet">
///   <item><see cref="Game"/> is the last COMMITTED position — it advances only when a whole turn is
///     finished. Nothing half-played is ever written into it.</item>
///   <item><see cref="Dice"/> is the roll in hand, and <see cref="Played"/> the moves chosen so far
///     against it. Together they are the uncommitted part of the turn.</item>
/// </list>
///
/// <para><b>Why not just advance the board move by move?</b> Because "use as many dice as you can" and
/// "play the higher die if only one is playable" are properties of the WHOLE turn, and the engine's
/// generator judges them from the position as it was when the dice were rolled. Keeping
/// <see cref="Game"/> frozen at turn start means <see cref="LegalNextMoves"/> is asking exactly the
/// question the rules ask, so a player can never be offered a move that strands a die and then have it
/// taken back — and <see cref="Undo"/> is a list pop rather than a replay.</para>
///
/// <para>The display board — what the player actually sees mid-turn — is <see cref="DisplayBoard"/>:
/// derived, never stored. One truth, projected, instead of two that can drift.</para>
/// </summary>
public sealed record BackgammonMatchState
{
    /// <summary>Bumped only if the stored shape changes; a match in flight across a deploy must stay readable.</summary>
    public const int Version = 1;

    /// <summary>The last fully-played position. Its <c>Turn</c> is the side on roll.</summary>
    public required BackgammonGame Game { get; init; }

    /// <summary>The roll in hand, or null when the side on roll has not rolled yet.</summary>
    public DiceRoll? Dice { get; init; }

    /// <summary>Moves committed against <see cref="Dice"/> so far this turn, in order.</summary>
    public IReadOnlyList<CheckerMove> Played { get; init; } = [];

    public static BackgammonMatchState New(Side first) => new() { Game = BackgammonGame.New(first) };

    public Side Turn => Game.Turn;
    public bool IsOver => Game.IsOver;

    /// <summary>Nothing rolled yet, and there is a game to roll in.</summary>
    public bool CanRoll => !IsOver && Dice is null;

    /// <summary>The position as the player sees it right now: the committed board plus this turn's moves.</summary>
    public BoardState DisplayBoard()
        => Played.Count == 0 ? Game.Board : Game.Board.Apply(new TurnPlay(Played), Turn);

    /// <summary>
    /// What the side on roll may play next. Empty means the turn is over — either every die is spent or
    /// nothing further is legal — which is the signal to commit, not an error.
    /// </summary>
    public IReadOnlyList<CheckerMove> LegalNextMoves()
        => Dice is null || IsOver ? [] : Game.LegalNextMoves(Dice.Value, Played);

    /// <summary>The die values already consumed this turn, so the UI can grey out spent dice.</summary>
    public IReadOnlyList<int> DiceSpent() => [.. Played.Select(m => m.Die)];

    /// <summary>Put a roll in hand. Rejects a second roll rather than silently replacing the first —
    /// re-rolling is the one thing a dice game must never let anyone do, Phase 4 commit or no.</summary>
    public BackgammonMatchState WithRoll(DiceRoll dice)
    {
        if (IsOver) throw new InvalidOperationException("The game is over.");
        if (Dice is not null) throw new InvalidOperationException("The dice are already rolled this turn.");
        if (!dice.IsValid) throw new ArgumentOutOfRangeException(nameof(dice), $"Dice must be 1–6, got {dice}.");
        return this with { Dice = dice, Played = [] };
    }

    /// <summary>
    /// Append one move. The move must be one the engine itself just offered — matched by canonical text
    /// AND die, because notation alone cannot tell a bear-off with a 5 from one with a 6 off the same
    /// point, and the die is what the transcript records.
    /// </summary>
    public BackgammonMatchState WithMove(CheckerMove move)
    {
        if (Dice is null) throw new InvalidOperationException("Roll before moving.");
        // Value equality on a readonly record struct compares from/to/die/hit — all four, which is the
        // point: a move that names the right squares with the wrong die is a different move.
        if (!LegalNextMoves().Contains(move))
            throw new InvalidOperationException($"Illegal move '{move.Canonical()}' with die {move.Die}.");
        return this with { Played = [.. Played, move] };
    }

    /// <summary>Take back the last move of the turn. Legal only while the turn is uncommitted, which is
    /// the whole window in which it exists — nothing has reached the transcript yet.</summary>
    public BackgammonMatchState Undo()
    {
        if (Played.Count == 0) throw new InvalidOperationException("Nothing to take back.");
        return this with { Played = [.. Played.Take(Played.Count - 1)] };
    }

    /// <summary>
    /// Is the turn finished? True when the engine offers nothing further — which covers "all dice spent"
    /// and "no legal move remains" without the caller having to distinguish them.
    /// </summary>
    public bool TurnComplete => Dice is not null && LegalNextMoves().Count == 0;

    /// <summary>
    /// Commit the turn: run it through the engine (which re-validates the whole play from the turn-start
    /// position, so the accumulated moves are checked once more as a unit) and hand the dice over.
    /// </summary>
    public (BackgammonMatchState Next, TurnPlay Play) Commit()
    {
        if (Dice is null) throw new InvalidOperationException("No dice to commit.");
        var play = new TurnPlay(Played);
        var next = Game.Play(Dice.Value, play);
        return (new BackgammonMatchState { Game = next, Dice = null, Played = [] }, play);
    }

    /* ───────────────────────── persistence ───────────────────────── */

    public string ToJson() => GameJson.Serialize(new StateDto(
        Version,
        Game.Canonical(),
        Dice is null ? null : [Dice.Value.D1, Dice.Value.D2],
        [.. Played.Select(m => new MoveDto(m.From, m.To, m.Die, m.Hit))]));

    /// <summary>
    /// Read a state back. Throws rather than defaulting: a match whose state cannot be parsed must
    /// surface as a broken match (Phase 6 voids and refunds those), never as a fresh game — silently
    /// restarting a staked position from the opening is a way to lose someone's stake.
    /// </summary>
    public static BackgammonMatchState FromJson(string json)
    {
        var dto = GameJson.Deserialize<StateDto>(json)
                  ?? throw new FormatException("Unreadable match state.");
        if (dto.V != Version) throw new FormatException($"Match state v{dto.V} is not readable by this build (v{Version}).");

        DiceRoll? dice = dto.Dice is { Length: 2 } d ? new DiceRoll(d[0], d[1]) : null;
        if (dice is not null && !dice.Value.IsValid) throw new FormatException($"Stored dice {dice} are not a legal roll.");

        return new BackgammonMatchState
        {
            Game = BackgammonGame.ParseCanonical(dto.Game),
            Dice = dice,
            Played = [.. (dto.Played ?? []).Select(m => new CheckerMove(m.F, m.T, m.D, m.H))],
        };
    }

    private sealed record StateDto(int V, string Game, int[]? Dice, MoveDto[]? Played);

    /// <summary>Short keys because this row is written on every single move of every live match.</summary>
    private sealed record MoveDto(int F, int T, int D, bool H);
}
