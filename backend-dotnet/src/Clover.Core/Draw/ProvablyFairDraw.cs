using System.Numerics;
using System.Text;

namespace Clover.Core.Draw;

/// <summary>One active ticket entering the draw. One <see cref="DrawEntry"/> per active ticket, so buying
/// more tickets means more entries. <see cref="Points"/> is the owner's loyalty points (drives the boost).</summary>
public sealed record DrawEntry(string TicketId, string TicketCode, string UserId, int Points);

/// <summary>A ticket's resolved slice of the line (base + capped points boost + per-user cap), in canonical order.</summary>
public sealed record WeightedTicket(int Seq, string TicketId, string TicketCode, string UserId, int Points, BigInteger Weight);

/// <summary>The deterministic result for one place: the winning number that was drawn, the total it was
/// drawn against, the digit width for the reveal animation, and who it landed on.</summary>
public sealed record DrawWinnerResult(
    int Place, string UserId, string TicketId, string TicketCode,
    BigInteger Weight, BigInteger WinningNumber, BigInteger TotalAtPlace, int DigitWidth);

/// <summary>The full, reproducible outcome of a draw.</summary>
public sealed record DrawOutcome(
    IReadOnlyList<DrawWinnerResult> Winners,
    string ParticipantsHash,
    BigInteger TotalWeight,
    IReadOnlyList<WeightedTicket> Line);

/// <summary>
/// The provably-fair draw engine — pure, deterministic, and dependency-free so the public verifier can
/// reproduce it byte-for-byte. Given the frozen entries + settings + master seed it always yields the
/// same winners. Design (all locked with Ramin):
///
///   • ONE slice per ticket → every buyer, first to last, always has a non-zero chance (weight ≥ base > 0).
///   • Weight = base × pointsBoost, a saturating curve capped at <c>BoostMaxMilli</c> (default 2.000×):
///     0 points → 1×, ∞ points → 2×; points always help, never hurt, never dominate.
///   • Anti-whale: no single user may exceed <c>UserWeightCapPercent</c> of the whole line (water-filling;
///     auto-relaxes to no-cap when there are too few distinct users for the cap to be feasible).
///   • One user wins at most one place: after a win, ALL of that user's tickets leave the line.
///   • Each place draws a uniform number in [0, remaining-total) from the master seed and lands on the
///     ticket whose interval contains it — the number IS the show, and it's verifiable.
///
/// All weight + interval math is EXACT integer arithmetic (BigInteger) with defined flooring, so a
/// JavaScript verifier reaches the identical result with no floating-point drift.
/// </summary>
public static class ProvablyFairDraw
{
    /// <summary>Run the whole draw end-to-end (freeze the line, then sample). Never mutates <paramref name="entries"/>.</summary>
    public static DrawOutcome Run(IReadOnlyList<DrawEntry> entries, int winnerCount, DrawSettings settings, string masterSeedHex)
    {
        var (line, participantsHash, totalWeight) = ComputeLine(entries, settings);
        var winners = Sample(line, winnerCount, masterSeedHex);
        return new DrawOutcome(winners, participantsHash, totalWeight, line);
    }

    /// <summary>
    /// Freeze the weighted line WITHOUT drawing — resolve every ticket's final weight (base + capped points
    /// boost + per-user cap), in canonical order, plus the participants hash. This is the snapshot taken at
    /// SEAL time (before the beacon block exists); the reveal later feeds the returned line to <see cref="Sample"/>.
    /// </summary>
    public static (IReadOnlyList<WeightedTicket> Line, string ParticipantsHash, BigInteger TotalWeight) ComputeLine(
        IReadOnlyList<DrawEntry> entries, DrawSettings settings)
    {
        var ordered = Order(entries);
        var participantsHash = DrawCrypto.Sha256Hex(Canonical(ordered, settings));

        var ticketWeight = new long[ordered.Count];
        for (var i = 0; i < ordered.Count; i++)
            ticketWeight[i] = TicketWeight(ordered[i].Points, settings);
        var finalWeight = ApplyUserCap(ordered, ticketWeight, settings);

        var line = new WeightedTicket[ordered.Count];
        BigInteger totalWeight = BigInteger.Zero;
        for (var i = 0; i < ordered.Count; i++)
        {
            line[i] = new WeightedTicket(i, ordered[i].TicketId, ordered[i].TicketCode, ordered[i].UserId, ordered[i].Points, finalWeight[i]);
            totalWeight += finalWeight[i];
        }
        return (line, participantsHash, totalWeight);
    }

    /// <summary>
    /// Draw winners from a pre-frozen weighted line using the master seed. Sequential sampling WITHOUT
    /// replacement — after each win ALL of that user's tickets leave the line (one user wins ≤ one place).
    /// The line MUST already be in canonical seq order (as produced by <see cref="ComputeLine"/> and persisted
    /// at seal). Each place records its winning number + total for the show and the public verifier.
    /// </summary>
    public static IReadOnlyList<DrawWinnerResult> Sample(IReadOnlyList<WeightedTicket> line, int winnerCount, string masterSeedHex)
    {
        var n = line.Count;
        var winners = new List<DrawWinnerResult>();
        var removed = new bool[n];
        var wanted = Math.Max(0, winnerCount);

        for (var place = 1; place <= wanted; place++)
        {
            BigInteger total = BigInteger.Zero;
            for (var i = 0; i < n; i++)
                if (!removed[i]) total += line[i].Weight;
            if (total <= BigInteger.Zero) break; // line exhausted (fewer distinct users than winnerCount)

            var r = DrawCrypto.UniformBelow(masterSeedHex, $"place:{place}", total);

            var hit = -1;
            BigInteger acc = BigInteger.Zero;
            for (var i = 0; i < n; i++)
            {
                if (removed[i]) continue;
                acc += line[i].Weight;
                if (r < acc) { hit = i; break; }
            }
            if (hit < 0) break; // unreachable (r < total), but never index past the line

            var e = line[hit];
            var digitWidth = DecimalDigits(total - BigInteger.One);
            winners.Add(new DrawWinnerResult(place, e.UserId, e.TicketId, e.TicketCode, e.Weight, r, total, digitWidth));

            for (var i = 0; i < n; i++)
                if (line[i].UserId == e.UserId) removed[i] = true;
        }
        return winners;
    }

    /// <summary>SHA256 of the canonical, order-independent serialization of the frozen entries + the
    /// settings that shape their weights. Commits to exactly WHO is in and the rules — the entry-set fingerprint.</summary>
    public static string HashCanonical(IReadOnlyList<DrawEntry> entries, DrawSettings settings)
        => DrawCrypto.Sha256Hex(Canonical(Order(entries), settings));

    // ── weighting ──

    /// <summary>base × boost, where boost saturates from 1× (0 points) toward <c>BoostMaxMilli/1000</c> (∞ points).
    /// boostMilli = 1000 + (BoostMaxMilli-1000)·points/(points+half). Exact integer floor throughout. Public so the
    /// admin audit + the public verifier can show a single ticket's resolved weight.</summary>
    public static long TicketWeight(int points, DrawSettings s)
    {
        long p = Math.Max(points, 0);
        long boostMilli = 1000 + (s.BoostMaxMilli - 1000) * p / (p + s.HalfBoostPoints);
        return s.BaseWeightUnits * boostMilli / 1000;
    }

    /// <summary>
    /// Cap any single user's share of the line at <c>UserWeightCapPercent</c> via water-filling: repeatedly
    /// identify the users over the cap and clamp them to <c>cap × finalTotal</c> until the set is stable, then
    /// spread each capped user's allowance across their own tickets. When there are too few distinct users for
    /// the cap to be feasible (distinctUsers × cap% &lt; 100), the cap can't be satisfied and is skipped —
    /// weights stay purely proportional (this is the graceful "low participation" relaxation).
    /// </summary>
    internal static BigInteger[] ApplyUserCap(IReadOnlyList<DrawEntry> ordered, long[] ticketWeight, DrawSettings s)
    {
        var n = ordered.Count;
        var final = new BigInteger[n];

        var userTickets = new Dictionary<string, List<int>>();
        for (var i = 0; i < n; i++)
        {
            if (!userTickets.TryGetValue(ordered[i].UserId, out var list))
                userTickets[ordered[i].UserId] = list = [];
            list.Add(i);
        }

        var c = s.UserWeightCapPercent;
        // No cap, or too few distinct users for the cap to bind → purely proportional.
        if (c <= 0 || (long)userTickets.Count * c < 100)
        {
            for (var i = 0; i < n; i++) final[i] = ticketWeight[i];
            return final;
        }

        var userWeight = new Dictionary<string, BigInteger>();
        foreach (var (u, idxs) in userTickets)
        {
            BigInteger sum = BigInteger.Zero;
            foreach (var i in idxs) sum += ticketWeight[i];
            userWeight[u] = sum;
        }

        // Water-fill: converge on the set of capped users.
        var capped = new HashSet<string>();
        BigInteger capVal = BigInteger.Zero;
        for (var iter = 0; iter <= userTickets.Count + 1; iter++)
        {
            BigInteger uncappedSum = BigInteger.Zero;
            foreach (var (u, w) in userWeight)
                if (!capped.Contains(u)) uncappedSum += w;

            var denom = 100 - capped.Count * c;
            if (denom <= 0) { capped.Clear(); break; } // infeasible → fall back to no cap
            var finalTotal = uncappedSum * 100 / denom;
            capVal = (BigInteger)c * finalTotal / 100;
            if (capVal <= BigInteger.Zero) { capped.Clear(); break; } // degenerate → no cap

            var next = new HashSet<string>();
            foreach (var (u, w) in userWeight)
                if (w > capVal) next.Add(u);
            if (next.SetEquals(capped)) { capped = next; break; }
            capped = next;
        }

        if (capped.Count == 0)
        {
            for (var i = 0; i < n; i++) final[i] = ticketWeight[i];
            return final;
        }

        foreach (var (u, idxs) in userTickets)
        {
            if (capped.Contains(u))
            {
                // Distribute the capped allowance across this user's tickets proportional to their raw
                // weights; give the flooring remainder to the first ticket so the user's total is exact.
                var uw = userWeight[u];
                BigInteger assigned = BigInteger.Zero;
                foreach (var i in idxs)
                {
                    final[i] = capVal * ticketWeight[i] / uw;
                    assigned += final[i];
                }
                final[idxs[0]] += capVal - assigned;
            }
            else
            {
                foreach (var i in idxs) final[i] = ticketWeight[i];
            }
        }

        return final;
    }

    // ── canonical order + serialization (must match the JS verifier) ──

    private static List<DrawEntry> Order(IReadOnlyList<DrawEntry> entries)
        => entries
            .OrderBy(e => e.TicketCode ?? "", StringComparer.Ordinal)
            .ThenBy(e => e.TicketId, StringComparer.Ordinal)
            .ToList();

    private static string Canonical(IReadOnlyList<DrawEntry> ordered, DrawSettings s)
    {
        var sb = new StringBuilder();
        sb.Append($"v1|base={s.BaseWeightUnits}|boostMaxMilli={s.BoostMaxMilli}|halfBoost={s.HalfBoostPoints}|capPercent={s.UserWeightCapPercent}");
        foreach (var e in ordered)
            sb.Append('\n').Append(e.TicketCode ?? "").Append('|').Append(e.UserId).Append('|').Append(e.Points);
        return sb.ToString();
    }

    private static int DecimalDigits(BigInteger v)
        => v <= BigInteger.Zero ? 1 : v.ToString().Length;
}
