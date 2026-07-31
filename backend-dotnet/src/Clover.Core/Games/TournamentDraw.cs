using System.Globalization;
using System.Security.Cryptography;
using System.Text;

namespace Clover.Core.Games;

/// <summary>
/// The provably-fair bracket draw. Tournaments Phase 2.
///
/// <para>Deliberately tiny and dependency-free — SHA-256 and HMAC-SHA-256 over UTF-8, lowercase hex
/// out — because this exact algorithm is re-implemented in JavaScript
/// (<c>webapp/lib/games/tournament-verify.ts</c>) and must land on the identical bracket. The same
/// discipline, for the same reason, as <c>BackgammonFairness</c> ↔ <c>backgammon-verify.ts</c> and
/// <c>ProvablyFairDraw.Canonical</c> ↔ <c>draw-verify.ts</c>: <b>a derivation two languages compute
/// differently proves nothing.</b> Change nothing here without changing both, and without a golden
/// vector that fails when they drift.</para>
///
/// <para><b>Commit → anchor → reveal</b>, the chain the dice already use:
/// <list type="number">
///   <item>Registration closes. The server generates a seed and publishes
///     <see cref="Commit"/> of it, binding itself to one bracket it cannot yet compute.</item>
///   <item>It also publishes <see cref="EntriesHash"/> — WHO was in the field — so nobody can be
///     added, removed or reordered afterwards.</item>
///   <item>A TRON block height that has NOT been produced is chosen. This is what the commitment
///     alone does not give: without it a server could generate a thousand seeds, look at the bracket
///     each one produces, and commit to the friendliest. You cannot shop for a bracket that depends
///     on a block nobody has mined.</item>
///   <item>Once that block exists its hash is folded in, the permutation is derived, and anyone can
///     recompute every pairing from public data.</item>
/// </list></para>
/// </summary>
public static class TournamentDraw
{
    /// <summary>
    /// Bumped only for a change that alters the derived bracket. Stored per tournament, so an event
    /// drawn under an older scheme keeps verifying under the rules it was actually drawn by, rather
    /// than silently turning red the day the format moves.
    /// </summary>
    public const int Version = 1;

    /// <summary>A fresh 256-bit secret, lowercase hex. Secret until the draw runs.</summary>
    public static string NewSeedHex()
    {
        Span<byte> b = stackalloc byte[32];
        RandomNumberGenerator.Fill(b);
        return Convert.ToHexStringLower(b);
    }

    /// <summary>The public commitment: SHA256(server_seed), published at registration close.</summary>
    public static string Commit(string serverSeedHex) => Sha256Hex(serverSeedHex);

    /// <summary>
    /// Does the revealed seed match the commitment published before the block existed? The first
    /// thing a verifier checks, and the one that makes everything after it mean something.
    /// </summary>
    public static bool CommitHolds(string? serverSeedHex, string? commit)
        => !string.IsNullOrEmpty(serverSeedHex)
        && !string.IsNullOrEmpty(commit)
        && CryptographicOperations.FixedTimeEquals(
               Encoding.UTF8.GetBytes(Commit(serverSeedHex)),
               Encoding.UTF8.GetBytes(commit.Trim().ToLowerInvariant()));

    /* ═════════════════════════════ the field, committed ═════════════════════════════ */

    /// <summary>
    /// The canonical commitment to WHO was in the field:
    /// <c>tnm-entries|v1|{tournamentId}|n={count}|{id},{id},…</c>
    ///
    /// <para>Ids are lowercased and <b>sorted</b>, so the hash commits to the SET of entrants and not
    /// to the order a query happened to return them in — an honest re-query that came back in a
    /// different order must not read as tampering. The count is written separately even though it is
    /// derivable, because <c>n=2|a,b</c> and <c>n=1|a,b</c> must not be able to collide with each
    /// other through some future encoding change.</para>
    ///
    /// <para>Sorting is ORDINAL, not culture-aware. `StringComparer.Ordinal` compares UTF-16 code
    /// units, which for lowercase hex uuids is the same order JavaScript's default `Array.sort()`
    /// gives — that is the whole reason the ids are lowercased first.</para>
    /// </summary>
    public static string EntriesCanonical(string tournamentId, IEnumerable<string> userIds)
    {
        var ids = userIds
            .Select(u => (u ?? "").Trim().ToLowerInvariant())
            .Where(u => u.Length > 0)
            .OrderBy(u => u, StringComparer.Ordinal)
            .ToList();

        return string.Create(CultureInfo.InvariantCulture,
            $"tnm-entries|v{Version}|{tournamentId.ToLowerInvariant()}|n={ids.Count}|{string.Join(",", ids)}");
    }

    /// <summary>SHA256 of <see cref="EntriesCanonical"/> — the value stored in <c>entries_hash</c>.</summary>
    public static string EntriesHash(string tournamentId, IEnumerable<string> userIds)
        => Sha256Hex(EntriesCanonical(tournamentId, userIds));

    /* ═════════════════════════════ the master seed ═════════════════════════════ */

    /// <summary>
    /// <c>SHA256(tnm-master|v1|{tournamentId}|{serverSeed}|{blockHash}|{entriesHash})</c> — the single
    /// value the whole permutation is driven from.
    ///
    /// <para>Every field is present and pipe-separated with no optional parts: an UNANCHORED draw
    /// carries an EMPTY block hash rather than omitting the field, so the two implementations cannot
    /// disagree about how many separators there are. The domain tag makes this stream distinct from
    /// every other HMAC on the platform, so one seed can never be made to mean two things.</para>
    /// </summary>
    public static string MasterSeed(string tournamentId, string serverSeedHex, string? beaconBlockHash, string entriesHash)
        => Sha256Hex(string.Create(CultureInfo.InvariantCulture,
            $"tnm-master|v{Version}|{tournamentId.ToLowerInvariant()}|{serverSeedHex.ToLowerInvariant()}|{(beaconBlockHash ?? "").ToLowerInvariant()}|{entriesHash.ToLowerInvariant()}"));

    /// <summary>
    /// One block of the byte stream the shuffle draws from:
    /// <c>tnm-shuffle|v1|{masterSeed}|{counter}</c>, HMAC'd under the master seed's own bytes.
    /// </summary>
    public static string ShuffleMessage(string masterSeed, int counter)
        => string.Create(CultureInfo.InvariantCulture, $"tnm-shuffle|v{Version}|{masterSeed.ToLowerInvariant()}|{counter}");

    /* ═════════════════════════════ the permutation ═════════════════════════════ */

    /// <summary>
    /// Seed the field: a Fisher–Yates shuffle driven by the master seed's byte stream.
    /// <paramref name="orderedUserIds"/> must already be in a deterministic order (the same sorted
    /// order <see cref="EntriesCanonical"/> commits to), or two verifiers will shuffle different
    /// lists and disagree — which is the single easiest way to break this whole scheme.
    ///
    /// <para>Returns the user ids in SEED order: index 0 is seed 1.</para>
    ///
    /// <para><b>Why rejection sampling.</b> Picking <c>j</c> with <c>value % bound</c> is very slightly
    /// biased whenever <c>bound</c> does not divide 2³², and on a surface whose entire claim is that
    /// the arithmetic is checkable, "the bias is too small to notice" is the wrong answer — it has to
    /// be absent, and visibly so. Values at or above the largest multiple of <c>bound</c> are
    /// discarded and the next four bytes are read. The same discipline as the dice's
    /// <c>RejectAtOrAbove</c>.</para>
    /// </summary>
    public static IReadOnlyList<string> Seed(string masterSeed, IReadOnlyList<string> orderedUserIds)
    {
        var a = orderedUserIds.ToArray();
        if (a.Length < 2) return a;

        var stream = new ByteStream(masterSeed);

        // Fisher–Yates, walking DOWN. Fixed direction and fixed bounds, because "shuffle" is not a
        // specification: an upward loop, or [0,i) instead of [0,i], produces a different permutation
        // from the same bytes and the JS mirror would silently disagree.
        for (var i = a.Length - 1; i > 0; i--)
        {
            var j = stream.NextBelow((uint)(i + 1));
            (a[i], a[j]) = (a[j], a[i]);
        }

        return a;
    }

    /// <summary>
    /// The HMAC counter stream, and the unbiased index draw over it. A struct-free little class so the
    /// JS mirror can be a closure over the same three variables and nothing else.
    /// </summary>
    private sealed class ByteStream(string masterSeed)
    {
        private readonly byte[] _key = Encoding.UTF8.GetBytes(masterSeed);
        private byte[] _block = [];
        private int _pos;
        private int _counter;

        private byte NextByte()
        {
            if (_pos >= _block.Length)
            {
                _block = HMACSHA256.HashData(_key, Encoding.UTF8.GetBytes(ShuffleMessage(masterSeed, _counter++)));
                _pos = 0;
            }
            return _block[_pos++];
        }

        /// <summary>A uniform value in [0, bound). Big-endian four-byte draws, rejecting the tail.</summary>
        public int NextBelow(uint bound)
        {
            if (bound <= 1) return 0;

            // The largest multiple of `bound` that fits in 2³². Everything at or above it is thrown
            // away, which is what makes the remainder exactly uniform rather than nearly so.
            var limit = uint.MaxValue - (uint)((1UL << 32) % bound);

            while (true)
            {
                var v = ((uint)NextByte() << 24) | ((uint)NextByte() << 16) | ((uint)NextByte() << 8) | NextByte();
                if (v <= limit) return (int)(v % bound);
            }
        }
    }

    /* ═════════════════════════════ the bracket ═════════════════════════════ */

    /// <summary>
    /// The bracket a field of this size plays: the <b>smallest power of two ≥ entries</b>, so nobody
    /// who entered is ever turned away. Never the largest ≤ entries — that variant trims a 31-player
    /// field to 16 and refuses fifteen people who had already registered.
    /// </summary>
    public static int BracketSizeFor(int entries)
    {
        var b = 1;
        while (b < entries) b *= 2;
        return Math.Max(2, b);
    }

    /// <summary>
    /// The classic single-elimination seeding order for a bracket of <paramref name="size"/>:
    /// position <c>p</c> holds seed <c>result[p]</c>, and round-1 node <c>j</c> pairs positions
    /// <c>2j</c> and <c>2j+1</c>.
    ///
    /// <para>Built by the standard doubling rule — each seed <c>s</c> in the half-size order expands
    /// to the pair <c>(s, size+1−s)</c> — which is what guarantees the two top seeds can only meet in
    /// the final, the top four only in the semifinals, and so on. For 8 it gives
    /// <c>[1,8,4,5,2,7,3,6]</c>.</para>
    ///
    /// <para><b>This is also what places the byes, and why they are placed well.</b> Seeds above the
    /// field size do not exist, so the nodes holding them become byes — and because this order spreads
    /// the top seeds across the bracket, the byes spread with them instead of clustering at one end.
    /// Nothing has to decide where a bye goes; it falls out of the seeding.</para>
    /// </summary>
    public static IReadOnlyList<int> SeedingOrder(int size)
    {
        var order = new List<int> { 1 };
        for (var n = 1; n < size; n *= 2)
        {
            var next = new List<int>(n * 2);
            foreach (var s in order)
            {
                next.Add(s);
                next.Add(n * 2 + 1 - s);
            }
            order = next;
        }
        return order;
    }

    /// <summary>
    /// The first round, as pairings. <paramref name="seedOrder"/> is the output of <see cref="Seed"/>
    /// (index 0 = seed 1). Node <c>j</c> of the result is round-1 slot <c>j</c>.
    ///
    /// <para>A node whose second position holds a seed above the field size is a <b>bye</b>:
    /// <c>PlayerB</c> is null and <c>PlayerA</c> advances without playing.</para>
    ///
    /// <para>⚠️ <b>What is and is not guaranteed about byes</b> — stated carefully because the Phase 0b
    /// migration overclaimed it and the correction matters for Phase 3:
    /// <list type="bullet">
    ///   <item><b>True:</b> byes are always fewer than the round-1 slots (B−N &lt; B/2, because B is
    ///     the smallest power of two ≥ N and therefore N &gt; B/2), so <b>no round-1 node is ever
    ///     empty</b> — every node has at least one real player, and there are no phantom matches.</item>
    ///   <item><b>NOT true, and the Phase 0b comment said it was:</b> that two byes can never meet in
    ///     round 2. They can, whenever the field is small enough relative to the bracket — an
    ///     11-player field in a 16 bracket gives seeds 4 and 5 byes, and their nodes feed the same
    ///     round-2 slot. That is ordinary in every real tournament and needs no special handling; it
    ///     simply is not the guarantee that was claimed.</item>
    /// </list></para>
    /// </summary>
    public static IReadOnlyList<Pairing> FirstRound(IReadOnlyList<string> seedOrder, int bracketSize)
    {
        var order = SeedingOrder(bracketSize);
        var n = seedOrder.Count;
        var pairings = new List<Pairing>(bracketSize / 2);

        for (var j = 0; j < bracketSize / 2; j++)
        {
            var seedTop = order[j * 2];
            var seedBottom = order[j * 2 + 1];

            // Seeds are 1-based; the array is not. A seed above the field size does not exist.
            var top = seedTop <= n ? seedOrder[seedTop - 1] : null;
            var bottom = seedBottom <= n ? seedOrder[seedBottom - 1] : null;

            // The standard order always puts the LOWER seed number first, so a bye is always
            // (someone, nobody) and never (nobody, someone). Asserted rather than assumed, because a
            // node with a player in the second position and a bye in the first would break every
            // downstream reader that treats PlayerA as "the one who advances".
            if (top is null && bottom is not null)
                throw new InvalidOperationException(
                    $"bracket {bracketSize}, slot {j}: seeding order put the bye first ({seedTop}/{seedBottom})");

            pairings.Add(new Pairing(j, seedTop, seedBottom, top, bottom));
        }

        return pairings;
    }

    /// <summary>How many rounds a bracket of this size has. 8 → 3, 16 → 4, 1024 → 10.</summary>
    public static int RoundsFor(int bracketSize)
    {
        var rounds = 0;
        for (var n = bracketSize; n > 1; n /= 2) rounds++;
        return rounds;
    }

    /// <summary>
    /// Where a node's winner goes: node <c>(r, s)</c> feeds <c>(r+1, s/2)</c>, and an <b>even</b> slot
    /// lands in that node's <c>player_a</c> while an <b>odd</b> slot lands in <c>player_b</c>.
    ///
    /// <para><b>Extracted rather than repeated, and that is the whole reason it exists.</b> The Phase 2
    /// draw already walks byes forward with exactly this arithmetic written inline, and Phase 3's engine
    /// needs the same walk for every round. Two copies of a topology rule is how a bracket ends up with
    /// a winner in the wrong half — a bug that is invisible until a semifinal pairs the wrong two people,
    /// by which point the tournament has been played. One function, one test, both callers.</para>
    ///
    /// <para>Mirrored in <c>webapp/lib/games/tournament-verify.ts</c> like everything else in this file:
    /// the public bracket page draws the tree from this same rule, and a page that disagrees with the
    /// engine about which node feeds which would render an honest tournament as a broken one.</para>
    /// </summary>
    public static Feed FeedFrom(int round, int slot) => new(round + 1, slot / 2, slot % 2 == 0);

    /// <summary>Where one node's winner is written: the node it feeds, and which seat of it.</summary>
    public readonly record struct Feed(int Round, int Slot, bool IntoPlayerA)
    {
        /// <summary>The column name, so a caller never has to re-decide which way round it is.</summary>
        public string Column => IntoPlayerA ? "player_a" : "player_b";
    }

    public static string Sha256Hex(string input)
        => Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(input)));

    /// <summary>
    /// One round-1 node. <paramref name="PlayerB"/> null means a bye — there was never an opponent,
    /// which is a different fact from a walkover (both players known, one did not show).
    /// </summary>
    public sealed record Pairing(int Slot, int SeedA, int SeedB, string? PlayerA, string? PlayerB)
    {
        public bool IsBye => PlayerB is null;
    }
}
