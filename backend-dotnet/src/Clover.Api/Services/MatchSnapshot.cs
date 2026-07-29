namespace Clover.Api.Services;

/// <summary>
/// Everything a client needs to draw the table, and nothing else. Games Phase 3.
///
/// <para><b>One payload for both seats.</b> Backgammon is a perfect-information game: the position, the
/// dice and the clocks are equally visible to both players, so there is no per-seat filtering to get
/// wrong and no chance of the two boards disagreeing about what happened. Which seat a viewer occupies
/// is the single asymmetry, and it is a prop the client already takes.</para>
///
/// <para><b>Phase 4's secret is handled inside <see cref="FairnessView"/>, not by splitting this
/// payload.</b> The commitment, both client seeds and the chain anchor are public from the first
/// roll; the server seed appears only once the match is terminal. Keeping that rule in ONE place —
/// where the seed is either present or absent — is why the two seats can still be served by one
/// message.</para>
/// </summary>
public sealed record MatchSnapshot
{
    public required string MatchId { get; init; }
    public required string GameSlug { get; init; }
    /// <summary>open_challenge | matched | in_progress | finished | cancelled — read as rules, not lists.</summary>
    public required string Status { get; init; }
    public required long StakeSun { get; init; }

    /// <summary>
    /// Who this challenge is for, while it is still open: public | link | direct. Games Phase 9.
    ///
    /// <para>The client needs it to know which of three quite different things to draw at a waiting
    /// table — "anyone can take this", "copy this link", or "waiting for @someone" — and those are not
    /// derivable from <see cref="Status"/>, which says <c>open_challenge</c> for all three. Carries no
    /// secret: the caller is a player in the match, so they already know who they invited.</para>
    /// </summary>
    public string Visibility { get; init; } = "public";

    public MatchPlayer? PlayerA { get; init; }
    /// <summary>Null while the challenge is still open — that IS the "waiting for an opponent" state.</summary>
    public MatchPlayer? PlayerB { get; init; }

    /// <summary>The player a `direct` challenge names, so the table can say who it is waiting for.</summary>
    public MatchPlayer? Invited { get; init; }

    /// <summary>
    /// The position as it stands, mid-turn moves included, in the engine's canonical form. The client
    /// parses it with the same parser the Phase 4 verifier uses, so the board on screen and the board a
    /// stranger can verify are produced from one string.
    /// </summary>
    public required string Board { get; init; }
    public string? Turn { get; init; }
    public int Ply { get; init; }
    /// <summary>Is the GAME on the board over? In a match to N this is not the same as the match being
    /// over — see <see cref="MatchOver"/>, and note that between games this is false because a new
    /// game has already been dealt in the same transaction that ended the last one.</summary>
    public bool Over { get; init; }
    public string? Winner { get; init; }
    public string? ResultKind { get; init; }

    /// <summary>Points that win the MATCH. 1 = a single game, which is every match played before match
    /// play existed and every one created until the lobby offers a choice.</summary>
    public int MatchTo { get; init; } = 1;
    public int ScoreA { get; init; }
    public int ScoreB { get; init; }
    /// <summary>Which game inside the match is on the board, 0-based.</summary>
    public int GameIndex { get; init; }
    /// <summary>The MATCH is decided. Distinct from <see cref="Over"/>, which is about one game.</summary>
    public bool MatchOver { get; init; }

    public int[]? Dice { get; init; }
    /// <summary>Die VALUES already spent this turn, so the UI can grey the right pips.</summary>
    public int[] DiceSpent { get; init; } = [];
    public MatchMoveDto[] Played { get; init; } = [];

    public bool CanRoll { get; init; }
    /// <summary>
    /// Exactly what the side on roll may do next — computed by the engine, never by the browser. The
    /// client filters this by the checker a player picked up; it does not decide legality, because a
    /// client that decides legality is a client that can be edited into deciding differently.
    /// </summary>
    public MatchMoveDto[] LegalMoves { get; init; } = [];

    public MatchClockView? Clock { get; init; }

    /// <summary>The published dice commitment. Null on a match that has not been dealt yet.</summary>
    public FairnessView? Fairness { get; init; }

    /// <summary>Where the money is. Null on free play, which is most of the time. Games Phase 5.</summary>
    public StakeView? Stake { get; init; }

    /// <summary>Which seats have a live socket. Filled in by the hub, which is the only thing that knows.</summary>
    public PresenceView Presence { get; init; } = new(false, false);

    /// <summary>Set when the stored state could not be read. Surfaced, never papered over.</summary>
    public string? Problem { get; init; }
}

public sealed record MatchPlayer(string Id, string? Username, string? DisplayName, string? AvatarUrl);

/// <summary>
/// The money, as a player is allowed to see it. Games Phase 5.
///
/// <para><b>Same payload for both seats</b>, like everything else in the snapshot — there is nothing
/// here one player may know and the other may not. <see cref="PayoutSun"/> is what the WINNER is owed in
/// total (pot − rake); before the game ends it is what the winner WILL be owed, which is the number both
/// players actually want to see while deciding whether to resign.</para>
///
/// <para><see cref="Held"/> is the honest answer to "has my money moved?" — false once the loser's
/// stake has been collected on-chain and the hold released. <see cref="Paid"/> is the stronger claim,
/// and it is only true once the chain has confirmed the winner's transfer: a broadcast is not an
/// arrival, and this field must never be set from one.</para>
/// </summary>
public sealed record StakeView(
    long StakeSun,
    long PotSun,
    int RakeBps,
    long RakeSun,
    long PayoutSun,
    bool Held,
    bool Settled,
    bool Paid);

/// <summary>One checker move in the MOVER's coordinates: 25 = the bar, 0 = borne off.</summary>
public sealed record MatchMoveDto(int From, int To, int Die, bool Hit);

/// <summary>
/// The clock as of <see cref="ServerNow"/>. The client counts down from these numbers locally for
/// smoothness and re-syncs on every message; it never reports time back, and nothing it believes about
/// the clock has any effect on the result.
/// </summary>
/// <param name="GraceRemainingMs">
/// Milliseconds of reconnection floor still protecting the side on roll, or 0. Games Phase 6 — the UI
/// shows it because a clock that appears to have stopped for no reason is worse than one that says why.
/// </param>
public sealed record MatchClockView(
    int PerMoveMs,
    long PerMoveRemainingMs,
    long ReserveMsA,
    long ReserveMsB,
    string TurnStartedAt,
    string ServerNow,
    long GraceRemainingMs = 0);

public sealed record PresenceView(bool A, bool B);

/// <summary>
/// What a player is told about where their dice come from. Games Phase 4.
///
/// <para><b><see cref="ServerSeed"/> is the entire security boundary of this record.</b> Everything
/// else here is published before the first roll — that is the point, it is a commitment. The seed is
/// what turns those public values into the actual numbers, so while the match is running either
/// player holding it could compute every roll to come. It is populated in exactly one place, gated on
/// the match being terminal.</para>
///
/// <para><see cref="BeaconBlockHash"/> being null is not an error to hide: it means the chain was
/// unreachable when play began and the match ran without that link. The UI says so plainly, and a
/// staked match refuses to start in that state rather than quietly accepting the weaker guarantee.</para>
/// </summary>
public sealed record FairnessView(
    int? Version,
    string? Commit,
    string? ClientSeedA,
    string? ClientSeedB,
    string? BeaconNetwork,
    long? BeaconBlockNumber,
    string? BeaconBlockHash,
    int RollIndex,
    string? ServerSeed);
