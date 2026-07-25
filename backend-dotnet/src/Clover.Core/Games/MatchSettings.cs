using System.Text.Json;
using System.Text.Json.Serialization;

namespace Clover.Core.Games;

/// <summary>
/// The clock and rake terms a match is played under, SNAPSHOTTED into <c>game_matches.settings</c> when
/// the match is created.
///
/// <para><b>Why snapshot instead of reading the live settings.</b> An admin retuning
/// <c>games_settings</c> — shortening the clock, raising the rake — must not change the terms of a game
/// already in flight. A player who sat down to a 20-second clock finishing on a 10-second one is being
/// asked to honour an agreement they never made, and on a staked match a rake change mid-game is worse
/// than that. The lottery does the same with its draw settings, for the same reason.</para>
/// </summary>
public sealed record MatchSettings
{
    public const int Version = 1;

    /// <summary>Free thinking time per turn, before the reserve is touched.</summary>
    public required int PerMoveMs { get; init; }
    /// <summary>The reserve bank each player starts with.</summary>
    public required long ReserveMs { get; init; }
    /// <summary>Reserve below this arms the one-time reconnection floor (Phase 6 enforces it).</summary>
    public required int GraceTriggerMs { get; init; }
    /// <summary>How long that floor gives a dropped player to return (Phase 6).</summary>
    public required int GraceFloorMs { get; init; }
    /// <summary>Basis points of the pot taken on a staked match (Phase 5 spends it; recorded from day one).</summary>
    public required int RakeBps { get; init; }

    /// <summary>
    /// Sane terms for a match created before anyone configured anything. Deliberately identical to the
    /// values the Phase 0 migration seeds, so a missing settings row plays the same game as a present
    /// one instead of a subtly different one nobody notices.
    /// </summary>
    public static MatchSettings Defaults => new()
    {
        PerMoveMs = 20_000,
        ReserveMs = 120_000,
        GraceTriggerMs = 15_000,
        GraceFloorMs = 30_000,
        RakeBps = 0,
    };

    /// <summary>
    /// Read the platform's <c>games_settings</c> blob (seconds, snake_case — an operator-facing shape)
    /// and turn it into this one (milliseconds, camelCase — a machine-facing one). Anything missing or
    /// nonsensical falls back to <see cref="Defaults"/> field by field, so a half-edited settings row
    /// degrades one knob rather than the whole match.
    /// </summary>
    public static MatchSettings FromPlatform(string? platformJson, int rakeBps)
    {
        var d = Defaults;
        if (string.IsNullOrWhiteSpace(platformJson)) return d with { RakeBps = rakeBps };

        try
        {
            var dto = JsonSerializer.Deserialize<PlatformDto>(platformJson);
            var c = dto?.Clock;
            return new MatchSettings
            {
                PerMoveMs = Seconds(c?.PerMoveSeconds, d.PerMoveMs),
                ReserveMs = Seconds(c?.ReserveSeconds, (int)d.ReserveMs),
                GraceTriggerMs = Seconds(c?.GraceTriggerSeconds, d.GraceTriggerMs),
                GraceFloorMs = Seconds(c?.GraceFloorSeconds, d.GraceFloorMs),
                RakeBps = rakeBps,
            };
        }
        catch (JsonException)
        {
            return d with { RakeBps = rakeBps };
        }
    }

    /// <summary>A non-positive or absent value is not a valid clock — it is a missing one.</summary>
    private static int Seconds(int? value, int fallbackMs) => value is > 0 ? value.Value * 1000 : fallbackMs;

    public string ToJson() => GameJson.Serialize(new SettingsDto(
        Version, PerMoveMs, ReserveMs, GraceTriggerMs, GraceFloorMs, RakeBps));

    public static MatchSettings FromJson(string? json)
    {
        if (string.IsNullOrWhiteSpace(json) || json == "{}") return Defaults;
        try
        {
            var dto = GameJson.Deserialize<SettingsDto>(json);
            if (dto is null || dto.PerMoveMs <= 0) return Defaults;
            return new MatchSettings
            {
                PerMoveMs = dto.PerMoveMs,
                ReserveMs = dto.ReserveMs,
                GraceTriggerMs = dto.GraceTriggerMs,
                GraceFloorMs = dto.GraceFloorMs,
                RakeBps = dto.RakeBps,
            };
        }
        catch (JsonException)
        {
            return Defaults;
        }
    }

    private sealed record SettingsDto(
        int V, int PerMoveMs, long ReserveMs, int GraceTriggerMs, int GraceFloorMs, int RakeBps);

    /// <summary>
    /// The operator-facing blob at <c>platform_settings['games_settings']</c>. Its keys are snake_case
    /// and named in seconds because a human types them; they are mapped explicitly rather than by a
    /// naming policy so renaming one there is a compile-visible change here.
    /// </summary>
    private sealed record PlatformDto
    {
        [JsonPropertyName("clock")] public ClockDto? Clock { get; init; }
    }

    private sealed record ClockDto
    {
        [JsonPropertyName("per_move_seconds")] public int? PerMoveSeconds { get; init; }
        [JsonPropertyName("reserve_seconds")] public int? ReserveSeconds { get; init; }
        [JsonPropertyName("grace_trigger_seconds")] public int? GraceTriggerSeconds { get; init; }
        [JsonPropertyName("grace_floor_seconds")] public int? GraceFloorSeconds { get; init; }
    }
}
