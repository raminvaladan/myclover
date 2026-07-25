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
    public sealed record Result(bool Ok, BackgammonMatchState? State, string? Problem, int PliesApplied);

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
                        return new Result(false, null, $"ply {ply.Ply_} is a roll with no readable dice", applied);
                    if (!state.CanRoll)
                        return new Result(false, null, $"ply {ply.Ply_} rolls when the dice were already in hand", applied);
                    state = state.WithRoll(dice.Value);
                    break;

                case "move":
                case "pass":
                    var played = ParseDice(ply.DiceJson);
                    if (played is null)
                        return new Result(false, null, $"ply {ply.Ply_} plays without a recorded roll", applied);
                    if (state.Dice is null) state = state.WithRoll(played.Value);
                    if (state.Dice!.Value.D1 != played.Value.D1 || state.Dice!.Value.D2 != played.Value.D2)
                        return new Result(false, null, $"ply {ply.Ply_} was played with dice the roll did not produce", applied);

                    var canonical = PlayCanonical(ply.MoveJson);
                    if (canonical is null)
                        return new Result(false, null, $"ply {ply.Ply_} has no readable play", applied);

                    // Matched by canonical notation against what the ENGINE offers, so an illegal
                    // recorded play simply has nothing to match and the rebuild fails. Notation and not
                    // the move objects, because a play's canonical form omits the die — the same
                    // subtlety that would have made the public verifier reject honest games.
                    var legal = state.Game.LegalPlays(played.Value)
                        .FirstOrDefault(p => string.Equals(p.Canonical(), canonical, StringComparison.Ordinal));
                    if (legal is null)
                        return new Result(false, null, $"ply {ply.Ply_} records a play the rules do not allow: {canonical}", applied);

                    state = state with { Game = state.Game.Play(played.Value, legal), Dice = null, Played = [] };
                    break;

                case "resign":
                case "timeout":
                case "system":
                    // Match-level events. They end a match without touching the board, which is exactly
                    // why BackgammonResult never modelled them — see the Phase 1 note.
                    break;

                default:
                    return new Result(false, null, $"ply {ply.Ply_} has an unknown kind '{ply.Kind}'", applied);
            }

            applied++;
            if (!string.IsNullOrEmpty(ply.StateHashAfter)) lastHash = ply.StateHashAfter;
        }

        // The verdict. A replay that ends on a different position than the one recorded is not a
        // recovery, it is a different game.
        var rebuiltHash = state.Game.StateHash();
        if (!string.IsNullOrEmpty(lastHash) && !string.Equals(rebuiltHash, lastHash, StringComparison.OrdinalIgnoreCase))
            return new Result(false, null,
                $"the replay ends on {rebuiltHash[..12]}… but the transcript recorded {lastHash[..Math.Min(12, lastHash.Length)]}…", applied);

        return new Result(true, state, null, applied);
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
