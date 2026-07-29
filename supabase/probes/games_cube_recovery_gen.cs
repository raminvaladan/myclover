#:project ../../backend-dotnet/src/Clover.Core/Clover.Core.csproj
// Reflection-based System.Text.Json is off by default in a file-based app, and GameJson uses it.
#:property JsonSerializerIsReflectionEnabledByDefault=true

// Run with:  dotnet run supabase/probes/games_cube_recovery_gen.cs
// It re-emits out/games_cube_recovery_probe.sql — diff that against games_cube_recovery_proof.sql
// beside it. If the engine's canonical form or hashing ever changes, the diff is the warning.

// Phase 10, part 1 — build a REAL cubed, multi-game transcript with the production engine, prove the
// production replayer rebuilds it, and emit the SQL that plants it on the live box so the production
// recovery sweeper can be watched doing the same thing.
//
// Every hash here comes from BackgammonGame.StateHash(), every play from BackgammonGame.LegalPlays():
// the bytes are the same bytes GameMatchService.WritePlyAsync would have written.

using System.Text;
using System.Text.Json;
using Clover.Core.Games;
using Clover.Core.Games.Backgammon;

const int MatchTo = 5;

var plies = new List<Row>();
int ply = 0;
int gameIndex = 0;

// Dice picked by hand so the games are short and nothing bears off — the point is the cube, not a
// finished race. Deterministic: the same run always emits the same SQL.
var diceGame0 = new[] { (3, 1), (6, 5), (4, 2), (5, 3) };
var diceGame1 = new[] { (6, 1), (2, 4), (3, 5), (1, 2), (6, 3) };

/* ───────────────── game 0 ───────────────── */

var state = BackgammonMatchState.New(Side.A);

Add("system", "system", null, new Dictionary<string, object?>
{
    ["event"] = "start",
    ["first"] = "a",
    ["fairnessVersion"] = 2,
    ["commit"] = "0000000000000000000000000000000000000000000000000000000000000000",
    ["matchTo"] = MatchTo,
}, state.Game.StateHash());

PlayTurn(diceGame0[0]);   // a
PlayTurn(diceGame0[1]);   // b

// A doubles from the centre, B takes: the cube becomes 2 and B owns it.
Add("a", "double", null, new Dictionary<string, object?> { ["event"] = "double", ["from"] = 1, ["to"] = 2 }, state.Game.StateHash());
Add("b", "take", null, new Dictionary<string, object?> { ["event"] = "take", ["cube"] = 2, ["owner"] = "b" }, state.Game.StateHash());

PlayTurn(diceGame0[2]);   // a
PlayTurn(diceGame0[3]);   // b

// B redoubles to 4 — legal, B owns the cube — and A drops. A drop scores at the value BEFORE the
// double, so this game is worth 2 to B, not 4. That asymmetry is the single most forgettable rule in
// the cube and it is what the game_end below claims.
Add("b", "double", null, new Dictionary<string, object?> { ["event"] = "double", ["from"] = 2, ["to"] = 4 }, state.Game.StateHash());
Add("a", "drop", null, new Dictionary<string, object?> { ["event"] = "drop", ["cube"] = 2, ["points"] = 2, ["winner"] = "b" }, state.Game.StateHash());

Add("system", "system", null, new Dictionary<string, object?>
{
    ["event"] = "game_end",
    ["gameIndex"] = 0,
    ["winner"] = "b",
    ["resultKind"] = "drop",
    ["points"] = 2,
    ["cube"] = 2,
    ["scoreA"] = 0,
    ["scoreB"] = 2,
    ["matchTo"] = MatchTo,
    ["crawford"] = false,
}, state.Game.StateHash());

/* ───────────────── game 1, still in flight ───────────────── */

gameIndex = 1;
state = BackgammonMatchState.New(Side.B);

Add("system", "system", null, new Dictionary<string, object?>
{
    ["event"] = "game_start",
    ["gameIndex"] = 1,
    ["first"] = "b",
    ["scoreA"] = 0,
    ["scoreB"] = 2,
    ["matchTo"] = MatchTo,
    ["crawford"] = false,
}, state.Game.StateHash());

PlayTurn(diceGame1[0]);   // b
PlayTurn(diceGame1[1]);   // a

// B doubles, A takes: the game in flight is being played at 2, owned by A. These are the cube COLUMNS
// the recovery must leave alone — they were written in the same transaction as the state and are
// therefore not the thing that failed to parse.
Add("b", "double", null, new Dictionary<string, object?> { ["event"] = "double", ["from"] = 1, ["to"] = 2 }, state.Game.StateHash());
Add("a", "take", null, new Dictionary<string, object?> { ["event"] = "take", ["cube"] = 2, ["owner"] = "a" }, state.Game.StateHash());

PlayTurn(diceGame1[2]);   // b
PlayTurn(diceGame1[3]);   // a
PlayTurn(diceGame1[4]);   // b

/* ───────────────── prove it against the production replayer ───────────────── */

var result = BackgammonReplay.Rebuild([.. plies.Select(p => p.AsPly())]);
Report("rebuild", result);

if (!result.Ok) { Console.Error.WriteLine("ABORT: the transcript this generator built does not replay."); return 1; }
Expect("score A", result.Score.ScoreA, 0);
Expect("score B", result.Score.ScoreB, 2);
Expect("game index", result.Score.GameIndex, 1);
Expect("games closed", result.Score.GamesClosed, 1);
Expect("cube value", result.Cube!.Value, 2);
Expect("cube owner", result.Cube!.OwnerToken ?? "none", "a");
Expect("final hash", result.State!.Game.StateHash(), plies[^1].Hash!);

// ── mutation tests: a probe that still passes once the thing it checks is broken proves nothing ──
Mutate("an unknown ply kind is refused (this is the void-and-refund path)",
    rows => { rows[^1] = rows[^1] with { Kind = "cube_beaver" }; });
Mutate("a forged game_end cube is refused",
    rows =>
    {
        var i = rows.FindIndex(r => r.Move is not null && r.Move.TryGetValue("event", out var e) && (string?)e == "game_end");
        rows[i] = rows[i] with { Move = new Dictionary<string, object?>(rows[i].Move!) { ["cube"] = 4 } };
    });
Mutate("a take by the side that doubled is refused",
    rows =>
    {
        var i = rows.FindIndex(r => r.Kind == "take");
        rows[i] = rows[i] with { Side = "a" };
    });
Mutate("a double while one is pending is refused",
    rows =>
    {
        var i = rows.FindIndex(r => r.Kind == "take");
        rows[i] = rows[i] with { Kind = "double", Side = "a" };
    });

/* ───────────────── the live-box SQL ───────────────── */

var clock = MatchClock.Start(20_000, 7_200_000, DateTimeOffset.UtcNow).ToJson();
var settings = new MatchSettings
{
    PerMoveMs = 20_000, ReserveMs = 7_200_000, GraceTriggerMs = 15_000, GraceFloorMs = 30_000,
    RakeBps = 0, Speed = "standard", Cube = true,
}.ToJson();

// Fixed ids so the cleanup script can name exactly what to delete and nothing else.
const string GoodId = "aaaaaaaa-0000-4000-8000-00000000c10a";
const string BadId = "aaaaaaaa-0000-4000-8000-00000000c10b";
// Built rather than inlined: a raw interpolated string cannot carry a literal '{' with one '$'.
const string TurnPath = "'{turnStartedAt}'";

var sql = new StringBuilder();
sql.AppendLine("""
-- ═════════════════════════════════════════════════════════════════════════════════════════════════
-- games — match play Phase 10, part 1: the recovery sweeper against a REAL cubed transcript.
--
-- Generated by games_cube_recovery_gen.cs from Clover.Core itself, so every state_hash_after and
-- every play below was produced by the same engine GameMatchService writes with.
--
-- 🚨 THIS COMMITS. The recovery sweeper is a separate process and cannot see an open transaction, so
-- there is no rolled-back version of this probe. Both matches are FREE (stake_sun = 0): no ledger row,
-- no escrow, no coin. Delete them with games_cube_recovery_cleanup.sql when the check is done.
--
-- Two matches, planted with the SAME transcript and DIFFERENT columns:
--   …c10a  the columns agree with the transcript  → must be REBUILT     (recovered_at set, state readable)
--   …c10b  score_b is 1 where the transcript says 2 → must be REFUSED   (recovered_at still null)
-- The second is the mutation test: a recovery that "works" on both is not checking the score at all.
-- ═════════════════════════════════════════════════════════════════════════════════════════════════

begin;
""");

foreach (var (id, scoreB, note) in new[]
{
    (GoodId, 2, "columns agree with the transcript — expect a rebuild"),
    (BadId, 1, "score_b deliberately wrong — expect a refusal, NOT a void"),
})
{
    sql.AppendLine();
    sql.AppendLine($"-- ── {id}: {note} ──");
    sql.AppendLine($"""
        insert into public.game_matches (
          id, game_id, status, player_a, player_b, stake_sun, network,
          state, clock, settings, ply_count, started_at, created_at, updated_at,
          fairness_version, server_seed_commit, roll_index, visibility,
          match_to, score_a, score_b, game_index, cube_value, cube_owner, cube_offer, crawford_done
        )
        select
          '{id}'::uuid,
          (select id from public.games where slug = 'backgammon'),
          'in_progress',
          p.a, p.b,
          0,
          public.active_network_dbvalue()::wallet_network,
          -- The corruption, and deliberately the realistic one: a state blob written by a build that
          -- bumped the version. BackgammonMatchState.FromJson throws FormatException on it, which is
          -- exactly what ListUnreadableAsync looks for. The position inside is genuine.
          jsonb_build_object('v', 2, 'game', {Lit(state.Game.Canonical())}),
          -- turnStartedAt is stamped at INSERT time: a clock that expired weeks ago would be a
          -- different test (and the clock sweeper skips unreadable matches anyway).
          jsonb_set({Lit(clock)}::jsonb, {TurnPath},
                    to_jsonb(to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))),
          {Lit(settings)}::jsonb,
          {plies.Count}, now(), now(), now(),
          -- roll_index is the number of ROLLS, not of plies: it is the fairness stream's cursor and it
          -- runs straight through the game boundary. Writing the ply count here would be a probe row
          -- that lies about the one number a verifier reads.
          2, repeat('0', 64), {plies.Count(p => p.Kind == "roll")}, 'public',
          {MatchTo}, 0, {scoreB}, 1, 2, 'a', null, false
        from (
          -- Ramin's own two accounts, named rather than "the oldest two users": these rows are visible
          -- to whoever sits in them for the couple of minutes they exist, and that should be him.
          -- Nothing is ever written against them — no ledger, no escrow, no notification, no balance.
          select (select id from public.users where username = 'raminvaladan1986') as a,
                 (select id from public.users where username = 'myclover') as b
        ) p;
        """);

    sql.AppendLine();
    sql.AppendLine($"insert into public.game_moves (match_id, ply, side, kind, dice, move, state_hash_after, game_index) values");
    var values = plies.Select(p =>
        $"  ('{id}'::uuid, {p.Ply}, '{p.Side}', '{p.Kind}', {(p.DiceJson is null ? "null" : Lit(p.DiceJson) + "::jsonb")}, {Lit(p.MoveJson)}::jsonb, {(p.Hash is null ? "null" : Lit(p.Hash))}, {p.GameIndex})");
    sql.AppendLine(string.Join(",\n", values) + ";");
}

sql.AppendLine();
sql.AppendLine("""
commit;

-- What the sweeper should have done within ~60s (GameRecoverySweeper.Tick):
--   select id, recovered_at, state ->> 'v' as state_v, state ->> 'game' as position,
--          score_a, score_b, cube_value, cube_owner, cube_offer, status
--     from public.game_matches
--    where id in ('aaaaaaaa-0000-4000-8000-00000000c10a','aaaaaaaa-0000-4000-8000-00000000c10b');
--
-- …c10a → recovered_at NOT NULL, state_v = 1, cube_value 2 / owner 'a' UNCHANGED, status in_progress
-- …c10b → recovered_at NULL, state_v still 2, status in_progress (refused, and deliberately not voided:
--          a disputed score is a human's problem, and voiding one would refund a match nobody proved lost)
""");

Directory.CreateDirectory("out");
File.WriteAllText("out/games_cube_recovery_probe.sql", sql.ToString());
Console.WriteLine($"\nwrote out/games_cube_recovery_probe.sql  ({plies.Count} plies per match)");
Console.WriteLine($"final position: {state.Game.Canonical()}");
return 0;

/* ───────────────── helpers ───────────────── */

void PlayTurn((int, int) d)
{
    var dice = new DiceRoll(d.Item1, d.Item2);
    var side = state.Turn.Token();
    var diceJson = GameJson.Serialize(new[] { dice.D1, dice.D2 });

    // The roll ply records the numbers before anything is done with them; the position has not moved,
    // so its hash is the pre-move one — exactly as MutateAsync writes it.
    Add(side, "roll", diceJson, new Dictionary<string, object?> { ["event"] = "roll" }, state.Game.StateHash());

    var play = state.Game.LegalPlays(dice)[0];
    state = state with { Game = state.Game.Play(dice, play), Dice = null, Played = [] };
    Add(side, "move", diceJson, new Dictionary<string, object?> { ["play"] = play.Canonical() }, state.Game.StateHash());
}

void Add(string side, string kind, string? diceJson, Dictionary<string, object?> move, string? hash)
    => plies.Add(new Row(ply++, side, kind, diceJson, move, hash, gameIndex));

static string Lit(string s) => "'" + s.Replace("'", "''") + "'";

static void Report(string label, BackgammonReplay.Result r)
    => Console.WriteLine($"{(r.Ok ? "✓" : "✗")} {label}: ok={r.Ok} plies={r.PliesApplied} score={r.Score.ScoreA}-{r.Score.ScoreB} cube={r.Cube?.Value}/{r.Cube?.OwnerToken ?? "centre"} {(r.Problem is null ? "" : "— " + r.Problem)}");

static void Expect<T>(string label, T actual, T expected)
{
    var ok = EqualityComparer<T>.Default.Equals(actual, expected);
    Console.WriteLine($"{(ok ? "✓" : "✗")} {label}: {actual}{(ok ? "" : $"  EXPECTED {expected}")}");
    if (!ok) Environment.Exit(1);
}

void Mutate(string label, Action<List<Row>> break_)
{
    var copy = plies.Select(p => p with { }).ToList();
    break_(copy);
    var r = BackgammonReplay.Rebuild([.. copy.Select(p => p.AsPly())]);
    Console.WriteLine($"{(r.Ok ? "✗ STILL PASSES" : "✓ refused")} — {label}{(r.Ok ? "" : $"  ({r.Problem})")}");
    if (r.Ok) Environment.Exit(1);
}

record Row(int Ply, string Side, string Kind, string? DiceJson, Dictionary<string, object?>? Move, string? Hash, int GameIndex)
{
    public string MoveJson => JsonSerializer.Serialize(Move ?? new Dictionary<string, object?>());
    public BackgammonReplay.Ply AsPly() => new(Ply, Kind, DiceJson, MoveJson, Hash, Side);
}
