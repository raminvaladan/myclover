using System.Text.Json;

namespace Clover.Core.Games.Backgammon;

/// <summary>
/// Rebuilds a match's position from its own transcript. Games Phase 6.
///
/// <para><b>Why this exists.</b> <c>game_matches.state</c> is a fast-path snapshot; <c>game_moves</c> is
/// the source of truth, and it is append-only in the database. So when the snapshot cannot be read — a
/// serialization change across a deploy, a corrupted row, anything — the match is not lost. It is
/// recomputed from the record of what actually happened, and only voided if THAT fails too. A staked
/// match should not be refunded because a JSON field moved.</para>
///
/// <para><b>It replays through the engine, not around it.</b> Each recorded play is matched against
/// what <see cref="BackgammonGame.LegalPlays"/> offers for that roll, by canonical notation. Two things
/// follow, and both are the point: a transcript containing a play the rules do not allow cannot be
/// rebuilt (so it is voided and a human is told, rather than silently accepted), and the rebuilt
/// position is by construction one the engine itself produced.</para>
///
/// <para><b>The hash is the verdict, not the vibe.</b> Every ply recorded its
/// <c>state_hash_after</c>. A rebuild is accepted only when the replay reproduces the LAST one exactly.
/// Anything else — an extra ply, a missing one, a subtly different position — fails, and failing is the
/// correct outcome: the alternative is writing a confidently wrong board into a match people are
/// playing for money.</para>
///
/// <para>This mirrors what <c>webapp/lib/games/backgammon-verify.ts</c> does for the public verifier.
/// The two are deliberately separate — one serves strangers, one serves recovery — but they replay the
/// same stream through the same rules, and the fixture file holds both to it.</para>
/// </summary>
public static class BackgammonReplay
{
    /// <summary>One recorded ply, as <c>game_moves</c> stores it.</summary>
    /// <param name="Ply">Sequence number; the caller must pass them in order.</param>
    /// <param name="Kind">roll | move | pass | resign | timeout | system.</param>
    /// <param name="DiceJson">The <c>[d1,d2]</c> jsonb, or null.</param>
    /// <param name="MoveJson">The move payload jsonb.</param>
    /// <param name="StateHashAfter">The position hash recorded at the time.</param>
    public sealed record Ply(int Ply_, string Kind, string? DiceJson, string? MoveJson, string? StateHashAfter);

    /// <summary>What a rebuild produced, or why it could not.</summary>
    /// <param name="Ok">True only when the replay reproduced the last recorded state hash.</param>
    /// <param name="State">The rebuilt live state — null unless <paramref name="Ok"/>.</param>
    /// <param name="Problem">A human-readable reason, for the alert a failed rebuild raises.</param>
    /// <param name="PliesApplied">How far it got, which is what tells an operator WHERE it broke.</param>
    /// <param name="Score">
    /// The series as RECOMPUTED from the transcript's game boundaries — never read from the columns.
    /// On a single-game match it is 0–0 with <c>GameIndex</c> 0, because no game has been closed by a
    /// <c>game_end</c> ply yet and one game is the whole match. Match play, Phase 6.
    /// </param>
    public sealed record Result(
        bool Ok, BackgammonMatchState? State, string? Problem, int PliesApplied, MatchTally Score = default);

    /// <summary>The running score a replay reconstructs, kept separate from
    /// <see cref="BackgammonMatchScore"/> because a replay must be able to report a tally it believes
    /// is WRONG — that is the whole point of recomputing it.</summary>
    public readonly record struct MatchTally(int ScoreA, int ScoreB, int GameIndex, int GamesClosed);

    /// <summary>
    /// Replay a transcript. <paramref name="plies"/> must be every recorded ply of one match, in order.
    /// </summary>
    public static Result Rebuild(IReadOnlyList<Ply> plies)
    {
        if (plies.Count == 0) return new Result(false, null, "the transcript is empty", 0);

        // Ply 0 is the system header: it names who opens. Without it there is no way to know which seat
        // moved first, and guessing would produce a mirrored board that still hashes to something.
        var first = OpeningSide(plies[0]);
        if (first is null)
            return new Result(false, null, "the transcript has no opening ply, so who moved first is unknown", 0);

        var state = BackgammonMatchState.New(first.Value);
        var applied = 0;
        var tally = default(MatchTally);
        string? lastHash = plies[0].StateHashAfter;

        foreach (var ply in plies.Skip(1))
        {
            switch (ply.Kind)
            {
                case "roll":
                    // A roll on its own changes nothing but the dice in hand; it is recorded separately
                    // so a verifier can see the numbers were fixed BEFORE anything was played with them.
                    var dice = ParseDice(ply.DiceJson);
                    if (dice is null)
                        return new Result(false, null, $"ply {ply.Ply_} is a roll with no readable dice", applied, tally);
                    if (!state.CanRoll)
                        return new Result(false, null, $"ply {ply.Ply_} rolls when the dice were already in hand", applied, tally);
                    state = state.WithRoll(dice.Value);
                    break;

                case "move":
                case "pass":
                    var played = ParseDice(ply.DiceJson);
                    if (played is null)
                        return new Result(false, null, $"ply {ply.Ply_} plays without a recorded roll", applied, tally);
                    if (state.Dice is null) state = state.WithRoll(played.Value);
                    if (state.Dice!.Value.D1 != played.Value.D1 || state.Dice!.Value.D2 != played.Value.D2)
                        return new Result(false, null, $"ply {ply.Ply_} was played with dice the roll did not produce", applied, tally);

                    var canonical = PlayCanonical(ply.MoveJson);
                    if (canonical is null)
                        return new Result(false, null, $"ply {ply.Ply_} has no readable play", applied, tally);

                    // Matched by canonical notation against what the ENGINE offers, so an illegal
                    // recorded play simply has nothing to match and the rebuild fails. Notation and not
                    // the move objects, because a play's canonical form omits the die — the same
                    // subtlety that would have made the public verifier reject honest games.
                    var legal = state.Game.LegalPlays(played.Value)
                        .FirstOrDefault(p => string.Equals(p.Canonical(), canonical, StringComparison.Ordinal));
                    if (legal is null)
                        return new Result(false, null, $"ply {ply.Ply_} records a play the rules do not allow: {canonical}", applied, tally);

                    state = state with { Game = state.Game.Play(played.Value, legal), Dice = null, Played = [] };
                    break;

                case "system" when EventOf(ply.MoveJson) == "game_end":
                {
                    // A game inside a match closed. Its points are recomputed from the POSITION when the
                    // position can answer — a game played out proves itself — and taken from the record
                    // only when it cannot, which is a concession, where the board was still playable.
                    var fromBoard = state.Game.IsOver;
                    var winner = fromBoard ? state.Game.Winner!.Value : SideOf(ply.MoveJson, "winner");
                    if (winner is null)
                        return new Result(false, null, $"ply {ply.Ply_} closes a game with no winner the record or the board can name", applied, tally);

                    var points = fromBoard
                        ? BackgammonMatchScore.PointsFor(state.Game.Result!.Value, CubeOf(ply.MoveJson))
                        : BackgammonMatchScore.PointsFor(BackgammonResult.Normal, CubeOf(ply.MoveJson));

                    tally = winner == Side.A
                        ? tally with { ScoreA = tally.ScoreA + points, GamesClosed = tally.GamesClosed + 1 }
                        : tally with { ScoreB = tally.ScoreB + points, GamesClosed = tally.GamesClosed + 1 };
                    break;
                }

                case "system" when EventOf(ply.MoveJson) == "game_start":
                {
                    // The next game is dealt. Everything about the position resets; NOTHING about the
                    // match does — one commitment covers the whole match, so the dice stream and the ply
                    // numbering run straight through this boundary.
                    var opens = SideOf(ply.MoveJson, "first");
                    if (opens is null)
                        return new Result(false, null, $"ply {ply.Ply_} starts a game without saying who opens", applied, tally);
                    state = BackgammonMatchState.New(opens.Value);
                    tally = tally with { GameIndex = tally.GameIndex + 1 };
                    break;
                }

                case "resign":
                case "timeout":
                case "system":
                    // Match-level events. They end a match without touching the board, which is exactly
                    // why BackgammonResult never modelled them — see the Phase 1 note.
                    break;

                default:
                    return new Result(false, null, $"ply {ply.Ply_} has an unknown kind '{ply.Kind}'", applied, tally);
            }

            applied++;
            if (!string.IsNullOrEmpty(ply.StateHashAfter)) lastHash = ply.StateHashAfter;
        }

        // The verdict. A replay that ends on a different position than the one recorded is not a
        // recovery, it is a different game.
        var rebuiltHash = state.Game.StateHash();
        if (!string.IsNullOrEmpty(lastHash) && !string.Equals(rebuiltHash, lastHash, StringComparison.OrdinalIgnoreCase))
            return new Result(false, null,
                $"the replay ends on {rebuiltHash[..12]}… but the transcript recorded {lastHash[..Math.Min(12, lastHash.Length)]}…", applied, tally);

        return new Result(true, state, null, applied, tally);
    }

    /// <summary>The `event` field of a system ply's payload, or null. This is what tells a game boundary
    /// apart from the opening header and from the stake-failure note that shares its kind.</summary>
    private static string? EventOf(string? moveJson) => StringField(moveJson, "event");

    private static Side? SideOf(string? moveJson, string field)
        => StringField(moveJson, field) switch { "a" => Side.A, "b" => Side.B, _ => null };

    /// <summary>
    /// The cube a closed game was played at. Absent means 1 — which covers every game recorded before
    /// the cube exists and every game in which nobody doubled. A nonsensical value falls back to 1
    /// rather than throwing, because the points are cross-checked against the recorded score anyway.
    /// </summary>
    private static int CubeOf(string? moveJson)
    {
        if (string.IsNullOrEmpty(moveJson)) return BackgammonMatchScore.MinCube;
        try
        {
            using var doc = JsonDocument.Parse(moveJson);
            return doc.RootElement.TryGetProperty("cube", out var c) && c.TryGetInt32(out var v) && v > 0
                ? v
                : BackgammonMatchScore.MinCube;
        }
        catch (JsonException) { return BackgammonMatchScore.MinCube; }
    }

    private static string? StringField(string? moveJson, string field)
    {
        if (string.IsNullOrEmpty(moveJson)) return null;
        try
        {
            using var doc = JsonDocument.Parse(moveJson);
            return doc.RootElement.TryGetProperty(field, out var v) && v.ValueKind == JsonValueKind.String
                ? v.GetString()
                : null;
        }
        catch (JsonException) { return null; }
    }

    /// <summary>Who opened, from the ply-0 header. Null when it is absent or unreadable.</summary>
    private static Side? OpeningSide(Ply header)
    {
        if (header.Kind != "system" || string.IsNullOrEmpty(header.MoveJson)) return null;
        try
        {
            using var doc = JsonDocument.Parse(header.MoveJson);
            if (!doc.RootElement.TryGetProperty("first", out var first)) return null;
            return first.GetString() switch { "a" => Side.A, "b" => Side.B, _ => null };
        }
        catch (JsonException) { return null; }
    }

    private static DiceRoll? ParseDice(string? json)
    {
        if (string.IsNullOrEmpty(json)) return null;
        try
        {
            using var doc = JsonDocument.Parse(json);
            if (doc.RootElement.ValueKind != JsonValueKind.Array || doc.RootElement.GetArrayLength() != 2) return null;
            var d1 = doc.RootElement[0].GetInt32();
            var d2 = doc.RootElement[1].GetInt32();
            return d1 is < 1 or > 6 || d2 is < 1 or > 6 ? null : new DiceRoll(d1, d2);
        }
        catch (Exception e) when (e is JsonException or InvalidOperationException or FormatException) { return null; }
    }

    private static string? PlayCanonical(string? json)
    {
        if (string.IsNullOrEmpty(json)) return null;
        try
        {
            using var doc = JsonDocument.Parse(json);
            return doc.RootElement.TryGetProperty("play", out var play) ? play.GetString() : null;
        }
        catch (JsonException) { return null; }
    }
}
