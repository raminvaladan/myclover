using Clover.Core.Games;
using Xunit;

namespace Clover.ContractTests;

/// <summary>
/// Speed presets (backgammon lobby redesign, Phase 4):
///   dotnet test --filter "FullyQualifiedName~MatchSpeedPresetTests"
///
/// <para><b>What is actually under test is an allow-list.</b> The client sends a preset NAME and never
/// a number of milliseconds, because the clock decides when a STAKED match times out — a client-supplied
/// clock would be a client-supplied term of the bet. So the interesting assertions here are the
/// refusals, and every refusal is paired with an acceptance: a resolver that rejected everything and one
/// that worked would look identical from a test that only checked that bad input is refused.</para>
/// </summary>
public class MatchSpeedPresetTests
{
    /// <summary>The blob as the Phase 4 migration leaves it: today's clock plus two alternatives.</summary>
    private const string Platform = """
        {
          "clock": {
            "per_move_seconds": 20,
            "reserve_seconds": 120,
            "grace_trigger_seconds": 15,
            "grace_floor_seconds": 30,
            "presets": {
              "speed":  {"per_move_seconds": 10, "reserve_seconds": 60},
              "casual": {"per_move_seconds": 30, "reserve_seconds": 180}
            }
          }
        }
        """;

    private static MatchSettings Standard(string? json = Platform) => MatchSettings.FromPlatform(json, rakeBps: 500);

    /* ════════════════════════ the allow-list ════════════════════════ */

    [Fact]
    public void The_offered_speeds_are_standard_plus_the_presets_fastest_first()
    {
        var speeds = MatchSettings.SpeedsFrom(Platform);

        Assert.Equal(new[] { "speed", "standard", "casual" }, speeds.Select(s => s.Name));
        Assert.Equal(new[] { 10, 20, 30 }, speeds.Select(s => s.PerMoveSeconds));
        Assert.Equal(new[] { 60, 120, 180 }, speeds.Select(s => s.ReserveSeconds));
    }

    [Fact]
    public void Standard_is_the_platforms_own_clock_and_is_never_read_from_the_presets()
    {
        // A blob that tries to redefine the reserved name must not be able to make "choose nothing"
        // mean a one-second clock. Standard is `clock.per_move_seconds`, full stop.
        const string hostile = """
            {"clock":{"per_move_seconds":20,"reserve_seconds":120,
              "presets":{"standard":{"per_move_seconds":1,"reserve_seconds":1}}}}
            """;

        var speeds = MatchSettings.SpeedsFrom(hostile);
        var standard = Assert.Single(speeds, s => s.Name == MatchSettings.StandardSpeed);
        Assert.Equal(20, standard.PerMoveSeconds);
        Assert.Equal(120, standard.ReserveSeconds);
    }

    [Fact]
    public void A_platform_with_no_presets_offers_standard_alone()
    {
        var speeds = MatchSettings.SpeedsFrom("""{"clock":{"per_move_seconds":20,"reserve_seconds":120}}""");
        Assert.Equal(new[] { "standard" }, speeds.Select(s => s.Name));
    }

    [Fact]
    public void A_preset_missing_a_field_falls_back_to_standards_field_by_field()
    {
        // The same posture as the rest of MatchSettings: a half-edited row degrades ONE knob rather
        // than handing somebody a zero-millisecond clock.
        const string partial = """
            {"clock":{"per_move_seconds":20,"reserve_seconds":120,
              "presets":{"blitz":{"per_move_seconds":5}, "wrong":{"per_move_seconds":0,"reserve_seconds":-9}}}}
            """;

        var speeds = MatchSettings.SpeedsFrom(partial);
        var blitz = Assert.Single(speeds, s => s.Name == "blitz");
        Assert.Equal(5, blitz.PerMoveSeconds);
        Assert.Equal(120, blitz.ReserveSeconds);

        var wrong = Assert.Single(speeds, s => s.Name == "wrong");
        Assert.Equal(20, wrong.PerMoveSeconds);
        Assert.Equal(120, wrong.ReserveSeconds);
    }

    [Fact]
    public void An_unreadable_blob_offers_standard_alone_rather_than_throwing()
    {
        var speeds = MatchSettings.SpeedsFrom("{ not json");
        var only = Assert.Single(speeds);
        Assert.Equal(MatchSettings.StandardSpeed, only.Name);
        Assert.Equal(20, only.PerMoveSeconds);
    }

    /* ════════════════════════ resolution ════════════════════════ */

    [Fact]
    public void A_named_preset_re_cuts_the_clock_and_records_the_name()
    {
        var chosen = Standard().WithSpeed(Platform, "speed");

        Assert.NotNull(chosen);
        Assert.Equal(10_000, chosen!.PerMoveMs);
        Assert.Equal(60_000, chosen.ReserveMs);
        Assert.Equal("speed", chosen.Speed);
    }

    [Fact]
    public void A_preset_leaves_the_rake_and_the_grace_exactly_where_they_were()
    {
        // Grace is a fair-play knob, not a speed dial: a dropped player's one rescue must not shrink
        // because their opponent liked a faster game. The rake is not a clock at all.
        var standard = Standard();
        var chosen = standard.WithSpeed(Platform, "casual")!;

        Assert.Equal(standard.RakeBps, chosen.RakeBps);
        Assert.Equal(standard.GraceTriggerMs, chosen.GraceTriggerMs);
        Assert.Equal(standard.GraceFloorMs, chosen.GraceFloorMs);
        Assert.Equal(30_000, chosen.PerMoveMs);
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("   ")]
    [InlineData("standard")]
    [InlineData("STANDARD")]
    public void Choosing_nothing_plays_exactly_the_clock_this_platform_plays_today(string? speed)
    {
        var standard = Standard();
        var chosen = standard.WithSpeed(Platform, speed);

        Assert.NotNull(chosen);
        Assert.Equal(standard.PerMoveMs, chosen!.PerMoveMs);
        Assert.Equal(standard.ReserveMs, chosen.ReserveMs);
        Assert.Equal(MatchSettings.StandardSpeed, chosen.Speed);
    }

    [Theory]
    [InlineData("instant")]
    [InlineData("Speed ")]      // trimmed and lowercased before the lookup, so this one IS valid — see below
    [InlineData("speedy")]
    [InlineData("10000")]
    [InlineData("{\"perMoveMs\":1}")]
    public void A_name_that_is_not_on_the_list_is_refused_rather_than_played_as_standard(string speed)
    {
        var chosen = Standard().WithSpeed(Platform, speed);

        // "Speed " is the one InlineData that resolves: names are trimmed and lowercased, so it is the
        // preset `speed`. Stated as a fact rather than left out, because it is the boundary between
        // "forgiving about typing" and "forgiving about what was asked for".
        if (speed.Trim().Equals("speed", StringComparison.OrdinalIgnoreCase))
        {
            Assert.NotNull(chosen);
            Assert.Equal(10_000, chosen!.PerMoveMs);
            return;
        }

        Assert.Null(chosen);
    }

    [Fact]
    public void A_preset_this_platform_does_not_offer_is_refused_even_though_another_one_might()
    {
        // The control that makes the refusals above mean something: the SAME name resolves on a
        // platform that defines it. So the null is "not on this list", not "the resolver is dead".
        const string elsewhere = """
            {"clock":{"per_move_seconds":20,"reserve_seconds":120,
              "presets":{"lightning":{"per_move_seconds":3,"reserve_seconds":15}}}}
            """;

        Assert.Null(Standard().WithSpeed(Platform, "lightning"));

        var there = Standard(elsewhere).WithSpeed(elsewhere, "lightning");
        Assert.NotNull(there);
        Assert.Equal(3_000, there!.PerMoveMs);
    }

    /* ════════════════════════ what gets snapshotted ════════════════════════ */

    [Fact]
    public void The_chosen_speed_survives_a_round_trip_through_the_settings_column()
    {
        var chosen = Standard().WithSpeed(Platform, "casual")!;
        var read = MatchSettings.FromJson(chosen.ToJson());

        Assert.Equal(chosen, read);
        Assert.Equal("casual", read.Speed);
        Assert.Equal(30_000, read.PerMoveMs);
    }

    [Fact]
    public void A_match_created_before_this_phase_reads_back_as_standard()
    {
        // A v1 blob — no `speed` key at all. It must not read as null or empty: every match created
        // before speed presets existed WAS played on the platform clock, which is what standard means.
        const string v1 = """
            {"v":1,"perMoveMs":20000,"reserveMs":120000,"graceTriggerMs":15000,"graceFloorMs":30000,"rakeBps":500}
            """;

        var read = MatchSettings.FromJson(v1);
        Assert.Equal(MatchSettings.StandardSpeed, read.Speed);
        Assert.Equal(20_000, read.PerMoveMs);
    }

    [Fact]
    public void Retuning_the_platform_clock_afterwards_does_not_touch_a_match_already_created()
    {
        // The whole reason `settings` is a snapshot. A match created at "speed" keeps 10s even after an
        // operator has redefined what "speed" means — the row records the terms, not the name's meaning.
        var chosen = Standard().WithSpeed(Platform, "speed")!;
        var json = chosen.ToJson();

        const string retuned = """
            {"clock":{"per_move_seconds":20,"reserve_seconds":120,
              "presets":{"speed":{"per_move_seconds":45,"reserve_seconds":600}}}}
            """;
        Assert.Equal(45, MatchSettings.SpeedsFrom(retuned).Single(s => s.Name == "speed").PerMoveSeconds);

        Assert.Equal(10_000, MatchSettings.FromJson(json).PerMoveMs);
    }
}
