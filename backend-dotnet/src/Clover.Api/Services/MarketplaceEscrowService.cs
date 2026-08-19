using System.Globalization;
using Clover.Api.Infrastructure;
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
/// <para><b>P1 completed it.</b> M3 shipped this class as the CONFIRMATION and CLOCK half only —
/// nothing in it initiated a transfer, because until a product lottery could exist there was nothing to
/// send. <see cref="SettleAsync"/> is the other half: it drives every escrow that has been DECIDED to
/// the transfers that carry out the decision, and it is the only place in the marketplace that moves
/// coin out of an escrow wallet. The funding leg still belongs to the draw
/// (<c>DrawService.FundProductEscrowAsync</c>), because that is where the pot is.</para>
///
/// <para><b>Every leg is claim-row-first.</b> The <c>transactions</c> row is written and stamped onto
/// the escrow — or onto the refund row — in one transaction BEFORE anything is broadcast, and that
/// stamped id is the gate a retry reads. A gate written after the side effect cannot guard the side
/// effect; the platform learned that by paying one fee twice.</para>
/// </summary>
public sealed class MarketplaceEscrowService(
    Db db, WalletServiceClient wallet, AlertsService alerts, ILogger<MarketplaceEscrowService> log)
{
    /// <summary>
    /// The in-flight legs THIS reconciler owns. Named rather than inlined so
    /// <c>ReconcilerOwnershipTests</c> can read the real SQL and prove no type is claimed twice — the
    /// counterpart of <c>DrawService.ConfirmingPayoutsSql</c>'s exclusion clause.
    ///
    /// <para>🩸 <b>Marketplace A1 added <c>auction_capture</c> here BEFORE anything writes one.</b>
    /// Nothing does until A4. The temptation is to add the claim when the writer arrives, and it is
    /// the exact shape of the tournament incident: a leg the lottery reconciler has been told to
    /// ignore and no other reconciler has been told to watch is a transfer that sits <c>confirming</c>
    /// for ever. The denylist entry and the claim are one decision, so they ship together — an empty
    /// claim costs one <c>where</c> clause that matches no rows.</para>
    /// </summary>
    private const string InFlightSql = """
        select t.id as Id, t.tx_hash as TxHash, t.type::text as TxType, t.network as Network,
               t.amount as Amount, t.user_id as UserId
          from public.transactions t
         where t.status = 'confirming'::tx_status and t.tx_hash is not null
           and t.type in ('escrow_fund'::tx_type, 'escrow_release'::tx_type,
                          'escrow_compensation'::tx_type,
                          'escrow_refund'::tx_type, 'escrow_postage'::tx_type,
                          'auction_capture'::tx_type)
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

            // Marketplace A4 — the winning bidder's coin is in the auction escrow wallet, in a block.
            //
            // 🩸 THIS is the only correct moment to release their hold. Until the transfer was mined
            // their chain balance still showed the coin, so releasing at broadcast would have let them
            // spend it twice; releasing later would freeze money they no longer have. The same
            // loser-side asymmetry `GameEscrowService.ConfirmAsync` uses on a collected stake, and the
            // reason A1 deliberately kept the hold through `settling`.
            //
            // Everything that must be true afterwards — hold released, capture and commission booked,
            // the escrow opened `held`, the auction `sold`, the product archived and the fulfilment
            // running — happens inside `auction_capture_confirmed` as ONE statement, because the
            // failure mode of splitting it is an escrow with no fulfilment or a hold nothing releases.
            case "auction_capture":
            {
                var auctionId = await conn.QuerySingleOrDefaultAsync<Guid?>(new CommandDefinition(
                    "select id from public.auctions where capture_transaction_id = @txId",
                    new { txId = tx.Id }, dbTx, cancellationToken: ct));

                if (auctionId is { } aid)
                {
                    // Idempotent at the database: `escrows_auction_key` is UNIQUE, so a duplicate tick
                    // reads back the first escrow instead of opening a second one over the same sale.
                    var escrowId = await conn.ExecuteScalarAsync<Guid>(new CommandDefinition(
                        "select public.auction_capture_confirmed(@aid, @txId)",
                        new { aid, txId = tx.Id }, dbTx, cancellationToken: ct));
                    log.LogInformation(
                        "Auction {Auction}: capture confirmed on-chain — escrow {Escrow} is held and the fulfilment is open",
                        aid, escrowId);
                }
                else
                {
                    // A capture transaction with no auction claiming it cannot be resolved by a retry,
                    // and it is coin that HAS moved. Loud, once, rather than silently skipped.
                    log.LogError("Auction capture {Tx} confirmed but no auction claims it — the coin has moved with no owner", tx.Id);
                    await alerts.RaiseAsync(new RaiseAlert
                    {
                        Level = "crit", Category = "escrow", Title = "An auction capture confirmed with no auction",
                        Detail = $"Transaction {tx.Id} is a confirmed `auction_capture` but no auction row holds it "
                               + "in `capture_transaction_id`. A member's coin is in the auction escrow wallet and "
                               + "nothing owns it.",
                        Data = new { transaction_id = tx.Id, tx_hash = tx.TxHash },
                        DedupKey = $"auction_capture_orphan_{tx.Id}", Source = "marketplace",
                    }, ct);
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

            // P1: a seller has been reimbursed for a parcel that came back. It closes nothing on its
            // own — the pot is still waiting for a re-draw — but it counts toward the sum that lets the
            // escrow close later, which is why the two close paths below both include it.
            case "escrow_postage":
                log.LogInformation("Marketplace escrow: postage reimbursed ({Hash})", tx.TxHash);
                break;

            // P1: one buyer of a lottery that never found a winner has their money back. The escrow
            // closes when the LAST of them does, which is a statement about the whole ledger and so
            // lives in its own method rather than in this per-leg switch.
            case "escrow_refund":
            {
                var refunded = await conn.ExecuteAsync(new CommandDefinition("""
                    update public.escrow_refunds set status = 'sent', sent_at = now()
                     where transaction_id = @txId and status = 'sending'
                    """, new { txId = tx.Id }, dbTx, cancellationToken: ct));
                if (refunded > 0)
                    await conn.ExecuteAsync(new CommandDefinition("""
                        select public.fulfilment_notify(
                          r.user_id, 'escrow_refunded', 'Your ticket money has been refunded',
                          'The lottery you bought into could not find a winner, so your payment has been returned.',
                          jsonb_build_object('escrow_id', r.escrow_id, 'amount_sun', r.amount_sun))
                          from public.escrow_refunds r where r.transaction_id = @txId
                        """, new { txId = tx.Id }, dbTx, cancellationToken: ct));
                break;
            }
        }

        await dbTx.CommitAsync(ct);

        // Outside the per-leg transaction on purpose: closing is a claim about EVERY refund row, so it
        // must read them after this one has committed as `sent`.
        if (tx.TxType == "escrow_refund") await CloseSettledRefundsAsync(conn, ct);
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
                        -- P1 adds the postage leg. It is part of the pot (`escrows_shares_sum` counts
                        -- it), so an escrow that paid one and is missing it here would never reach the
                        -- total and would never close — the money would settle and the row would not.
                        where t.id in (release_transaction_id, fee_transaction_id,
                                       compensation_transaction_id, postage_transaction_id)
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

        // A reverted refund leg fails only that BUYER's row, not the escrow: the other buyers' money is
        // unaffected and must keep moving. The row stays visible to `escrow_settlement_audit()`, which
        // refuses to call an escrow refunded while anybody is still owed.
        await conn.ExecuteAsync(new CommandDefinition("""
            update public.escrow_refunds
               set status = 'failed',
                   failure_reason = 'the on-chain refund leg reverted'
             where transaction_id = @txId and status = 'sending'
            """, new { txId = tx.Id }, dbTx, cancellationToken: ct));

        await conn.ExecuteAsync(new CommandDefinition("""
            update public.escrows
               set status = 'failed',
                   failure_reason = 'an on-chain escrow leg reverted: ' || @txType
             where (fund_transaction_id = @txId
                    or release_transaction_id = @txId
                    or compensation_transaction_id = @txId
                    or fee_transaction_id = @txId
                    or postage_transaction_id = @txId)
               and status not in ('released','compensated','refunded','refunding')
            """, new { txId = tx.Id, txType = tx.TxType }, dbTx, cancellationToken: ct));

        await dbTx.CommitAsync(ct);

        // Marketplace A4 — a reverted CAPTURE is not an operator's problem, it is the auction's next
        // move. The chain saying "reverted" is proof that nothing moved, which is the one condition
        // under which the winner's hold may be released and the item re-offered: releasing on a
        // timeout instead would risk one auction taking money from two people.
        //
        // Deliberately AFTER the commit above and outside its transaction. `auction_capture_failed`
        // takes the auction's row lock, notifies, strikes and cascades to the next underbidder — a
        // chain of writes that must not be able to roll back the `failed` transaction row that
        // justifies it. Note also that no escrow exists to fail here: A4 opens the escrow only on
        // CONFIRMATION, so the update above matched nothing for this leg, by design.
        if (tx.TxType == "auction_capture")
        {
            var auctionId = await conn.QuerySingleOrDefaultAsync<Guid?>(new CommandDefinition(
                "select id from public.auctions where capture_transaction_id = @txId",
                new { txId = tx.Id }, cancellationToken: ct));
            if (auctionId is { } aid)
            {
                var outcome = await conn.ExecuteScalarAsync<string>(new CommandDefinition(
                    "select public.auction_capture_failed(@aid, @reason, true)",
                    new { aid, reason = "the capture transfer reverted on-chain" }, cancellationToken: ct));
                log.LogWarning("Auction {Auction}: capture REVERTED on-chain — {Outcome}", aid, outcome);
            }
        }
        // `escrow_settlement_audit()` reports every `failed` escrow, and the marketplace alert checks
        // escalate that to a crit — so this log line is a convenience, not the alarm.
        log.LogError("Marketplace escrow: {Type} REVERTED on-chain ({Hash}) — the escrow is parked for an operator",
            tx.TxType, tx.TxHash);
    }

    /* ═══════════════════════ settle: the half M3 could not build ═══════════════════════ */

    private sealed record PendingLeg(
        Guid EscrowId, string Network, Guid RecipientId, long AmountSun, string TxType, string LegColumn,
        string Note, Guid? RefundId, string WalletRole, string? Currency);

    /// <summary>
    /// Carry out every decision that has been made and not yet paid. One pass, and every leg it sends
    /// is idempotent by a claim row it writes first.
    ///
    /// <para><b>Four decisions, five legs.</b> A <c>releasing</c> escrow owes the seller their share and
    /// the platform its fee. A <c>compensating</c> one owes the winner the seller's share instead — the
    /// item never arrived, so its value is theirs — and the platform its fee all the same, because the
    /// escrow ran and the split was agreed when the tickets were sold. An escrow with a postage award
    /// owes the seller their wasted postage. A <c>refunding</c> one owes every buyer their money back.</para>
    ///
    /// <para><b>Why this is a sweep and not a call at the point of decision.</b> The decisions are made
    /// in five different places — a confirmation, a deadline, an arbiter's verdict, a re-draw running
    /// out — and three of them are database functions that cannot send a transfer. Making each one
    /// initiate its own payout would put the money path in five places and give a crash between the
    /// decision and the transfer no owner at all. Reading "what has been decided and not yet paid" out
    /// of the rows makes the recovery path and the happy path the same code.</para>
    ///
    /// <para><b>A recipient with no wallet on this chain is skipped, not failed.</b> They keep their
    /// claim: the leg stays unsent and is retried every tick, and the audit escalates if it stays that
    /// way. Marking it failed would need a human to notice and undo it.</para>
    /// </summary>
    public async Task<object> SettleAsync(CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);

        // Everything owed, in one read. Each row already names the column that claims it, so the sender
        // below is one loop rather than four near-identical ones.
        //
        // 🩸 **The two derived columns are computed ONCE, outside the union, and A4 is why they exist
        // at all.** Until an auction could fund an escrow, every row here came from a product lottery,
        // so `SendLegAsync` could hardcode `lottery_escrow_wallet` and read the currency off
        // `lotteries.token`. Both are wrong the moment an auction escrow appears: its coin is in the
        // AUCTION escrow wallet (paying a seller out of the lottery wallet would move a different
        // product line's money), and it has no lottery to take a token from, so the currency came back
        // NULL — silently, because `transactions.currency` is nullable. Neither would have failed a
        // build or a test; both were found by reading the whole settle path rather than the diff.
        var legs = (await conn.QueryAsync<PendingLeg>(new CommandDefinition("""
            with owed as (
            -- the seller's share of a delivered product
            select e.id as EscrowId, e.network as Network, e.seller_id as RecipientId,
                   e.seller_share_sun as AmountSun, 'escrow_release' as TxType,
                   'release_transaction_id' as LegColumn,
                   'Escrow released — your item was delivered' as Note, null::uuid as RefundId
              from public.escrows e
             where e.status = 'releasing' and e.release_transaction_id is null and e.seller_share_sun > 0

            union all
            -- the winner's compensation for a product that never arrived
            select e.id, e.network, e.beneficiary_id, e.seller_share_sun, 'escrow_compensation',
                   'compensation_transaction_id',
                   'Compensation — your prize could not be delivered', null::uuid
              from public.escrows e
             where e.status = 'compensating' and e.compensation_transaction_id is null and e.seller_share_sun > 0

            union all
            -- the platform's cut, on BOTH of those paths. It is owed either way: the escrow ran, and
            -- the split was fixed when the tickets were sold. `escrow_settlement_audit()` will not let
            -- an escrow close until this leg has landed with the other one.
            select e.id, e.network,
                   '00000000-0000-0000-0000-000000000001'::uuid, e.platform_fee_sun, 'escrow_release',
                   'fee_transaction_id', 'Marketplace platform fee', null::uuid
              from public.escrows e
             where e.status in ('releasing','compensating') and e.fee_transaction_id is null
               and e.platform_fee_sun > 0

            union all
            -- postage for a parcel that came back (M4 ruled `redraw`; P1 is what pays it)
            select e.id, e.network, e.seller_id, e.postage_award_sun, 'escrow_postage',
                   'postage_transaction_id', 'Postage reimbursed — the parcel came back', null::uuid
              from public.escrows e
             where e.postage_award_sun > 0 and e.postage_transaction_id is null
               and e.status in ('awaiting_redraw','held','releasing','compensating','refunding')

            union all
            -- and one row per buyer of a lottery that never found a winner
            select e.id, e.network, r.user_id, r.amount_sun, 'escrow_refund',
                   'escrow_refunds.transaction_id', 'Refund — this lottery found no winner', r.id
              from public.escrow_refunds r
              join public.escrows e on e.id = r.escrow_id
             where r.status = 'pending' and e.status = 'refunding' and r.amount_sun > 0
            )
            select o.EscrowId, o.Network, o.RecipientId, o.AmountSun, o.TxType, o.LegColumn,
                   o.Note, o.RefundId,
                   -- WHICH wallet holds this escrow's coin. §2.5's two wallets are deliberately
                   -- independent — "a defect in one product line can't touch another's funds" — and
                   -- that isolation is only real if the payout reads the source rather than assuming.
                   case when esc.auction_id is not null
                        then 'auction_escrow_wallet' else 'lottery_escrow_wallet' end as WalletRole,
                   -- A lottery states its own token; an auction has only a network, so the currency is
                   -- the chain's native symbol. Native-coin-only, so for a lottery the two agree — the
                   -- coalesce is the honest way to say "whichever of the two this escrow has".
                   coalesce(lot.token, ch.native_symbol) as Currency
              from owed o
              join public.escrows esc on esc.id = o.EscrowId
              left join public.lotteries lot on lot.id = esc.lottery_id
              left join public.chains ch on ch.code = esc.network
             limit 100
            """, cancellationToken: ct))).AsList();

        if (legs.Count == 0) return new { sent = 0 };

        int sent = 0, skipped = 0, failed = 0;
        foreach (var leg in legs)
        {
            try
            {
                if (await SendLegAsync(conn, leg, ct)) sent++; else skipped++;
            }
            catch (Exception e)
            {
                failed++;
                log.LogError(e, "Marketplace escrow {Id}: the {Type} leg could not be sent", leg.EscrowId, leg.TxType);
            }
        }

        // A refunding escrow closes when its LEDGER is clear, not when three named legs have landed —
        // so unlike the other resolutions it needs a check of its own. Run after the sends so the last
        // refund of a batch closes on the tick that confirms it rather than the next.
        await CloseSettledRefundsAsync(conn, ct);

        if (sent > 0 || failed > 0)
            log.LogInformation("Marketplace escrow settle: {S} sent, {K} waiting on a wallet, {F} failed (of {T})",
                sent, skipped, failed, legs.Count);
        return new { sent, skipped, failed, considered = legs.Count };
    }

    /// <summary>
    /// Send one leg: resolve the recipient's wallet on the escrow's own chain, write the claim row,
    /// stamp it, and only then broadcast. Returns false when the recipient has no wallet on this chain
    /// — a skip, not a failure; nothing is written and the next tick tries again.
    /// </summary>
    private async Task<bool> SendLegAsync(NpgsqlConnection conn, PendingLeg leg, CancellationToken ct)
    {
        // 🩸 The role comes from the ESCROW, never from a constant. A4: an auction escrow's coin lives
        // in `auction_escrow_wallet`, and paying its seller out of `lottery_escrow_wallet` would spend
        // a different product line's money — the exact cross-contamination §2.5 minted two independent
        // wallets to prevent, and it would have balanced neither wallet's invariant afterwards.
        var escrowWallet = await conn.QuerySingleOrDefaultAsync<(Guid WalletId, string Address)?>(new CommandDefinition("""
            select wallet_id as WalletId, address as Address from public.platform_wallets
             where role = @role and network = @net and is_active = true
            """, new { role = leg.WalletRole, net = leg.Network }, cancellationToken: ct));
        if (escrowWallet is null)
        {
            await alerts.RaiseAsync(new RaiseAlert
            {
                Level = "crit", Category = "escrow", Title = "No escrow wallet to pay out from",
                Detail = $"Escrow {leg.EscrowId} owes a {leg.TxType} leg on {leg.Network}, but there is no active "
                       + $"`{leg.WalletRole}` on that network. Nothing can be settled until one exists.",
                Data = new { escrow_id = leg.EscrowId, network = leg.Network, tx_type = leg.TxType, role = leg.WalletRole },
                DedupKey = $"escrow_payout_wallet_missing_{leg.WalletRole}_{leg.Network}", Source = "marketplace",
            }, ct);
            return false;
        }

        // The recipient's wallet on the ESCROW's network. Multi-chain: `wallets` is UNIQUE(user_id,
        // network), so scoping by network yields at most one row — an unscoped read would throw for
        // anybody holding wallets on several chains.
        var to = await conn.QuerySingleOrDefaultAsync<(Guid Id, string DepositAddress)?>(new CommandDefinition(
            "select id, deposit_address from public.wallets where user_id = @uid and network = @net and is_active = true",
            new { uid = leg.RecipientId, net = leg.Network }, cancellationToken: ct));
        if (to is null)
        {
            log.LogWarning("Marketplace escrow {Id}: {Type} recipient {Uid} has no wallet on {Net} — retrying next tick",
                leg.EscrowId, leg.TxType, leg.RecipientId, leg.Network);
            return false;
        }

        // Native-coin-only: the escrow wallet pays this transfer's burn out of the amount, exactly as
        // every other payout on the platform does. `escrows.amount_sun` was booked at draw as what the
        // wallet actually RECEIVED, which is what leaves room for these withholdings — see
        // `DrawService.FundProductEscrowAsync`.
        var reserve = ChainGas.For(leg.Network).NativeFeeReserveSmallest;
        var sendAmount = leg.AmountSun - reserve;
        if (sendAmount <= 0)
        {
            log.LogWarning("Marketplace escrow {Id}: {Type} of {Amt} sun is below the {Net} fee reserve — not sending",
                leg.EscrowId, leg.TxType, leg.AmountSun, leg.Network);
            return false;
        }

        // ── claim first. The ledger row is written and stamped onto the escrow (or the refund row) in
        //    ONE transaction; after it commits, no retry can send this leg again. `transactions.amount`
        //    carries the GROSS share rather than the net sent, because `escrow_settlement_audit()`'s
        //    rule is that the completed legs sum to the pot — a ledger recording net would make every
        //    correctly-settled escrow look short by one network burn per leg.
        Guid txId;
        await using (var dbTx = await conn.BeginTransactionAsync(ct))
        {
            txId = await conn.ExecuteScalarAsync<Guid>(new CommandDefinition("""
                insert into public.transactions (user_id, wallet_id, type, status, amount, currency, network,
                                                 from_address, to_address, tx_hash, note, confirmed_at)
                values (@uid, @wid, @type::tx_type, 'pending'::tx_status, @amount, @currency,
                        @net, @from, @to, null, @note, null)
                returning id
                """, new
                {
                    uid = leg.RecipientId, wid = to.Value.Id, type = leg.TxType, amount = leg.AmountSun,
                    currency = leg.Currency, net = leg.Network, from = escrowWallet.Value.Address,
                    to = to.Value.DepositAddress, note = leg.Note,
                }, dbTx, cancellationToken: ct));

            int claimed;
            if (leg.RefundId is { } refundId)
            {
                claimed = await conn.ExecuteAsync(new CommandDefinition("""
                    update public.escrow_refunds set status = 'sending', transaction_id = @tx
                     where id = @rid and status = 'pending' and transaction_id is null
                    """, new { rid = refundId, tx = txId }, dbTx, cancellationToken: ct));
            }
            else
            {
                // The column name comes from this method's own SQL above, never from a request — it is
                // one of four literals in a union, and there is no path by which a caller reaches it.
                claimed = await conn.ExecuteAsync(new CommandDefinition($"""
                    update public.escrows set {leg.LegColumn} = @tx
                     where id = @eid and {leg.LegColumn} is null
                    """, new { eid = leg.EscrowId, tx = txId }, dbTx, cancellationToken: ct));
            }

            if (claimed == 0)
            {
                await dbTx.RollbackAsync(ct);
                log.LogInformation("Marketplace escrow {Id}: the {Type} leg was claimed by another pass", leg.EscrowId, leg.TxType);
                return false;
            }
            await dbTx.CommitAsync(ct);
        }

        string? txHash;
        try
        {
            txHash = await wallet.TreasuryPostAsync("/transfer/trx", new
            {
                from_wallet_id = escrowWallet.Value.WalletId.ToString(),
                from_wallet_address = escrowWallet.Value.Address,
                to_address = to.Value.DepositAddress,
                amount_smallest = sendAmount.ToString(CultureInfo.InvariantCulture),
                network = leg.Network,
                accept_unconfirmed = true,
            }, ct);
        }
        catch (BadRequestException)
        {
            // The wallet service ANSWERED and refused, so nothing was signed and nothing moved. Release
            // the claim — a refusal that permanently blocked the leg would strand the money — and let
            // the next tick build a fresh transfer.
            await ReleaseLegClaimAsync(conn, leg, txId, ct);
            throw;
        }
        // Anything else (a timeout, a dropped connection) means we did NOT hear back, which is not the
        // same fact as "it did not happen". The claim STAYS, the row keeps its null hash, and a person
        // resolves it against the chain. Leaving coin unmoved is recoverable; moving it twice is not.

        await conn.ExecuteAsync(new CommandDefinition(
            "update public.transactions set status = 'confirming'::tx_status, tx_hash = @h where id = @id and status = 'pending'::tx_status",
            new { id = txId, h = txHash }, cancellationToken: ct));

        log.LogInformation("Marketplace escrow {Id}: sent {Type} of {Amt} sun to {Addr} (tx {Hash})",
            leg.EscrowId, leg.TxType, leg.AmountSun, to.Value.DepositAddress, txHash);

        // Pace successive transfers out of one wallet, exactly as the draw's payout loop does.
        await Task.Delay(2000, ct);
        return true;
    }

    private async Task ReleaseLegClaimAsync(NpgsqlConnection conn, PendingLeg leg, Guid txId, CancellationToken ct)
    {
        await conn.ExecuteAsync(new CommandDefinition(
            "update public.transactions set status = 'failed'::tx_status where id = @tx and status = 'pending'::tx_status",
            new { tx = txId }, cancellationToken: ct));

        if (leg.RefundId is { } refundId)
        {
            await conn.ExecuteAsync(new CommandDefinition("""
                update public.escrow_refunds set status = 'pending', transaction_id = null
                 where id = @rid and transaction_id = @tx
                """, new { rid = refundId, tx = txId }, cancellationToken: ct));
        }
        else
        {
            await conn.ExecuteAsync(new CommandDefinition($"""
                update public.escrows set {leg.LegColumn} = null where id = @eid and {leg.LegColumn} = @tx
                """, new { eid = leg.EscrowId, tx = txId }, cancellationToken: ct));
        }
    }

    /// <summary>
    /// Close a refunding escrow once every buyer has been paid.
    ///
    /// <para>The other two resolutions close in <see cref="CloseIfFullyPaidAsync"/> on the arithmetic of
    /// three named legs. A refund has as many legs as there were buyers, so its closing condition is a
    /// statement about the ledger instead: nobody is still owed. `escrow_settlement_audit()` asserts the
    /// same claim from the other side, which is what makes a row that skipped this method visible.</para>
    /// </summary>
    private async Task CloseSettledRefundsAsync(NpgsqlConnection conn, CancellationToken ct)
    {
        var closed = (await conn.QueryAsync<Guid>(new CommandDefinition("""
            update public.escrows e
               set status = 'refunded', closed_at = now()
             where e.status = 'refunding'
               and exists (select 1 from public.escrow_refunds r where r.escrow_id = e.id)
               and not exists (select 1 from public.escrow_refunds r
                                where r.escrow_id = e.id and r.status <> 'sent')
            returning e.id
            """, cancellationToken: ct))).AsList();

        foreach (var id in closed)
            log.LogInformation("Marketplace escrow {Id} is refunded — every buyer has been paid back", id);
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

    /* ═══════════════════════ the re-draw, driven ═══════════════════════ */

    /// <summary>
    /// Turn the re-draw engine one step for every escrow that needs it. Marketplace P1, and the
    /// mechanical half of Ramin's 2026-08-18 ruling.
    ///
    /// <para>Three steps, each idempotent, each safe to run against a row already past it:</para>
    /// <list type="number">
    /// <item><b>Open</b> — an escrow sitting at <c>awaiting_redraw</c> gets a round. Both ways of
    /// getting there are handled by the same SQL function: a winner who never appeared (the deadline)
    /// and an arbiter who ruled the parcel came back (M4). If the cap has been reached it opens no
    /// round and starts the refund instead, which is why a NULL here is a normal answer.</item>
    /// <item><b>Seal</b> — freeze the reduced line and publish this round's own commitment + beacon.</item>
    /// <item><b>Reveal</b> — once the countdown elapses, draw and attach the new winner.</item>
    /// </list>
    ///
    /// <para><b>🩸 Automatic, and never a button.</b> A creator-triggered re-draw would be a lever: they
    /// could re-draw or not depending on who came up next, and a creator who would rather keep the item
    /// could simply never press it — leaving the buyers' money in escrow for ever. A hold that nothing
    /// releases is indistinguishable from taking the money, and that is the one outcome this design
    /// forbids. So it is a sweeper, on a clock, with no human in the loop.</para>
    /// </summary>
    public async Task<object> DriveRedrawsAsync(DrawService draws, CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);

        int opened = 0, sealedCount = 0, revealed = 0;

        // 1) every escrow waiting for a round to exist
        var waiting = (await conn.QueryAsync<Guid>(new CommandDefinition("""
            select e.id from public.escrows e
             where e.status = 'awaiting_redraw'
               and not exists (select 1 from public.lottery_redraws r
                                where r.escrow_id = e.id and r.status in ('pending','sealed'))
             order by e.resolved_at
             limit 50
            """, cancellationToken: ct))).AsList();

        foreach (var escrowId in waiting)
        {
            try
            {
                var redrawId = await conn.ExecuteScalarAsync<Guid?>(new CommandDefinition(
                    "select public.escrow_open_redraw(@id)", new { id = escrowId }, cancellationToken: ct));
                if (redrawId is null)
                    log.LogInformation("Marketplace escrow {Id}: out of re-draws — the buyers are being refunded", escrowId);
                else { opened++; log.LogInformation("Marketplace escrow {Id}: re-draw round opened ({Rid})", escrowId, redrawId); }
            }
            catch (Exception e)
            {
                log.LogError(e, "Marketplace escrow {Id}: could not open a re-draw round", escrowId);
            }
        }

        // 2) seal, then 3) reveal. Read together and dispatched by status so a round opened a moment ago
        //    seals on THIS tick rather than the next — the same reason the sweeper reconciles before it
        //    expires deadlines.
        var rounds = (await conn.QueryAsync<(Guid Id, string Status)>(new CommandDefinition("""
            select id, status from public.lottery_redraws
             where status = 'pending'
                or (status = 'sealed' and draw_scheduled_at is not null and draw_scheduled_at <= now())
             order by created_at
             limit 50
            """, cancellationToken: ct))).AsList();

        foreach (var (id, status) in rounds)
        {
            try
            {
                if (status == "pending") { await draws.SealRedrawAsync(id, ct); sealedCount++; }
                else { await draws.RevealRedrawAsync(id, ct); revealed++; }
            }
            catch (Exception e)
            {
                // One stuck round must not stop the others, and it stays visible: the alert checks
                // escalate a round that has been pending or sealed-past-due for over an hour.
                log.LogError(e, "Marketplace re-draw {Id}: the {Step} step failed", id, status == "pending" ? "seal" : "reveal");
            }
        }

        if (opened > 0 || sealedCount > 0 || revealed > 0)
            log.LogInformation("Marketplace re-draws: {O} opened, {S} sealed, {R} revealed", opened, sealedCount, revealed);

        return new { opened, sealed_count = sealedCount, revealed };
    }

    /// <summary>
    /// Send the day 1/3/6 reminders. Marketplace P1b, and the clause of Ramin's ruling that makes the
    /// forfeit fair rather than merely correct: <b>never burn a winner the platform failed to reach.</b>
    ///
    /// <para><b>🩸 This method is load-bearing in a way a "courtesy notification" never is.</b>
    /// <c>fulfilment_forfeit_to_redraw()</c> reads the reminder rows and REFUSES to forfeit anybody
    /// whose promised reminders are missing — it extends their deadline and raises a crit alert
    /// instead. So if this step stops running, no prize is ever taken from a silent winner; the
    /// escrows pile up in <c>awaiting_address</c> and the alert says why. That is the correct failure
    /// direction, and it is why the guard was worth building: the bad outcome of a broken reminder is
    /// a visible backlog, not a quietly forfeited prize.</para>
    ///
    /// <para>The schedule and the idempotency both live in SQL — one definition, read by the sender
    /// and by the guard, so the two can never disagree about what was promised. Each reminder claims
    /// its row before the notification is written, so an at-least-once sweeper cannot double-send.</para>
    /// </summary>
    public async Task<int> SendRemindersAsync(CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);

        var rows = (await conn.QueryAsync<(Guid v_fulfilment_id, string v_stage, int v_day_offset)>(
            new CommandDefinition(
                "select v_fulfilment_id, v_stage, v_day_offset from public.fulfilment_send_reminders()",
                cancellationToken: ct))).AsList();
        if (rows.Count == 0) return 0;

        foreach (var (id, stage, offset) in rows)
        {
            if (stage.StartsWith("error:", StringComparison.Ordinal))
                log.LogError("Marketplace fulfilment {Id}: a reminder could not be sent — {Error}", id, stage[6..]);
            else
                log.LogInformation("Marketplace fulfilment {Id}: day-{Day} {Stage} reminder sent", id, offset, stage);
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
