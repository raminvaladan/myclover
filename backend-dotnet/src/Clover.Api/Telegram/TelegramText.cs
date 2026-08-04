using System.Text;
using System.Text.RegularExpressions;

namespace Clover.Api.Telegram;

/// <summary>
/// Turns what a human typed into something Telegram's HTML parser will accept.
///
/// <para><b>Why this exists.</b> Telegram does not degrade gracefully on malformed markup: one stray
/// <c>&lt;</c>, a bare <c>&amp;</c>, or a <c>&lt;b&gt;</c> nobody closed, and the ENTIRE post is rejected
/// with <c>400 Bad Request: can't parse entities</c>. An admin writing "tickets &amp; prizes" or
/// "&lt;24h left" would hit that, and the failure would look like a broken integration rather than a
/// quoting rule.</para>
///
/// <para><b>The approach.</b> Escape everything first, then re-open a strict allowlist of formatting tags
/// — and only where they form a <b>properly nested pair</b>. Escaping first is what makes it safe: unknown
/// and mistyped markup has already become literal text by the time the allowlist runs, so the only tags
/// that can reach Telegram are the ones named below. Matching opens to closes through a stack is what makes
/// the output <i>well-formed</i>: a lone <c>&lt;b&gt;</c>, an orphan <c>&lt;/a&gt;</c> and a crossed
/// <c>&lt;b&gt;x&lt;i&gt;y&lt;/b&gt;&lt;/i&gt;</c> all fail to pair, so they stay literal instead of
/// producing markup Telegram will refuse. Counting pairs is not enough — crossed tags are balanced and
/// still rejected — which is why this is a stack and not a regex.</para>
///
/// <para>Between those two rules, <b>no author input can make a post fail to parse</b>.</para>
///
/// <para>Newlines need no handling: Telegram renders <c>\n</c> as a line break inside HTML parse mode, and
/// <c>&lt;br&gt;</c> is not a supported tag.</para>
/// </summary>
public static partial class TelegramText
{
    /// <summary>Bot API cap on <c>sendMessage</c> text, counted AFTER entity parsing (i.e. visible characters).</summary>
    public const int MessageLimit = 4096;

    /// <summary>Bot API cap on a <c>sendPhoto</c> caption — four times tighter than a text post.</summary>
    public const int CaptionLimit = 1024;

    /// <summary>
    /// The formatting tags an author may use. Deliberately the subset Telegram documents for HTML parse
    /// mode and nothing more — an unsupported tag is not ignored by Telegram, it fails the whole post.
    /// </summary>
    private const string AllowedTags = "b|strong|i|em|u|ins|s|strike|del|code|pre|blockquote|tg-spoiler";

    /// <summary>The allowlist as a set, for the O(1) lookup the scan below does per candidate tag.</summary>
    private static readonly HashSet<string> AllowedTagSet =
        new(AllowedTags.Split('|'), StringComparer.OrdinalIgnoreCase);

    // Every escaped tag-shaped token, whether or not we will honour it: `&lt;`, an optional `/`, a name,
    // whatever attributes follow, `&gt;`. The attribute group is lazy so it stops at the FIRST `&gt;` —
    // which matters because an href's query string arrives here holding `&amp;`, and a greedy match would
    // run past the end of its own tag.
    [GeneratedRegex(@"&lt;(/?)([a-zA-Z][a-zA-Z0-9-]*)(.*?)&gt;", RegexOptions.IgnoreCase)]
    private static partial Regex EscapedTagToken();

    // An anchor's attributes, as they appear AFTER escaping. Only http(s) matches, so `javascript:` and
    // `data:` never become links, and an <a> with no href never does either.
    [GeneratedRegex(@"^\s+href=""(https?://[^""\s]+)""\s*$", RegexOptions.IgnoreCase)]
    private static partial Regex AnchorHref();

    // The tags as they appear in the FINAL html — used to measure what a reader will actually see.
    [GeneratedRegex($@"</?({AllowedTags})>|<a\s+href=""[^""]*""\s*>|</a>", RegexOptions.IgnoreCase)]
    private static partial Regex RenderedTagMarkup();

    /// <summary>The three entities <see cref="Escape"/> can emit; each renders as exactly one character.</summary>
    [GeneratedRegex("&(amp|lt|gt);")]
    private static partial Regex Entity();

    /// <summary>
    /// Escape the three characters Telegram's HTML parser treats as markup. Applied to EVERYTHING first,
    /// including the insides of tags, so nothing survives that the allowlist did not deliberately restore.
    /// </summary>
    public static string Escape(string? text)
    {
        if (string.IsNullOrEmpty(text)) return "";
        var sb = new StringBuilder(text.Length + 16);
        foreach (var c in text)
        {
            switch (c)
            {
                case '&': sb.Append("&amp;"); break;
                case '<': sb.Append("&lt;"); break;
                case '>': sb.Append("&gt;"); break;
                default: sb.Append(c); break;
            }
        }
        return sb.ToString();
    }

    /// <summary>
    /// Author text → Telegram HTML. Everything is escaped, then complete <c>&lt;b&gt;…&lt;/b&gt;</c>,
    /// <c>&lt;i&gt;</c>, <c>&lt;u&gt;</c>, <c>&lt;s&gt;</c>, <c>&lt;code&gt;</c>, <c>&lt;pre&gt;</c>,
    /// <c>&lt;blockquote&gt;</c>, <c>&lt;tg-spoiler&gt;</c> and <c>&lt;a href="https://…"&gt;…&lt;/a&gt;</c>
    /// pairs are re-opened. Anything else the author typed stays literal.
    ///
    /// <para>A URL inside a restored href keeps the <c>&amp;amp;</c> escaping from the first pass, which is
    /// exactly what an HTML attribute requires — so a query string with several parameters survives intact.</para>
    /// </summary>
    public static string ToHtml(string? text)
    {
        if (string.IsNullOrEmpty(text)) return "";
        var escaped = Escape(text);

        var tokens = EscapedTagToken().Matches(escaped);
        if (tokens.Count == 0) return escaped; // the common case: no markup at all

        // Pass 1 — classify each token, then pair opens to closes through a stack. A close is honoured only
        // when it closes the tag currently on top: that single rule rejects orphans AND crossed tags, which
        // a pair-counting scheme would wave through and Telegram would then refuse.
        var kind = new Token[tokens.Count];
        var honour = new bool[tokens.Count];
        var open = new Stack<(string Tag, int Index)>();

        for (var i = 0; i < tokens.Count; i++)
        {
            kind[i] = Classify(tokens[i]);
            if (kind[i].Tag is null) continue; // not something we would ever emit — leave it literal

            if (!kind[i].IsClose)
            {
                open.Push((kind[i].Tag!, i));
            }
            else if (open.Count > 0 && open.Peek().Tag == kind[i].Tag)
            {
                honour[open.Pop().Index] = true;
                honour[i] = true;
            }
            // A close with no matching open on top stays literal — and so does everything left on the
            // stack at the end, which is how an unclosed <b> degrades to text instead of a 400.
        }

        // Pass 2 — rebuild, un-escaping only the tokens that earned it.
        var sb = new StringBuilder(escaped.Length);
        var pos = 0;
        for (var i = 0; i < tokens.Count; i++)
        {
            if (!honour[i]) continue;
            sb.Append(escaped, pos, tokens[i].Index - pos);
            sb.Append(Render(kind[i]));
            pos = tokens[i].Index + tokens[i].Length;
        }
        sb.Append(escaped, pos, escaped.Length - pos);
        return sb.ToString();
    }

    /// <summary>A tag-shaped token we might emit. <see cref="Tag"/> is null when we never will.</summary>
    private readonly record struct Token(string? Tag, bool IsClose, string? Href);

    /// <summary>
    /// Decide whether an escaped token is a tag we honour. An anchor is honoured only with an http(s) href;
    /// every other allowlisted tag is honoured only with NO attributes, because an attribute we do not
    /// understand is exactly the thing that would be passed through and rejected downstream.
    /// </summary>
    private static Token Classify(Match m)
    {
        var isClose = m.Groups[1].Value == "/";
        var name = m.Groups[2].Value.ToLowerInvariant();
        var attrs = m.Groups[3].Value;

        if (name == "a")
        {
            if (isClose) return string.IsNullOrEmpty(attrs) ? new Token("a", true, null) : default;
            var href = AnchorHref().Match(attrs);
            return href.Success ? new Token("a", false, href.Groups[1].Value) : default;
        }

        if (!AllowedTagSet.Contains(name) || !string.IsNullOrEmpty(attrs)) return default;
        return new Token(name, isClose, null);
    }

    private static string Render(Token t) => t switch
    {
        { Tag: "a", IsClose: false } => $"<a href=\"{t.Href}\">",
        { IsClose: true } => $"</{t.Tag}>",
        _ => $"<{t.Tag}>",
    };

    /// <summary>
    /// How long Telegram will consider the post — visible characters, not bytes and not raw input length.
    ///
    /// <para>Measured on the rendered HTML with the markup removed and each entity counted as the one
    /// character it draws, which is the same number Telegram arrives at: formatting lives in entities
    /// rather than in the text, and <c>&amp;amp;</c> is the single <c>&amp;</c> the author typed. Counting
    /// the raw string instead would refuse a legal post as soon as it contained a link, and counting the
    /// escaped string would refuse one containing an ampersand.</para>
    /// </summary>
    public static int VisibleLength(string? text)
    {
        if (string.IsNullOrEmpty(text)) return 0;
        var stripped = RenderedTagMarkup().Replace(ToHtml(text), "");
        // Each entity occupies several characters but draws one; subtract only the difference, and do it
        // from match lengths rather than by un-escaping — a naive un-escape would decode "&amp;lt;" twice.
        var extra = 0;
        foreach (Match m in Entity().Matches(stripped)) extra += m.Length - 1;
        return stripped.Length - extra;
    }
}
