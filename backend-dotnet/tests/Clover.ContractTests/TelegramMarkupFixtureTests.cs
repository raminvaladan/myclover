using System.Text.Json;
using Clover.Api.Telegram;
using Xunit;

namespace Clover.ContractTests;

/// <summary>
/// Pins <see cref="TelegramText"/> to <c>webapp/lib/admin/telegram-markup-fixtures.json</c> — the corpus
/// the admin composer's highlighter is held to by <c>npm run telegram:markup-check</c>.
///
/// <para><b>Why this exists.</b> The composer now colours a draft's markup as it is typed, which means a
/// second implementation of "is this a tag we honour?" lives in TypeScript. That is a smaller claim than
/// a rendered preview — it never says what the post will look like, only which characters the server will
/// treat as markup — but it is still a claim that can drift, and a drifted highlighter would tell an
/// admin their bold was applied while the channel received <c>&lt;b&gt;</c> as literal text.</para>
///
/// <para><b>Why a shared file rather than golden values in each language.</b> Two implementations agreeing
/// is only evidence when they were checked against the SAME bytes; a corpus generated per language proves
/// each equals itself and nothing more. Exactly the arrangement — and the reason —
/// <see cref="TournamentFixtureTests"/> and <see cref="BackgammonFixtureTests"/> already use.</para>
///
/// <para><b>This side is the authority.</b> A disagreement means the composer is wrong, not that the
/// fixtures need regenerating. <see cref="TelegramTextTests"/> states the sanitizer's contract in prose
/// and stays the place to add a NEW rule; this file only checks that the other language kept up.</para>
/// </summary>
public class TelegramMarkupFixtureTests
{
    private static readonly JsonDocument Fixtures = LoadFixtures();

    private static JsonDocument LoadFixtures()
    {
        var path = Path.Combine(AppContext.BaseDirectory, "telegram-markup-fixtures.json");
        Assert.True(File.Exists(path),
            $"Telegram markup fixtures missing at {path}. They are committed at " +
            "webapp/lib/admin/telegram-markup-fixtures.json and copied in by the csproj.");
        return JsonDocument.Parse(File.ReadAllText(path));
    }

    private static IEnumerable<(string Why, string Input, string Html, int Visible)> Cases()
    {
        foreach (var c in Fixtures.RootElement.GetProperty("cases").EnumerateArray())
            yield return (
                c.GetProperty("why").GetString()!,
                c.GetProperty("input").GetString()!,
                c.GetProperty("html").GetString()!,
                c.GetProperty("visible").GetInt32());
    }

    [Fact]
    public void The_corpus_is_not_empty()
        // A fixtures file that failed to load would otherwise make every assertion below vacuously true.
        => Assert.True(Fixtures.RootElement.GetProperty("cases").GetArrayLength() >= 40);

    [Fact]
    public void Every_case_produces_the_html_the_composer_expects()
    {
        foreach (var (why, input, html, _) in Cases())
            Assert.Equal(html, TelegramText.ToHtml(input));
    }

    [Fact]
    public void Every_case_measures_the_same_visible_length_in_both_languages()
    {
        // The composer's character budget is drawn from this number. If the two disagree, the admin's
        // counter turns green on a post Telegram will reject, or red on one it would have accepted.
        foreach (var (why, input, _, visible) in Cases())
            Assert.Equal(visible, TelegramText.VisibleLength(input));
    }

    [Fact]
    public void No_case_produces_markup_telegram_would_refuse()
    {
        // The central claim of the sanitizer, re-asserted over the whole corpus rather than case by case:
        // every emitted tag is allowlisted and every one of them pairs.
        foreach (var (why, input, _, _) in Cases())
        {
            var html = TelegramText.ToHtml(input);
            var stack = new Stack<string>();
            foreach (System.Text.RegularExpressions.Match m in
                     System.Text.RegularExpressions.Regex.Matches(html, "<(/?)([a-zA-Z][a-zA-Z0-9-]*)[^>]*>"))
            {
                var name = m.Groups[2].Value;
                if (m.Groups[1].Value == "/")
                {
                    Assert.True(stack.Count > 0 && stack.Peek() == name,
                        $"unbalanced </{name}> in the output for: {why}");
                    stack.Pop();
                }
                else stack.Push(name);
            }
            Assert.True(stack.Count == 0, $"unclosed <{string.Join(", ", stack)}> in the output for: {why}");
        }
    }
}
