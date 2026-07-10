using System.Text.Json;

namespace Clover.Core.Draw;

/// <summary>
/// Tunable knobs for the provably-fair "Live Glass Draw" engine. Stored as a single jsonb blob under
/// <c>platform_settings.key = 'draw_settings'</c> so an admin can retune them later (Phase 6) without a
/// redeploy. <see cref="FromJson"/> is defensive — any missing/garbage field falls back to the default,
/// so a partial or malformed blob never breaks a draw.
/// </summary>
public sealed record DrawSettings
{
    /// <summary>Max points multiplier for a single ticket's weight, in thousandths (2000 = up to 2.000×).</summary>
    public int BoostMaxMilli { get; init; } = 2000;

    /// <summary>Points at which HALF the boost is reached (the saturating curve's midpoint). Higher ⇒ points matter less.</summary>
    public int HalfBoostPoints { get; init; } = 200;

    /// <summary>Anti-whale: no single user may hold more than this % of the whole line (0 disables; auto-relaxes when infeasible).
    /// Default 0 (disabled) since 2026-07-10 — the cap made weight concave-in-spend, which pays for account-splitting
    /// and can't be verified publicly (a checker can't tell N user_ids apart from one person). Weight is linear now.
    /// The cap MATH stays for older draws that sealed a non-zero snapshot; it just isn't the default any more.</summary>
    public int UserWeightCapPercent { get; init; } = 0;

    /// <summary>The live pre-draw countdown, in seconds, after a lottery seals (used by the Phase 2 lifecycle).</summary>
    public int CountdownSeconds { get; init; } = 300;

    /// <summary>Base weight units every ticket starts from (before the points boost). Internal precision knob, not admin-facing.</summary>
    public long BaseWeightUnits { get; init; } = 1_000_000;

    public static DrawSettings Default => new();

    /// <summary>Parse the <c>draw_settings</c> jsonb blob, falling back to the default for any absent/invalid field.</summary>
    public static DrawSettings FromJson(string? json)
    {
        var d = Default;
        if (string.IsNullOrWhiteSpace(json)) return d;
        try
        {
            using var doc = JsonDocument.Parse(json);
            var r = doc.RootElement;
            if (r.ValueKind != JsonValueKind.Object) return d;

            var boostMilli = d.BoostMaxMilli;
            var half = d.HalfBoostPoints;
            var cap = d.UserWeightCapPercent;
            var countdown = d.CountdownSeconds;

            if (r.TryGetProperty("points_boost_max", out var b) && b.ValueKind == JsonValueKind.Number)
                boostMilli = (int)Math.Round(b.GetDouble() * 1000);
            if (r.TryGetProperty("points_half_boost", out var h) && h.ValueKind == JsonValueKind.Number)
                half = h.GetInt32();
            if (r.TryGetProperty("user_weight_cap_percent", out var c) && c.ValueKind == JsonValueKind.Number)
                cap = c.GetInt32();
            if (r.TryGetProperty("countdown_seconds", out var s) && s.ValueKind == JsonValueKind.Number)
                countdown = s.GetInt32();

            return d with
            {
                // A ticket's weight can never drop BELOW base (boost ≥ 1×) — points only ever help, never hurt.
                BoostMaxMilli = Math.Clamp(boostMilli, 1000, 100_000),
                HalfBoostPoints = Math.Max(1, half),
                UserWeightCapPercent = Math.Clamp(cap, 0, 100),
                CountdownSeconds = Math.Max(0, countdown),
            };
        }
        catch
        {
            return d;
        }
    }
}
