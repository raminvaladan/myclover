using Clover.Api.Telegram;
using Xunit;

namespace Clover.ContractTests;

/// <summary>
/// The one decision the group bot-guard makes: <i>is this post authored by a bot that is not ours?</i>
///
///   dotnet test --filter "FullyQualifiedName~TelegramBotGuardTests"
///
/// <para>Worth testing on its own because both ways of getting it wrong are bad in a live group of 268
/// people. Too eager and MY CLOVER deletes its own announcements the moment it posts them; too shy and
/// the ad-spam this was written for sails through.</para>
///
/// <para>The case that carries the feature is <see cref="A_human_forwarding_bot_content_via_an_inline_bot_is_caught"/>:
/// Telegram will not show one bot another bot's messages, so a guard reading only <c>from.is_bot</c>
/// would catch almost nothing real. <c>via_bot</c> is where the spam actually is, and there the sender is
/// a person.</para>
/// </summary>
public class TelegramBotGuardTests
{
    private const long Ours = 8880002910;   // @mycloverwin_bot
    private const long Theirs = 1234567890;

    private static TelegramMessage Msg(TelegramBotIdentity? from = null, TelegramBotIdentity? via = null)
        => new() { MessageId = 1, Chat = new TelegramChat { Id = -1004478245648 }, From = from, ViaBot = via };

    private static TelegramBotIdentity Bot(long id, string? username = null)
        => new() { Id = id, IsBot = true, Username = username };

    private static TelegramBotIdentity Human(long id, string? username = null)
        => new() { Id = id, IsBot = false, Username = username };

    /* ── the thing it must never do ── */

    [Fact]
    public void Our_own_bots_post_is_never_a_culprit()
        => Assert.Null(TelegramUpdateService.Culprit(Msg(from: Bot(Ours, "mycloverwin_bot")), Ours));

    [Fact]
    public void Our_own_inline_result_is_never_a_culprit()
        => Assert.Null(TelegramUpdateService.Culprit(Msg(from: Human(42), via: Bot(Ours)), Ours));

    [Fact]
    public void An_unconfigured_bot_deletes_nothing_rather_than_everything()
    {
        // BotId is 0 without a token. If 0 were treated as "not us", every message in the group — our own
        // included — would match. Failing closed is the only safe direction for a delete.
        Assert.Null(TelegramUpdateService.Culprit(Msg(from: Bot(Theirs)), ourBotId: 0));
        Assert.Null(TelegramUpdateService.Culprit(Msg(from: Bot(Ours)), ourBotId: 0));
    }

    [Fact]
    public void An_ordinary_member_writing_in_the_group_is_not_a_culprit()
        => Assert.Null(TelegramUpdateService.Culprit(Msg(from: Human(7020753564, "Amir_lotto")), Ours));

    [Fact]
    public void A_message_with_no_sender_is_not_a_culprit()
        // Channel posts and anonymous admins arrive with no `from` at all. Not something to guess about.
        => Assert.Null(TelegramUpdateService.Culprit(Msg(), Ours));

    /* ── the thing it exists to do ── */

    [Fact]
    public void Another_bots_post_is_a_culprit()
        => Assert.Equal("@spammer_bot", TelegramUpdateService.Culprit(Msg(from: Bot(Theirs, "spammer_bot")), Ours));

    [Fact]
    public void A_human_forwarding_bot_content_via_an_inline_bot_is_caught()
    {
        // The sender is a PERSON — this is the case `from.is_bot` alone misses, and it is the one that
        // matches the join-button spam, because a plain account cannot attach an inline keyboard.
        var msg = Msg(from: Human(5007950882, "Cap_Kenway"), via: Bot(Theirs, "ad_bot"));
        Assert.Equal("@ad_bot", TelegramUpdateService.Culprit(msg, Ours));
    }

    [Fact]
    public void Via_bot_wins_over_from_so_our_own_relay_of_someone_elses_bot_is_still_caught()
    {
        // Reading `from` first would let a post whose `from` happens to be us mask a foreign `via_bot`.
        var msg = Msg(from: Bot(Ours), via: Bot(Theirs, "ad_bot"));
        Assert.Equal("@ad_bot", TelegramUpdateService.Culprit(msg, Ours));
    }

    [Fact]
    public void A_bot_with_no_username_is_named_by_its_id_not_by_its_message()
        // The log line must be able to identify the offender without ever quoting what was posted.
        => Assert.Equal("1234567890", TelegramUpdateService.Culprit(Msg(from: Bot(Theirs)), Ours));

    /* ── the privacy property, asserted rather than promised ── */

    [Fact]
    public void The_incoming_message_type_still_has_no_text_field()
    {
        // The guarantee the whole module rests on: this platform cannot read what people write in a
        // group. It is one property added away from being false, so it is a test and not a comment.
        var names = typeof(TelegramMessage).GetProperties().Select(p => p.Name).ToList();
        Assert.DoesNotContain("Text", names);
        Assert.DoesNotContain("Caption", names);
        foreach (var n in names)
            Assert.False(n.Contains("text", StringComparison.OrdinalIgnoreCase),
                $"TelegramMessage.{n} looks like message content — the group cannot be read, by design.");
    }
}
