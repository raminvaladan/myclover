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

    private static List<TelegramMessageEntity> Entities(params string[] types)
        => [.. types.Select(t => new TelegramMessageEntity { Type = t })];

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

    [Fact]
    public void An_administrator_bot_is_still_a_bot()
        // Nothing in Culprit consults the sender's status, and that absence IS the rule Ramin asked for:
        // "even if the bot is an admin, it must not post". A status field would be the only way to break
        // it, so the test pins the behaviour rather than the shape.
        => Assert.Equal("@admin_bot", TelegramUpdateService.Culprit(Msg(from: Bot(Theirs, "admin_bot")), Ours));

    /* ── links: is one present at all (destination is the next block down) ── */

    [Fact]
    public void A_bare_url_is_a_link()
        => Assert.True(TelegramUpdateService.HasLink(new TelegramMessage { Entities = Entities("url") }));

    [Fact]
    public void A_link_hidden_behind_words_is_a_link()
        => Assert.True(TelegramUpdateService.HasLink(new TelegramMessage { Entities = Entities("bold", "text_link") }));

    [Fact]
    public void A_link_in_a_photo_caption_is_a_link()
        => Assert.True(TelegramUpdateService.HasLink(new TelegramMessage { CaptionEntities = Entities("url") }));

    [Fact]
    public void Formatting_on_its_own_is_not_a_link()
        => Assert.False(TelegramUpdateService.HasLink(new TelegramMessage { Entities = Entities("bold", "italic", "code") }));

    [Fact]
    public void Tagging_another_member_is_not_a_link()
        // @someone is technically a t.me address. It is also how people talk to each other, and deleting
        // every message where one member tagged another would read as the group being broken.
        => Assert.False(TelegramUpdateService.HasLink(new TelegramMessage { Entities = Entities("mention", "text_mention") }));

    [Fact]
    public void A_message_with_no_entities_at_all_is_not_a_link()
        => Assert.False(TelegramUpdateService.HasLink(new TelegramMessage()));

    /* ── bots somebody added ── */

    [Fact]
    public void A_bot_a_member_added_is_removed()
    {
        var msg = Msg(from: Human(5007950882));
        msg.NewChatMembers = [Bot(Theirs, "ad_bot")];
        Assert.Equal("@ad_bot", Assert.Single(TelegramUpdateService.AddedBots(msg, Ours)).Label);
    }

    [Fact]
    public void Our_own_bot_being_added_is_never_removed()
    {
        // This is how the bot arrives in every group it manages. Getting it wrong means it bans itself
        // on the way in, which looks exactly like "the feature does not work".
        var msg = Msg(from: Human(42));
        msg.NewChatMembers = [Bot(Ours, "mycloverwin_bot")];
        Assert.Empty(TelegramUpdateService.AddedBots(msg, Ours));
    }

    [Fact]
    public void People_joining_are_never_removed()
    {
        var msg = Msg(from: Human(42));
        msg.NewChatMembers = [Human(101, "sara"), Human(102)];
        Assert.Empty(TelegramUpdateService.AddedBots(msg, Ours));
    }

    [Fact]
    public void An_unconfigured_bot_removes_nobody_rather_than_everybody()
    {
        // Same failure direction as Culprit: with no token, BotId is 0, every id differs from it, and a
        // guard that trusted that would ban every bot in sight — including ours.
        var msg = Msg();
        msg.NewChatMembers = [Bot(Theirs), Bot(Ours)];
        Assert.Empty(TelegramUpdateService.AddedBots(msg, ourBotId: 0));
    }

    [Fact]
    public void A_mixed_join_notice_removes_only_the_bots()
    {
        var msg = Msg(from: Human(42));
        msg.NewChatMembers = [Human(101, "sara"), Bot(Theirs, "ad_bot"), Bot(Ours)];
        Assert.Equal("@ad_bot", Assert.Single(TelegramUpdateService.AddedBots(msg, Ours)).Label);
    }

    /* ── our own links survive, everything else does not ──
       Ramin, 2026-08-11: any link starting with https://myclover.win/ stays, the rest are deleted. The
       message is the unit of deletion, so the question each test answers is "does this message get to
       stay", not "is this one link acceptable". */

    private static TelegramMessage Written(string text, params TelegramMessageEntity[] entities)
        => new() { MessageId = 1, Chat = new TelegramChat { Id = -1 }, Text = text, Entities = [.. entities] };

    private static TelegramMessageEntity Url(int offset, int length)
        => new() { Type = "url", Offset = offset, Length = length };

    private static TelegramMessageEntity TextLink(string url, int offset = 0, int length = 4)
        => new() { Type = "text_link", Offset = offset, Length = length, Url = url };

    [Fact]
    public void A_members_link_to_our_own_site_survives()
        => Assert.False(TelegramUpdateService.HasForeignLink(
            Written("look https://myclover.win/lottery/42", Url(5, 31))));

    [Fact]
    public void Somebody_elses_link_does_not()
        => Assert.True(TelegramUpdateService.HasForeignLink(
            Written("buy here https://t.me/spamshop", Url(9, 20))));

    [Fact]
    public void One_foreign_link_condemns_the_whole_message_even_beside_ours()
        // The shape spam takes the day an allowlist exists: wrap the payload in a legitimate link.
        => Assert.True(TelegramUpdateService.HasForeignLink(
            Written("https://myclover.win/ and https://evil.example/x", Url(0, 21), Url(26, 21))));

    [Fact]
    public void A_lookalike_host_is_not_our_site()
    {
        // The reason the allowlist parses the host instead of calling StartsWith: both of these begin
        // with our address and belong to somebody else.
        Assert.False(TelegramUpdateService.IsOurLink("https://myclover.win.evil.com/x"));
        Assert.False(TelegramUpdateService.IsOurLink("https://evil.com/?go=https://myclover.win/"));
        Assert.False(TelegramUpdateService.IsOurLink("https://myclover.win@evil.com/"));
    }

    [Fact]
    public void A_link_hidden_behind_our_name_is_judged_by_where_it_actually_goes()
        // Visible text saying "myclover.win", pointing elsewhere — ordinary phishing, and the reason the
        // allowlist reads the entity's url rather than the words it is written behind.
        => Assert.True(TelegramUpdateService.HasForeignLink(
            Written("myclover.win", TextLink("https://evil.example/drain", 0, 12))));

    [Fact]
    public void Our_own_link_hidden_behind_words_still_survives()
        => Assert.False(TelegramUpdateService.HasForeignLink(
            Written("play here", TextLink("https://myclover.win/play", 0, 9))));

    [Fact]
    public void An_address_pasted_without_a_scheme_is_still_recognised_as_ours()
        // Telegram marks "myclover.win/browse" as a url entity; Uri.TryCreate will not call it absolute.
        => Assert.False(TelegramUpdateService.HasForeignLink(Written("myclover.win/browse", Url(0, 19))));

    [Fact]
    public void The_www_form_is_ours_and_a_subdomain_is_not()
    {
        Assert.True(TelegramUpdateService.IsOurLink("https://www.myclover.win/browse"));
        Assert.True(TelegramUpdateService.IsOurLink("http://myclover.win/"));
        // stats.myclover.win is the analytics console. Nobody posts it in a group; it is not on the list.
        Assert.False(TelegramUpdateService.IsOurLink("https://stats.myclover.win/"));
    }

    [Fact]
    public void A_link_whose_destination_cannot_be_read_counts_as_foreign()
    {
        // An entity indexing past the end of the text it belongs to. Treating what we failed to parse as
        // ours would make the allowlist opt-out, and the unparseable case the way through it.
        Assert.True(TelegramUpdateService.HasForeignLink(Written("short", Url(0, 500))));
        Assert.True(TelegramUpdateService.HasForeignLink(
            new TelegramMessage { CaptionEntities = [Url(0, 10)] }));   // caption entity, no caption
        Assert.False(TelegramUpdateService.IsOurLink("tg://resolve?domain=myclover.win"));
    }

    [Fact]
    public void A_message_with_no_link_at_all_is_never_touched()
    {
        Assert.False(TelegramUpdateService.HasForeignLink(new TelegramMessage()));
        Assert.False(TelegramUpdateService.HasForeignLink(Written("just talking", Entities("bold")[0])));
    }

    /* ── the privacy property, restated for what it now is, and asserted rather than promised ── */

    [Fact]
    public void Only_the_marked_link_spans_are_ever_read_out_of_a_message()
    {
        // 🩸 This test replaces one that asserted TelegramMessage had no Text property at all. That
        // guarantee was given up on purpose — an allowlist is a rule about destinations, and it cannot be
        // written by code that cannot see one. What is enforceable instead, and enforced here: the words
        // around a link never leave the message. If LinkTargets ever returns the sentence, this fails.
        var msg = Written(
            "meeting sara at 8, my number is 0912 345 6789, see https://myclover.win/x",
            Url(51, 22));

        var targets = TelegramUpdateService.LinkTargets(msg);

        Assert.Equal(["https://myclover.win/x"], targets);
        Assert.DoesNotContain(targets, t => t.Contains("sara") || t.Contains("0912"));
    }

    [Fact]
    public void The_incoming_message_type_reads_link_spans_and_still_nothing_else()
    {
        // Text and Caption are now modelled, and that is the whole of the narrowing — the guard needs a
        // string to cut a url span out of. What must NOT appear is anything that would let a future change
        // act on other people's conversation: forwards, replies, quotes, media groups.
        var names = typeof(TelegramMessage).GetProperties().Select(p => p.Name).ToList();
        Assert.Contains("Text", names);
        foreach (var forbidden in new[] { "ForwardFrom", "ReplyToMessage", "Quote", "MediaGroupId", "Story" })
            Assert.DoesNotContain(forbidden, names);
    }

    [Fact]
    public void A_link_entity_says_where_it_points_and_nothing_beyond_that()
    {
        // Type, the span, and a text_link's target. Anything more is message content by another name.
        var props = typeof(TelegramMessageEntity).GetProperties().Select(p => p.Name).ToArray();
        Assert.Equal(new[] { "Type", "Offset", "Length", "Url" }, props);
    }
}
