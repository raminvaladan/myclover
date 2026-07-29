namespace Clover.Core.Games.Backgammon;

/// <summary>
/// Where a match stands in relation to the Crawford rule. Match play, Phase 7.
///
/// <para><b>Three states, not two</b> — the half-implementation that models this as one boolean
/// ("is it Crawford?") cannot tell "not yet" from "already played", and so either turns the cube off
/// for the rest of the match or turns it back on for a second Crawford game. Both are wrong, and both
/// look right in a two-game test.</para>
/// </summary>
public enum CrawfordStage
{
    /// <summary>Nobody is one point from the target yet. Ordinary doubling.</summary>
    Inactive = 0,

    /// <summary>
    /// The Crawford game itself: the ONE game played after either side reached match point. No
    /// doubling in it — otherwise the trailer, who has nothing to lose, doubles for free every game.
    /// </summary>
    Armed,

    /// <summary>
    /// Crawford has been played. Post-Crawford, and doubling resumes for the rest of the match — this
    /// is the state that must never arm a second time, however the score moves afterwards.
    /// </summary>
    Spent,
}

/// <summary>
/// The score of a MATCH — several games played to a target number of points. Match play, Phase 2.
///
/// <para><b>The distinction this type exists to draw.</b> <see cref="BackgammonGame"/> knows when a
/// GAME is over and how badly; nothing until now knew what a game was WORTH or when a MATCH was over.
/// Those are different questions, and conflating them is how "first to 5" silently becomes "first to
/// 1 played five times".</para>
///
/// <para><b>Points, never money.</b> A gammon is 2 points and a backgammon 3, multiplied by the
/// doubling cube (<see cref="BackgammonCube"/>, Phase 7). None of that touches the pot: a stake buys a seat in the MATCH,
/// the pot is flat, and it settles once when the match ends. That is the decision the whole
/// initiative rests on — see <c>docs/games-match-play-plan.md</c> — and it is why the escrow
/// functions did not have to change by a line.</para>
///
/// <para><b>Why this is not stored in <c>game_matches.state</c>.</b> The series lives in COLUMNS —
/// <c>match_to</c>, <c>score_a</c>, <c>score_b</c>, <c>game_index</c> — added by the Phase 1 migration
/// and written in the same transaction as the state blob. Putting it in both places would be two
/// truths that can drift, which is exactly what <see cref="BackgammonMatchState"/>'s own remarks warn
/// against about the display board. It also means the state blob's version does NOT change for match
/// play, so a match in flight across the Phase 3 deploy still reads — the trap that would otherwise
/// have voided and refunded every live match.</para>
///
/// <para>Pure and immutable like the rest of <c>Clover.Core</c>: every method is a function of its
/// arguments, so "a gammon at 4–0 in a 5-pointer ends it at 6–0" is an ordinary unit test.</para>
/// </summary>
public sealed record BackgammonMatchScore
{
    /// <summary>
    /// A match to one point: a single game, and the behaviour of every match this platform has ever
    /// played. It is the default of <c>game_matches.match_to</c> for exactly that reason — a row that
    /// predates match play, or a caller that has not learned about it, plays what it always played.
    /// </summary>
    public const int SingleGame = 1;

    /// <summary>The cube's floor — 1 means it has not been turned, which is where every game starts.</summary>
    public const int MinCube = 1;

    /// <summary>The cube's ceiling. Six doublings; beyond it the cube has no face to show.</summary>
    public const int MaxCube = 64;

    /// <summary>
    /// A sanity ceiling on the target, matching the CHECK the Phase 1 migration put on the column.
    /// The lengths actually OFFERED are the operator's, in <c>games_settings.match.lengths</c> — this
    /// is only the bound past which a value is not a long match but a bug.
    /// </summary>
    public const int MaxMatchTo = 99;

    /// <summary>Points that win the match. <see cref="SingleGame"/> means one game decides it.</summary>
    public required int MatchTo { get; init; }

    public int ScoreA { get; init; }
    public int ScoreB { get; init; }

    /// <summary>Which game inside the match is in flight, 0-based. Stays 0 for a single-game match.</summary>
    public int GameIndex { get; init; }

    /// <summary>
    /// Has the Crawford game been played? The <c>crawford_done</c> column, and the reason it has to be
    /// a column rather than something derived: once both sides are past match point the score alone
    /// can no longer say whether the free game has already happened. Phase 7.
    /// </summary>
    public bool CrawfordDone { get; init; }

    /// <summary>A fresh match. Throws on a target that is not a match — see <see cref="MaxMatchTo"/>.</summary>
    public static BackgammonMatchScore New(int matchTo)
    {
        RequireMatchTo(matchTo);
        return new BackgammonMatchScore { MatchTo = matchTo };
    }

    /// <summary>
    /// The score as the database has it — the four columns, read back.
    ///
    /// <para><b>It throws rather than repairing.</b> A pair of scores that both reach the target cannot
    /// be produced by <see cref="Award"/>, which refuses to score a decided match; if the columns say
    /// otherwise the row is corrupt, and the caller's correct response is the unreadable-match path
    /// that already exists (surface it, void and refund) — not to pick a winner. Guessing which of two
    /// impossible numbers to believe is how someone gets paid for a match they did not win.</para>
    /// </summary>
    public static BackgammonMatchScore Resume(
        int matchTo, int scoreA, int scoreB, int gameIndex, bool crawfordDone = false)
    {
        RequireMatchTo(matchTo);
        if (scoreA < 0 || scoreB < 0)
            throw new FormatException($"A match score cannot be negative, got {scoreA}–{scoreB}.");
        if (gameIndex < 0)
            throw new FormatException($"A game index cannot be negative, got {gameIndex}.");
        if (scoreA >= matchTo && scoreB >= matchTo)
            throw new FormatException(
                $"Both players are at or past the target ({scoreA}–{scoreB} to {matchTo}); only one side scores per game, so this row cannot have been played.");

        return new BackgammonMatchScore
        {
            MatchTo = matchTo,
            ScoreA = scoreA,
            ScoreB = scoreB,
            GameIndex = gameIndex,
            CrawfordDone = crawfordDone,
        };
    }

    /// <summary>True when this is a series rather than the single game the platform played until now.</summary>
    public bool IsMatchPlay => MatchTo > SingleGame;

    /// <summary>
    /// Has someone reached the target? <b>A tie is structurally impossible</b> — exactly one side
    /// scores per game and the match ends the instant the target is reached — which is why an even
    /// match length is perfectly playable and the Phase 1 migration deliberately does not forbid one.
    /// </summary>
    public bool IsOver => ScoreA >= MatchTo || ScoreB >= MatchTo;

    /// <summary>Who won the match, or null while it is still running.</summary>
    public Side? Winner => !IsOver ? null : ScoreA >= MatchTo ? Side.A : Side.B;

    public int Of(Side side) => side == Side.A ? ScoreA : ScoreB;

    /// <summary>
    /// How many more points this side needs. 0 once they have it. The UI wants it, and Phase 7 wants
    /// it too: the Crawford game is the one played when this reaches 1 for either side.
    /// </summary>
    public int PointsToWin(Side side) => Math.Max(0, MatchTo - Of(side));

    /// <summary>
    /// Where this match stands on Crawford. Derived from the score and one stored bit, never guessed:
    /// the game in flight is the Crawford game when somebody is one point short and the free game has
    /// not been played yet.
    ///
    /// <para><b>Why <see cref="CrawfordDone"/> is checked first.</b> Once spent it stays spent, whatever
    /// the score does afterwards — including the common case where the trailer then reaches match point
    /// too and both sides sit one point away. Reading the score first would arm a second Crawford game
    /// there, and hand the leader a free game they are not entitled to.</para>
    ///
    /// <para>A match to one point never arms it: there is no game after the game that decides it.</para>
    /// </summary>
    public CrawfordStage Crawford
        => CrawfordDone ? CrawfordStage.Spent
            : !IsMatchPlay || IsOver ? CrawfordStage.Inactive
            : PointsToWin(Side.A) == 1 || PointsToWin(Side.B) == 1 ? CrawfordStage.Armed
            : CrawfordStage.Inactive;

    /// <summary>The game in flight is the Crawford game, so the cube is off for it.</summary>
    public bool IsCrawfordGame => Crawford == CrawfordStage.Armed;

    /// <summary>
    /// What a game is worth: 1 normal, 2 for a gammon, 3 for a backgammon, times the cube.
    ///
    /// <para>A game conceded by its loser — <c>resign game</c>, as opposed to resigning the match —
    /// is scored as <see cref="BackgammonResult.Normal"/> at the current cube. There is no separate
    /// enum value for it because there is no separate arithmetic: a concession is a normal loss unless
    /// the loser chooses to concede at a higher level, which this version does not offer.</para>
    /// </summary>
    public static int PointsFor(BackgammonResult result, int cube = MinCube)
    {
        RequireCube(cube);
        var basePoints = result switch
        {
            BackgammonResult.Normal => 1,
            BackgammonResult.Gammon => 2,
            BackgammonResult.Backgammon => 3,
            _ => throw new ArgumentOutOfRangeException(nameof(result), result, "Not a scoreable result."),
        };
        return basePoints * cube;
    }

    /// <summary>
    /// Score a finished game and move to the next one.
    ///
    /// <para>The result may carry the score past the target — a gammon at 4–0 in a five-point match
    /// ends it 6–0 — and that is correct, not something to clamp. The match is won at the moment the
    /// target is reached; by how much is a fact about the last game, and clamping it would erase
    /// evidence of what was actually played.</para>
    ///
    /// <para><see cref="GameIndex"/> advances even on the game that ends the match. The index names
    /// the next game to be played, and a finished match's value for it is the count of games it
    /// took — which is the number the result card wants.</para>
    ///
    /// <para><b>Crawford is spent HERE, by the game that was played under it</b> — read off
    /// <c>this</c>, before the points land, because the game being scored is the one just finished.
    /// Setting the flag when the score first reaches match point instead would spend Crawford on the
    /// game that ARMED it, and the free game would never be played.</para>
    /// </summary>
    public BackgammonMatchScore Award(Side winner, BackgammonResult result, int cube = MinCube)
    {
        if (IsOver)
            throw new InvalidOperationException($"The match is already decided ({ScoreA}–{ScoreB} to {MatchTo}).");

        var points = PointsFor(result, cube);
        return this with
        {
            ScoreA = winner == Side.A ? ScoreA + points : ScoreA,
            ScoreB = winner == Side.B ? ScoreB + points : ScoreB,
            GameIndex = GameIndex + 1,
            CrawfordDone = CrawfordDone || IsCrawfordGame,
        };
    }

    private static void RequireMatchTo(int matchTo)
    {
        if (matchTo < SingleGame || matchTo > MaxMatchTo)
            throw new ArgumentOutOfRangeException(
                nameof(matchTo), matchTo, $"A match is played to {SingleGame}–{MaxMatchTo} points.");
    }

    /// <summary>
    /// The cube is a power of two from 1 to 64 — the six faces it has, plus the centred 1 it starts at.
    /// Checked here rather than trusted, because this multiplier is what a game is worth, and a value
    /// that is neither a face nor a starting position did not come from a legal double.
    /// </summary>
    private static void RequireCube(int cube)
    {
        if (cube < MinCube || cube > MaxCube || (cube & (cube - 1)) != 0)
            throw new ArgumentOutOfRangeException(
                nameof(cube), cube, $"The cube is a power of two from {MinCube} to {MaxCube}.");
    }

    public override string ToString() => $"{ScoreA}–{ScoreB} to {MatchTo}";
}
