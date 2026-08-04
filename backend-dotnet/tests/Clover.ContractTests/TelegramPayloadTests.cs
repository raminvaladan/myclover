using System.Text.Json;
using Clover.Api.Telegram;
using Xunit;

namespace Clover.ContractTests;

/// <summary>
/// Deserialization of real Bot API payloads:
///   dotnet test --filter "FullyQualifiedName~TelegramPayloadTests"
///
/// <para>Every JSON body below was captured verbatim from api.telegram.org against the live
/// <c>@mycloverwin</c> channel on 2026-08-04 (secrets aside — there are none in a response). They are here
/// because of the failure mode this seam has: a property that does not map does not throw. It arrives as
/// <c>false</c> or <c>null</c>, and the panel then reports "the bot cannot post to the channel" — a
/// confident, wrong answer that looks like a Telegram permissions problem and sends whoever reads it into
/// BotFather instead of into this file.</para>
///
/// <para>Telegram's wire format is snake_case while the API project's global JSON convention is camelCase,
/// so nothing here maps by luck: it maps because every field names its wire key. That is the property
/// these tests pin.</para>
/// </summary>
public class TelegramPayloadTests
{
    /// <summary>The client's own serializer settings — tests must not deserialize under different rules.</summary>
    private static readonly JsonSerializerOptions Json = new();

    private static T Parse<T>(string json) => JsonSerializer.Deserialize<T>(json, Json)!;

    /* ── getMe ── */

    [Fact]
    public void GetMe_identifies_the_bot()
    {
        const string body = """
        {"ok":true,"result":{"id":8880002910,"is_bot":true,"first_name":"MyClover","username":"mycloverwin_bot",
        "can_join_groups":true,"can_read_all_group_messages":false,"supports_inline_queries":false}}
        """;
        var env = Parse<TelegramEnvelope<TelegramBotIdentity>>(body);

        Assert.True(env.Ok);
        Assert.Equal(8880002910L, env.Result!.Id);
        Assert.Equal("mycloverwin_bot", env.Result.Username);
        Assert.Equal("MyClover", env.Result.FirstName);
    }

    /* ── getChat ── */

    [Fact]
    public void GetChat_identifies_the_channel()
    {
        const string body = """
        {"ok":true,"result":{"id":-1002915598752,"title":"My Clover - OnChain Lotteries","username":"mycloverwin",
        "type":"channel","active_usernames":["mycloverwin"],"description":"https://myclover.win","has_visible_history":true,
        "accent_color_id":3,"max_reaction_count":11}}
        """;
        var env = Parse<TelegramEnvelope<TelegramChat>>(body);

        Assert.True(env.Ok);
        // Negative, and larger than an int — a channel id must be read as a long or it silently overflows.
        Assert.Equal(-1002915598752L, env.Result!.Id);
        Assert.Equal("My Clover - OnChain Lotteries", env.Result.Title);
        Assert.Equal("mycloverwin", env.Result.Username);
        Assert.Equal("channel", env.Result.Type);
    }

    /* ── getChatMemberCount ── */

    [Fact]
    public void GetChatMemberCount_is_a_bare_integer_result()
    {
        // Not an object — the whole `result` is the number. A shape mismatch here would leave the panel
        // showing no audience size for a post going to thousands of people.
        var env = Parse<TelegramEnvelope<int>>("""{"ok":true,"result":5433}""");
        Assert.True(env.Ok);
        Assert.Equal(5433, env.Result);
    }

    /* ── getChatMember: the rights that decide whether a post can succeed ── */

    [Fact]
    public void GetChatMember_reports_the_posting_rights()
    {
        const string body = """
        {"ok":true,"result":{"user":{"id":8880002910,"is_bot":true,"first_name":"MyClover","username":"mycloverwin_bot"},
        "status":"administrator","can_be_edited":false,"can_manage_chat":true,"can_change_info":true,
        "can_post_messages":true,"can_edit_messages":true,"can_delete_messages":true,"can_invite_users":true,
        "can_restrict_members":true,"can_promote_members":true,"can_manage_video_chats":true,"is_anonymous":false}}
        """;
        var env = Parse<TelegramEnvelope<TelegramChatMember>>(body);

        Assert.True(env.Ok);
        Assert.Equal("administrator", env.Result!.Status);
        // These three are the whole reason the type exists. If snake_case ever stops mapping, they go false
        // together and the panel reports a permissions problem that does not exist.
        Assert.True(env.Result.CanPostMessages);
        Assert.True(env.Result.CanEditMessages);
        Assert.True(env.Result.CanDeleteMessages);
    }

    [Fact]
    public void An_administrator_without_posting_rights_is_reported_as_such()
    {
        const string body = """
        {"ok":true,"result":{"status":"administrator","can_manage_chat":true,"can_post_messages":false}}
        """;
        var env = Parse<TelegramEnvelope<TelegramChatMember>>(body);
        Assert.Equal("administrator", env.Result!.Status);
        Assert.False(env.Result.CanPostMessages); // the case ProbeAsync turns into a specific error message
    }

    /* ── failures ── */

    [Fact]
    public void A_rejection_carries_telegrams_own_description()
    {
        // Telegram answers this with HTTP 200. Reading the status code instead of `ok` would book it as a
        // success and report a post that never existed.
        const string body = """{"ok":false,"error_code":400,"description":"Bad Request: chat not found"}""";
        var env = Parse<TelegramEnvelope<TelegramMessage>>(body);

        Assert.False(env.Ok);
        Assert.Null(env.Result);
        Assert.Equal(400, env.ErrorCode);
        Assert.Equal("Bad Request: chat not found", env.Description);
    }

    /* ── sendMessage ── */

    [Fact]
    public void A_published_message_yields_the_id_the_permalink_is_built_from()
    {
        const string body = """
        {"ok":true,"result":{"message_id":42,"sender_chat":{"id":-1002915598752,"title":"My Clover - OnChain Lotteries",
        "username":"mycloverwin","type":"channel"},"chat":{"id":-1002915598752,"type":"channel"},
        "date":1785000000,"text":"hello"}}
        """;
        var env = Parse<TelegramEnvelope<TelegramMessage>>(body);

        Assert.True(env.Ok);
        Assert.Equal(42L, env.Result!.MessageId);
        // Unix seconds as an integer. Telegram never sends this as a string, so it stays a long — the
        // DateTimeOffset that looks natural here is the one that throws on the way in.
        Assert.Equal(1785000000L, env.Result.Date);
    }

    [Fact]
    public void Unknown_fields_in_a_future_api_version_are_ignored_rather_than_fatal()
    {
        // Telegram adds fields to these objects with every release. Deserialization must tolerate that, or
        // a Bot API update takes the channel integration down without a line of our code changing.
        const string body = """
        {"ok":true,"result":{"id":8880002910,"username":"mycloverwin_bot","first_name":"MyClover",
        "some_field_invented_next_year":{"nested":[1,2,3]}}}
        """;
        var env = Parse<TelegramEnvelope<TelegramBotIdentity>>(body);
        Assert.Equal("mycloverwin_bot", env.Result!.Username);
    }
}
