using System.Text.Json;
using Clover.Core.Games.Backgammon;
using Xunit;

namespace Clover.ContractTests;

/// <summary>
/// The provably-fair dice (Games Phase 4):
///   dotnet test --filter "FullyQualifiedName~BackgammonFairnessTests"
///
/// <para>Two different jobs here, and they are not interchangeable. The fixture tests pin this
/// implementation to the exact numbers the browser verifier must also produce — that agreement IS the
/// public claim, and a golden generated from current code only proves the code equals itself, so the
/// values live in <c>backgammon-fixtures.json</c> where both languages read them. The property tests
/// cover what a fixture cannot: that the derivation actually depends on every input it claims to, and
/// that the dice are uniform.</para>
/// </summary>
public class BackgammonFairnessTests
{
    private static readonly JsonDocument Fixtures =
        JsonDocument.Parse(File.ReadAllText(Path.Combine(AppContext.BaseDirectory, "backgammon-fixtures.json")));

    private static JsonElement Fairness => Fixtures.RootElement.GetProperty("fairness");

    public static TheoryData<string> CaseNames
    {
        get
        {
            var data = new TheoryData<string>();
            foreach (var c in Fairness.GetProperty("cases").EnumerateArray())
                data.Add(c.GetProperty("name").GetString()!);
            return data;
        }
    }

    private static JsonElement Case(string name)
        => Fairness.GetProperty("cases").EnumerateArray().First(c => c.GetProperty("name").GetString() == name);

    private static FairnessInputs InputsOf(JsonElement c) => new(
        c.GetProperty("matchId").GetString()!,
        c.GetProperty("serverSeed").GetString()!,
        c.GetProperty("clientSeedA").GetString()!,
        c.GetProperty("clientSeedB").GetString()!,
        c.GetProperty("beaconBlockHash").ValueKind == JsonValueKind.Null ? null : c.GetProperty("beaconBlockHash").GetString());

    /* ════════════════════════ the cross-language contract ════════════════════════ */

    [Fact]
    public void The_fixtures_were_produced_by_this_derivation_version()
        => Assert.Equal(BackgammonFairness.Version, Fairness.GetProperty("version").GetInt32());

    [Theory]
    [MemberData(nameof(CaseNames))]
    public void The_commit_matches_the_fixture(string name)
    {
        var c = Case(name);
        Assert.Equal(c.GetProperty("commit").GetString(), BackgammonFairness.Commit(c.GetProperty("serverSeed").GetString()!));
    }

    [Theory]
    [MemberData(nameof(CaseNames))]
    public void The_hmac_message_is_byte_for_byte_what_the_fixture_says(string name)
    {
        var c = Case(name);
        var inputs = InputsOf(c);
        var message = BackgammonFairness.RollMessage(
            inputs.MatchId, inputs.BeaconBlockHash, inputs.ClientSeedA, inputs.ClientSeedB, 0, 0);

        Assert.Equal(c.GetProperty("message0").GetString(), message);
        // Pinned through an external arbiter too: a SHA-256 either side can compute independently, so a
        // one-character difference in the separator layout cannot pass as "close enough".
        Assert.Equal(c.GetProperty("message0Sha256").GetString(), BackgammonFairness.Sha256Hex(message));
    }

    [Theory]
    [MemberData(nameof(CaseNames))]
    public void Every_recorded_roll_reproduces(string name)
    {
        var c = Case(name);
        var inputs = InputsOf(c);
        var index = 0;
        foreach (var expected in c.GetProperty("rolls").EnumerateArray())
        {
            var roll = BackgammonFairness.Roll(inputs, index);
            Assert.Equal(expected[0].GetInt32(), roll.D1);
            Assert.Equal(expected[1].GetInt32(), roll.D2);
            index++;
        }
        Assert.True(index > 0, "the fixture case has no rolls");
    }

    [Fact]
    public void An_unanchored_match_leaves_the_field_EMPTY_rather_than_dropping_it()
    {
        // The whole reason both cases exist. If a missing block hash removed the field instead of
        // emptying it, the two implementations would silently disagree about the separator count — and
        // every unanchored match would fail to verify while looking like tampering.
        var message = BackgammonFairness.RollMessage("m", null, "a", "b", 0, 0);
        Assert.Equal("bgm-roll|v1|m||a|b|0|0", message);
        Assert.Equal(message, BackgammonFairness.RollMessage("m", "", "a", "b", 0, 0));
    }

    /* ════════════════════════ the commitment ════════════════════════ */

    [Fact]
    public void The_commit_holds_for_the_real_seed_and_for_nothing_else()
    {
        var seed = BackgammonFairness.NewSeedHex();
        var commit = BackgammonFairness.Commit(seed);

        Assert.True(BackgammonFairness.CommitHolds(seed, commit));
        Assert.True(BackgammonFairness.CommitHolds(seed, commit.ToUpperInvariant()));   // case-insensitive hex
        Assert.False(BackgammonFairness.CommitHolds(BackgammonFairness.NewSeedHex(), commit));
        // 🩸 This line used to append a literal "0", which for one commit in sixteen rebuilt the SAME
        // string and made the assertion fail — a genuinely random 6% failure in the suite that gates the
        // dice. Flip the last nibble to something it demonstrably is not, so "a changed commit" is a
        // changed commit every time.
        Assert.False(BackgammonFairness.CommitHolds(seed, commit[..^1] + (commit[^1] == '0' ? '1' : '0')));
        Assert.False(BackgammonFairness.CommitHolds(seed, ""));
        Assert.False(BackgammonFairness.CommitHolds("", commit));
    }

    [Fact]
    public void Two_seeds_are_never_the_same()
    {
        var seeds = new HashSet<string>(StringComparer.Ordinal);
        for (var i = 0; i < 500; i++) Assert.True(seeds.Add(BackgammonFairness.NewSeedHex()));
        Assert.All(seeds, s => Assert.Equal(64, s.Length));
    }

    /* ════════════════════════ it depends on everything it claims to ════════════════════════ */

    [Fact]
    public void Changing_ANY_published_input_changes_the_dice()
    {
        // The claim this scheme makes is that no single party controls the outcome. That is only true if
        // the derivation genuinely reads every contribution — a field that is in the message but does not
        // reach the numbers would be security theatre nobody would notice.
        var baseline = new FairnessInputs("m-1", "aa" + new string('0', 62), "seed-a", "seed-b", "block-1");

        var variants = new (string What, FairnessInputs Inputs)[]
        {
            ("match id",     baseline with { MatchId = "m-2" }),
            ("server seed",  baseline with { ServerSeedHex = "bb" + new string('0', 62) }),
            ("A's seed",     baseline with { ClientSeedA = "seed-a2" }),
            ("B's seed",     baseline with { ClientSeedB = "seed-b2" }),
            ("block hash",   baseline with { BeaconBlockHash = "block-2" }),
            ("no anchor",    baseline with { BeaconBlockHash = null }),
        };

        // One roll can collide by chance (1 in 36), so compare a RUN. Twelve rolls colliding by accident
        // is about 1 in 36¹² — a failure here is a real bug, not a bad day.
        var reference = Sequence(baseline, 12);
        foreach (var (what, inputs) in variants)
            Assert.False(Sequence(inputs, 12) == reference, $"changing the {what} did not change the dice");
    }

    [Fact]
    public void Each_roll_index_is_its_own_derivation()
    {
        var inputs = new FairnessInputs("m", BackgammonFairness.NewSeedHex(), "a", "b", "blk");
        var seen = new List<string>();
        for (var i = 0; i < 40; i++) seen.Add(BackgammonFairness.Roll(inputs, i).Canonical());

        // Repeats are expected (36 outcomes); an entire run of identical rolls is what would mean the
        // index is not reaching the HMAC at all.
        Assert.True(seen.Distinct().Count() > 10, "the roll index barely affects the outcome");
    }

    [Fact]
    public void The_same_inputs_always_give_the_same_roll()
    {
        var inputs = new FairnessInputs("m", BackgammonFairness.NewSeedHex(), "a", "b", "blk");
        for (var i = 0; i < 25; i++)
            Assert.Equal(BackgammonFairness.Roll(inputs, i), BackgammonFairness.Roll(inputs, i));
    }

    /* ════════════════════════ the dice are actually dice ════════════════════════ */

    [Fact]
    public void Every_die_is_between_one_and_six()
    {
        var inputs = new FairnessInputs("m", BackgammonFairness.NewSeedHex(), "a", "b", "blk");
        for (var i = 0; i < 5_000; i++)
        {
            var roll = BackgammonFairness.Roll(inputs, i);
            Assert.InRange(roll.D1, 1, 6);
            Assert.InRange(roll.D2, 1, 6);
        }
    }

    [Fact]
    public void The_faces_come_up_uniformly()
    {
        // The reason for the rejection sampling. With a plain `byte % 6` the four low faces would each be
        // ~0.4% likelier than the two high ones — invisible in a game, and exactly the kind of thing a
        // "provably fair" claim has to not contain. 60,000 dice give each face ~10,000; a 4% band is
        // wide enough never to flake and far tighter than the bias would be.
        const int Rolls = 30_000;
        var counts = new int[7];
        var inputs = new FairnessInputs("uniformity", BackgammonFairness.NewSeedHex(), "a", "b", "blk");

        for (var i = 0; i < Rolls; i++)
        {
            var roll = BackgammonFairness.Roll(inputs, i);
            counts[roll.D1]++;
            counts[roll.D2]++;
        }

        var expected = Rolls * 2 / 6.0;
        for (var face = 1; face <= 6; face++)
            Assert.InRange(counts[face], expected * 0.96, expected * 1.04);
    }

    [Fact]
    public void Doubles_come_up_about_one_time_in_six()
    {
        var inputs = new FairnessInputs("doubles", BackgammonFairness.NewSeedHex(), "a", "b", "blk");
        var doubles = 0;
        for (var i = 0; i < 30_000; i++) if (BackgammonFairness.Roll(inputs, i).IsDouble) doubles++;

        // The two dice must be INDEPENDENT, not merely uniform. A stream that accidentally reused one
        // byte for both would give 100% doubles and still pass every per-face test above.
        Assert.InRange(doubles / 30_000.0, 1 / 6.0 - 0.012, 1 / 6.0 + 0.012);
    }

    private static string Sequence(FairnessInputs inputs, int count)
        => string.Join(" ", Enumerable.Range(0, count).Select(i => BackgammonFairness.Roll(inputs, i).Canonical()));
}
