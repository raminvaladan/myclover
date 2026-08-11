using System.Collections.Concurrent;

namespace Clover.Api.Telegram;

/// <summary>
/// The small amount of memory the group guards need between updates, and the only reason they do not make
/// a network call per message.
///
/// <para><b>Why a singleton.</b> <see cref="TelegramUpdateService"/> is scoped and is rebuilt on every
/// poll cycle — roughly every ten seconds — so anything it remembers in a field is forgotten before the
/// next batch arrives. Two things must outlive a cycle: which accounts administer a group (looked up once
/// and reused for minutes), and which groups have already had their Telegram-side permissions written
/// (which must not be re-sent on every batch).</para>
///
/// <para><b>What is NOT here.</b> No message, no message id, no entity, no title, nothing a member wrote.
/// This holds numeric user ids that Telegram itself publishes as a group's public admin list, plus a
/// handful of timestamps. It is a cache of things anyone in the group can already see.</para>
///
/// <para>Losing it costs one extra API call per group. Every method is written so that a cold cache
/// behaves correctly and merely more slowly — a restart is never a hole in a guard.</para>
/// </summary>
public sealed class TelegramGuardState
{
    /// <summary>
    /// How long a group's admin list is trusted. Short enough that a demotion takes effect on its own
    /// within minutes, long enough that a busy group is not one getChatAdministrators per message.
    /// </summary>
    private static readonly TimeSpan AdminTtl = TimeSpan.FromMinutes(5);

    /// <summary>How often the poller re-checks that every locked group's permissions are still pushed.</summary>
    private static readonly TimeSpan SyncInterval = TimeSpan.FromMinutes(1);

    private readonly ConcurrentDictionary<long, (DateTimeOffset Expires, HashSet<long> Ids)> _admins = new();

    /// <summary>Groups whose permissions have been written, keyed by the settings that were written.</summary>
    private readonly ConcurrentDictionary<long, string> _permissionsPushed = new();

    private DateTimeOffset _nextSync = DateTimeOffset.MinValue;

    /* ───────────────────────────── admin list ───────────────────────────── */

    /// <summary>
    /// The cached admin ids for a group, or null when nothing fresh is held and the caller must ask
    /// Telegram. Null — not "an empty set" — so that "we do not know" and "we know it is empty" stay
    /// different answers; a group always has at least a creator, so an empty answer means a failed call.
    /// </summary>
    public HashSet<long>? TryGetAdmins(long chatId, DateTimeOffset now)
        => _admins.TryGetValue(chatId, out var e) && e.Expires > now ? e.Ids : null;

    public void RememberAdmins(long chatId, IEnumerable<long> ids, DateTimeOffset now)
        => _admins[chatId] = (now + AdminTtl, [.. ids]);

    /// <summary>
    /// Drop a group's cached admin list. Called when the bot's own membership in that group changes,
    /// because that is also the moment somebody was most likely promoting or demoting other people.
    /// </summary>
    public void ForgetAdmins(long chatId) => _admins.TryRemove(chatId, out _);

    /* ───────────────────────────── permission push ───────────────────────────── */

    /// <summary>
    /// Should the poller spend a cycle re-checking group permissions? True at most once per
    /// <see cref="SyncInterval"/>, so the check costs one small query a minute rather than one per poll.
    /// </summary>
    public bool DueForSync(DateTimeOffset now)
    {
        if (_nextSync > now) return false;
        _nextSync = now + SyncInterval;
        return true;
    }

    /// <summary>
    /// True when this group's permissions still need writing. The key carries the settings themselves, so
    /// an admin flipping a switch in the panel re-sends on the next cycle instead of being ignored because
    /// "this group was already done".
    /// </summary>
    public bool NeedsPermissionPush(long chatId, bool allowChangeInfo, bool allowInvites)
        => !_permissionsPushed.TryGetValue(chatId, out var done) || done != Key(allowChangeInfo, allowInvites);

    /// <summary>Record a successful write. A FAILED write is never recorded, so it is retried next cycle.</summary>
    public void PermissionsPushed(long chatId, bool allowChangeInfo, bool allowInvites)
        => _permissionsPushed[chatId] = Key(allowChangeInfo, allowInvites);

    private static string Key(bool allowChangeInfo, bool allowInvites) => $"{allowChangeInfo}:{allowInvites}";
}
