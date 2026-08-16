using System.Globalization;
using Clover.Api.Infrastructure;
using Clover.Core.Data;
using Dapper;
using Npgsql;

namespace Clover.Api.Services;

/// <summary>
/// A tournament's money: the buy-in coming in, and the prizes, host fee and refunds going out.
/// Tournaments Phase 4.
///
/// <para><b>Two edges and nothing in between.</b> That is the idea the whole initiative hangs on: a
/// tournament MATCH carries no stake, so no coin moves while the bracket is being played. Money
/// arrives once, at registration, and leaves once, at the end. Everything between them is the free
/// match engine, untouched.</para>
///
/// <para><b>It lives in the game wallet</b> — <c>backgammon_wallet</c>, the same wallet that already
/// holds match stakes in transit and accrues match rake. That is why
/// <c>game_wallet_accounting()</c> had to learn about tournaments in the Phase 4 migration: the
/// treasury sweep may only ever move the part of that wallet's balance above what it OWES, and a
/// booked prize the gate could not see would have been swept away as revenue.</para>
///
/// <para><b>The arithmetic is not in this file.</b> <c>settle_game_tournament</c> and
/// <c>refund_game_tournament</c> take the sums under the tournament's row lock and assert
/// <c>Σ(entry) = Σ(prize + creator_fee + rake + refund)</c> before committing. This class reads
/// balances, calls those functions, and moves coin. Where the two could disagree, Postgres wins.</para>
///
/// <para>🩸 <b>Every transfer writes its claim row BEFORE the side effect.</b> This platform paid for
/// that rule once, when a platform fee was broadcast twice because the gate that decides "already
/// paid?" read a row written AFTER the transfer. Here the gate is
/// <c>game_ledger.transaction_id</c>: it is set inside the row lock, before anything is sent, so a
/// second sweeper tick — or a restart mid-transfer — finds the row claimed and sends nothing. A claim
/// with no hash is the "we sent something and lost the reply" state, and it is ALERTED, never
/// retried.</para>
/// </summary>
public sealed class TournamentMoneyService(
    Db db,
    WalletServiceClient wallet,
    AlertsService alerts,
    NotificationService notifications,
    ILogger<TournamentMoneyService> log)
{
    /* ═══════════════════════════════ the buy-in ═══════════════════════════════ */

    /// <summary>
    /// Charge one entry's buy-in: the player's own wallet sends it to the game wallet.
    ///
    /// <para>Called synchronously by <see cref="TournamentService.RegisterAsync"/>, because a player
    /// pressing "register" on a paid tournament should learn there and then whether their money left.
    /// The entry is written first, as <c>pending_payment</c> — a status that deliberately does NOT
    /// occupy a seat — so a payment that never happens cannot hold a place in the field.</para>
    ///
    /// <para>Returns null when the money went (the entry is now <c>confirming</c>), or a message
    /// explaining why it did not. A refusal is a definite "nothing moved", so the caller deletes the
    /// entry and the player may simply try again; an UNKNOWN outcome is neither, and the entry is left
    /// <c>confirming</c> for the reconciler with a human told.</para>
    /// </summary>
    public async Task<string?> ChargeEntryAsync(Guid tournamentId, Guid userId, CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);

        var r = await conn.QuerySingleOrDefaultAsync<ChargeRow>(new CommandDefinition("""
            select e.id               as EntryId,
                   e.buy_in_sun       as AmountSun,
                   t.network::text    as Network,
                   uw.id              as FromWalletId,
                   uw.deposit_address as FromAddress,
                   pw.address         as ToAddress,
                   coalesce(c.native_symbol, 'TRX') as NativeSymbol,
                   coalesce(c.native_decimals, 6)   as NativeDecimals
              from public.game_tournament_entries e
              join public.game_tournaments t on t.id = e.tournament_id
              join public.games g on g.id = t.game_id
              join public.wallets uw
                on uw.user_id = e.user_id and uw.network::text = t.network::text and uw.is_active
              join public.platform_wallets pw
                on pw.role = g.slug || '_wallet' and pw.network = t.network::text and pw.is_active
              left join public.chains c on c.code = t.network::text
             where e.tournament_id = @tournamentId and e.user_id = @userId
             limit 1
            """, new { tournamentId, userId }, cancellationToken: ct));

        if (r is null)
            return "Your wallet on this network, or the game's wallet, could not be found — nothing was charged.";
        if (r.AmountSun <= 0) return null;   // free: nothing to move

        // ── Can they actually afford it? (marketplace M0) ──
        // Until M0 this path asked NOTHING. It wrote the claim row and handed the transfer to the wallet
        // service, whose only opinion is the raw chain balance — so a player could pay a buy-in with coin
        // already promised to a live match, or frozen by an admin, or on its way out in a withdrawal we
        // had already signed. Every other spend path on this platform subtracted those; this one did not,
        // and a hold only some paths respect is not a hold.
        //
        // Placed BEFORE the claim write, which is what makes a refusal honest: nothing has been written,
        // so "nothing was charged" is a fact and not a hope. A non-null return is the caller's contract
        // for a definite refusal — TournamentService deletes the seat row and the player may try again.
        //
        // The player pays their own transfer's burn, so the reserve is required on top of the buy-in.
        var scale = Math.Pow(10, r.NativeDecimals);
        var required = r.AmountSun / scale + ChainGas.For(r.Network).NativeFeeReserveSmallest / scale;
        SpendableBalance.Verdict verdict;
        try
        {
            verdict = await SpendableBalance.AffordAsync(
                conn, wallet, userId.ToString(), r.Network, r.FromAddress, r.NativeSymbol, required, scale, ct);
        }
        catch (Exception e)
        {
            // Fail-CLOSED. The balance read is an HTTP hop; an outage must not become "sure, charge them".
            log.LogWarning(e, "Tournament {Id}: balance check unavailable for {User} — refusing entry", tournamentId, userId);
            return "We couldn't verify your balance just now — nothing was charged. Please try again in a moment.";
        }
        if (!verdict.Ok)
        {
            log.LogInformation("Tournament {Id}: entry refused for {User} — {Msg}", tournamentId, userId, verdict.Message);
            return verdict.Message;
        }

        Guid txId;
        await using (var tx = await conn.BeginTransactionAsync(ct))
        {
            // The claim is this conditional UPDATE, never the SELECT above. Two tabs pressing register
            // must not both send.
            var claimable = await conn.ExecuteScalarAsync<bool>(new CommandDefinition("""
                select exists (
                  select 1 from public.game_tournament_entries
                   where id = @entryId and status = 'pending_payment' and transaction_id is null
                   for update
                )
                """, new { r.EntryId }, tx, cancellationToken: ct));
            if (!claimable) { await tx.RollbackAsync(ct); return null; }

            txId = await conn.QuerySingleAsync<Guid>(new CommandDefinition("""
                insert into public.transactions
                  (user_id, wallet_id, type, status, amount, currency, network, from_address, to_address, tx_hash, note)
                values
                  (@user, @wallet, 'tournament_entry'::tx_type, 'pending'::tx_status, @amount, 'TRX', @network,
                   @from, @to, null, 'Tournament entry')
                returning id
                """, new
            {
                user = userId, wallet = r.FromWalletId, amount = r.AmountSun,
                network = r.Network, from = r.FromAddress, to = r.ToAddress,
            }, tx, cancellationToken: ct));

            // 🚨 `confirming`, not `confirmed`. A buy-in that has been broadcast is money not yet
            // proven: it does not count toward min_players, it does not enter the draw, and it is
            // never released as if unpaid. Exactly the lottery ticket's lifecycle, name for name.
            await conn.ExecuteAsync(new CommandDefinition("""
                update public.game_tournament_entries
                   set status = 'confirming', transaction_id = @txId, payment_attempted_at = now()
                 where id = @entryId
                """, new { txId, r.EntryId }, tx, cancellationToken: ct));

            await tx.CommitAsync(ct);
        }

        string? hash;
        try
        {
            hash = await wallet.WalletCallAsync("/transfer/trx", new
            {
                from_wallet_id = r.FromWalletId.ToString(),
                from_wallet_address = r.FromAddress,
                to_address = r.ToAddress,
                amount_smallest = r.AmountSun.ToString(CultureInfo.InvariantCulture),
                network = r.Network,
                accept_unconfirmed = true,
            }, ct);
        }
        catch (BadRequestException e)
        {
            // The wallet service ANSWERED and refused: nothing was signed, nothing moved. Safe to undo.
            await conn.ExecuteAsync(new CommandDefinition(
                "update public.transactions set status = 'failed'::tx_status where id = @txId and status = 'pending'::tx_status",
                new { txId }, cancellationToken: ct));
            await conn.ExecuteAsync(new CommandDefinition(
                "update public.game_tournament_entries set status = 'pending_payment', transaction_id = null where id = @entryId",
                new { r.EntryId }, cancellationToken: ct));
            log.LogWarning("Tournament {Id}: entry payment refused for {User}: {Message}", tournamentId, userId, e.Message);
            return e.Message;
        }
        catch (WalletAmbiguousException amb) when (amb.TxHash is not null)
        {
            hash = amb.TxHash;
            log.LogWarning("Tournament {Id}: entry payment ambiguous but a hash is known ({Hash})", tournamentId, hash);
        }
        catch (Exception e)
        {
            // Neither sent nor refused. The entry stays `confirming` with a hashless transaction — it
            // is NOT undone, because "we did not hear back" is not "it did not happen", and the
            // difference between those two is somebody's buy-in.
            log.LogError(e, "Tournament {Id}: entry payment outcome UNKNOWN for {User} — holding", tournamentId, userId);
            await AlertAsync(tournamentId, "an entry payment's outcome is unknown — it may or may not have been broadcast",
                $"tournament_entry_unknown_{r.EntryId}", ct);
            return null;
        }

        if (string.IsNullOrEmpty(hash))
        {
            await AlertAsync(tournamentId, "an entry payment returned no transaction hash",
                $"tournament_entry_nohash_{r.EntryId}", ct);
            return null;
        }

        await conn.ExecuteAsync(new CommandDefinition("""
            update public.transactions set tx_hash = @hash, status = 'confirming'::tx_status
             where id = @txId and status = 'pending'::tx_status
            """, new { txId, hash }, cancellationToken: ct));

        log.LogInformation("Tournament {Id}: entry buy-in broadcast for {User} — tx {Hash}", tournamentId, userId, hash);
        return null;
    }

    /* ═══════════════════════════════ booking ═══════════════════════════════ */

    /// <summary>
    /// Tournaments whose money still needs a decision: a finished one that has not been settled, or a
    /// cancelled one whose paid entries have not been booked a refund.
    /// </summary>
    public async Task<IReadOnlyList<MoneyWork>> ListMoneyWorkAsync(CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);
        return (await conn.QueryAsync<MoneyWork>(new CommandDefinition("""
            select t.id as Id, t.status as Status, t.title as Title
              from public.game_tournaments t
             where t.status in ('finished','cancelled')
               -- Only tournaments that actually took money. A free one has nothing to book, and
               -- scanning them forever would make this query grow with history rather than with work.
               and exists (select 1 from public.game_ledger l
                            where l.tournament_id = t.id and l.kind = 'tournament_entry')
               and (
                 (t.status = 'finished' and not exists (
                    select 1 from public.game_ledger l
                     where l.tournament_id = t.id
                       and l.kind in ('tournament_prize','tournament_creator_fee','tournament_rake')))
                 or
                 (t.status = 'cancelled' and exists (
                    select 1 from public.game_tournament_entries e
                     where e.tournament_id = t.id and e.status = 'refunded'
                       and exists (select 1 from public.game_ledger le
                                    where le.tournament_id = t.id and le.kind = 'tournament_entry'
                                      and le.user_id = e.user_id)
                       and not exists (select 1 from public.game_ledger lr
                                        where lr.tournament_id = t.id and lr.kind = 'tournament_refund'
                                          and lr.user_id = e.user_id)))
               )
             order by t.finished_at nulls last, t.cancelled_at nulls last
             limit 25
            """, cancellationToken: ct))).AsList();
    }

    /// <summary>
    /// Book one tournament's money — the sums, the ledger rows and the invariant, all inside Postgres.
    /// Nothing is transferred here; that is <see cref="PayOneAsync"/>, and keeping them apart is what
    /// makes the accounting reviewable before a single coin has moved.
    /// </summary>
    public async Task BookAsync(MoneyWork w, CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);

        if (w.Status == "finished")
        {
            var r = await conn.QuerySingleAsync<SettleResult>(new CommandDefinition("""
                select outcome as Outcome, pool_sun as PoolSun, rake_sun as RakeSun,
                       creator_fee_sun as CreatorFeeSun, prizes_sun as PrizesSun, paid_players as PaidPlayers
                  from public.settle_game_tournament(@id)
                """, new { id = w.Id }, cancellationToken: ct));

            log.LogInformation(
                "Tournament {Id} settlement: {Outcome} — pool {Pool}, rake {Rake}, host fee {Fee}, prizes {Prizes} to {N} player(s)",
                w.Id, r.Outcome, r.PoolSun, r.RakeSun, r.CreatorFeeSun, r.PrizesSun, r.PaidPlayers);
            return;
        }

        var refund = await conn.QuerySingleAsync<RefundResult>(new CommandDefinition("""
            select outcome as Outcome, refunded_sun as RefundedSun, refunded_players as RefundedPlayers
              from public.refund_game_tournament(@id, @reason)
            """, new { id = w.Id, reason = "Tournament cancelled — entry returned in full" }, cancellationToken: ct));

        log.LogInformation("Tournament {Id} refunds booked: {N} player(s), {Sun} sun total",
            w.Id, refund.RefundedPlayers, refund.RefundedSun);
    }

    /* ═══════════════════════════════ paying it out ═══════════════════════════════ */

    /// <summary>
    /// Every booked row that still owes somebody a transfer. The partial index
    /// <c>idx_game_ledger_tournament_unpaid</c> is on exactly this predicate.
    /// </summary>
    public async Task<IReadOnlyList<Payable>> ListPayableAsync(CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);
        return (await conn.QueryAsync<Payable>(new CommandDefinition("""
            select l.id                as LedgerId,
                   l.tournament_id     as TournamentId,
                   l.user_id           as UserId,
                   l.kind              as Kind,
                   l.amount_sun        as AmountSun,
                   l.network           as Network,
                   t.title             as Title,
                   pw.wallet_id        as FromWalletId,
                   pw.address          as FromAddress,
                   uw.id               as ToWalletId,
                   uw.deposit_address  as ToAddress
              from public.game_ledger l
              join public.game_tournaments t on t.id = l.tournament_id
              join public.games g on g.id = t.game_id
              join public.platform_wallets pw
                on pw.role = g.slug || '_wallet' and pw.network = l.network and pw.is_active
              join public.wallets uw
                on uw.user_id = l.user_id and uw.network::text = l.network and uw.is_active
             where l.tournament_id is not null
               and l.transaction_id is null
               and l.kind in ('tournament_prize','tournament_creator_fee','tournament_refund')
             order by l.created_at
             limit 50
            """, cancellationToken: ct))).AsList();
    }

    /// <summary>
    /// Send one booked row. At most ONE transfer per call, so a failure is always attributable to a
    /// single recipient.
    ///
    /// <para>The amount that MOVES is the booked amount less the network fee reserve the game wallet
    /// burns to send it — the same rule a match payout follows. The ledger keeps saying what the
    /// player was owed; the chain records what arrived, and the difference is the network's, not the
    /// platform's.</para>
    /// </summary>
    public async Task PayOneAsync(Payable p, CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);

        var feeReserve = ChainGas.For(p.Network).NativeFeeReserveSmallest;
        var send = p.AmountSun - feeReserve;
        if (send <= 0)
        {
            // Small enough that the network would eat it whole. Sending it would cost more than it is
            // worth and would leave the recipient with nothing, so it is held and said out loud rather
            // than silently attempted every tick forever.
            await AlertAsync(p.TournamentId,
                $"a booked {p.Kind} of {p.AmountSun} sun is at or below the network fee reserve ({feeReserve}) and cannot be sent",
                $"tournament_payout_dust_{p.LedgerId}", ct);
            return;
        }

        Guid txId;
        await using (var tx = await conn.BeginTransactionAsync(ct))
        {
            // 🩸 The claim, under the row lock, BEFORE anything is sent. This is the whole idempotency
            // story: a second tick finds transaction_id set and sends nothing.
            var claimed = await conn.ExecuteScalarAsync<Guid?>(new CommandDefinition(
                "select transaction_id from public.game_ledger where id = @id for update",
                new { id = p.LedgerId }, tx, cancellationToken: ct));
            if (claimed is not null) { await tx.RollbackAsync(ct); return; }

            txId = await conn.QuerySingleAsync<Guid>(new CommandDefinition("""
                insert into public.transactions
                  (user_id, wallet_id, type, status, amount, currency, network, from_address, to_address, tx_hash, note)
                values
                  (@user, @wallet, 'tournament_prize'::tx_type, 'pending'::tx_status, @amount, 'TRX', @network,
                   @from, @to, null, @note)
                returning id
                """, new
            {
                user = p.UserId, wallet = p.ToWalletId, amount = send,
                network = p.Network, from = p.FromAddress, to = p.ToAddress,
                note = NoteFor(p.Kind, p.Title),
            }, tx, cancellationToken: ct));

            var linked = await conn.ExecuteAsync(new CommandDefinition(
                "update public.game_ledger set transaction_id = @txId where id = @id and transaction_id is null",
                new { txId, id = p.LedgerId }, tx, cancellationToken: ct));

            // A write that authorises money must assert that it wrote. If the row was claimed between
            // the lock and here, nothing is sent.
            if (linked != 1) { await tx.RollbackAsync(ct); return; }

            await tx.CommitAsync(ct);
        }

        string? hash;
        try
        {
            hash = await wallet.TreasuryPostAsync("/transfer/trx", new
            {
                from_wallet_id = p.FromWalletId?.ToString(),
                from_wallet_address = p.FromAddress,
                to_address = p.ToAddress,
                amount_smallest = send.ToString(CultureInfo.InvariantCulture),
                network = p.Network,
                accept_unconfirmed = true,
            }, ct);
        }
        catch (BadRequestException e)
        {
            // Answered and refused: nothing moved, so the claim can be released and a later tick builds
            // a genuinely new transfer.
            await conn.ExecuteAsync(new CommandDefinition(
                "update public.transactions set status = 'failed'::tx_status where id = @txId and status = 'pending'::tx_status",
                new { txId }, cancellationToken: ct));
            await conn.ExecuteAsync(new CommandDefinition(
                "update public.game_ledger set transaction_id = null where id = @id",
                new { id = p.LedgerId }, cancellationToken: ct));
            await AlertAsync(p.TournamentId, $"a {p.Kind} transfer was refused: {e.Message}",
                $"tournament_payout_refused_{p.LedgerId}", ct);
            return;
        }
        catch (WalletAmbiguousException amb) when (amb.TxHash is not null)
        {
            hash = amb.TxHash;
            log.LogWarning("Tournament {Id}: {Kind} ambiguous broadcast with a known hash {Hash}", p.TournamentId, p.Kind, hash);
        }
        catch (Exception e)
        {
            // NOT released. See the class summary: unknown is not "did not happen".
            log.LogError(e, "Tournament {Id}: {Kind} transfer outcome UNKNOWN — holding, not retrying", p.TournamentId, p.Kind);
            await AlertAsync(p.TournamentId, $"a {p.Kind} transfer's outcome is unknown — it may or may not have been broadcast",
                $"tournament_payout_unknown_{p.LedgerId}", ct);
            return;
        }

        if (string.IsNullOrEmpty(hash))
        {
            await AlertAsync(p.TournamentId, $"a {p.Kind} transfer returned no hash",
                $"tournament_payout_nohash_{p.LedgerId}", ct);
            return;
        }

        await conn.ExecuteAsync(new CommandDefinition("""
            update public.transactions set tx_hash = @hash, status = 'confirming'::tx_status
             where id = @txId and status = 'pending'::tx_status
            """, new { txId, hash }, cancellationToken: ct));

        log.LogInformation("Tournament {Id}: {Kind} of {Sun} sun broadcast to {User} — tx {Hash}",
            p.TournamentId, p.Kind, send, p.UserId, hash);
    }

    private static string NoteFor(string kind, string title) => kind switch
    {
        "tournament_prize" => $"Tournament prize — {title}",
        "tournament_creator_fee" => $"Host fee — {title}",
        _ => $"Tournament entry returned — {title}",
    };

    /* ═══════════════════════════════ the chain's verdict ═══════════════════════════════ */

    /// <summary>
    /// Resolve every in-flight tournament transfer against the chain.
    ///
    /// <para>Its own reconciler rather than a branch of the match one, and that is why the Phase 4
    /// migration gave tournaments their own transaction types: the follow-up work here — confirm an
    /// entry into the field, refund one that arrived too late, release a claim so a payout can be
    /// rebuilt — is nothing <see cref="GameEscrowService"/> knows about, and a money path should have
    /// exactly one owner.</para>
    /// </summary>
    /// <summary>
    /// The in-flight transfers THIS reconciler owns. Named rather than inlined so
    /// <c>ReconcilerOwnershipTests</c> can read the real SQL and prove no other reconciler claims the
    /// same types — the invariant that was broken on the first live paid entry. See
    /// <c>DrawService.ConfirmingPayoutsSql</c>.
    /// </summary>
    private const string InFlightSql = """
        select t.id as Id, t.tx_hash as TxHash, t.type::text as TxType, t.network as Network,
               t.amount as Amount, t.user_id as UserId
          from public.transactions t
         where t.status = 'confirming'::tx_status and t.tx_hash is not null
           and t.type in ('tournament_entry'::tx_type, 'tournament_prize'::tx_type)
         order by t.created_at
         limit 100
        """;

    public async Task<object> ReconcileAsync(CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);

        var rows = (await conn.QueryAsync<InFlightTx>(
            new CommandDefinition(InFlightSql, cancellationToken: ct))).AsList();

        if (rows.Count == 0) return new { checked_count = 0 };

        int confirmed = 0, reverted = 0, pending = 0, unknown = 0;
        foreach (var tx in rows)
        {
            try
            {
                var outcome = await wallet.GetTransactionOutcomeAsync(tx.TxHash!, tx.Network, ct);
                // null is NOT "pending": it means we could not ask. Acting on it would either strand a
                // healthy transfer or re-send a landed one.
                if (outcome is null) { unknown++; continue; }

                switch (outcome)
                {
                    case TxOutcome.Success: await ConfirmAsync(conn, tx, ct); confirmed++; break;
                    case TxOutcome.Reverted: await RevertAsync(conn, tx, ct); reverted++; break;
                    default: pending++; break;
                }
            }
            catch (Exception e)
            {
                log.LogError(e, "Tournaments: reconcile failed for tx {Id} ({Hash})", tx.Id, tx.TxHash);
            }
        }

        if (confirmed > 0 || reverted > 0)
            log.LogInformation("Tournament money reconcile: {C} confirmed, {R} reverted, {P} pending, {U} unanswered (of {T})",
                confirmed, reverted, pending, unknown, rows.Count);

        return new { checked_count = rows.Count, confirmed, reverted, still_pending = pending, unknown };
    }

    /// <summary>
    /// The chain says the coin moved.
    ///
    /// <para>For a BUY-IN this is the only correct moment to write the <c>tournament_entry</c> ledger
    /// row and let the entry into the field: before finality the money is not proven, and a
    /// <c>confirming</c> entry that counted toward <c>min_players</c> would let a tournament run on a
    /// payment that later reverted.</para>
    ///
    /// <para>🚨 <b>And if it lands too late, the row is still written.</b> A buy-in that confirms after
    /// registration closed is coin that genuinely arrived in the game wallet; pretending otherwise
    /// would leave it unaccounted. It is booked as collected and the entry is marked
    /// <c>refunded</c>, so the ordinary refund path sends it straight back out. The ledger records
    /// what happened, not what was supposed to.</para>
    /// </summary>
    private async Task ConfirmAsync(NpgsqlConnection conn, InFlightTx tx, CancellationToken ct)
    {
        await using var dbTx = await conn.BeginTransactionAsync(ct);

        var moved = await conn.ExecuteAsync(new CommandDefinition("""
            update public.transactions set status = 'completed'::tx_status, confirmed_at = now()
             where id = @id and status = 'confirming'::tx_status
            """, new { id = tx.Id }, dbTx, cancellationToken: ct));
        if (moved == 0) { await dbTx.RollbackAsync(ct); return; }

        if (tx.TxType == "tournament_entry")
        {
            var e = await conn.QuerySingleOrDefaultAsync<EntryRow>(new CommandDefinition("""
                select e.id            as EntryId,
                       e.tournament_id as TournamentId,
                       e.user_id       as UserId,
                       e.buy_in_sun    as AmountSun,
                       t.status        as TournamentStatus,
                       t.network::text as Network,
                       t.title         as Title
                  from public.game_tournament_entries e
                  join public.game_tournaments t on t.id = e.tournament_id
                 where e.transaction_id = @txId
                 for update of e
                """, new { txId = tx.Id }, dbTx, cancellationToken: ct));

            if (e is null) { await dbTx.CommitAsync(ct); return; }

            // The money arrived. Book it, whatever happens to the seat.
            await conn.ExecuteAsync(new CommandDefinition("""
                insert into public.game_ledger (tournament_id, user_id, kind, amount_sun, network, note)
                values (@tid, @uid, 'tournament_entry', @amount, @network, 'Buy-in confirmed on-chain')
                on conflict do nothing
                """, new { tid = e.TournamentId, uid = e.UserId, amount = e.AmountSun, network = e.Network },
                dbTx, cancellationToken: ct));

            var tooLate = e.TournamentStatus is not "registration";
            await conn.ExecuteAsync(new CommandDefinition($"""
                update public.game_tournament_entries
                   set status = '{(tooLate ? "refunded" : "confirmed")}',
                       confirmed_at = now()
                       {(tooLate ? ", refunded_at = now()" : "")}
                 where id = @entryId
                """, new { e.EntryId }, dbTx, cancellationToken: ct));

            await dbTx.CommitAsync(ct);

            if (tooLate)
                log.LogWarning("Tournament {Id}: a buy-in from {User} confirmed after registration closed — booked and queued for refund",
                    e.TournamentId, e.UserId);
            else
                log.LogInformation("Tournament {Id}: {User}'s buy-in is final — they are in the field", e.TournamentId, e.UserId);
            return;
        }

        await dbTx.CommitAsync(ct);
        log.LogInformation("Tournaments: {Type} confirmed on-chain ({Hash})", tx.TxType, tx.TxHash);

        // The one message that means the coin is actually theirs — at the CONFIRMATION, never at the
        // booking. "You placed 2nd" and "the money arrived" are two different facts.
        if (tx.UserId is { } who) await AnnouncePayoutAsync(conn, tx, who, ct);
    }

    /// <summary>
    /// Tell the recipient the coin landed, and say correctly WHAT landed. Tournaments Phase 7.
    ///
    /// <para>🩸 The kind has to be read from the LEDGER, not from the transaction. Every tournament
    /// payout — prize, host fee and refund alike — is inserted as <c>tx_type = 'tournament_prize'</c>
    /// by <see cref="PayOneAsync"/>, so the transaction row genuinely cannot tell them apart. Before
    /// this, all three arrived as <c>game_payout_paid</c> titled "💰 Winnings received" with an EMPTY
    /// match id — so a cancelled tournament's refund was announced to the player as winnings, linking
    /// to a match that does not exist.</para>
    ///
    /// <para>Best-effort throughout, including the lookup: a courtesy that can break a settlement is
    /// not one, and this runs immediately after the commit that recorded the money.</para>
    /// </summary>
    private async Task AnnouncePayoutAsync(NpgsqlConnection conn, InFlightTx tx, Guid who, CancellationToken ct)
    {
        try
        {
            var l = await conn.QuerySingleOrDefaultAsync<PaidRow>(new CommandDefinition("""
                select l.kind            as Kind,
                       l.tournament_id   as TournamentId,
                       t.title           as Title
                  from public.game_ledger l
                  left join public.game_tournaments t on t.id = l.tournament_id
                 where l.transaction_id = @txId
                 limit 1
                """, new { txId = tx.Id }, cancellationToken: ct));

            await notifications.NotifyTournamentPayoutPaidAsync(
                who.ToString(), l?.Kind ?? "tournament_prize", tx.Amount, tx.TxHash ?? "",
                l?.TournamentId?.ToString(), l?.Title, ct);
        }
        catch (Exception e)
        {
            log.LogWarning(e, "Tournaments: could not announce the payout for tx {Id}", tx.Id);
        }
    }

    /// <summary>What a confirmed transfer actually was. Classes, never positional records — Dapper.</summary>
    private sealed class PaidRow
    {
        public string Kind { get; init; } = "";
        public Guid? TournamentId { get; init; }
        public string? Title { get; init; }
    }

    /// <summary>
    /// The chain says it was mined and FAILED: the coin never moved.
    ///
    /// <para>A reverted BUY-IN means the player did not pay, so the entry is deleted and their seat is
    /// free again — the same reasoning as a withdrawal of an entry that never cost anything. A reverted
    /// PAYOUT releases the ledger row's claim so a later tick builds a brand-new transfer, and says so
    /// loudly: a settlement that silently retries forever is indistinguishable from one that works.</para>
    /// </summary>
    private async Task RevertAsync(NpgsqlConnection conn, InFlightTx tx, CancellationToken ct)
    {
        await using var dbTx = await conn.BeginTransactionAsync(ct);

        var moved = await conn.ExecuteAsync(new CommandDefinition("""
            update public.transactions set status = 'failed'::tx_status, confirmed_at = null
             where id = @id and status = 'confirming'::tx_status
            """, new { id = tx.Id }, dbTx, cancellationToken: ct));
        if (moved == 0) { await dbTx.RollbackAsync(ct); return; }

        if (tx.TxType == "tournament_entry")
        {
            await conn.ExecuteAsync(new CommandDefinition(
                "delete from public.game_tournament_entries where transaction_id = @txId and status = 'confirming'",
                new { txId = tx.Id }, dbTx, cancellationToken: ct));
        }
        else
        {
            await conn.ExecuteAsync(new CommandDefinition(
                "update public.game_ledger set transaction_id = null where transaction_id = @txId",
                new { txId = tx.Id }, dbTx, cancellationToken: ct));
        }

        await dbTx.CommitAsync(ct);

        await alerts.RaiseAsync(new RaiseAlert
        {
            Level = "crit", Category = "payout", Title = "Tournament transfer reverted",
            Detail = $"A {tx.TxType} transfer ({tx.TxHash}) was mined but FAILED, so the coin never moved. "
                   + (tx.TxType == "tournament_entry"
                        ? "The entry has been removed and the seat is free again — nobody was charged."
                        : "The claim has been released and a new transfer will be built — nothing was paid twice."),
            Data = new { tx_hash = tx.TxHash, amount = tx.Amount, type = tx.TxType },
            DedupKey = $"tournament_tx_reverted_{tx.TxHash}", Source = "games",
        }, ct);
    }

    /* ═══════════════════════════════ the invariant, re-asked ═══════════════════════════════ */

    /// <summary>
    /// Ask Postgres whether any tournament's money fails to add up, and raise a crit alert per
    /// tournament if so. Normally finds nothing — the invariant is asserted inside
    /// <c>settle_game_tournament</c> and <c>refund_game_tournament</c>, so a row that fails here got
    /// its money some other way, which is exactly the class of problem nothing else would notice.
    /// </summary>
    public async Task AuditAsync(CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);
        var problems = (await conn.QueryAsync<AuditRow>(new CommandDefinition("""
            select tournament_id as TournamentId, title as Title, status as Status,
                   collected_sun as CollectedSun, booked_out_sun as BookedOutSun,
                   unsent_sun as UnsentSun, problem as Problem
              from public.game_tournament_audit()
            """, cancellationToken: ct))).AsList();

        if (problems.Count == 0) { log.LogDebug("Tournament money audit clean"); return; }

        log.LogError("Tournaments: {Count} tournament(s) whose money does not add up", problems.Count);
        foreach (var p in problems)
        {
            await alerts.RaiseAsync(new RaiseAlert
            {
                Level = "crit", Category = "payout", Title = "Tournament ledger out of balance",
                Detail = $"Tournament “{p.Title}” ({p.Status}) fails the settlement invariant: {p.Problem}. Collected {p.CollectedSun / 1e6:0.######} TRX, booked out {p.BookedOutSun / 1e6:0.######} TRX, {p.UnsentSun / 1e6:0.######} TRX still unsent. Every settlement path asserts this before committing, so this did not go through one.",
                Data = new { tournament_id = p.TournamentId, collected = p.CollectedSun, booked = p.BookedOutSun, problem = p.Problem },
                DedupKey = $"tournament_ledger_unbalanced_{p.TournamentId}", Source = "games",
            }, ct);
        }
    }

    private Task AlertAsync(Guid tournamentId, string what, string dedup, CancellationToken ct)
        => alerts.RaiseAsync(new RaiseAlert
        {
            Level = "crit", Category = "payout", Title = "Tournament money needs a look",
            Detail = $"Tournament {tournamentId}: {what}. Nothing has been retried automatically — re-sending a transfer that may have landed is how somebody gets paid twice.",
            Data = new { tournament_id = tournamentId },
            DedupKey = dedup, Source = "games",
        }, ct);

    /* ═══════════════════════════════ rows ═══════════════════════════════ */
    //
    // Classes of init properties with EVERY snake_case column aliased. Dapper does not strip
    // underscores in this project and an unaliased column arrives as 0 or null, silently — see
    // DapperColumnMappingTests for what that cost the last time.

    public sealed class MoneyWork
    {
        public Guid Id { get; init; }
        public string Status { get; init; } = "";
        public string Title { get; init; } = "";
    }

    public sealed class Payable
    {
        public Guid LedgerId { get; init; }
        public Guid TournamentId { get; init; }
        public Guid UserId { get; init; }
        public string Kind { get; init; } = "";
        public long AmountSun { get; init; }
        public string Network { get; init; } = "";
        public string Title { get; init; } = "";
        public Guid? FromWalletId { get; init; }
        public string FromAddress { get; init; } = "";
        public Guid ToWalletId { get; init; }
        public string ToAddress { get; init; } = "";
    }

    private sealed class ChargeRow
    {
        public Guid EntryId { get; init; }
        public long AmountSun { get; init; }
        public string Network { get; init; } = "";
        public Guid FromWalletId { get; init; }
        public string FromAddress { get; init; } = "";
        public string ToAddress { get; init; } = "";
        // The chain's native coin — the buy-in's denomination, needed to scale sun ↔ coin for the
        // affordability check. Defaulted in SQL, so a chain row missing from the registry degrades to
        // TRON's 6 decimals rather than dividing by 10^0 and refusing everybody.
        public string NativeSymbol { get; init; } = "TRX";
        public int NativeDecimals { get; init; } = 6;
    }

    private sealed class InFlightTx
    {
        public Guid Id { get; init; }
        public string? TxHash { get; init; }
        public string TxType { get; init; } = "";
        public string Network { get; init; } = "";
        public long Amount { get; init; }
        public Guid? UserId { get; init; }
    }

    private sealed class EntryRow
    {
        public Guid EntryId { get; init; }
        public Guid TournamentId { get; init; }
        public Guid UserId { get; init; }
        public long AmountSun { get; init; }
        public string TournamentStatus { get; init; } = "";
        public string Network { get; init; } = "";
        public string Title { get; init; } = "";
    }

    private sealed class SettleResult
    {
        public string Outcome { get; init; } = "";
        public long PoolSun { get; init; }
        public long RakeSun { get; init; }
        public long CreatorFeeSun { get; init; }
        public long PrizesSun { get; init; }
        public int PaidPlayers { get; init; }
    }

    private sealed class RefundResult
    {
        public string Outcome { get; init; } = "";
        public long RefundedSun { get; init; }
        public int RefundedPlayers { get; init; }
    }

    private sealed class AuditRow
    {
        public Guid TournamentId { get; init; }
        public string? Title { get; init; }
        public string? Status { get; init; }
        public long CollectedSun { get; init; }
        public long BookedOutSun { get; init; }
        public long UnsentSun { get; init; }
        public string? Problem { get; init; }
    }
}
