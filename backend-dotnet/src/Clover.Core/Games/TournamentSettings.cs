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

    /// <summary>
    /// What the HOST takes, and it is the platform's number rather than theirs — 2026-08-03.
    ///
    /// <para>🎯 This used to be a field on the host's form, bounded by <see cref="MaxCreatorFeeBps"/>,
    /// and Ramin's reading of it was the correct one: it is not a question. A lottery on this platform
    /// has paid <b>10% to the platform and 10% to the creator</b> since the first one — the live
    /// <c>lotteries</c> rows carry exactly that, columns <c>platform_fee_percent</c> /
    /// <c>creator_fee_percent</c> / <c>winners_percent</c> = 10 / 10 / 80 — so a tournament asking its
    /// host to invent their own cut made the same product answer two different ways depending on which
    /// surface you hosted from.</para>
    ///
    /// <para>Kept as a SETTING rather than a constant for the reason the buy-in ceiling is one: a term
    /// an operator can read and change deliberately beats one buried in C# that a refactor deletes
    /// without knowing what it was. <see cref="MaxCreatorFeeBps"/> survives as the bound this is read
    /// through, so a fat-fingered 30% in the settings blob falls back rather than lands.</para>
    /// </summary>
    public int CreatorFeeBps { get; init; }

    /// <summary>
    /// The ceiling on the host's cut. No longer a range a creator picks inside of — see
    /// <see cref="CreatorFeeBps"/> — but still the bound the configured value is read through.
    /// </summary>
    public int MaxCreatorFeeBps { get; init; }

    /// <summary>Registration may not close sooner than this — a tournament nobody could have seen.</summary>
    public int RegistrationMinMinutes { get; init; }

    /// <summary>...nor later than this — a sign-up sheet holding buy-ins for a year is not a tournament.</summary>
    public int RegistrationMaxDays { get; init; }

    /// <summary>The named prize splits, each an array of (place, bps) summing to exactly 10000.</summary>
    public IReadOnlyDictionary<string, IReadOnlyList<PrizeSlice>> PrizeSplits { get; init; }
        = DefaultPrizeSplits;

    /// <summary>
    /// How long a live pairing has to turn up before it walks over. Tournaments Phase 3.
    ///
    /// <para>The window opens when the ROUND opens — the same instant for both players — and not when
    /// the board happens to get created, so nobody's clock starts earlier than their opponent's. Five
    /// minutes is the live type's default: long enough to finish a coffee, short enough that a
    /// one-sitting event does not stall on one absent player per round.</para>
    /// </summary>
    public int PresenceWindowSeconds { get; init; }

    /// <summary>
    /// The pause between one round finishing and the next one's window opening. A minute, so a player
    /// who has just won is not immediately on the clock again in a match they have not seen.
    /// </summary>
    public int RoundBreakSeconds { get; init; }

    /// <summary>
    /// The round windows a creator may pick for a SCHEDULED tournament, in hours. Tournaments Phase 6.
    ///
    /// <para>An allow-list for the reason every other term here is one: the window decides how long
    /// somebody's buy-in is tied up and how quickly they must be available, which makes it a term of
    /// the event rather than a preference.</para>
    /// </summary>
    public IReadOnlyList<int> RoundWindowHours { get; init; } = DefaultRoundWindowHours;

    /// <summary>
    /// Bracket sizes on offer for the SCHEDULED type — the one that actually reaches the schema's
    /// 1024 ceiling. Tournaments Phase 6.
    ///
    /// <para>A separate list rather than a wider <see cref="Capacities"/>: a 512-player one-sitting
    /// tournament is not something this platform should offer, and one list would offer it.</para>
    /// </summary>
    public IReadOnlyList<int> ScheduledCapacities { get; init; } = DefaultScheduledCapacities;

    /// <summary>
    /// How long before a scheduled appointment both players are reminded. Tournaments Phase 6.
    ///
    /// <para>🚨 This is what makes an automatic appointment fair. A live tournament's window opens
    /// while the player is already watching it; a scheduled one puts somebody on a forfeit clock up
    /// to 48 hours later at a time they did not choose. Phase 3 has already paid once for a window
    /// nobody was told about.</para>
    /// </summary>
    public int ReminderLeadMinutes { get; init; }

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

    /// <summary>Phase 6's two defaults, identical to what its migration seeds — same reason as above.</summary>
    public static readonly IReadOnlyList<int> DefaultRoundWindowHours = [12, 24, 48];

    public static readonly IReadOnlyList<int> DefaultScheduledCapacities = [8, 16, 32, 64, 128, 256, 512, 1024];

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
        // 🎯 1000 / 1000 — the platform's ten and the host's ten, the same division a lottery has made
        // since the first one. The rake was 500 until 2026-08-03; see CreatorFeeBps for why both moved
        // together. A tournament already created keeps the pair it was created with: both are
        // snapshotted onto the row and frozen by a trigger the moment it leaves draft.
        RakeBps = 1000,
        CreatorFeeBps = 1000,
        MaxCreatorFeeBps = 1000,
        RegistrationMinMinutes = 15,
        RegistrationMaxDays = 30,
        PrizeSplits = DefaultPrizeSplits,
        PresenceWindowSeconds = 300,
        RoundBreakSeconds = 60,
        RoundWindowHours = DefaultRoundWindowHours,
        ScheduledCapacities = DefaultScheduledCapacities,
        ReminderLeadMinutes = 60,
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
            // Read through its own ceiling as well as the 0..2000 bound: a configured host share above
            // what the platform says a host may take is a typo, and falling back to 10% is the reading
            // that keeps the form's promise ("your fee is 10%") true instead of quietly generous.
            CreatorFeeBps = HostShare(t.CreatorFeeBps, Bounded(t.MaxCreatorFeeBps, d.MaxCreatorFeeBps), d.CreatorFeeBps),
            RegistrationMinMinutes = t.RegistrationMinMinutes is > 0 ? t.RegistrationMinMinutes.Value : d.RegistrationMinMinutes,
            RegistrationMaxDays = t.RegistrationMaxDays is > 0 ? t.RegistrationMaxDays.Value : d.RegistrationMaxDays,
            PrizeSplits = UsableSplits(t.PrizeSplits) ?? d.PrizeSplits,
            // Bounded rather than merely positive: a window of one second forfeits a field that is
            // sitting right there, and one of a week is a live tournament that never ends. Both are
            // typos, and neither is an instruction.
            PresenceWindowSeconds = t.PresenceWindowSeconds is >= MinPresenceWindowSeconds and <= MaxPresenceWindowSeconds
                ? t.PresenceWindowSeconds.Value : d.PresenceWindowSeconds,
            RoundBreakSeconds = t.RoundBreakSeconds is >= 0 and <= MaxRoundBreakSeconds
                ? t.RoundBreakSeconds.Value : d.RoundBreakSeconds,
            RoundWindowHours = UsableWindows(t.RoundWindowHours) ?? d.RoundWindowHours,
            ScheduledCapacities = UsableCapacities(t.ScheduledCapacities) ?? d.ScheduledCapacities,
            // Bounded, not merely positive: a lead of 0 is a reminder that arrives with the forfeit,
            // and one longer than the shortest window would fire before the round even opened.
            ReminderLeadMinutes = t.ReminderLeadMinutes is >= MinReminderLeadMinutes and <= MaxReminderLeadMinutes
                ? t.ReminderLeadMinutes.Value : d.ReminderLeadMinutes,
        };
    }

    /// <summary>Five minutes. A reminder that arrives with the appointment is not one.</summary>
    public const int MinReminderLeadMinutes = 5;

    /// <summary>Six hours — half the shortest window on offer, so it can never precede the round opening.</summary>
    public const int MaxReminderLeadMinutes = 360;

    /// <summary>An hour is the floor and a week the ceiling: outside that it is a typo, not a window.</summary>
    public const int MinRoundWindowHours = 1;
    public const int MaxRoundWindowHours = 168;

    /// <summary>
    /// Keep only round windows that are actually windows. Same reading as every other list here — a
    /// configured list that survives none of it is a mistake, not an instruction to offer nothing.
    /// </summary>
    private static IReadOnlyList<int>? UsableWindows(int[]? configured)
    {
        if (configured is null) return null;
        var usable = configured
            .Where(h => h is >= MinRoundWindowHours and <= MaxRoundWindowHours)
            .Distinct().OrderBy(h => h).ToList();
        return usable.Count > 0 ? usable : null;
    }

    /// <summary>Nobody can open a page, find their board and take a seat in under half a minute.</summary>
    public const int MinPresenceWindowSeconds = 30;

    /// <summary>An hour. Past that a "live, one sitting" tournament is not one.</summary>
    public const int MaxPresenceWindowSeconds = 3600;

    /// <summary>Fifteen minutes. A break is a breather between rounds, not an intermission.</summary>
    public const int MaxRoundBreakSeconds = 900;

    /// <summary>bps outside 0..2000 is a typo, not an instruction — the DB CHECK caps both at 2000.</summary>
    private static int Bounded(int? value, int fallback) => value is >= 0 and <= 2000 ? value.Value : fallback;

    /// <summary>
    /// The host's fixed share, read through BOTH bounds. Above the platform's own ceiling it is not a
    /// generous setting, it is a typo — and one that would make the form's stated "your fee is 10%"
    /// into a lie the creator only discovers at settlement.
    /// </summary>
    private static int HostShare(int? configured, int ceiling, int fallback)
    {
        var value = Bounded(configured, fallback);
        return value <= ceiling ? value : fallback;
    }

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

    /// <summary>The two tournament formats. A NAME, resolved server-side, exactly like a speed.</summary>
    public const string LiveType = "live";
    public const string ScheduledType = "scheduled";

    /// <summary>Is this one of the two formats? Anything else is a client inventing a term.</summary>
    public static bool IsKnownType(string? type)
        => type is LiveType or ScheduledType;

    /// <summary>
    /// The capacities on offer for a given format. Tournaments Phase 6 — the scheduled type has its
    /// own list because it is the one that reaches 1024, and a 512-player one-sitting event is not
    /// something to offer by accident.
    /// </summary>
    public IReadOnlyList<int> CapacitiesFor(string? type)
        => type == ScheduledType ? ScheduledCapacities : Capacities;

    /// <summary>Is this a bracket size the platform offers for this format?</summary>
    public bool AllowsCapacity(int capacity) => Capacities.Contains(capacity);

    public bool AllowsCapacity(string? type, int capacity) => CapacitiesFor(type).Contains(capacity);

    /// <summary>Is this a round window the platform offers? Scheduled tournaments only carry one.</summary>
    public bool AllowsRoundWindow(int hours) => RoundWindowHours.Contains(hours);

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
    /// A split the CREATOR drew, rather than one the platform named — 2026-08-03.
    ///
    /// <para>🎯 Why this exists: hosting a lottery on this platform has always meant choosing how many
    /// winners there are and what each of them gets. A tournament offering four fixed presets instead
    /// was the same product answering the same question two different ways, and Ramin asked for the
    /// lottery's model here. The four named splits survive as <b>presets</b> the form can start from;
    /// they are no longer the whole menu.</para>
    ///
    /// <para>🚨 Every rule below is one the database would raise on anyway
    /// (<c>game_tournaments_guard()</c> checks the array shape, the repeated place and the 10000 sum).
    /// This copy exists so a creator gets "the shares must add up to 100%" at the form instead of a 500
    /// at creation — the same division of labour <see cref="UsableSplits"/> already keeps for the
    /// operator's blob. It is deliberately NOT the only gate: the constraint is.</para>
    ///
    /// <para>Returns the slices in place order, or null with <paramref name="error"/> set. Places must
    /// be exactly 1..n — a split that pays 1st and 3rd but not 2nd is a typo whose victim is whoever
    /// came second.</para>
    /// </summary>
    public static IReadOnlyList<PrizeSlice>? ValidateCustomSplit(
        IReadOnlyList<PrizeSlice>? slices, int capacity, out string? error)
    {
        error = null;
        if (slices is null || slices.Count == 0)
        {
            error = "Choose at least one winner.";
            return null;
        }

        var maxPlaces = capacity > 0 ? MaxPaidPlaces(capacity) : slices.Count;
        if (slices.Count > maxPlaces)
        {
            error = $"A {capacity}-player tournament can pay at most {maxPlaces} places.";
            return null;
        }

        var ordered = slices.OrderBy(s => s.Place).ToList();
        for (var i = 0; i < ordered.Count; i++)
        {
            if (ordered[i].Place != i + 1)
            {
                error = "The paid places must run 1, 2, 3… with no gaps.";
                return null;
            }
            // A place carrying nothing is not a winner, and listing it tells a player they placed in
            // the money when they did not.
            if (ordered[i].Bps <= 0)
            {
                error = "Every winner must get more than 0%.";
                return null;
            }
        }

        // 🚨 Exactly 10000, never "about". 9900 is not nearly all of it — it is 1% of somebody's prize
        // pool with no owner, found by an accountant rather than by a constraint.
        var sum = ordered.Sum(s => (long)s.Bps);
        if (sum != 10000)
        {
            error = "The winners' shares must add up to exactly 100%.";
            return null;
        }

        // Not enforced as an error, deliberately: a creator who pays 2nd more than 1st is making an
        // unusual choice, not an invalid one, and the form already shows it back to them. Same posture
        // ResolveLadder takes on a short final — the allow-list is the gate, taste is not.
        return ordered;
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

    /// <summary>
    /// What to CALL round <paramref name="round"/> of <paramref name="rounds"/>, in a sentence.
    /// Tournaments Phase 7.
    ///
    /// <para>Resolved deepest-first from the same depth idea as <see cref="ResolveRound"/>, and for the
    /// same reason: an 8-player and a 1024-player bracket have different numbers of rounds but both
    /// have a final and a semifinal, so one rule reads correctly at every field size. Anything deeper
    /// than the quarterfinal is named by how many players are still in it — <b>"the round of 64"</b>
    /// rather than "round 4", because a player knows how big the field is and does not know or care
    /// which ordinal their match carries.</para>
    ///
    /// <para>Returned with its article ("the final") so it drops into a sentence unchanged, which is
    /// what every caller needs.</para>
    /// </summary>
    public static string RoundName(int round, int rounds)
    {
        if (round >= rounds) return "the final";
        if (round == rounds - 1) return "the semifinal";
        if (round == rounds - 2) return "the quarterfinal";

        // Players still alive when this round starts: 2^(rounds - round + 1).
        var alive = 1;
        for (var r = round; r <= rounds; r++) alive *= 2;
        return $"the round of {alive}";
    }

    /// <summary>
    /// How many players are still in it once round <paramref name="round"/> has been played.
    /// <c>bracketSize / 2^round</c> — exact whether a node was played or was a bye, which is the same
    /// property <see cref="PlacementForRoundLoser"/> leans on.
    /// </summary>
    public static int RemainingAfterRound(int bracketSize, int round)
    {
        var alive = bracketSize;
        for (var r = 0; r < round; r++) alive /= 2;
        return Math.Max(1, alive);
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

    /* ───────────────────────── where a player finished ───────────────────────── */

    /// <summary>
    /// The placement everyone knocked out in <paramref name="round"/> shares:
    /// <c>bracketSize / 2^round + 1</c>. The champion is 1; the loser of the final is 2.
    /// Tournaments Phase 3.
    ///
    /// <para><b>It is a BAND, and that is a decision rather than an accident.</b> Two players who lost
    /// their semifinal did exactly as well as each other, so both are 3rd. Breaking the tie by seed
    /// would pay one of them more because a random draw put them at seed 2 instead of seed 6 — paying
    /// out on a coin flip — and playing a third-place match to settle it means also playing a 5th–8th
    /// playoff for <c>top_4</c>, which is not the tournament anybody entered.</para>
    ///
    /// <para>🚨 <b>Phase 4 inherits an obligation from this.</b> Because placements tie, a prize split
    /// that names places 3 and 4 has TWO players at 3 and none at 4: those two slices must be POOLED
    /// and divided equally. Paying "the player whose placement = 4" would pay nobody and silently
    /// strand the money. That is the standard convention for single elimination without a playoff, and
    /// it is the one this platform owes.</para>
    ///
    /// <para><b>Correct when the field is not a power of two.</b> Exactly <c>bracketSize / 2^round</c>
    /// players come out of round <c>round</c> whether a node was played or was a bye, so the band is
    /// "one worse than the number still alive". An 11-player field in a 16 bracket has 3 real round-1
    /// matches; their 3 losers are =9th of 11, which is places 9, 10 and 11 — right, even though a full
    /// 16 field would have put 8 players in that same band.</para>
    /// </summary>
    public static int PlacementForRoundLoser(int bracketSize, int round)
    {
        var advancing = bracketSize;
        for (var r = 0; r < round; r++) advancing /= 2;
        return Math.Max(1, advancing) + 1;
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
        [JsonPropertyName("creator_fee_bps")] public int? CreatorFeeBps { get; init; }
        [JsonPropertyName("max_creator_fee_bps")] public int? MaxCreatorFeeBps { get; init; }
        [JsonPropertyName("registration_min_minutes")] public int? RegistrationMinMinutes { get; init; }
        [JsonPropertyName("registration_max_days")] public int? RegistrationMaxDays { get; init; }
        [JsonPropertyName("prize_splits")] public Dictionary<string, PrizeSlice[]?>? PrizeSplits { get; init; }
        [JsonPropertyName("presence_window_seconds")] public int? PresenceWindowSeconds { get; init; }
        [JsonPropertyName("round_break_seconds")] public int? RoundBreakSeconds { get; init; }
        [JsonPropertyName("round_window_hours")] public int[]? RoundWindowHours { get; init; }
        [JsonPropertyName("scheduled_capacities")] public int[]? ScheduledCapacities { get; init; }
        [JsonPropertyName("reminder_lead_minutes")] public int? ReminderLeadMinutes { get; init; }
    }
}
