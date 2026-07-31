using System.Text.Json;
using System.Text.Json.Serialization;

namespace Clover.Core.Games;

/// <summary>
/// The allow-lists a creator's tournament choices are resolved against, read from
/// <c>platform_settings['games_settings'].tournaments</c>. Tournaments Phase 1.
///
/// <para><b>Why every term is looked up instead of accepted.</b> This section has already learned it
/// twice — a speed is a NAME (<see cref="MatchSettings.SpeedsFrom"/>) and a match length is looked up
/// (<see cref="MatchSettings.MatchLengthsFrom"/>) — because the clock and the length are terms of the
/// bet, and a client-supplied term is not a term. A tournament has more of them, and one that
/// matters more than any clock: <b>the prize split</b>. A creator picks the name <c>top_3</c>; they
/// never send basis points. That is what stops a hosted event from advertising a division of other
/// people's money that the platform would not pay.</para>
///
/// <para>Every reader here degrades field by field, exactly like <see cref="MatchSettings"/>: a
/// half-edited blob loses one knob, never the ability to host. The one exception is
/// <see cref="MaxBuyInSun"/>, which fails CLOSED — see its docs.</para>
/// </summary>
public sealed record TournamentSettings
{
    /// <summary>
    /// Is the tournament surface visible to anyone but an admin? Dark on arrival, exactly as the games
    /// section itself was. Phase 1 can create and register, but nothing advances a bracket until Phase
    /// 3, so turning this on early would advertise a race with no track.
    /// </summary>
    public bool Enabled { get; init; }

    /// <summary>
    /// 🚨 <b>The money gate.</b> The largest buy-in this platform will accept, in sun. It is <b>0</b>
    /// until Phase 4 can pay a prize out, because money may not enter a system that cannot yet pay it
    /// out — the plan's standing rule.
    ///
    /// <para>It is a ceiling in the settings rather than an <c>if (buyIn > 0) throw</c> in a service
    /// because a constraint an operator can see is a constraint someone can lift deliberately, and one
    /// buried in C# is a constraint someone deletes during a refactor without knowing what it was.</para>
    ///
    /// <para><b>Fails closed.</b> Absent, unreadable or negative all read as 0. Every other knob here
    /// falls back to something permissive; this one is the only value where "I could not read the
    /// setting" must never mean "so anything goes".</para>
    /// </summary>
    public long MaxBuyInSun { get; init; }

    /// <summary>Bracket sizes on offer, ascending. Powers of two — single elimination has no other shape.</summary>
    public IReadOnlyList<int> Capacities { get; init; } = DefaultCapacities;

    /// <summary>What the platform takes from a tournament pool, locked onto the row at creation.</summary>
    public int RakeBps { get; init; }

    /// <summary>The ceiling on what a host may take. Their own choice is validated against it.</summary>
    public int MaxCreatorFeeBps { get; init; }

    /// <summary>Registration may not close sooner than this — a tournament nobody could have seen.</summary>
    public int RegistrationMinMinutes { get; init; }

    /// <summary>...nor later than this — a sign-up sheet holding buy-ins for a year is not a tournament.</summary>
    public int RegistrationMaxDays { get; init; }

    /// <summary>The named prize splits, each an array of (place, bps) summing to exactly 10000.</summary>
    public IReadOnlyDictionary<string, IReadOnlyList<PrizeSlice>> PrizeSplits { get; init; }
        = DefaultPrizeSplits;

    /// <summary>One paid place. <c>Bps</c> is of the pool AFTER the creator fee and the rake.</summary>
    public sealed record PrizeSlice(
        [property: JsonPropertyName("place")] int Place,
        [property: JsonPropertyName("bps")] int Bps);

    /* ───────────────────────── defaults ───────────────────────── */

    /// <summary>
    /// Deliberately identical to what the Phase 1 migration seeds, so a platform nobody has configured
    /// offers the same choices as one that has been. The same posture as
    /// <see cref="MatchSettings.Defaults"/> — a missing settings row must not host a subtly different
    /// tournament that nobody notices.
    /// </summary>
    public static readonly IReadOnlyList<int> DefaultCapacities = [8, 16, 32, 64];

    public static readonly IReadOnlyDictionary<string, IReadOnlyList<PrizeSlice>> DefaultPrizeSplits =
        new Dictionary<string, IReadOnlyList<PrizeSlice>>
        {
            ["winner_takes_all"] = [new(1, 10000)],
            ["top_2"] = [new(1, 6500), new(2, 3500)],
            ["top_3"] = [new(1, 5000), new(2, 3000), new(3, 2000)],
            ["top_4"] = [new(1, 4000), new(2, 2500), new(3, 2000), new(4, 1500)],
        };

    /// <summary>
    /// What a platform with no tournament configuration offers. Note <see cref="MaxBuyInSun"/> is 0 and
    /// <see cref="Enabled"/> is false: the two switches that gate anything dangerous both default to
    /// the safe side, so "the settings row is missing" can never be the reason money got in.
    /// </summary>
    public static TournamentSettings Defaults => new()
    {
        Enabled = false,
        MaxBuyInSun = 0,
        Capacities = DefaultCapacities,
        RakeBps = 500,
        MaxCreatorFeeBps = 1000,
        RegistrationMinMinutes = 15,
        RegistrationMaxDays = 30,
        PrizeSplits = DefaultPrizeSplits,
    };

    /* ───────────────────────── reading the blob ───────────────────────── */

    /// <summary>
    /// Read <c>games_settings</c> (the whole blob, as every other reader in this section takes it) and
    /// project its <c>tournaments</c> object. Anything missing or nonsensical falls back field by
    /// field — except the buy-in ceiling, which falls back to 0.
    /// </summary>
    public static TournamentSettings FromPlatform(string? platformJson)
    {
        var d = Defaults;
        if (string.IsNullOrWhiteSpace(platformJson)) return d;

        TournamentsDto? t;
        try
        {
            t = JsonSerializer.Deserialize<PlatformDto>(platformJson)?.Tournaments;
        }
        catch (JsonException)
        {
            return d;
        }

        if (t is null) return d;

        return new TournamentSettings
        {
            Enabled = t.Enabled ?? false,
            // Fails closed on purpose: a negative or absent ceiling is not "no ceiling".
            MaxBuyInSun = t.MaxBuyInSun is > 0 ? t.MaxBuyInSun.Value : 0,
            Capacities = UsableCapacities(t.Capacities) ?? d.Capacities,
            RakeBps = Bounded(t.RakeBps, d.RakeBps),
            MaxCreatorFeeBps = Bounded(t.MaxCreatorFeeBps, d.MaxCreatorFeeBps),
            RegistrationMinMinutes = t.RegistrationMinMinutes is > 0 ? t.RegistrationMinMinutes.Value : d.RegistrationMinMinutes,
            RegistrationMaxDays = t.RegistrationMaxDays is > 0 ? t.RegistrationMaxDays.Value : d.RegistrationMaxDays,
            PrizeSplits = UsableSplits(t.PrizeSplits) ?? d.PrizeSplits,
        };
    }

    /// <summary>bps outside 0..2000 is a typo, not an instruction — the DB CHECK caps both at 2000.</summary>
    private static int Bounded(int? value, int fallback) => value is >= 0 and <= 2000 ? value.Value : fallback;

    /// <summary>
    /// Keep only capacities that are actually bracket-shaped: a power of two inside the DB's sanity
    /// bound. A configured list that survives none of that is a mistake, not an instruction to offer
    /// nothing — the same reading <see cref="MatchSettings.MatchLengthsFrom"/> gives an empty list.
    /// </summary>
    private static IReadOnlyList<int>? UsableCapacities(int[]? configured)
    {
        if (configured is null) return null;

        var usable = configured
            .Where(n => n is >= MinCapacity and <= MaxCapacity && (n & (n - 1)) == 0)
            .Distinct()
            .OrderBy(n => n)
            .ToList();

        return usable.Count > 0 ? usable : null;
    }

    /// <summary>
    /// Keep only splits that are payable: at least one place, no repeats, every share positive, and the
    /// whole thing summing to exactly 10000 bps.
    ///
    /// <para>A split that does not close is the failure this catches, and it is worth being strict
    /// about: 9900 bps is not "nearly all of it", it is 1% of a prize pool with no owner, discovered by
    /// an accountant rather than by a constraint. <c>game_tournaments_guard()</c> refuses it in the
    /// database too — this is the copy that makes the operator's typo visible as "that split is not on
    /// offer" instead of as a 500 at creation time.</para>
    /// </summary>
    private static IReadOnlyDictionary<string, IReadOnlyList<PrizeSlice>>? UsableSplits(
        Dictionary<string, PrizeSlice[]?>? configured)
    {
        if (configured is null) return null;

        var usable = new Dictionary<string, IReadOnlyList<PrizeSlice>>();
        foreach (var (rawName, slices) in configured)
        {
            var name = rawName.Trim().ToLowerInvariant();
            if (name.Length == 0 || slices is null || slices.Length == 0) continue;
            if (slices.Any(s => s.Bps <= 0 || s.Place < 1)) continue;
            if (slices.Select(s => s.Place).Distinct().Count() != slices.Length) continue;
            if (slices.Sum(s => (long)s.Bps) != 10000) continue;

            usable[name] = slices.OrderBy(s => s.Place).ToList();
        }

        return usable.Count > 0 ? usable : null;
    }

    /* ───────────────────────── resolving one creator's choices ───────────────────────── */

    /// <summary>The DB's CHECK floor on <c>capacity</c>. A sanity bound, not the product's list.</summary>
    public const int MinCapacity = 4;

    /// <summary>The DB's CHECK ceiling. Phase 6's scheduled type is what actually reaches it.</summary>
    public const int MaxCapacity = 1024;

    /// <summary>Is this a bracket size the platform offers?</summary>
    public bool AllowsCapacity(int capacity) => Capacities.Contains(capacity);

    /// <summary>
    /// The slices for a named split, or <b>null when the name is not on offer</b> — the caller turns
    /// that into a refusal, the same contract <see cref="MatchSettings.WithSpeed"/> keeps so nothing in
    /// the core has to know what an HTTP status is.
    /// </summary>
    public IReadOnlyList<PrizeSlice>? ResolvePrizeSplit(string? name)
    {
        var wanted = (name ?? "").Trim().ToLowerInvariant();
        if (wanted.Length == 0) return null;
        return PrizeSplits.TryGetValue(wanted, out var slices) ? slices : null;
    }

    /// <summary>
    /// How many places a bracket of this size may pay. <b>Half the field</b>, and never more.
    ///
    /// <para>Paying more than half means paying somebody knocked out in round one, which turns a
    /// tournament into a partial refund with extra steps. It also has a real perverse effect on a paid
    /// event: if losing in the first round returns most of the buy-in, entering is close to free and
    /// the prize pool stops meaning anything.</para>
    /// </summary>
    public static int MaxPaidPlaces(int capacity) => Math.Max(1, capacity / 2);

    /* ───────────────────────── the match-length ladder ───────────────────────── */

    /// <summary>
    /// The ladder stored on the tournament: round → points. Keys are <c>final</c>, <c>semi</c>,
    /// <c>quarter</c> and <c>default</c>, mirroring the worldwide "longer as you go deeper" custom.
    ///
    /// <para>Named by DEPTH rather than by round number on purpose: an 8-player and a 64-player
    /// tournament have different numbers of rounds but both have a final and a semifinal, so one ladder
    /// reads correctly at every field size. <see cref="ResolveRound"/> is the single place that turns a
    /// name into a round.</para>
    /// </summary>
    public sealed record Ladder(int Final, int Semi, int Quarter, int Default)
    {
        /// <summary>What every match is worth when a creator says nothing: one game, as it always was.</summary>
        public static Ladder Single => new(1, 1, 1, 1);

        public Dictionary<string, int> ToJsonShape() => new()
        {
            ["final"] = Final,
            ["semi"] = Semi,
            ["quarter"] = Quarter,
            ["default"] = Default,
        };
    }

    /// <summary>
    /// The points that win round <paramref name="round"/> of <paramref name="rounds"/>.
    ///
    /// <para>Resolution runs deepest-first — final, then semi, then quarter, then the default — so a
    /// four-round bracket reads 4=final, 3=semi, 2=quarter, 1=default, and a two-round bracket reads
    /// 2=final, 1=semi without the quarter rung ever being reached. That is the property that lets one
    /// ladder describe every field size.</para>
    /// </summary>
    public static int ResolveRound(Ladder ladder, int round, int rounds)
    {
        if (round >= rounds) return ladder.Final;
        if (round == rounds - 1) return ladder.Semi;
        if (round == rounds - 2) return ladder.Quarter;
        return ladder.Default;
    }

    /// <summary>How many rounds a bracket of this size has. 8 → 3, 16 → 4, 1024 → 10.</summary>
    public static int RoundsFor(int bracketSize)
    {
        var rounds = 0;
        for (var n = bracketSize; n > 1; n /= 2) rounds++;
        return rounds;
    }

    /// <summary>
    /// The bracket a field of <paramref name="entries"/> confirmed players actually plays:
    /// <b>the SMALLEST power of two ≥ entries</b>, so nobody who paid is ever turned away, and
    /// <c>result − entries</c> of them get a first-round bye drawn by the same provably-fair
    /// permutation as the pairings.
    ///
    /// <para>Never the largest power of two ≤ entries. That variant trims a 31-player field to 16 and
    /// refuses fifteen people who had already paid — see the plan's "The undersubscribed field".</para>
    /// </summary>
    public static int BracketSizeFor(int entries)
    {
        var b = 1;
        while (b < entries) b *= 2;
        return Math.Max(2, b);
    }

    /* ───────────────────────── the operator-facing blob ───────────────────────── */

    private sealed record PlatformDto
    {
        [JsonPropertyName("tournaments")] public TournamentsDto? Tournaments { get; init; }
    }

    private sealed record TournamentsDto
    {
        [JsonPropertyName("enabled")] public bool? Enabled { get; init; }
        [JsonPropertyName("max_buy_in_sun")] public long? MaxBuyInSun { get; init; }
        [JsonPropertyName("capacities")] public int[]? Capacities { get; init; }
        [JsonPropertyName("rake_bps")] public int? RakeBps { get; init; }
        [JsonPropertyName("max_creator_fee_bps")] public int? MaxCreatorFeeBps { get; init; }
        [JsonPropertyName("registration_min_minutes")] public int? RegistrationMinMinutes { get; init; }
        [JsonPropertyName("registration_max_days")] public int? RegistrationMaxDays { get; init; }
        [JsonPropertyName("prize_splits")] public Dictionary<string, PrizeSlice[]?>? PrizeSplits { get; init; }
    }
}
