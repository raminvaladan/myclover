using Clover.Api.Telegram;
using Xunit;

namespace Clover.ContractTests;

/// <summary>
/// The Telegram HTML sanitizer:
///   dotnet test --filter "FullyQualifiedName~TelegramTextTests"
///
/// <para>These tests exist because the failure they guard against is invisible until it reaches a live
/// channel. Telegram rejects a whole post for one unbalanced or unknown tag — it does not strip the bad
/// markup and deliver the rest — so the difference between "escaped correctly" and "escaped nearly
/// correctly" is the difference between an announcement going out and an admin staring at
/// <c>can't parse entities at byte offset 41</c>.</para>
///
/// <para>The central claim, and the one the awkward cases below are all really testing: <b>no author input
/// can produce markup Telegram refuses.</b> Escaping happens first so unknown tags cannot survive, and
/// only complete pairs are re-opened so the output cannot be unbalanced.</para>
/// </summary>
public class TelegramTextTests
{
    /* ── the ordinary case: punctuation an author actually types ── */

    [Theory]
    [InlineData("Tickets & prizes", "Tickets &amp; prizes")]
    [InlineData("<24h left", "&lt;24h left")]
    [InlineData("5 > 3", "5 &gt; 3")]
    [InlineData("A&B <C> D", "A&amp;B &lt;C&gt; D")]
    public void Escapes_the_characters_that_would_break_the_parser(string input, string expected)
        => Assert.Equal(expected, TelegramText.ToHtml(input));

    [Fact]
    public void Preserves_newlines_because_html_mode_renders_them_as_line_breaks()
        => Assert.Equal("one\ntwo\n\nthree", TelegramText.ToHtml("one\ntwo\n\nthree"));

    /* ── the allowlist: complete pairs are re-opened ── */

    [Theory]
    [InlineData("<b>Hot</b> lottery")]
    [InlineData("<i>soon</i>")]
    [InlineData("<u>note</u>")]
    [InlineData("<s>old</s>")]
    [InlineData("<code>ABC123</code>")]
    [InlineData("<blockquote>quoted</blockquote>")]
    [InlineData("<tg-spoiler>winner</tg-spoiler>")]
    public void Allowlisted_pairs_survive_untouched(string input)
        => Assert.Equal(input, TelegramText.ToHtml(input));

    [Fact]
    public void Tag_names_are_normalised_to_lowercase()
        => Assert.Equal("<b>Hot</b>", TelegramText.ToHtml("<B>Hot</B>"));

    [Fact]
    public void Nested_pairs_are_re_opened_at_every_level()
        => Assert.Equal("<b>bold <i>and italic</i></b>", TelegramText.ToHtml("<b>bold <i>and italic</i></b>"));

    /* ── the whole point: nothing an author types can produce invalid markup ── */

    [Theory]
    [InlineData("<script>alert(1)</script>", "&lt;script&gt;alert(1)&lt;/script&gt;")]   // unknown tag
    [InlineData("<div>hi</div>", "&lt;div&gt;hi&lt;/div&gt;")]                           // unknown tag
    [InlineData("<b>never closed", "&lt;b&gt;never closed")]                             // orphan open
    [InlineData("never opened</b>", "never opened&lt;/b&gt;")]                           // orphan close
    [InlineData("</a>", "&lt;/a&gt;")]                                                   // orphan anchor close
    public void Anything_that_is_not_a_complete_allowlisted_pair_stays_literal(string input, string expected)
        => Assert.Equal(expected, TelegramText.ToHtml(input));

    [Fact]
    public void Crossed_tags_do_not_become_crossed_markup()
    {
        // `<b>x<i>y</b></i>` is BALANCED — one open and one close of each — and Telegram rejects it anyway,
        // because entities must nest. This is the case a pair-counting sanitizer waves through, and it is
        // why the implementation carries a stack. The `</b>` arrives while `<i>` is open, so it does not
        // pair; `<i>…</i>` still does, and survives.
        Assert.Equal(
            "&lt;b&gt;crossed<i>over&lt;/b&gt;</i>",
            TelegramText.ToHtml("<b>crossed<i>over</b></i>"));
    }

    [Fact]
    public void An_attribute_on_a_formatting_tag_is_not_honoured()
        // We emit only what we understand. A tag carrying an attribute we did not validate is the thing
        // that would otherwise be passed through verbatim and rejected downstream.
        => Assert.Equal("&lt;b class=\"x\"&gt;hi&lt;/b&gt;", TelegramText.ToHtml("<b class=\"x\">hi</b>"));

    [Fact]
    public void A_tag_whose_name_merely_starts_with_an_allowed_one_is_not_matched()
    {
        // "s" and "strike" are allowlisted; "span" and "script" must not slip through on the prefix.
        Assert.Equal("&lt;span&gt;x&lt;/span&gt;", TelegramText.ToHtml("<span>x</span>"));
        Assert.Equal("&lt;strong2&gt;x&lt;/strong2&gt;", TelegramText.ToHtml("<strong2>x</strong2>"));
    }

    /* ── links ── */

    [Fact]
    public void An_http_anchor_pair_is_re_opened()
        => Assert.Equal(
            "<a href=\"https://myclover.win/browse\">Browse</a>",
            TelegramText.ToHtml("<a href=\"https://myclover.win/browse\">Browse</a>"));

    [Fact]
    public void A_query_string_keeps_its_ampersands_escaped_as_an_html_attribute_requires()
    {
        // The href must contain &amp; — that IS the correct encoding, and Telegram decodes it back to `&`.
        // Emitting a bare `&` here is the classic way to get the whole post rejected.
        Assert.Equal(
            "<a href=\"https://myclover.win/b?a=1&amp;b=2\">Go</a>",
            TelegramText.ToHtml("<a href=\"https://myclover.win/b?a=1&b=2\">Go</a>"));
    }

    [Theory]
    [InlineData("<a href=\"javascript:alert(1)\">x</a>")]
    [InlineData("<a href=\"data:text/html,x\">x</a>")]
    [InlineData("<a>no href</a>")]
    public void Only_http_anchors_are_re_opened(string input)
    {
        var html = TelegramText.ToHtml(input);
        Assert.DoesNotContain("<a", html, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("</a>", html, StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public void Formatting_inside_a_link_is_re_opened_too()
        => Assert.Equal(
            "<a href=\"https://myclover.win\">Buy <b>now</b></a>",
            TelegramText.ToHtml("<a href=\"https://myclover.win\">Buy <b>now</b></a>"));

    /* ── length: what Telegram counts is what a reader sees ── */

    [Fact]
    public void Visible_length_ignores_markup_and_counts_an_entity_as_one_character()
    {
        Assert.Equal(5, TelegramText.VisibleLength("hello"));
        Assert.Equal(5, TelegramText.VisibleLength("<b>hello</b>"));      // tags are entities, not text
        Assert.Equal(6, TelegramText.VisibleLength("Browse"));
        Assert.Equal(6, TelegramText.VisibleLength("<a href=\"https://myclover.win\">Browse</a>")); // href is not text
        Assert.Equal(3, TelegramText.VisibleLength("A&B"));               // &amp; draws one character
        Assert.Equal(4, TelegramText.VisibleLength("&lt;"));              // literal text, four characters
        Assert.Equal(0, TelegramText.VisibleLength(""));
        Assert.Equal(0, TelegramText.VisibleLength(null));
    }

    [Fact]
    public void An_orphan_tag_counts_as_the_literal_text_it_becomes()
        // It is not markup, so the reader sees "<b>x" — four characters, and the budget must say so.
        => Assert.Equal(4, TelegramText.VisibleLength("<b>x"));

    /* ── the limits themselves ── */

    [Fact]
    public void The_documented_bot_api_limits_are_the_ones_we_enforce()
    {
        Assert.Equal(4096, TelegramText.MessageLimit);
        Assert.Equal(1024, TelegramText.CaptionLimit); // a photo caption is four times tighter
    }

    [Fact]
    public void A_long_post_of_links_is_measured_by_its_text_not_its_markup()
    {
        // 200 links whose visible text is 4 characters each: 800 visible characters, ~9 KB of raw markup.
        // Measuring the raw string would refuse this post; Telegram would not.
        var draft = string.Concat(Enumerable.Repeat("<a href=\"https://myclover.win/browse?x=1\">link</a>", 200));
        Assert.Equal(800, TelegramText.VisibleLength(draft));
        Assert.True(TelegramText.VisibleLength(draft) < TelegramText.MessageLimit);
    }
}
