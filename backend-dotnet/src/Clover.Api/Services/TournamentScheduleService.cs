using Clover.Api.Infrastructure;
using Clover.Core.Data;
using Clover.Core.Games;
using Dapper;

namespace Clover.Api.Services;

/// <summary>
/// Mutual-agreement rescheduling for the SCHEDULED tournament type. Tournaments Phase 6.
///
/// <para>A scheduled round gives a pairing a window of 12, 24 or 48 hours and an APPOINTMENT that
/// defaults to the deadline: agree nothing and the board is dealt at the end of the window. This is
/// the other half of that bargain — the two players may bring the appointment <b>forward</b>, and
/// only forward.</para>
///
/// <para><b>Forward only, and it is not a limitation.</b> Letting a pair push a match back would let
/// two people extend a round the rest of the field is waiting on, which makes the round window a
/// suggestion rather than a deadline and hands a 1024-player event's schedule to whichever pairing
/// most wants to stall. Every proposal is therefore strictly earlier than the current appointment,
/// and strictly later than now.</para>
///
/// <para><b>Both must agree, and the acceptance is what moves the clock.</b> One player proposes; the
/// other accepts. A proposal changes nothing on its own — <c>scheduled_at</c> only moves when the
/// second player says yes — because a time one player picked alone is exactly the automatic
/// appointment they already had, except worse: chosen by an opponent.</para>
///
/// <para>🩸 <b>Everything here runs under the node's row lock.</b> Two players pressing at the same
/// moment is not a hypothetical — the whole point of the feature is that they are both looking at it
/// — and a read-then-write would let a proposal be accepted against an appointment that had already
/// moved. The lock is taken on <c>game_tournament_matches</c>, which is also what makes "am I one of
/// these two players" safe to check: the row cannot change underneath the answer.</para>
/// </summary>
public sealed class TournamentScheduleService(
    Db db,
    NotificationService notifications,
    ILogger<TournamentScheduleService> log)
{
    /// <summary>
    /// Offer the other player an earlier start. Replaces any proposal already standing on this node —
    /// a negotiation is a conversation, not a queue, and the newest offer is the one being discussed.
    /// </summary>
    public async Task<string> ProposeAsync(
        string userId, Guid tournamentId, Guid nodeId, DateTimeOffset? startAt, CancellationToken ct = default)
    {
        if (startAt is null) throw new ValidationException(["A proposed start time is required."]);

        await using var conn = await db.OpenAsync(ct);
        await using var tx = await conn.BeginTransactionAsync(ct);

        var node = await LoadForUpdateAsync(conn, tx, tournamentId, nodeId, userId, ct);

        // Strictly earlier than the appointment they already have, and strictly in the future. The
        // first is what keeps the round window a deadline; the second is what stops "let's play at
        // 14:00" being agreed at 15:00 and dealing a board that is instantly past its window.
        var proposed = startAt.Value.ToUniversalTime();
        var errors = new List<string>();
        if (proposed <= DateTimeOffset.UtcNow.AddMinutes(MinLeadMinutes))
            errors.Add($"Propose a time at least {MinLeadMinutes} minutes from now.");
        if (proposed >= node.ScheduledAtUtc)
            errors.Add("A match can only be brought forward, never pushed back — the round deadline is fixed.");
        if (errors.Count > 0) throw new ValidationException([.. errors]);

        var written = await conn.ExecuteAsync(new CommandDefinition("""
            update public.game_tournament_matches
               set proposed_start_at = @proposed, proposed_by = @userId::uuid
             where id = @nodeId and status = 'pending'
            """, new { nodeId, proposed, userId }, tx, cancellationToken: ct));

        // A write that changes when somebody has to be at a table must say so if it changed nothing.
        if (written != 1) throw new NotFoundException("That pairing is no longer waiting to be played.");

        await tx.CommitAsync(ct);

        await AnnounceAsync(conn, node, userId, node.Opponent(userId), proposed, agreed: false, ct);
        log.LogInformation("Tournament {Id}: node {Node} — {User} proposed {At}", tournamentId, nodeId, userId, proposed);

        return await ReadJsonAsync(conn, nodeId, ct);
    }

    /// <summary>
    /// Accept the standing proposal. Only the player who did NOT make it may accept: a proposal
    /// somebody could accept themselves is not an agreement, it is a reschedule button.
    /// </summary>
    public async Task<string> AcceptAsync(
        string userId, Guid tournamentId, Guid nodeId, CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);
        await using var tx = await conn.BeginTransactionAsync(ct);

        var node = await LoadForUpdateAsync(conn, tx, tournamentId, nodeId, userId, ct);

        if (node.ProposedStartAt is null || node.ProposedBy is null)
            throw new ValidationException(["There is no proposed time to accept."]);
        if (node.ProposedBy.ToString() == userId)
            throw new ValidationException(["You proposed that time — your opponent has to accept it."]);

        // Re-checked at acceptance, not merely at proposal: an offer made two hours ago for a time
        // that has since passed must not be acceptable, or agreeing would deal a board straight into
        // its own walkover.
        var proposed = new DateTimeOffset(DateTime.SpecifyKind(node.ProposedStartAt.Value, DateTimeKind.Utc));
        if (proposed <= DateTimeOffset.UtcNow.AddMinutes(MinLeadMinutes))
            throw new ValidationException(["That time has passed — ask for a new one."]);
        if (proposed >= node.ScheduledAtUtc)
            throw new ValidationException(["That time is no longer earlier than the round deadline."]);

        // The appointment AND the window move together. `window_ends_at` is what the engine walks a
        // pairing over at, so leaving it where it was would agree an earlier start and keep the old
        // forfeit moment — hours in which a board sits dealt, holding both players' one seat.
        var settings = TournamentSettings.FromPlatform(node.PlatformJson);
        var written = await conn.ExecuteAsync(new CommandDefinition("""
            update public.game_tournament_matches
               set scheduled_at      = @proposed,
                   window_ends_at    = @proposed + make_interval(secs => @window),
                   proposed_start_at = null,
                   proposed_by       = null,
                   -- The reminder is re-armed: the one already sent (if any) was about a different
                   -- time, and a player who agreed to move earlier is exactly the one who needs
                   -- telling again.
                   reminder_sent_at  = null
             where id = @nodeId and status = 'pending'
               and proposed_start_at = @proposed
            """, new { nodeId, proposed, window = (double)settings.PresenceWindowSeconds },
            tx, cancellationToken: ct));

        if (written != 1) throw new NotFoundException("That proposal is no longer standing.");

        await tx.CommitAsync(ct);

        await AnnounceAsync(conn, node, userId, node.ProposedBy.Value, proposed, agreed: true, ct);
        log.LogInformation("Tournament {Id}: node {Node} — {User} accepted {At}", tournamentId, nodeId, userId, proposed);

        return await ReadJsonAsync(conn, nodeId, ct);
    }

    /// <summary>Withdraw a standing proposal, or decline the other player's. Either player, either way.</summary>
    public async Task<string> ClearAsync(
        string userId, Guid tournamentId, Guid nodeId, CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);
        await using var tx = await conn.BeginTransactionAsync(ct);

        await LoadForUpdateAsync(conn, tx, tournamentId, nodeId, userId, ct);

        await conn.ExecuteAsync(new CommandDefinition("""
            update public.game_tournament_matches
               set proposed_start_at = null, proposed_by = null
             where id = @nodeId and status = 'pending'
            """, new { nodeId }, tx, cancellationToken: ct));

        await tx.CommitAsync(ct);
        return await ReadJsonAsync(conn, nodeId, ct);
    }

    /* ═══════════════════════════════ shared ═══════════════════════════════ */

    /// <summary>
    /// Nobody can act on a match starting in the next few minutes. Under this, an "agreement" is a
    /// board being dealt before the other player has read that it was agreed.
    /// </summary>
    public const int MinLeadMinutes = 5;

    /// <summary>
    /// The node, locked, with everything the callers need to decide — and only if this caller is one
    /// of its two players and its tournament is a scheduled one that is actually running.
    ///
    /// <para>Every refusal here is a 404 rather than a 403 where the caller is not a participant: a
    /// stranger asking about somebody else's pairing learns that it exists, which is the same leak
    /// the read paths refuse elsewhere in this service.</para>
    /// </summary>
    private static async Task<Node> LoadForUpdateAsync(
        Npgsql.NpgsqlConnection conn, Npgsql.NpgsqlTransaction tx,
        Guid tournamentId, Guid nodeId, string userId, CancellationToken ct)
    {
        var node = await conn.QuerySingleOrDefaultAsync<Node>(new CommandDefinition("""
            select n.id                as NodeId,
                   n.round             as Round,
                   n.status            as Status,
                   n.player_a          as PlayerA,
                   n.player_b          as PlayerB,
                   n.scheduled_at      as ScheduledAt,
                   n.proposed_start_at as ProposedStartAt,
                   n.proposed_by       as ProposedBy,
                   t.title             as Title,
                   t.tournament_type   as Type,
                   t.status            as TournamentStatus,
                   coalesce((select s.value::text from public.platform_settings s
                              where s.key = 'games_settings'), '{}') as PlatformJson
              from public.game_tournament_matches n
              join public.game_tournaments t on t.id = n.tournament_id
             where n.id = @nodeId and n.tournament_id = @tournamentId
             for no key update of n
            """, new { nodeId, tournamentId }, tx, cancellationToken: ct));

        if (node is null) throw new NotFoundException("Pairing not found");
        if (node.PlayerA?.ToString() != userId && node.PlayerB?.ToString() != userId)
            throw new NotFoundException("Pairing not found");

        if (node.Type != TournamentSettings.ScheduledType)
            throw new ValidationException(["A live tournament plays in one sitting — there is nothing to reschedule."]);
        if (node.TournamentStatus != "running")
            throw new ValidationException(["That tournament is not running."]);
        if (node.Status != "pending")
            throw new ValidationException(["That match is already under way or decided."]);
        if (node.ScheduledAt is null)
            throw new ValidationException(["That round has not opened yet."]);

        return node;
    }

    private async Task AnnounceAsync(
        Npgsql.NpgsqlConnection conn, Node node, string actorId, Guid recipient,
        DateTimeOffset at, bool agreed, CancellationToken ct)
    {
        try
        {
            var actorName = await conn.ExecuteScalarAsync<string?>(new CommandDefinition(
                "select coalesce(nullif(username,''), 'a player') from public.users where id = @actorId::uuid",
                new { actorId }, cancellationToken: ct)) ?? "a player";

            await notifications.NotifyTournamentRescheduleAsync(
                recipient.ToString(), node.Title, actorName, at.UtcDateTime, agreed,
                node.NodeId.ToString(), ct);
        }
        catch (Exception e)
        {
            // Best-effort, like every other announcement in this section. The page shows the proposal
            // regardless — the notification is the nudge, not the record.
            log.LogWarning(e, "Tournament node {Node}: could not announce the schedule change", node.NodeId);
        }
    }

    /// <summary>The node as the page reads it back, so a press re-renders from the row rather than a guess.</summary>
    private static async Task<string> ReadJsonAsync(
        Npgsql.NpgsqlConnection conn, Guid nodeId, CancellationToken ct)
        => await conn.ExecuteScalarAsync<string>(new CommandDefinition("""
            select json_build_object(
              'node_id',           n.id,
              'round',             n.round,
              'slot',              n.slot,
              'status',            n.status,
              'scheduled_at',      n.scheduled_at,
              'window_ends_at',    n.window_ends_at,
              'proposed_start_at', n.proposed_start_at,
              'proposed_by',       n.proposed_by
            )::text
              from public.game_tournament_matches n
             where n.id = @nodeId
            """, new { nodeId }, cancellationToken: ct)) ?? "{}";

    /// <summary>
    /// ⚠️ A class with init properties and every column ALIASED — never a positional record, and never
    /// <c>DateTimeOffset</c> for a <c>timestamptz</c>. Both are traps this codebase has paid for; see
    /// <c>DapperColumnMappingTests</c>.
    /// </summary>
    private sealed class Node
    {
        public Guid NodeId { get; init; }
        public int Round { get; init; }
        public string Status { get; init; } = "";
        public Guid? PlayerA { get; init; }
        public Guid? PlayerB { get; init; }
        public DateTime? ScheduledAt { get; init; }
        public DateTime? ProposedStartAt { get; init; }
        public Guid? ProposedBy { get; init; }
        public string Title { get; init; } = "";
        public string? Type { get; init; }
        public string TournamentStatus { get; init; } = "";
        public string? PlatformJson { get; init; }

        /// <summary>
        /// The appointment as an instant. Npgsql returns <c>timestamptz</c> with <c>Kind=Utc</c>, but
        /// saying so explicitly is what stops a comparison against <c>DateTimeOffset.UtcNow</c> from
        /// silently shifting by the server's local offset — which on this box is +00:00 today and
        /// would not announce itself the day it is not.
        /// </summary>
        public DateTimeOffset ScheduledAtUtc
            => new(DateTime.SpecifyKind(ScheduledAt!.Value, DateTimeKind.Utc));

        /// <summary>The other one. Called only after the caller has been confirmed as a participant.</summary>
        public Guid Opponent(string userId)
            => PlayerA?.ToString() == userId ? PlayerB!.Value : PlayerA!.Value;
    }
}
