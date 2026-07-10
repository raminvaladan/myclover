using System.Text.Json;
using Clover.Api.Infrastructure;
using Clover.Core.Data;
using Clover.Core.Draw;
using Dapper;
using Npgsql;

namespace Clover.Api.Services;

/// <summary>
/// The live "Glass Draw" SHOW: turns a completed provably-fair reveal (the deterministic transcript) into a
/// paced, persisted event stream so every viewer watches the same synchronized reveal over Supabase Realtime.
///
/// The show is emitted on a fixed timeline anchored at <c>draw_scheduled_at</c> (the countdown's zero). Each
/// place emits a <c>place_start</c> (the client spins slot-machine reels) then, only when its moment arrives,
/// a <c>place_result</c> that LOCKS the real winning number + winner — so nobody can peek ahead. The grand
/// prize (place 1) is revealed LAST. Every emission is idempotent (events are unique per (lottery, seq)), so a
/// crash/restart resumes the show exactly where it left off, and a late joiner replays the rows so far.
/// </summary>
public sealed class DrawShowService(Db db, DrawService draws, ILogger<DrawShowService> logger)
{
    // Show timeline, seconds from draw_scheduled_at (= countdown end):
    private const int StartPad = 2;      // brief beat before the first place
    private const int RevealSeconds = 6; // slot-machine spin before a place LOCKS
    private const int HoldSeconds = 4;   // hold the revealed place before the next one
    private const int PlaceTotal = RevealSeconds + HoldSeconds;
    private const int EndPad = 2;        // beat before the finale card

    /// <summary>Pacer tick: promptly trigger the reveal for a just-due sealed lottery, then emit any show
    /// events whose moment has arrived for every in-flight show. Safe to call every second — all idempotent.</summary>
    public async Task AdvanceShowsAsync(CancellationToken ct)
    {
        await using var conn = await db.OpenAsync(ct);

        // (1) Prompt reveal: the countdown just hit zero but no transcript exists yet → enqueue the reveal NOW
        // instead of waiting up to 60s for the main scheduler. Idempotent (the atomic claim picks one caller).
        var dueSealed = (await conn.QueryAsync<Guid>(new CommandDefinition(
            """
            select l.id from lotteries l
            where l.status = 'sealed'::lottery_status and l.draw_scheduled_at is not null and l.draw_scheduled_at <= now()
              and not exists (select 1 from lottery_draw_transcript t where t.lottery_id = l.id)
            """, cancellationToken: ct))).ToList();
        foreach (var id in dueSealed)
        {
            try { await draws.EnqueueDrawAsync(id.ToString(), ct); }
            catch (Exception e) { logger.LogWarning("prompt reveal for {Id} failed: {Message}", id, e.Message); }
        }

        // (2) Emit due events for every show that has a transcript but hasn't finished broadcasting.
        var shows = (await conn.QueryAsync<Guid>(new CommandDefinition(
            """
            select l.id from lotteries l
            where l.draw_scheduled_at is not null
              and exists (select 1 from lottery_draw_transcript t where t.lottery_id = l.id)
              and not exists (select 1 from lottery_draw_events e where e.lottery_id = l.id and e.type = 'show_complete')
            """, cancellationToken: ct))).ToList();
        foreach (var id in shows)
        {
            try { await EmitDueEventsAsync(conn, id.ToString(), ct); }
            catch (Exception e) { logger.LogWarning("show emit for {Id} failed: {Message}", id, e.Message); }
        }
    }

    private async Task EmitDueEventsAsync(NpgsqlConnection conn, string lotteryId, CancellationToken ct)
    {
        // Elapsed seconds since the countdown ended — computed in-DB to avoid app/DB clock skew.
        var elapsed = await conn.ExecuteScalarAsync<double?>(new CommandDefinition(
            "select extract(epoch from (now() - draw_scheduled_at)) from lotteries where id = @id::uuid",
            new { id = lotteryId }, cancellationToken: ct));
        if (elapsed is null || elapsed < 0) return;

        var rows = (await conn.QueryAsync<ShowRow>(new CommandDefinition(
            """
            select t.place as Place, t.winning_number::text as WinningNumber, t.total_weight::text as TotalWeight,
                   t.digit_width as DigitWidth, t.winner_user_id as WinnerUserId, t.winner_ticket_code as WinnerTicketCode,
                   t.winner_weight::text as WinnerWeight, w.prize_amount as PrizeAmount, w.prize_percent as PrizePercent,
                   u.display_name as DisplayName, u.username as Username, u.avatar_url as AvatarUrl
            from lottery_draw_transcript t
            left join lottery_winners w on w.lottery_id = t.lottery_id and w.place = t.place
            left join users u on u.id = t.winner_user_id
            where t.lottery_id = @id::uuid
            order by t.place
            """, new { id = lotteryId }, cancellationToken: ct))).ToList();
        if (rows.Count == 0) return;

        var existing = (await conn.QueryAsync<int>(new CommandDefinition(
            "select seq from lottery_draw_events where lottery_id = @id::uuid", new { id = lotteryId }, cancellationToken: ct))).ToHashSet();

        foreach (var e in BuildTimeline(rows))
        {
            if (e.Offset > elapsed.Value || existing.Contains(e.Seq)) continue;
            await conn.ExecuteAsync(new CommandDefinition(
                """
                insert into lottery_draw_events (lottery_id, seq, type, payload)
                values (@lid::uuid, @seq, @type, @payload::jsonb)
                on conflict (lottery_id, seq) do nothing
                """,
                new { lid = lotteryId, seq = e.Seq, type = e.Type, payload = e.Payload }, cancellationToken: ct));
            logger.LogInformation("show {Id}: emitted #{Seq} {Type} (t+{Off}s)", lotteryId, e.Seq, e.Type, e.Offset);
        }
    }

    // The full, deterministic event timeline for a draw. Grand prize (place 1) is revealed LAST.
    private static IEnumerable<ShowEvent> BuildTimeline(IReadOnlyList<ShowRow> rows)
    {
        var m = rows.Count;
        yield return new ShowEvent(0, "show_start", 0, JsonSerializer.Serialize(new { winner_count = m }));

        var i = 0;
        foreach (var r in rows.OrderByDescending(x => x.Place)) // reveal lowest place first, build to #1
        {
            var pStart = StartPad + i * PlaceTotal;
            var baseSeq = 1 + i * 2;
            yield return new ShowEvent(baseSeq, "place_start", pStart,
                JsonSerializer.Serialize(new { place = r.Place, digit_width = r.DigitWidth, spin_seconds = RevealSeconds }));
            yield return new ShowEvent(baseSeq + 1, "place_result", pStart + RevealSeconds,
                JsonSerializer.Serialize(new
                {
                    place = r.Place,
                    winning_number = r.WinningNumber,
                    total_weight = r.TotalWeight,
                    digit_width = r.DigitWidth,
                    winner = new
                    {
                        user_id = r.WinnerUserId,
                        display_name = r.DisplayName,
                        username = r.Username,
                        avatar_url = r.AvatarUrl,
                        ticket_code = r.WinnerTicketCode,
                        weight = r.WinnerWeight,
                    },
                    prize_amount = r.PrizeAmount,
                    prize_percent = r.PrizePercent,
                }));
            i++;
        }

        yield return new ShowEvent(1 + m * 2, "show_complete", StartPad + m * PlaceTotal + EndPad,
            JsonSerializer.Serialize(new { winner_count = m }));
    }

    /// <summary>
    /// Public live-draw state for the frontend: the countdown + the provably-fair panel + the show events
    /// emitted so far (a bootstrap — the client then subscribes to Realtime for new ones). The SECRET server
    /// seed / master seed are exposed ONLY after the draw completes, so nobody can precompute the result while
    /// the show is still revealing.
    /// </summary>
    public async Task<object> GetDrawStateAsync(string lotteryId, CancellationToken ct)
    {
        await using var conn = await db.OpenAsync(ct);
        var meta = await conn.QuerySingleOrDefaultAsync<DrawStateRow?>(new CommandDefinition(
            """
            select status::text as Status, draw_scheduled_at as DrawScheduledAt, sealed_at as SealedAt, drawn_at as DrawnAt,
                   winner_count as WinnerCount, draw_commitment as Commitment, participants_hash as ParticipantsHash,
                   beacon_network as BeaconNetwork, beacon_block_height as BeaconBlockHeight, beacon_block_hash as BeaconBlockHash,
                   server_seed as ServerSeed, master_seed as MasterSeed
            from lotteries where id = @id::uuid
            """, new { id = lotteryId }, cancellationToken: ct));
        if (meta is null) throw new NotFoundException("Lottery not found");

        var events = (await conn.QueryAsync<(int Seq, string Type, string Payload, DateTime CreatedAt)>(new CommandDefinition(
            "select seq, type, payload::text as payload, created_at from lottery_draw_events where lottery_id = @id::uuid order by seq",
            new { id = lotteryId }, cancellationToken: ct))).ToList();

        var completed = meta.Status == "completed";
        return new
        {
            status = meta.Status,
            draw_scheduled_at = meta.DrawScheduledAt,
            sealed_at = meta.SealedAt,
            drawn_at = meta.DrawnAt,
            winner_count = meta.WinnerCount,
            commitment = meta.Commitment,
            participants_hash = meta.ParticipantsHash,
            beacon = new { network = meta.BeaconNetwork, block_height = meta.BeaconBlockHeight, block_hash = meta.BeaconBlockHash },
            // Secrets ONLY after completion → nobody can recompute the outcome mid-show.
            server_seed = completed ? meta.ServerSeed : null,
            master_seed = completed ? meta.MasterSeed : null,
            events = events.Select(e => new { seq = e.Seq, type = e.Type, payload = ParseJson(e.Payload), created_at = e.CreatedAt }),
        };
    }

    /// <summary>
    /// The public VERIFICATION bundle for a completed draw (Phase 5): every input a third party needs to
    /// recompute the outcome independently — the frozen weighted line, the transcript, the revealed seeds,
    /// the beacon block, and the (resolved) draw settings. Returned only once <c>status = 'completed'</c>
    /// (the server seed is public only then). The DB read bypasses the entries table's row-level security by
    /// design — full transparency is the whole point of a provably-fair draw. Consumed by the open-source
    /// checker at <c>/verify/:id</c>, which reproduces <see cref="ProvablyFairDraw"/> byte-for-byte in JS.
    ///
    /// The commit→reveal scheme proves the OUTPUT was not steered. It says nothing about whether the INPUT —
    /// the entry set the participants hash commits to — was honest. So every entry also carries the on-chain
    /// purchase transaction that bought its ticket, and <c>payments</c> lists those transactions once each
    /// (a multi-ticket buy is a single tx shared by its tickets). A reader can now reconcile the entry set
    /// against the chain: an invented ticket has no payment, and a dropped one leaves an orphaned payment.
    /// </summary>
    public async Task<object> GetVerifyBundleAsync(string lotteryId, CancellationToken ct)
    {
        await using var conn = await db.OpenAsync(ct);
        var meta = await conn.QuerySingleOrDefaultAsync<VerifyMetaRow?>(new CommandDefinition(
            """
            select status::text as Status, title as Title, winner_count as WinnerCount, drawn_at as DrawnAt,
                   draw_commitment as Commitment, server_seed as ServerSeed, master_seed as MasterSeed,
                   participants_hash as ParticipantsHash, beacon_network as BeaconNetwork,
                   beacon_block_height as BeaconBlockHeight, beacon_block_hash as BeaconBlockHash,
                   draw_settings_snapshot::text as SettingsSnapshot
            from lotteries where id = @id::uuid
            """, new { id = lotteryId }, cancellationToken: ct));
        if (meta is null) throw new NotFoundException("Lottery not found");

        // Verifiable only once completed — the secret server seed stays hidden until then.
        if (meta.Status != "completed" || string.IsNullOrEmpty(meta.ServerSeed))
            return new { lottery_id = lotteryId, status = meta.Status, verifiable = false };

        // Prefer the snapshot pinned at seal (Phase 6) so retuning the live knobs never breaks THIS draw's
        // line-integrity check. Fall back to the live settings for pre-Phase-6 draws (null snapshot).
        var settingsJson = meta.SettingsSnapshot;
        if (string.IsNullOrEmpty(settingsJson))
            settingsJson = await conn.ExecuteScalarAsync<string?>(new CommandDefinition(
                "select value::text from platform_settings where key = 'draw_settings'", cancellationToken: ct));
        var s = DrawSettings.FromJson(settingsJson);

        // The frozen line, each entry joined to the on-chain payment that bought its ticket. LEFT JOIN so a
        // pre-Phase-7 draw (or a ticket whose transaction row was pruned) still verifies, just without a hash.
        var entries = (await conn.QueryAsync<VerifyEntryRow>(new CommandDefinition(
            """
            select e.seq as Seq, e.ticket_id as TicketId, e.user_id as UserId, e.ticket_code as TicketCode,
                   e.points as Points, e.weight::text as Weight,
                   tr.tx_hash as TxHash, tr.from_address as PayerAddress
            from lottery_draw_entries e
            left join lottery_tickets lt on lt.id = e.ticket_id
            left join transactions tr on tr.id = lt.transaction_id
            where e.lottery_id = @id::uuid
            order by e.seq
            """, new { id = lotteryId }, cancellationToken: ct))).ToList();

        // One row per purchase transaction — `ticket_count` is how many entries that single payment bought,
        // so `amount` can be sanity-checked against it on the explorer.
        var payments = (await conn.QueryAsync<VerifyPaymentRow>(new CommandDefinition(
            """
            select tr.tx_hash as TxHash, tr.network as Network, tr.from_address as FromAddress,
                   tr.amount::text as Amount, count(*) as TicketCount
            from lottery_draw_entries e
            join lottery_tickets lt on lt.id = e.ticket_id
            join transactions tr on tr.id = lt.transaction_id
            where e.lottery_id = @id::uuid and coalesce(tr.tx_hash, '') <> ''
            group by tr.tx_hash, tr.network, tr.from_address, tr.amount
            order by min(e.seq)
            """, new { id = lotteryId }, cancellationToken: ct))).ToList();

        var transcript = (await conn.QueryAsync<(int Place, string WinningNumber, string TotalWeight, int DigitWidth, Guid WinnerUserId, Guid WinnerTicketId, string? WinnerTicketCode, string WinnerWeight)>(new CommandDefinition(
            """
            select place, winning_number::text as WinningNumber, total_weight::text as TotalWeight, digit_width as DigitWidth,
                   winner_user_id as WinnerUserId, winner_ticket_id as WinnerTicketId, winner_ticket_code as WinnerTicketCode, winner_weight::text as WinnerWeight
            from lottery_draw_transcript where lottery_id = @id::uuid order by place
            """, new { id = lotteryId }, cancellationToken: ct))).ToList();

        return new
        {
            lottery_id = lotteryId,
            status = meta.Status,
            verifiable = true,
            title = meta.Title,
            winner_count = meta.WinnerCount,
            drawn_at = meta.DrawnAt,
            commitment = meta.Commitment,
            server_seed = meta.ServerSeed,
            master_seed = meta.MasterSeed,
            participants_hash = meta.ParticipantsHash,
            beacon = new { network = meta.BeaconNetwork, block_height = meta.BeaconBlockHeight, block_hash = meta.BeaconBlockHash },
            // The resolved knobs that shaped the weights (needed to recompute the line + participants hash).
            settings = new
            {
                base_weight_units = s.BaseWeightUnits,
                boost_max_milli = s.BoostMaxMilli,
                half_boost_points = s.HalfBoostPoints,
                user_weight_cap_percent = s.UserWeightCapPercent,
            },
            // The FROZEN weighted line, in canonical seq order (one row per active ticket at seal). `tx_hash`
            // is the public purchase transaction — tickets bought together share one.
            entries = entries.Select(e => new
            {
                seq = e.Seq, ticket_id = e.TicketId, user_id = e.UserId, ticket_code = e.TicketCode, points = e.Points, weight = e.Weight,
                tx_hash = e.TxHash, payer_address = e.PayerAddress,
            }),
            // Those transactions, once each — the entry set reconciled against the chain.
            payments = payments.Select(p => new
            {
                tx_hash = p.TxHash, network = p.Network, from_address = p.FromAddress,
                amount = p.Amount, ticket_count = p.TicketCount,
            }),
            // The deterministic outcome the checker must reproduce.
            transcript = transcript.Select(t => new
            {
                place = t.Place, winning_number = t.WinningNumber, total_weight = t.TotalWeight, digit_width = t.DigitWidth,
                winner_user_id = t.WinnerUserId, winner_ticket_id = t.WinnerTicketId, winner_ticket_code = t.WinnerTicketCode, winner_weight = t.WinnerWeight,
            }),
        };
    }

    private static JsonElement ParseJson(string s)
    {
        using var doc = JsonDocument.Parse(s);
        return doc.RootElement.Clone();
    }

    private sealed record ShowEvent(int Seq, string Type, double Offset, string Payload);

    private sealed record ShowRow(
        int Place, string WinningNumber, string TotalWeight, int DigitWidth,
        Guid WinnerUserId, string? WinnerTicketCode, string WinnerWeight,
        long? PrizeAmount, int? PrizePercent, string? DisplayName, string? Username, string? AvatarUrl);

    private sealed record DrawStateRow(
        string Status, DateTime? DrawScheduledAt, DateTime? SealedAt, DateTime? DrawnAt, int WinnerCount,
        string? Commitment, string? ParticipantsHash, string? BeaconNetwork, long? BeaconBlockHeight,
        string? BeaconBlockHash, string? ServerSeed, string? MasterSeed);

    private sealed record VerifyEntryRow(
        int Seq, Guid TicketId, Guid UserId, string? TicketCode, int Points, string Weight,
        string? TxHash, string? PayerAddress);

    private sealed record VerifyPaymentRow(
        string TxHash, string? Network, string? FromAddress, string Amount, long TicketCount);

    private sealed record VerifyMetaRow(
        string Status, string Title, int WinnerCount, DateTime? DrawnAt,
        string? Commitment, string? ServerSeed, string? MasterSeed, string? ParticipantsHash,
        string? BeaconNetwork, long? BeaconBlockHeight, string? BeaconBlockHash, string? SettingsSnapshot);
}
