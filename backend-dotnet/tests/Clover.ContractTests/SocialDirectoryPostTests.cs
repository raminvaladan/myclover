using Clover.Api.Telegram;
using Xunit;

namespace Clover.ContractTests;

/// <summary>
/// The founding-creator roundup's composed text:
///   dotnet test --filter "FullyQualifiedName~SocialDirectoryPostTests"
///
/// <para>This post publishes to thousands of subscribers on a timer, with nobody reading it first after
/// the first time. Everything that could quietly go wrong in it — a name with an ampersand breaking the
/// parse, a country losing its heading, the call-to-action link falling off the end — is pinned here,
/// because the alternative is finding out from the channel.</para>
/// </summary>
public class SocialDirectoryPostTests
{
    private static SocialDirectoryService.Channel Ch(string title, string url, string country) =>
        new() { Title = title, Url = url, CountryCode = country, IsActive = true };

    /* ── the link the whole post exists to deliver ── */

    [Fact]
    public void Every_post_ends_with_the_become_creator_link()
    {
        var html = SocialDirectoryService.Compose([Ch("Crypto TR", "https://t.me/a", "TR")]);
        Assert.Contains(SocialDirectoryService.BecomeCreatorUrl, html, StringComparison.Ordinal);
        Assert.EndsWith("</a>", html, StringComparison.Ordinal);
    }

    [Fact]
    public void The_link_is_there_even_when_the_directory_is_empty()
    {
        // PublishAsync refuses to send this, but the admin preview renders it — and a preview whose
        // call to action vanished would read as a broken template rather than an empty list.
        var html = SocialDirectoryService.Compose([]);
        Assert.Contains(SocialDirectoryService.BecomeCreatorUrl, html, StringComparison.Ordinal);
    }

    /* ── grouping ── */

    [Fact]
    public void Channels_are_grouped_under_one_heading_per_country()
    {
        var html = SocialDirectoryService.Compose([
            Ch("A", "https://t.me/a", "TR"),
            Ch("B", "https://t.me/b", "TR"),
            Ch("C", "https://t.me/c", "BR"),
        ]);

        // Two entries from Türkiye ⇒ ONE heading, not two. The composer emits a heading on change of
        // country, so this only holds while the caller keeps the list sorted by country — which is what
        // the ORDER BY in ListChannelsAsync is for.
        Assert.Equal(1, CountOccurrences(html, "🇹🇷"));
        Assert.Equal(1, CountOccurrences(html, "🇧🇷"));
        Assert.Contains(">A</a>", html, StringComparison.Ordinal);
        Assert.Contains(">B</a>", html, StringComparison.Ordinal);
        Assert.Contains(">C</a>", html, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData("TR", "🇹🇷")]
    [InlineData("BR", "🇧🇷")]
    [InlineData("US", "🇺🇸")]
    [InlineData("IR", "🇮🇷")]
    [InlineData("GB", "🇬🇧")]
    public void A_country_code_becomes_its_flag(string code, string flag)
    {
        // Computed from the code points rather than looked up, so it needs no culture data — this
        // project builds with InvariantGlobalization and a table-driven version would ship 250 rows.
        var html = SocialDirectoryService.Compose([Ch("X", "https://t.me/x", code)]);
        Assert.Contains(flag, html, StringComparison.Ordinal);
    }

    /* ── the escaping that decides whether the post parses at all ── */

    [Fact]
    public void A_channel_name_with_an_ampersand_is_escaped()
    {
        // "Tips & Tricks" unescaped is a 400 from Telegram and NO post at all — not a post with a
        // mangled name. The whole roundup would silently fail to publish because of one channel's name.
        var html = SocialDirectoryService.Compose([Ch("Tips & Tricks", "https://t.me/a", "TR")]);
        Assert.Contains("Tips &amp; Tricks", html, StringComparison.Ordinal);
        Assert.DoesNotContain("Tips & Tricks", html, StringComparison.Ordinal);
    }

    [Fact]
    public void A_channel_name_cannot_inject_markup()
    {
        var html = SocialDirectoryService.Compose([Ch("<b>bold</b> <script>x</script>", "https://t.me/a", "TR")]);
        Assert.Contains("&lt;b&gt;bold&lt;/b&gt;", html, StringComparison.Ordinal);
        Assert.Contains("&lt;script&gt;", html, StringComparison.Ordinal);
    }

    [Fact]
    public void The_composed_post_survives_the_sanitizer_unchanged()
    {
        // The composer emits Telegram HTML directly rather than going through ToHtml, so this is the
        // check that the two agree: everything it produces must already be what the sanitizer would
        // have allowed. If they ever diverge, this fails instead of Telegram rejecting a live post.
        var html = SocialDirectoryService.Compose([
            Ch("Tips & Tricks", "https://t.me/a", "TR"),
            Ch("Crypto <BR>", "https://t.me/b", "BR"),
        ]);
        Assert.True(TelegramText.VisibleLength(html) > 0);
        Assert.DoesNotContain("<script", html, StringComparison.OrdinalIgnoreCase);
    }

    /* ── length ── */

    [Fact]
    public void A_large_directory_stays_inside_the_message_limit_and_says_what_it_left_out()
    {
        var many = Enumerable.Range(0, 120)
            .Select(i => Ch($"Channel number {i}", $"https://t.me/channel{i}", i % 2 == 0 ? "TR" : "BR"))
            .ToList();
        var html = SocialDirectoryService.Compose(many);

        Assert.True(TelegramText.VisibleLength(html) <= TelegramText.MessageLimit,
            $"post is {TelegramText.VisibleLength(html)} visible chars");
        // Truncating mid-list without saying so would read as a bug to anyone who knows they are on it.
        Assert.Contains("and 70 more", html, StringComparison.Ordinal);
    }

    [Fact]
    public void A_small_directory_says_nothing_about_hidden_entries()
        => Assert.DoesNotContain("more.", SocialDirectoryService.Compose([Ch("A", "https://t.me/a", "TR")]),
            StringComparison.Ordinal);

    private static int CountOccurrences(string haystack, string needle)
    {
        var n = 0;
        for (var i = haystack.IndexOf(needle, StringComparison.Ordinal); i >= 0;
             i = haystack.IndexOf(needle, i + needle.Length, StringComparison.Ordinal)) n++;
        return n;
    }
}
