namespace Clover.Api.Services;

/// <summary>
/// Everything a client needs to draw the table, and nothing else. Games Phase 3.
///
/// <para><b>One payload for both seats.</b> Backgammon is a perfect-information game: the position, the
/// dice and the clocks are equally visible to both players, so there is no per-seat filtering to get
/// wrong and no chance of the two boards disagreeing about what happened. Which seat a viewer occupies
/// is the single asymmetry, and it is a prop the client already takes.</para>
///
/// <para>⚠️ <b>Phase 4 breaks that symmetry once</b> — <c>server_seed</c> exists but must stay hidden
/// until the match ends. It does not belong on this record: the commit (its hash) does, and the seed
/// itself only after <see cref="Over"/>. The same discipline as the column-scoped grant in the Phase 0
/// migration, one layer up.</para>
/// </summary>
public sealed record MatchSnapshot
{
    public required string MatchId { get; init; }
    public required string GameSlug { get; init; }
    /// <summary>open_challenge | matched | in_progress | finished | cancelled — read as rules, not lists.</summary>
    public required string Status { get; init; }
    public required long StakeSun { get; init; }

    public MatchPlayer? PlayerA { get; init; }
    /// <summary>Null while the challenge is still open — that IS the "waiting for an opponent" state.</summary>
    public MatchPlayer? PlayerB { get; init; }

    /// <summary>
    /// The position as it stands, mid-turn moves included, in the engine's canonical form. The client
    /// parses it with the same parser the Phase 4 verifier uses, so the board on screen and the board a
    /// stranger can verify are produced from one string.
    /// </summary>
    public required string Board { get; init; }
    public string? Turn { get; init; }
    public int Ply { get; init; }
    public bool Over { get; init; }
    public string? Winner { get; init; }
    public string? ResultKind { get; init; }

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

    /// <summary>Which seats have a live socket. Filled in by the hub, which is the only thing that knows.</summary>
    public PresenceView Presence { get; init; } = new(false, false);

    /// <summary>Set when the stored state could not be read. Surfaced, never papered over.</summary>
    public string? Problem { get; init; }
}

public sealed record MatchPlayer(string Id, string? Username, string? DisplayName, string? AvatarUrl);

/// <summary>One checker move in the MOVER's coordinates: 25 = the bar, 0 = borne off.</summary>
public sealed record MatchMoveDto(int From, int To, int Die, bool Hit);

/// <summary>
/// The clock as of <see cref="ServerNow"/>. The client counts down from these numbers locally for
/// smoothness and re-syncs on every message; it never reports time back, and nothing it believes about
/// the clock has any effect on the result.
/// </summary>
public sealed record MatchClockView(
    int PerMoveMs,
    long PerMoveRemainingMs,
    long ReserveMsA,
    long ReserveMsB,
    string TurnStartedAt,
    string ServerNow);

public sealed record PresenceView(bool A, bool B);
