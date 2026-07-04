using System.Text.Json;
using System.Text.RegularExpressions;

namespace Clover.Api.Infrastructure;

/// <summary>
/// Pure port of NestJS <c>comment-moderation.ts</c> — dependency-free comment content rules.
/// Admin configures them in <c>platform_settings.comment_moderation</c> (jsonb); the backend rejects
/// (block &amp; warn) a violating comment. Kept literal-for-literal so the user-facing rejection
/// messages and match semantics are identical to the shipped backend.
/// </summary>
public static partial class CommentModeration
{
    public enum ViolationKind { Link, Domain, Word }

    public sealed record ModerationRules(bool BlockLinks, string[] BlockedDomains, string[] BlockedWords);
    public sealed record Violation(ViolationKind Kind, string Match);

    public static readonly ModerationRules Empty = new(false, [], []);

    // explicit URLs (http/https/www) + bare domains with a common TLD — byte-identical to the TS regexes.
    [GeneratedRegex(@"\b(?:https?://|www\.)[^\s]+", RegexOptions.IgnoreCase)]
    private static partial Regex UrlRe();

    [GeneratedRegex(@"\b[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.(?:com|net|org|io|co|me|app|dev|xyz|info|biz|tv|gg|link|click|shop|store|online|site|space|fun|ru|ir|de|uk|us|cn|in|tk|ml|ga|cf|to|ly|gl|be|cc|vip|win|bet|live|news|pro)\b(?:/[^\s]*)?", RegexOptions.IgnoreCase)]
    private static partial Regex BareDomainRe();

    /// <summary>Coerce the raw jsonb value into safe, trimmed, lowercased, de-duped rules.</summary>
    public static ModerationRules NormalizeRules(string? rawJson)
    {
        if (string.IsNullOrWhiteSpace(rawJson)) return Empty;
        try
        {
            using var doc = JsonDocument.Parse(rawJson);
            var root = doc.RootElement;
            if (root.ValueKind != JsonValueKind.Object) return Empty;

            var blockLinks = root.TryGetProperty("block_links", out var bl) && IsTruthy(bl);
            return new ModerationRules(blockLinks, List(root, "blocked_domains"), List(root, "blocked_words"));
        }
        catch (JsonException)
        {
            return Empty;
        }
    }

    // Mirrors JS `!!value` truthiness.
    private static bool IsTruthy(JsonElement e) => e.ValueKind switch
    {
        JsonValueKind.True => true,
        JsonValueKind.False => false,
        JsonValueKind.Null or JsonValueKind.Undefined => false,
        JsonValueKind.Number => e.TryGetDouble(out var d) && d != 0,
        JsonValueKind.String => !string.IsNullOrEmpty(e.GetString()),
        _ => true, // objects/arrays are truthy
    };

    // Array → map(String(x??'').trim().toLowerCase()) → filter(Boolean) → dedupe (order-preserving).
    private static string[] List(JsonElement root, string key)
    {
        if (!root.TryGetProperty(key, out var arr) || arr.ValueKind != JsonValueKind.Array) return [];
        var seen = new HashSet<string>();
        var result = new List<string>();
        foreach (var item in arr.EnumerateArray())
        {
            var s = (item.ValueKind switch
            {
                JsonValueKind.String => item.GetString() ?? "",
                JsonValueKind.Number => item.GetRawText(),
                JsonValueKind.True => "true",
                JsonValueKind.False => "false",
                JsonValueKind.Null or JsonValueKind.Undefined => "",
                _ => item.GetRawText(),
            }).Trim().ToLowerInvariant();
            if (s.Length > 0 && seen.Add(s)) result.Add(s);
        }
        return [.. result];
    }

    public static bool HasLink(string text) => UrlRe().IsMatch(text) || BareDomainRe().IsMatch(text);

    /// <summary>Whole-word, case-insensitive match using Unicode letter/number boundaries.</summary>
    public static bool MatchesWord(string text, string word)
    {
        var w = word.Trim();
        if (w.Length == 0) return false;
        try
        {
            var re = new Regex($@"(?<![\p{{L}}\p{{N}}_]){Regex.Escape(w)}(?![\p{{L}}\p{{N}}_])", RegexOptions.IgnoreCase);
            return re.IsMatch(text);
        }
        catch (RegexParseException)
        {
            return text.ToLowerInvariant().Contains(w.ToLowerInvariant());
        }
    }

    /// <summary>First rule the body violates, or null if clean. Order: links → domains → words.</summary>
    public static Violation? FindFirstViolation(string? body, ModerationRules rules)
    {
        var text = body ?? "";
        if (text.Trim().Length == 0) return null;

        if (rules.BlockLinks && HasLink(text))
        {
            var m = UrlRe().Match(text);
            if (!m.Success) m = BareDomainRe().Match(text);
            return new Violation(ViolationKind.Link, m.Success ? m.Value : "link");
        }

        var lower = text.ToLowerInvariant();
        foreach (var d in rules.BlockedDomains)
            if (d.Length > 0 && lower.Contains(d)) return new Violation(ViolationKind.Domain, d);

        foreach (var w in rules.BlockedWords)
            if (MatchesWord(text, w)) return new Violation(ViolationKind.Word, w);

        return null;
    }

    /// <summary>Clean, non-revealing rejection message (verbatim from the TS source, incl. the curly apostrophe).</summary>
    public static string UserFriendlyMessage(ViolationKind kind) => kind switch
    {
        ViolationKind.Link => "Links aren't allowed in comments.",
        ViolationKind.Domain => "Links to that site aren't allowed in comments.",
        ViolationKind.Word => "Your comment contains a word that isn’t allowed here.",
        _ => "Your comment was rejected by the moderation filter.",
    };
}
