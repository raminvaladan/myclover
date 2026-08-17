using Clover.Core.Data;
using Dapper;
using Npgsql;

namespace Clover.Api.Services;

/// <summary>
/// The owner of the marketplace's money path. Marketplace M3.
///
/// <para><b>What this is for, in one paragraph.</b> A product-prize lottery does not pay anyone at
/// draw: the pot moves into a dedicated escrow wallet and an <c>escrows</c> row records who is owed
/// what, then a <c>fulfillments</c> row runs the delivery on deadlines. Whichever way the delivery
/// ends is what decides where the escrow pays — the seller, or the winner as compensation. So the
/// money has exactly two jobs here: advance the clock, and confirm the legs.</para>
///
/// <para><b>🩸 Why this class exists the moment the tx_types do.</b> Several reconcilers watch
/// <c>transactions</c> for rows at <c>confirming</c>, and whichever reaches a row first flips it to
/// <c>completed</c> — after which the rightful owner's query can never see it again. On 2026-08-01 the
/// LOTTERY reconciler confirmed a tournament buy-in, ran none of its own branches, and the entry
/// stayed <c>confirming</c> for ever with 10 TRX sitting in a wallet and nothing recording it was
/// owed. <c>escrow_fund</c> / <c>escrow_release</c> / <c>escrow_compensation</c> were added to
/// <c>DrawService</c>'s exclusion list in the SAME commit as this class, which is what makes that
/// exclusion safe: the types are excluded there because they are claimed HERE.
/// <c>ReconcilerOwnershipTests</c> reads both queries and fails if that ever stops being true.</para>
///
/// <para><b>What is deliberately NOT here yet, stated plainly.</b> Nothing in this class INITIATES a
/// transfer. Funding an escrow is P1's job — it is a fork in the draw, and until a product lottery can
/// exist there is nothing to fund — and the release/compensation legs are sent by the phase that has a
/// funded escrow to release. This class is the CONFIRMATION and CLOCK half: it advances an escrow when
/// a leg it did not send lands, and it enforces the deadlines. Until P1, every query here finds zero
/// rows, which is the correct amount of work for a machine with nothing in it.</para>
/// </summary>
public sealed class MarketplaceEscrowService(Db db, WalletServiceClient wallet, ILogger<MarketplaceEscrowService> log)
{
    /// <summary>
    /// The in-flight legs THIS reconciler owns. Named rather than inlined so
    /// <c>ReconcilerOwnershipTests</c> can read the real SQL and prove no type is claimed twice — the
    /// counterpart of <c>DrawService.ConfirmingPayoutsSql</c>'s exclusion clause.
    /// </summary>
    private const string InFlightSql = """
        select t.id as Id, t.tx_hash as TxHash, t.type::text as TxType, t.network as Network,
               t.amount as Amount, t.user_id as UserId
          from public.transactions t
         where t.status = 'confirming'::tx_status and t.tx_hash is not null
           and t.type in ('escrow_fund'::tx_type, 'escrow_release'::tx_type,
                          'escrow_compensation'::tx_type)
         order by t.created_at
         limit 100
        """;

    private sealed record InFlightTx(Guid Id, string? TxHash, string TxType, string Network, long Amount, Guid? UserId);

    /* ═══════════════════════ reconcile ═══════════════════════ */

    /// <summary>
    /// Ask the chain about every escrow leg that is broadcast but not final, and advance the escrow
    /// only on the answer.
    ///
    /// <para>The escrow status is moved HERE and not at broadcast, for the reason the whole platform
    /// settled on: a transfer that has been sent is not a transfer that has happened. An escrow marked
    /// <c>held</c> on broadcast could have its funding revert, leaving a fulfilment running against a
    /// pot that never arrived — and the winner would be promised a product paid for by nothing.</para>
    /// </summary>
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
                log.LogError(e, "Marketplace escrow: reconcile failed for tx {Id} ({Hash})", tx.Id, tx.TxHash);
            }
        }

        if (confirmed > 0 || reverted > 0)
            log.LogInformation("Marketplace escrow reconcile: {C} confirmed, {R} reverted, {P} pending, {U} unanswered (of {T})",
                confirmed, reverted, pending, unknown, rows.Count);

        return new { checked_count = rows.Count, confirmed, reverted, still_pending = pending, unknown };
    }

    /// <summary>
    /// The chain says the coin moved. Advance the escrow that leg belongs to.
    ///
    /// <para>Every branch is a CONDITIONAL write guarded on the status it expects, so a duplicate
    /// reconcile cannot double-advance an escrow — and the transaction row is claimed first, so two
    /// reconcilers racing means the loser finds nothing to do rather than doing it twice.</para>
    /// </summary>
    private async Task ConfirmAsync(NpgsqlConnection conn, InFlightTx tx, CancellationToken ct)
    {
        await using var dbTx = await conn.BeginTransactionAsync(ct);

        var moved = await conn.ExecuteAsync(new CommandDefinition("""
            update public.transactions set status = 'completed'::tx_status, confirmed_at = now()
             where id = @id and status = 'confirming'::tx_status
            """, new { id = tx.Id }, dbTx, cancellationToken: ct));
        // Somebody else got there first. Whether that was a duplicate tick or another reconciler, the
        // right move is to do nothing rather than to advance an escrow twice.
        if (moved == 0) { await dbTx.RollbackAsync(ct); return; }

        switch (tx.TxType)
        {
            // The pot arrived in the escrow wallet. THIS is where a fulfilment may open — the winner
            // is not asked for their address until the money backing the promise is final.
            case "escrow_fund":
            {
                var escrowId = await conn.QuerySingleOrDefaultAsync<Guid?>(new CommandDefinition("""
                    update public.escrows
                       set status = 'held', funded_at = now()
                     where fund_transaction_id = @txId and status = 'funding'
                    returning id
                    """, new { txId = tx.Id }, dbTx, cancellationToken: ct));

                if (escrowId is { } id)
                {
                    // The fulfilment is opened by the DB function so the transition and the
                    // notification cannot come apart. It is idempotent by the UNIQUE on escrow_id: a
                    // second attempt raises, which is why it is caught rather than assumed away.
                    try
                    {
                        await conn.ExecuteAsync(new CommandDefinition(
                            "select public.fulfilment_open(@id)", new { id }, dbTx, cancellationToken: ct));
                    }
                    catch (PostgresException e) when (e.SqlState == "23505")
                    {
                        log.LogInformation("Marketplace escrow {Id}: a fulfilment already existed", id);
                    }
                    log.LogInformation("Marketplace escrow {Id} is funded and held; fulfilment opened", id);
                }
                break;
            }

            // The seller has been paid. The platform's own cut is a SEPARATE leg and is sent after
            // this one confirms, so the escrow closes only when both have landed — which is what makes
            // `escrow_settlement_audit()`'s "the completed transfers add up to the pot" true.
            case "escrow_release":
                await CloseIfFullyPaidAsync(conn, dbTx, tx, "release_transaction_id", "released", ct);
                break;

            case "escrow_compensation":
                await CloseIfFullyPaidAsync(conn, dbTx, tx, "compensation_transaction_id", "compensated", ct);
                break;
        }

        await dbTx.CommitAsync(ct);
    }

    /// <summary>
    /// Close the escrow, but only once the COMPLETED transfers actually sum to the pot.
    ///
    /// <para>🎯 The condition is the audit's own rule, asserted at write time rather than discovered
    /// later: an escrow that closes while its platform-fee leg is still in flight would report as
    /// balanced-and-closed while coin was still owed. Making the close conditional on the arithmetic
    /// means the audit can only ever find rows that bypassed this method entirely.</para>
    /// </summary>
    private async Task CloseIfFullyPaidAsync(
        NpgsqlConnection conn, NpgsqlTransaction dbTx, InFlightTx tx, string legColumn, string closedStatus,
        CancellationToken ct)
    {
        var closed = await conn.QuerySingleOrDefaultAsync<Guid?>(new CommandDefinition($"""
            with e as (
              select id, amount_sun,
                     coalesce((
                       select sum(t.amount)::bigint from public.transactions t
                        where t.id in (release_transaction_id, fee_transaction_id, compensation_transaction_id)
                          and t.status = 'completed'::tx_status
                     ), 0) as paid
                from public.escrows
               where {legColumn} = @txId
                 and status in ('releasing','compensating')
            )
            update public.escrows x
               set status = '{closedStatus}', closed_at = now()
              from e
             where x.id = e.id and e.paid = e.amount_sun
            returning x.id
            """, new { txId = tx.Id }, dbTx, cancellationToken: ct));

        if (closed is { } id)
        {
            var (type, title, body) = closedStatus == "released"
                ? ("escrow_released", "Your payout has landed", "The escrow for your delivered product has been released to you.")
                : ("escrow_compensated", "Your compensation has landed", "The product could not be delivered, so its value has been paid to you.");

            // Best-effort courtesy: a notification that throws must not roll back a settled escrow.
            try
            {
                await conn.ExecuteAsync(new CommandDefinition("""
                    select public.fulfilment_notify(
                      case when @closedStatus = 'released' then e.seller_id else e.beneficiary_id end,
                      @type, @title, @body,
                      jsonb_build_object('escrow_id', e.id, 'amount_sun', e.amount_sun))
                      from public.escrows e where e.id = @id
                    """, new { id, closedStatus, type, title, body }, dbTx, cancellationToken: ct));
            }
            catch (Exception e)
            {
                log.LogWarning(e, "Marketplace escrow {Id}: closed, but the notification failed", id);
            }

            log.LogInformation("Marketplace escrow {Id} is {Status} — every leg has confirmed", id, closedStatus);
        }
        else
        {
            log.LogInformation("Marketplace escrow leg {Type} confirmed; the escrow stays open until the rest land", tx.TxType);
        }
    }

    /// <summary>
    /// The chain rejected it. The leg is failed and the escrow is parked for an operator rather than
    /// retried blindly: a reverted escrow transfer means the wallet, the gas or the amount was wrong,
    /// and re-sending the same thing would revert the same way.
    /// </summary>
    private async Task RevertAsync(NpgsqlConnection conn, InFlightTx tx, CancellationToken ct)
    {
        await using var dbTx = await conn.BeginTransactionAsync(ct);

        var moved = await conn.ExecuteAsync(new CommandDefinition("""
            update public.transactions set status = 'failed'::tx_status
             where id = @id and status = 'confirming'::tx_status
            """, new { id = tx.Id }, dbTx, cancellationToken: ct));
        if (moved == 0) { await dbTx.RollbackAsync(ct); return; }

        await conn.ExecuteAsync(new CommandDefinition("""
            update public.escrows
               set status = 'failed',
                   failure_reason = 'an on-chain escrow leg reverted: ' || @txType
             where (fund_transaction_id = @txId
                    or release_transaction_id = @txId
                    or compensation_transaction_id = @txId)
               and status not in ('released','compensated')
            """, new { txId = tx.Id, txType = tx.TxType }, dbTx, cancellationToken: ct));

        await dbTx.CommitAsync(ct);
        // `escrow_settlement_audit()` reports every `failed` escrow, and the marketplace alert checks
        // escalate that to a crit — so this log line is a convenience, not the alarm.
        log.LogError("Marketplace escrow: {Type} REVERTED on-chain ({Hash}) — the escrow is parked for an operator",
            tx.TxType, tx.TxHash);
    }

    /* ═══════════════════════ the clock ═══════════════════════ */

    /// <summary>
    /// Move every fulfilment whose deadline has passed. One DB call, because each transition is one
    /// transaction and the function is where they live.
    ///
    /// <para>Three rules, and the third is the one worth stating: an overdue ADDRESS or SHIPMENT fails
    /// the delivery (the winner is compensated), while an overdue CONFIRMATION <b>confirms</b>. Silence
    /// after a parcel is in the post means it arrived — the seller has done everything asked of them
    /// and must not be held hostage by a winner who never clicks anything.</para>
    /// </summary>
    public async Task<int> ExpireDeadlinesAsync(CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);

        var rows = (await conn.QueryAsync<(string v_action, Guid v_fulfilment_id)>(
            new CommandDefinition("select v_action, v_fulfilment_id from public.fulfilment_expire_deadlines()",
                cancellationToken: ct))).AsList();
        if (rows.Count == 0) return 0;

        foreach (var (action, id) in rows)
        {
            if (action.StartsWith("error:", StringComparison.Ordinal))
                log.LogError("Marketplace fulfilment {Id}: deadline expiry failed — {Error}", id, action[6..]);
            else
                log.LogInformation("Marketplace fulfilment {Id}: {Action} on deadline", id, action);
        }
        return rows.Count;
    }

    /// <summary>
    /// Ask the database whether any escrow fails to add up, and let the alert bus tell a person.
    ///
    /// <para>Every invariant the audit tests is asserted at write time by a constraint or a transition
    /// function, so this can only find rows that did NOT go through them — which is exactly the class
    /// of problem nothing else would notice. Same argument as <c>game_settlement_audit()</c>.</para>
    /// </summary>
    public async Task<int> AuditAsync(CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);

        var problems = (await conn.QueryAsync<(Guid escrow_id, string status, long amount_sun, long paid_sun, string problem)>(
            new CommandDefinition("select escrow_id, status, amount_sun, paid_sun, problem from public.escrow_settlement_audit()",
                cancellationToken: ct))).AsList();

        foreach (var p in problems)
            log.LogError("Marketplace escrow AUDIT: {Id} ({Status}) — {Problem} [pot {Pot} sun, paid {Paid} sun]",
                p.escrow_id, p.status, p.problem, p.amount_sun, p.paid_sun);

        // Raises / auto-resolves the escrow + shipping alerts. Its own function, deliberately not
        // merged into `admin_run_alert_checks()` — a CREATE OR REPLACE on 5 KB of somebody else's
        // rules is a silent revert waiting to happen, and it has happened on this database before.
        await conn.ExecuteAsync(new CommandDefinition(
            "select public.marketplace_run_alert_checks()", cancellationToken: ct));

        return problems.Count;
    }
}
