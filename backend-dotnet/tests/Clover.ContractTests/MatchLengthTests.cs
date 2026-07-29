using Clover.Core.Games;
using Xunit;

namespace Clover.ContractTests;

/// <summary>
/// Match lengths — the lobby's allow-list (match play, Phase 4):
///   dotnet test --filter "FullyQualifiedName~MatchLengthTests"
///
/// <para><b>The same shape as <see cref="MatchSpeedPresetTests"/>, and for a sharper reason.</b> A speed
/// is a NAME the server looks up; a length IS its own value, so the allow-list is the only thing
/// standing between a hand-crafted request and a ninety-nine-point match — and on a staked game the
/// length is what decides how long someone's stake stays held. Every refusal below is paired with an
/// acceptance: a resolver that rejected everything would pass a suite that only checked refusals.</para>
///
/// <para><b>These cases are also the cross-language contract.</b> The registry endpoint projects this
/// same list in SQL (`GamesService`, the `match_lengths` CTE) so the lobby cannot offer a length the
/// server would refuse. The four blobs below were run against the live database and the SQL returned
/// exactly these lists — if either side is changed, run both.</para>
/// </summary>
public class MatchLengthTests
{
    /// <summary>The blob as the Phase 4 settings update leaves it.</summary>
    private const string Platform = """{"match":{"lengths":[1,3,5,7,9,11,13,15]}}""";

    /* ════════════════════════ the allow-list ════════════════════════ */

    [Fact]
    public void An_unconfigured_platform_offers_the_default_ladder()
    {
        // Deliberately identical to what the settings blob is seeded with, so a platform nobody has
        // configured offers the same choices as one that has been — the posture MatchSettings.Defaults
        // already takes for the clock.
        Assert.Equal(MatchSettings.DefaultMatchLengths, MatchSettings.MatchLengthsFrom(null));
        Assert.Equal(MatchSettings.DefaultMatchLengths, MatchSettings.MatchLengthsFrom("{}"));
        Assert.Equal([1, 3, 5, 7, 9, 11, 13, 15], MatchSettings.MatchLengthsFrom(Platform));
    }

    [Fact]
    public void A_configured_list_is_offered_as_configured()
        => Assert.Equal([1, 3, 5], MatchSettings.MatchLengthsFrom("""{"match":{"lengths":[1,3,5]}}"""));

    [Fact]
    public void A_single_game_is_always_on_the_list_even_if_the_operator_left_it_out()
    {
        // 1 is to lengths what 'standard' is to speeds: the thing this platform played before any of
        // this existed, and the one option that cannot be wrong.
        var offered = MatchSettings.MatchLengthsFrom("""{"match":{"lengths":[5,7]}}""");
        Assert.Equal([1, 5, 7], offered);
    }

    [Fact]
    public void An_empty_list_is_read_as_a_mistake_not_as_an_instruction()
    {
        // `"lengths": []` almost certainly means someone cleared the field, not that they want the
        // lobby to offer exactly one option. Falling back is the kinder reading and the safer one.
        Assert.Equal(MatchSettings.DefaultMatchLengths,
            MatchSettings.MatchLengthsFrom("""{"match":{"lengths":[]}}"""));
    }

    [Fact]
    public void Nonsense_entries_are_dropped_rather_than_taking_the_lobby_down()
    {
        // 0 and 500 are out of range, "x" is not a number, and 7 appears twice. What survives is the
        // sane, deduplicated, ascending remainder — degrade one entry, never the whole registry.
        Assert.Equal([1, 3, 7], MatchSettings.MatchLengthsFrom("""{"match":{"lengths":[3,0,500,7,7]}}"""));
        Assert.Equal(MatchSettings.DefaultMatchLengths,
            MatchSettings.MatchLengthsFrom("""{"match":{"lengths":"not-an-array"}}"""));
    }

    [Fact]
    public void An_unreadable_blob_offers_the_defaults_rather_than_nothing()
        => Assert.Equal(MatchSettings.DefaultMatchLengths, MatchSettings.MatchLengthsFrom("{ this is not json"));

    [Fact]
    public void The_list_is_always_ascending_and_never_repeats()
    {
        var offered = MatchSettings.MatchLengthsFrom("""{"match":{"lengths":[15,3,15,1,9]}}""");
        Assert.Equal([1, 3, 9, 15], offered);
    }

    /* ════════════════════════ resolving one request ════════════════════════ */

    [Theory]
    [InlineData(1)]
    [InlineData(3)]
    [InlineData(15)]
    public void A_length_on_the_list_is_accepted(int requested)
        => Assert.Equal(requested, MatchSettings.ResolveMatchTo(Platform, requested));

    [Theory]
    [InlineData(2)]     // even, and not offered
    [InlineData(4)]
    [InlineData(17)]    // past the ladder
    [InlineData(99)]    // the DB's ceiling, still not on offer
    [InlineData(0)]
    [InlineData(-5)]
    public void A_length_that_is_not_on_the_list_is_REFUSED_not_rounded(int requested)
    {
        // Null is the caller's cue to refuse. Substituting the nearest offered value would create a
        // match on terms the player did not choose — the same argument that makes an unknown speed a
        // refusal rather than a quiet fallback to standard.
        Assert.Null(MatchSettings.ResolveMatchTo(Platform, requested));
    }

    [Fact]
    public void An_absent_length_is_a_single_game_so_older_clients_keep_working()
    {
        // This is what keeps quick match and every client that has never heard of match play working
        // untouched: they send nothing and get the match they have always got.
        Assert.Equal(MatchSettings.SingleGame, MatchSettings.ResolveMatchTo(Platform, null));
        Assert.Equal(1, MatchSettings.ResolveMatchTo(null, null));
    }

    [Fact]
    public void A_length_the_operator_removed_stops_being_accepted()
    {
        // The allow-list is read at creation, so shortening it in the admin panel takes effect for the
        // next match rather than for matches already in flight — those carry their own match_to column.
        const string narrowed = """{"match":{"lengths":[1,3]}}""";
        Assert.Equal(3, MatchSettings.ResolveMatchTo(narrowed, 3));
        Assert.Null(MatchSettings.ResolveMatchTo(narrowed, 15));
    }
}
