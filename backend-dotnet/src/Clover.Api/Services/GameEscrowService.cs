using System.Globalization;
using Clover.Api.Infrastructure;
using Clover.Core.Data;
using Dapper;
using Npgsql;

namespace Clover.Api.Services;

/// <summary>
/// The money side of a staked match: the hold that keeps a stake spendable by nobody, the settlement
/// that decides who is owed what, and the two on-chain transfers that make it true. Games Phase 5.
///
/// <para><b>The fact this whole class is shaped by:</b> this platform has no internal balance. A user's
/// money IS the on-chain balance of their own custodial wallet — the dashboard reads it from the chain,
/// so does the withdrawal path, so does the ticket path. There is no account to debit. So an escrow
/// here is two separate things: a <b>hold</b> while the match runs (nothing moves; a
/// <c>game_ledger.stake_lock</c> row makes the coin unspendable everywhere else), and <b>one on-chain
/// settlement</b> afterwards.</para>
///
/// <para><b>Only the loser's stake ever moves.</b> The winner's own stake never left their wallet, so
/// sending it out and back would burn two network fees to achieve nothing. The winner is owed
/// <c>pot − rake</c>; <c>stake</c> of that is already theirs, so only <c>stake − rake</c> has to arrive.
/// A staked match therefore costs exactly two transfers — and a VOIDED one costs zero, because nothing
/// ever moved.</para>
///
/// <para><b>The two legs are strictly ordered and the order is the safety property.</b> Collect from the
/// loser first, wait for the chain to confirm it, and only then pay the winner out of the escrow wallet.
/// Paying first would mean the platform funding a payout against a transfer that can still revert —
/// which is the same class of mistake as booking a deposit on its broadcast.</para>
///
/// <para><b>The arithmetic lives in Postgres, not here.</b> <c>claim_game_stakes</c>,
/// <c>settle_game_match</c> and <c>refund_game_match</c> hold the row locks, do the sums and assert the
/// per-match invariant <c>Σ(locks) = Σ(payout + rake + refund)</c> before returning. This class reads
/// balances (an HTTP call, which must never happen inside a transaction), calls those functions, and
/// moves coin. Where the two could disagree, Postgres wins.</para>
/// </summary>
public sealed class GameEscrowService(
    Db db,
    WalletServiceClient wallet,
    AlertsService alerts,
    NotificationService notifications,
    ILogger<GameEscrowService> log)
{
    /// <summary>
    /// The <c>platform_wallets</c> role that holds THIS GAME's stakes in transit and accrues its rake.
    ///
    /// <para>Derived from the game's slug rather than fixed, because "one wallet for all games" is a
    /// decision that can only be unmade by moving money. Backgammon is the first game, not the last; the
    /// day chess ships, the question "what did chess earn" has to have an answer that is not "it is
    /// mixed in with backgammon". A slug-derived role means a new game gets its own wallet with no
    /// migration and no change here — the <c>platform_wallets</c> CHECK matches the SHAPE
    /// <c>{slug}_wallet</c>, not a list.</para>
    /// </summary>
    public static string RoleFor(string gameSlug) => $"{gameSlug}_wallet";

    /* ═══════════════════════════ before the first roll ═══════════════════════════ */

    /// <summary>
    /// Can this player put this much on a board right now? Asked when they press "play for TRX", before
    /// they are put in a queue.
    ///
    /// <para><b>Advisory, and deliberately so.</b> The decision that matters is
    /// <c>claim_game_stakes</c> under both players' row locks; this one reads the chain over HTTP and
    /// cannot hold a lock while it does. Its job is to keep someone from waiting for an opponent they
    /// cannot afford to play — a refusal here is worth a clear message, and a pass here promises
    /// nothing.</para>
    ///
    /// <para>It subtracts the same three things the real claim does — the admin freeze, in-flight
    /// withdrawals and existing game holds — because a pre-check that used a laxer rule than the gate
    /// would tell people yes and then refuse them, which is worse than not asking.</para>
    /// </summary>
    public async Task AssertCanAffordAsync(Guid userId, long stakeSun, CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);

        var row = await conn.QuerySingleOrDefaultAsync<AffordRow>(new CommandDefinition("""
            select w.deposit_address as Address,
                   w.network         as Network,
                   coalesce(u.frozen_amount, 0) as FrozenSun,
                   public.game_escrow_hold_sun(u.id, w.network) as HeldSun,
                   (select coalesce(sum(t.amount), 0) from public.transactions t
                     where t.user_id = u.id and t.type = 'withdrawal' and t.network = w.network
                       and t.status <> 'failed' and t.created_at > now() - interval '180 seconds') as InFlightSun
              from public.users u
              join public.wallets w on w.user_id = u.id and w.is_active
                                   and w.network = public.active_network_dbvalue()
             where u.id = @userId
             limit 1
            """, new { userId }, cancellationToken: ct));

        if (row is null)
            throw new BadRequestException("You need a wallet on this network before you can play for a stake.");

        var feeReserve = ChainGas.For(row.Network).NativeFeeReserveSmallest;
        var balance = await ReadBalanceSunAsync(row.Address, row.Network, ct);
        var available = balance - row.InFlightSun - row.FrozenSun - row.HeldSun - feeReserve;

        if (available < stakeSun)
            throw new BadRequestException(
                $"You have {Math.Max(available, 0) / 1e6:0.##} TRX available to stake — this match needs {stakeSun / 1e6:0.##} TRX." +
                (row.HeldSun > 0 ? $" ({row.HeldSun / 1e6:0.##} TRX is held by a match you are already in.)" : ""));
    }

    private sealed class AffordRow
    {
        public string Address { get; init; } = "";
        public string Network { get; init; } = "";
        public long FrozenSun { get; init; }
        public long HeldSun { get; init; }
        public long InFlightSun { get; init; }
    }

    /// <summary>
    /// Everything the stake lock needs, gathered OUTSIDE any transaction: both players' wallets, both
    /// chain balances, and the escrow wallet the settlement will use.
    ///
    /// <para>Deliberately separate from <see cref="LockAsync"/> because every line of it is a network
    /// call, and a network hop holding a row lock blocks the other player's every action for as long as
    /// the chain is slow. Read first, then decide under the lock with what was read.</para>
    ///
    /// <para>The escrow wallet is resolved HERE, before a die is rolled, rather than at settlement.
    /// Discovering there is nowhere to send the money after someone has won is the worst possible moment
    /// to find out — so a staked match simply does not start until the destination exists.</para>
    /// </summary>
    public async Task<StakePreparation> PrepareAsync(Guid matchId, CancellationToken ct)
    {
        await using var conn = await db.OpenAsync(ct);

        var row = await conn.QuerySingleOrDefaultAsync<PrepRow>(new CommandDefinition("""
            select m.id                as MatchId,
                   m.stake_sun         as StakeSun,
                   m.network::text     as Network,
                   m.player_a          as PlayerA,
                   m.player_b          as PlayerB,
                   g.slug              as GameSlug,
                   wa.id               as WalletA,
                   wa.deposit_address  as AddressA,
                   wb.id               as WalletB,
                   wb.deposit_address  as AddressB
              from public.game_matches m
              join public.games g on g.id = m.game_id
              left join public.wallets wa on wa.user_id = m.player_a and wa.network = m.network::text and wa.is_active
              left join public.wallets wb on wb.user_id = m.player_b and wb.network = m.network::text and wb.is_active
             where m.id = @matchId
            """, new { matchId }, cancellationToken: ct));

        if (row is null) return StakePreparation.Refuse("This match no longer exists.");
        if (row.StakeSun == 0) return StakePreparation.Free();

        if (row.WalletA is null || row.WalletB is null || row.AddressA is null || row.AddressB is null)
            return StakePreparation.Refuse("A player has no wallet on this network yet, so the stake cannot be held.");

        var role = RoleFor(row.GameSlug);
        var escrow = await ResolveEscrowWalletAsync(conn, role, row.Network, ct);
        if (escrow is null)
        {
            // An operational gap, not a player's problem — and it is invisible until someone tries to
            // play for money, so it has to shout rather than fail quietly into a refused match.
            // Dedup per (game, network): two games missing their wallets are two separate ops tasks, and
            // coalescing them would let the second hide behind the first's acknowledged alert.
            await alerts.RaiseAsync(new RaiseAlert
            {
                Level = "crit", Category = "treasury", Title = $"No {row.GameSlug} wallet",
                Detail = $"A staked {row.GameSlug} match tried to start on {row.Network} but there is no active '{role}' row in platform_wallets. Staked play is refused until one is generated (admin → finance → wallets). Free play is unaffected.",
                Data = new { network = row.Network, match_id = matchId, game = row.GameSlug, role },
                DedupKey = $"game_wallet_missing_{row.GameSlug}_{row.Network}", Source = "games",
            }, ct);
            return StakePreparation.Refuse("Staked play is not available right now.");
        }

        // The fee reserve is counted against the player TWICE over the life of a match, and both are
        // real: the loser's own settlement transfer burns one, and the platform withholds one from the
        // winner's payout. Requiring it up front from both players is what stops a match ending in a
        // wallet that cannot afford to settle it.
        var feeReserve = ChainGas.For(row.Network).NativeFeeReserveSmallest;

        // Fail-CLOSED on a balance read, but not fatally. "We could not check" must never start a staked
        // match — and it must not destroy one either: a wallet-service blip is temporary, and the next
        // join retries this whole method. Unavailable leaves the match sitting at `matched`; Refused
        // cancels it. The difference is whether waiting could plausibly fix it.
        long balanceA, balanceB;
        try
        {
            balanceA = await ReadBalanceSunAsync(row.AddressA, row.Network, ct);
            balanceB = await ReadBalanceSunAsync(row.AddressB, row.Network, ct);
        }
        catch (AppException e)
        {
            log.LogWarning("Games: match {Match} could not read stake balances — {Message}", matchId, e.Message);
            return new StakePreparation { Outcome = StakeOutcome.Unavailable, Reason = "Balances could not be checked." };
        }

        return new StakePreparation
        {
            Outcome = StakeOutcome.Ready,
            StakeSun = row.StakeSun,
            Network = row.Network,
            FeeReserveSun = feeReserve,
            BalanceASun = balanceA,
            BalanceBSun = balanceB,
        };
    }

    /// <summary>
    /// Take both holds, inside the caller's transaction and under the match row lock it already holds.
    ///
    /// <para>Returns the database's verdict verbatim. The caller does not get to interpret "insufficient"
    /// as "close enough" — every outcome other than <c>ok</c> means no stake was locked and the match must
    /// not start.</para>
    /// </summary>
    public async Task<StakeClaim> LockAsync(
        NpgsqlConnection conn, NpgsqlTransaction tx, Guid matchId, StakePreparation prep,
        long dailyCapSun, CancellationToken ct)
    {
        var claim = await conn.QuerySingleAsync<StakeClaim>(new CommandDefinition("""
            select outcome      as Outcome,
                   blocked_user as BlockedUser,
                   available_a  as AvailableA,
                   available_b  as AvailableB
              from public.claim_game_stakes(@matchId, @stake, @balA, @balB, @fee, @cap)
            """, new
        {
            matchId,
            stake = prep.StakeSun,
            balA = prep.BalanceASun,
            balB = prep.BalanceBSun,
            fee = prep.FeeReserveSun,
            cap = dailyCapSun,
        }, tx, cancellationToken: ct));

        if (claim.Outcome is "ok" or "already_locked")
            log.LogInformation("Games: match {Match} stakes {Outcome} ({Stake} sun each)", matchId, claim.Outcome, prep.StakeSun);
        else
            log.LogWarning("Games: match {Match} stake lock refused — {Outcome} (user {User})", matchId, claim.Outcome, claim.BlockedUser);

        return claim;
    }

    /* ═══════════════════════════ when the game ends ═══════════════════════════ */

    /// <summary>
    /// Book a finished staked match, inside the SAME transaction that wrote the final ply and flipped
    /// the match to <c>finished</c>. That is the whole answer to "what if we crash between ending the
    /// game and settling it": there is no between.
    ///
    /// <para>Free play returns <c>free_play</c> and does nothing, which is why the caller can invoke this
    /// unconditionally on every finish rather than remembering to ask first.</para>
    /// </summary>
    public async Task<SettlementResult> SettleAsync(
        NpgsqlConnection conn, NpgsqlTransaction tx, Guid matchId, Guid winnerId, CancellationToken ct)
    {
        var result = await conn.QuerySingleAsync<SettlementResult>(new CommandDefinition("""
            select outcome      as Outcome,
                   pot_sun      as PotSun,
                   rake_sun     as RakeSun,
                   payout_sun   as PayoutSun,
                   transfer_sun as TransferSun
              from public.settle_game_match(@matchId, @winnerId)
            """, new { matchId, winnerId }, tx, cancellationToken: ct));

        if (result.Outcome == "settled")
            log.LogInformation("Games: match {Match} settled — pot {Pot}, rake {Rake}, winner owed {Payout} ({Transfer} to move)",
                matchId, result.PotSun, result.RakeSun, result.PayoutSun, result.TransferSun);
        else if (result.Outcome is not ("free_play" or "already_settled"))
            log.LogError("Games: match {Match} could NOT be settled — {Outcome}. The winner is owed money nobody has booked.",
                matchId, result.Outcome);

        return result;
    }

    /// <summary>
    /// No result stands: give both stakes back. Costs nothing on-chain — the coin never left either
    /// wallet — so this is two ledger rows, two released holds, and the match is done.
    /// </summary>
    /// <remarks>
    /// Phase 6 moved the money and the status into ONE database function, <c>void_game_match</c>, so
    /// the admin panel's approval workflow and this service cannot drift apart about what voiding
    /// means. Two languages hand-writing settlement is how they end up disagreeing about a balance.
    /// </remarks>
    public async Task<string> RefundAsync(Guid matchId, string reason, CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);
        var outcome = await conn.ExecuteScalarAsync<string>(new CommandDefinition(
            "select outcome from public.void_game_match(@matchId, @reason)",
            new { matchId, reason }, cancellationToken: ct)) ?? "unknown";

        log.LogInformation("Games: match {Match} voided and refunded — {Outcome} ({Reason})", matchId, outcome, reason);
        return outcome;
    }

    /// <summary>
    /// Cancel challenges nobody took and matches claimed but never opened. Both are provably stake-free
    /// — the escrow is locked in the transaction that deals the board, so a match that never dealt never
    /// held anything, and the function refuses to touch one that somehow did.
    /// </summary>
    public async Task<(int Open, int Matched)> ExpireStaleAsync(int openSeconds, int matchedSeconds, CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);
        var row = await conn.QuerySingleAsync<(int CancelledOpen, int CancelledMatched)>(new CommandDefinition(
            "select cancelled_open, cancelled_matched from public.expire_stale_game_matches(@open, @matched)",
            new { open = openSeconds, matched = matchedSeconds }, cancellationToken: ct));

        if (row.CancelledOpen + row.CancelledMatched > 0)
            log.LogInformation("Games: expired {Open} untaken challenge(s) and {Matched} unopened match(es)",
                row.CancelledOpen, row.CancelledMatched);
        return (row.CancelledOpen, row.CancelledMatched);
    }

    /// <summary>Read the fair-play knobs. Defaults mirror the Phase 0 seed, field by field.</summary>
    public async Task<(int OpenSeconds, int MatchedSeconds)> ReadStaleKnobsAsync(CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);
        var json = await conn.ExecuteScalarAsync<string?>(new CommandDefinition(
            "select value::text from public.platform_settings where key = 'games_settings'", cancellationToken: ct));
        if (string.IsNullOrWhiteSpace(json)) return (900, 300);
        try
        {
            using var doc = System.Text.Json.JsonDocument.Parse(json);
            var open = doc.RootElement.TryGetProperty("matchmaking", out var mm)
                    && mm.TryGetProperty("challenge_expiry_seconds", out var ce) && ce.TryGetInt32(out var cev) ? cev : 900;
            var matched = doc.RootElement.TryGetProperty("abandon_matched_seconds", out var am)
                    && am.TryGetInt32(out var amv) ? amv : 300;
            return (open > 0 ? open : 900, matched > 0 ? matched : 300);
        }
        catch (System.Text.Json.JsonException)
        {
            return (900, 300);
        }
    }

    /* ═══════════════════════════ the on-chain legs ═══════════════════════════ */

    /// <summary>
    /// Matches whose accounting is decided but whose coin has not provably landed. Drives the sweeper.
    /// The partial index <c>idx_game_matches_settling</c> is on exactly this predicate.
    /// </summary>
    public async Task<IReadOnlyList<SettlingMatch>> ListDisbursableAsync(CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);
        return (await conn.QueryAsync<SettlingMatch>(new CommandDefinition("""
            select m.id              as MatchId,
                   m.network::text   as Network,
                   m.stake_sun       as StakeSun,
                   m.rake_sun        as RakeSun,
                   m.winner          as WinnerId,
                   g.slug            as GameSlug,
                   case when m.winner = m.player_a then m.player_b else m.player_a end as LoserId,
                   m.collect_tx_id   as CollectTxId,
                   m.payout_tx_id    as PayoutTxId,
                   ct.status::text   as CollectStatus,
                   pt.status::text   as PayoutStatus
              from public.game_matches m
              join public.games g on g.id = m.game_id
              left join public.transactions ct on ct.id = m.collect_tx_id
              left join public.transactions pt on pt.id = m.payout_tx_id
             where m.stake_sun > 0 and m.settled_at is not null and m.disbursed_at is null
               and m.winner is not null
             order by m.settled_at
             limit 50
            """, cancellationToken: ct))).ToList();
    }

    /// <summary>
    /// Move one match one step closer to done. Called by the sweeper; safe to call repeatedly, and it
    /// does at most ONE transfer per call so a failure is always attributable to a single leg.
    /// </summary>
    public async Task DisburseAsync(SettlingMatch m, CancellationToken ct)
    {
        // Leg 1 — collect the loser's stake into the escrow wallet.
        if (m.CollectTxId is null)
        {
            await CollectAsync(m, ct);
            return;
        }
        // Not yet confirmed: the reconciler owns it. Doing anything here would be racing the chain.
        if (m.CollectStatus != "completed") return;

        // Leg 2 — pay the winner out of the escrow wallet, which now provably holds the stake.
        if (m.PayoutTxId is null)
        {
            await PayWinnerAsync(m, ct);
            return;
        }
        // Both legs sent; the reconciler stamps disbursed_at when the payout confirms.
    }

    /// <summary>
    /// Leg 1. The loser's own wallet sends the stake to the escrow wallet.
    ///
    /// <para><b>The ledger row is written BEFORE the transfer and is the gate.</b> Inserting it inside
    /// the row lock and pointing <c>collect_tx_id</c> at it means a second sweeper tick — or a restart
    /// mid-transfer — finds the leg already claimed and sends nothing. A row with no hash is the
    /// "we sent something and lost the reply" state, and it is alerted rather than retried: re-sending
    /// a transfer that may have landed is how a loser pays their stake twice.</para>
    /// </summary>
    private async Task CollectAsync(SettlingMatch m, CancellationToken ct)
    {
        await using var conn = await db.OpenAsync(ct);

        var wallets = await conn.QuerySingleOrDefaultAsync<LegWallets>(new CommandDefinition("""
            select lw.id              as FromWalletId,
                   lw.deposit_address as FromAddress,
                   pw.address         as ToAddress
              from public.wallets lw
              cross join lateral (
                select address from public.platform_wallets
                 where role = @role and network = @network and is_active limit 1
              ) pw
             where lw.user_id = @loser and lw.network = @network and lw.is_active
             limit 1
            """, new { loser = m.LoserId, network = m.Network, role = RoleFor(m.GameSlug) }, cancellationToken: ct));

        if (wallets is null)
        {
            await AlertStuckAsync(m, $"the loser's wallet or the {m.GameSlug} wallet could not be resolved", ct);
            return;
        }

        Guid txId;
        await using (var tx = await conn.BeginTransactionAsync(ct))
        {
            // Re-read under the lock: the claim is the conditional UPDATE, never the SELECT that got us
            // here. Two sweeper ticks that overlap must not both send.
            var claimed = await conn.ExecuteScalarAsync<Guid?>(new CommandDefinition("""
                select collect_tx_id from public.game_matches where id = @id for update
                """, new { id = m.MatchId }, tx, cancellationToken: ct));
            if (claimed is not null) { await tx.RollbackAsync(ct); return; }

            txId = await conn.QuerySingleAsync<Guid>(new CommandDefinition("""
                insert into public.transactions
                  (user_id, wallet_id, type, status, amount, currency, network, from_address, to_address, tx_hash, note)
                values
                  (@user, @wallet, 'game_stake'::tx_type, 'pending'::tx_status, @amount, @currency, @network,
                   @from, @to, null, @note)
                returning id
                """, new
            {
                user = m.LoserId, wallet = wallets.FromWalletId, amount = m.StakeSun,
                currency = "TRX", network = m.Network, from = wallets.FromAddress, to = wallets.ToAddress,
                note = "Backgammon stake — match lost",
            }, tx, cancellationToken: ct));

            await conn.ExecuteAsync(new CommandDefinition(
                "update public.game_matches set collect_tx_id = @txId where id = @id",
                new { txId, id = m.MatchId }, tx, cancellationToken: ct));
            await conn.ExecuteAsync(new CommandDefinition("""
                update public.game_ledger set transaction_id = @txId
                 where match_id = @id and kind = 'stake_lock' and user_id = @loser
                """, new { txId, id = m.MatchId, loser = m.LoserId }, tx, cancellationToken: ct));

            await tx.CommitAsync(ct);
        }

        await SendAsync(conn, txId, m, "collect", () => wallet.WalletCallAsync("/transfer/trx", new
        {
            from_wallet_id = wallets.FromWalletId.ToString(),
            from_wallet_address = wallets.FromAddress,
            to_address = wallets.ToAddress,
            amount_smallest = m.StakeSun.ToString(CultureInfo.InvariantCulture),
            network = m.Network,
            accept_unconfirmed = true,
        }, ct), ct);
    }

    /// <summary>
    /// Leg 2. The escrow wallet pays the winner what actually has to move: <c>stake − rake</c>, less the
    /// network fee reserve the escrow wallet burns to send it. The winner's own stake is not in this
    /// number because it never left their wallet — they end up with <c>pot − rake − fee</c> in total,
    /// which is what the ledger says they are owed.
    /// </summary>
    private async Task PayWinnerAsync(SettlingMatch m, CancellationToken ct)
    {
        await using var conn = await db.OpenAsync(ct);

        var wallets = await conn.QuerySingleOrDefaultAsync<LegWallets>(new CommandDefinition("""
            select pw.wallet_id       as FromWalletId,
                   pw.address         as FromAddress,
                   ww.deposit_address as ToAddress,
                   ww.id              as ToWalletId
              from public.platform_wallets pw
              cross join lateral (
                select id, deposit_address from public.wallets
                 where user_id = @winner and network = @network and is_active limit 1
              ) ww
             where pw.role = @role and pw.network = @network and pw.is_active
             limit 1
            """, new { winner = m.WinnerId, network = m.Network, role = RoleFor(m.GameSlug) }, cancellationToken: ct));

        if (wallets is null || wallets.ToWalletId is null)
        {
            await AlertStuckAsync(m, $"the winner's wallet or the {m.GameSlug} wallet could not be resolved", ct);
            return;
        }

        var feeReserve = ChainGas.For(m.Network).NativeFeeReserveSmallest;
        var send = m.StakeSun - m.RakeSun - feeReserve;
        if (send <= 0)
        {
            // Structurally unreachable at the configured minimum stake — rake is capped at 20% of the pot
            // (= 40% of a stake), so send is always ≥ 0.6 × stake. Checked anyway, because the day someone
            // lowers min_stake_sun this is the difference between a refused transfer and a negative one.
            await AlertStuckAsync(m, $"the payable amount ({send} sun) is not above the network fee reserve", ct);
            return;
        }

        Guid txId;
        await using (var tx = await conn.BeginTransactionAsync(ct))
        {
            var row = await conn.QuerySingleOrDefaultAsync<(Guid? PayoutTxId, string? CollectStatus)>(new CommandDefinition("""
                select m.payout_tx_id, ct.status::text
                  from public.game_matches m
                  left join public.transactions ct on ct.id = m.collect_tx_id
                 where m.id = @id for update of m
                """, new { id = m.MatchId }, tx, cancellationToken: ct));
            // Both conditions re-checked under the lock. The collect status especially: everything about
            // this leg's safety rests on the stake provably being IN the escrow wallet already.
            if (row.PayoutTxId is not null || row.CollectStatus != "completed") { await tx.RollbackAsync(ct); return; }

            txId = await conn.QuerySingleAsync<Guid>(new CommandDefinition("""
                insert into public.transactions
                  (user_id, wallet_id, type, status, amount, currency, network, from_address, to_address, tx_hash, note)
                values
                  (@user, @wallet, 'game_payout'::tx_type, 'pending'::tx_status, @amount, @currency, @network,
                   @from, @to, null, @note)
                returning id
                """, new
            {
                user = m.WinnerId, wallet = wallets.ToWalletId, amount = send,
                currency = "TRX", network = m.Network, from = wallets.FromAddress, to = wallets.ToAddress,
                note = "Backgammon winnings",
            }, tx, cancellationToken: ct));

            await conn.ExecuteAsync(new CommandDefinition(
                "update public.game_matches set payout_tx_id = @txId where id = @id",
                new { txId, id = m.MatchId }, tx, cancellationToken: ct));
            await conn.ExecuteAsync(new CommandDefinition("""
                update public.game_ledger set transaction_id = @txId
                 where match_id = @id and kind = 'payout'
                """, new { txId, id = m.MatchId }, tx, cancellationToken: ct));

            await tx.CommitAsync(ct);
        }

        await SendAsync(conn, txId, m, "payout", () => wallet.TreasuryPostAsync("/transfer/trx", new
        {
            from_wallet_id = wallets.FromWalletId?.ToString(),
            from_wallet_address = wallets.FromAddress,
            to_address = wallets.ToAddress,
            amount_smallest = send.ToString(CultureInfo.InvariantCulture),
            network = m.Network,
            accept_unconfirmed = true,
        }, ct), ct);
    }

    /// <summary>
    /// Broadcast one leg and record what came back. Shared because the three outcomes must be handled
    /// identically for both legs, and the one that matters is the middle one:
    ///
    /// <list type="bullet">
    /// <item>a hash → the row becomes <c>confirming</c> and the reconciler owns it;</item>
    /// <item>a definite rejection → the row is <c>failed</c> and the claim is released, so a later tick
    /// can build a genuinely new transfer (nothing moved, so that is safe);</item>
    /// <item><b>no answer at all</b> → the row stays <c>pending</c> with no hash and a human is told. It
    /// is NOT released, because "we did not hear back" is not "it did not happen", and the difference
    /// between those two is somebody's stake.</item>
    /// </list>
    /// </summary>
    private async Task SendAsync(
        NpgsqlConnection conn, Guid txId, SettlingMatch m, string leg, Func<Task<string?>> send, CancellationToken ct)
    {
        string? hash;
        try
        {
            hash = await send();
        }
        catch (BadRequestException e)
        {
            // The wallet service ANSWERED and refused: nothing was signed, nothing moved.
            await conn.ExecuteAsync(new CommandDefinition(
                "update public.transactions set status = 'failed'::tx_status where id = @txId and status = 'pending'::tx_status",
                new { txId }, cancellationToken: ct));
            await conn.ExecuteAsync(new CommandDefinition($"""
                update public.game_matches set {(leg == "collect" ? "collect_tx_id" : "payout_tx_id")} = null
                 where id = @id
                """, new { id = m.MatchId }, cancellationToken: ct));
            log.LogError("Games: match {Match} {Leg} leg refused by the wallet service — will retry: {Message}", m.MatchId, leg, e.Message);
            await AlertStuckAsync(m, $"the {leg} transfer was refused: {e.Message}", ct);
            return;
        }
        catch (WalletAmbiguousException amb) when (amb.TxHash is not null)
        {
            hash = amb.TxHash;
            log.LogWarning("Games: match {Match} {Leg} leg — ambiguous broadcast with a known hash {Hash}", m.MatchId, leg, hash);
        }
        catch (Exception e)
        {
            log.LogError(e, "Games: match {Match} {Leg} leg outcome UNKNOWN — holding, not retrying", m.MatchId, leg);
            await AlertStuckAsync(m, $"the {leg} transfer's outcome is unknown — it may or may not have been broadcast", ct);
            return;
        }

        if (string.IsNullOrEmpty(hash))
        {
            await AlertStuckAsync(m, $"the {leg} transfer returned no hash", ct);
            return;
        }

        await conn.ExecuteAsync(new CommandDefinition("""
            update public.transactions set tx_hash = @hash, status = 'confirming'::tx_status
             where id = @txId and status = 'pending'::tx_status
            """, new { txId, hash }, cancellationToken: ct));

        log.LogInformation("Games: match {Match} {Leg} leg broadcast — tx {Hash} (awaiting confirmation)", m.MatchId, leg, hash);
    }

    /* ═══════════════════════════ the chain's verdict ═══════════════════════════ */

    /// <summary>
    /// Resolve every in-flight game transfer against the chain. Separate from
    /// <see cref="DrawService.ReconcileConfirmingPayoutsAsync"/> — which explicitly excludes these two
    /// types — because a money path should have exactly one owner, and the follow-up work here (release
    /// the loser's hold, unlock the second leg) is nothing the lottery reconciler knows about.
    /// </summary>
    public async Task<object> ReconcileAsync(CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);

        var rows = (await conn.QueryAsync<GameTx>(new CommandDefinition("""
            select t.id as Id, t.tx_hash as TxHash, t.type::text as TxType, t.network as Network,
                   t.amount as Amount, t.created_at as CreatedAt,
                   -- the payout row's owner IS the winner; carried so the confirmation can tell them
                   t.user_id as UserId,
                   m.id as MatchId
              from public.transactions t
              join public.game_matches m
                on m.collect_tx_id = t.id or m.payout_tx_id = t.id
             where t.status = 'confirming'::tx_status and t.tx_hash is not null
               and t.type in ('game_stake'::tx_type, 'game_payout'::tx_type)
             order by t.created_at
             limit 100
            """, cancellationToken: ct))).ToList();
        if (rows.Count == 0) return new { checked_count = 0 };

        int confirmed = 0, reverted = 0, pending = 0, unknown = 0;
        foreach (var tx in rows)
        {
            try
            {
                var outcome = await wallet.GetTransactionOutcomeAsync(tx.TxHash!, tx.Network, ct);
                // null is NOT Pending: it means we could not ask. Acting on it would either strand a
                // healthy transfer or re-send a landed one.
                if (outcome is null) { unknown++; continue; }

                switch (outcome)
                {
                    case TxOutcome.Success:
                        await ConfirmAsync(conn, tx, ct);
                        confirmed++;
                        break;
                    case TxOutcome.Reverted:
                        await RevertAsync(conn, tx, ct);
                        reverted++;
                        break;
                    default:
                        pending++;
                        break;
                }
            }
            catch (Exception e)
            {
                log.LogError(e, "Games: reconcile failed for tx {Id} ({Hash})", tx.Id, tx.TxHash);
            }
        }

        log.LogInformation("Games settlement reconcile: {Confirmed} confirmed, {Reverted} reverted, {Pending} pending, {Unknown} unanswered (of {Total})",
            confirmed, reverted, pending, unknown, rows.Count);
        return new { checked_count = rows.Count, confirmed, reverted, still_pending = pending, unknown };
    }

    /// <summary>
    /// The chain says the coin moved.
    ///
    /// <para>For the COLLECT leg this is the moment — and the only correct moment — to release the
    /// loser's hold. Until the transfer is in a block their chain balance still shows the stake, so
    /// releasing any earlier would let them spend the same coin twice; releasing later would strand
    /// money they no longer have. The hold's job ends exactly where the chain's record begins.</para>
    /// </summary>
    private async Task ConfirmAsync(NpgsqlConnection conn, GameTx tx, CancellationToken ct)
    {
        await using var dbTx = await conn.BeginTransactionAsync(ct);

        var moved = await conn.ExecuteAsync(new CommandDefinition("""
            update public.transactions set status = 'completed'::tx_status, confirmed_at = now()
             where id = @id and status = 'confirming'::tx_status
            """, new { id = tx.Id }, dbTx, cancellationToken: ct));
        if (moved == 0) { await dbTx.RollbackAsync(ct); return; }

        if (tx.TxType == "game_stake")
        {
            await conn.ExecuteAsync(new CommandDefinition("""
                update public.game_ledger set released_at = now(), note = 'Stake collected on-chain'
                 where match_id = @matchId and kind = 'stake_lock' and released_at is null
                """, new { tx.MatchId }, dbTx, cancellationToken: ct));
        }
        else
        {
            await conn.ExecuteAsync(new CommandDefinition(
                "update public.game_matches set disbursed_at = now() where id = @matchId and disbursed_at is null",
                new { tx.MatchId }, dbTx, cancellationToken: ct));
        }

        await dbTx.CommitAsync(ct);
        log.LogInformation("Games: match {Match} {Type} confirmed on-chain ({Hash})", tx.MatchId, tx.TxType, tx.TxHash);

        // The one message that means the coin is actually theirs. Deliberately here — at the CONFIRMATION
        // — and not where the result was booked: this codebase has already paid once for treating a
        // broadcast as a settlement, and "you won" and "the money arrived" are two different facts.
        if (tx.TxType != "game_stake" && tx.UserId is { } winner)
        {
            try
            {
                await notifications.NotifyGamePayoutPaidAsync(
                    winner.ToString(), tx.Amount, tx.TxHash ?? "", tx.MatchId.ToString(), ct);
            }
            catch (Exception) { /* a courtesy must never break a settlement */ }
        }
    }

    /// <summary>
    /// The chain says it was mined and FAILED: the coin never moved. Release the leg's claim so a later
    /// tick builds a brand-new transfer, and say so loudly — a settlement that silently retries forever
    /// is indistinguishable from one that is working.
    /// </summary>
    private async Task RevertAsync(NpgsqlConnection conn, GameTx tx, CancellationToken ct)
    {
        await using var dbTx = await conn.BeginTransactionAsync(ct);

        var moved = await conn.ExecuteAsync(new CommandDefinition("""
            update public.transactions set status = 'failed'::tx_status, confirmed_at = null
             where id = @id and status = 'confirming'::tx_status
            """, new { id = tx.Id }, dbTx, cancellationToken: ct));
        if (moved == 0) { await dbTx.RollbackAsync(ct); return; }

        await conn.ExecuteAsync(new CommandDefinition($"""
            update public.game_matches
               set {(tx.TxType == "game_stake" ? "collect_tx_id" : "payout_tx_id")} = null
             where id = @matchId
            """, new { tx.MatchId }, dbTx, cancellationToken: ct));

        await dbTx.CommitAsync(ct);

        await alerts.RaiseAsync(new RaiseAlert
        {
            Level = "crit", Category = "payout", Title = "Game settlement transfer reverted",
            Detail = $"The {tx.TxType} transfer {tx.TxHash} for backgammon match {tx.MatchId} was mined but FAILED, so the coin never moved. The leg has been released and will be retried with a new transfer — nothing was paid twice, and nothing was lost.",
            Data = new { match_id = tx.MatchId, tx_hash = tx.TxHash, amount = tx.Amount, type = tx.TxType },
            DedupKey = $"game_settlement_reverted_{tx.TxHash}", Source = "games",
        }, ct);
    }

    /* ═══════════════════════════ helpers ═══════════════════════════ */

    /// <summary>
    /// A wallet's native balance, in sun, as the chain reports it. Throws when the wallet service cannot
    /// answer — see <see cref="PrepareAsync"/> for why that is the right direction to fail.
    /// </summary>
    private async Task<long> ReadBalanceSunAsync(string address, string network, CancellationToken ct)
    {
        /*
         * 🩸 **This asked the wrong endpoint, and it 400'd every single time.**
         *
         * It called `/transfer/check-balance` with `required_usdt = 0`, reasoning that a threshold of
         * zero asks for the balance without asserting an amount. That is a sound intention and an
         * impossible request: the Go handler binds that field `required,gt=0`, and in Go's validator
         * `required` on a float64 means "not the zero value" — so 0 is precisely the one number it
         * refuses. Every staked match died at the pre-flight with
         * `Field validation for 'RequiredUSDT' failed on the 'required' tag`, which is why staked play
         * has never once started.
         *
         * The endpoint that answers "what is this wallet's balance" is the balance endpoint. The STRICT
         * variant, because a wallet service that cannot answer must not read as a zero balance — that
         * would turn an outage into "you cannot afford this", which is a lie about the player's money.
         */
        var balance = await wallet.GetTreasuryBalanceStrictAsync(address, network, ct);
        return (long)Math.Round(balance.Trx * 1_000_000d, MidpointRounding.ToZero);
    }

    private static Task<string?> ResolveEscrowWalletAsync(NpgsqlConnection conn, string role, string network, CancellationToken ct)
        => conn.ExecuteScalarAsync<string?>(new CommandDefinition(
            "select address from public.platform_wallets where role = @role and network = @network and is_active limit 1",
            new { role, network }, cancellationToken: ct));

    private Task AlertStuckAsync(SettlingMatch m, string why, CancellationToken ct)
        => alerts.RaiseAsync(new RaiseAlert
        {
            Level = "crit", Category = "payout", Title = "Game settlement stuck",
            Detail = $"Backgammon match {m.MatchId} is settled in the ledger but its coin cannot be moved: {why}. The winner is owed {(m.StakeSun * 2 - m.RakeSun) / 1e6:0.######} TRX and the loser's stake is still held, so nothing is lost — but it will not resolve itself.",
            Data = new { match_id = m.MatchId, network = m.Network, stake_sun = m.StakeSun, rake_sun = m.RakeSun },
            DedupKey = $"game_settlement_stuck_{m.MatchId}", Source = "games",
        }, ct);

    /* ═══════════════════════════ row shapes ═══════════════════════════ */

    private sealed class PrepRow
    {
        public Guid MatchId { get; init; }
        public long StakeSun { get; init; }
        public string Network { get; init; } = "";
        public string GameSlug { get; init; } = "";
        public Guid PlayerA { get; init; }
        public Guid? PlayerB { get; init; }
        public Guid? WalletA { get; init; }
        public string? AddressA { get; init; }
        public Guid? WalletB { get; init; }
        public string? AddressB { get; init; }
    }

    private sealed class LegWallets
    {
        public Guid? FromWalletId { get; init; }
        public string FromAddress { get; init; } = "";
        public string ToAddress { get; init; } = "";
        public Guid? ToWalletId { get; init; }
    }

    private sealed class GameTx
    {
        public Guid Id { get; init; }
        public string? TxHash { get; init; }
        public string TxType { get; init; } = "";
        public string? Network { get; init; }
        public long Amount { get; init; }
        public DateTime CreatedAt { get; init; }
        public Guid MatchId { get; init; }
        /// <summary>Whose transaction this is. On a payout row that is the winner.</summary>
        public Guid? UserId { get; init; }
    }
}

/// <summary>What a staked match needs before it can start, or why it cannot.</summary>
public sealed record StakePreparation
{
    public required StakeOutcome Outcome { get; init; }
    public long StakeSun { get; init; }
    public string Network { get; init; } = "";
    public long FeeReserveSun { get; init; }
    public long BalanceASun { get; init; }
    public long BalanceBSun { get; init; }
    public string? Reason { get; init; }

    public static StakePreparation Free() => new() { Outcome = StakeOutcome.FreePlay };
    public static StakePreparation Refuse(string reason) => new() { Outcome = StakeOutcome.Refused, Reason = reason };
}

/// <summary>
/// <c>Refused</c> and <c>Unavailable</c> are not the same answer and must not be handled the same way:
/// a refusal is a fact about this match that waiting will not change (no wallet, nowhere to send the
/// rake), so the match is cancelled and the players are told; unavailability is a fact about right now
/// (the wallet service did not answer), so the match is left alone and the next join tries again.
/// Collapsing the two would either destroy matches over a blip or leave people waiting forever at a
/// board that can never deal.
/// </summary>
public enum StakeOutcome { Ready, FreePlay, Refused, Unavailable }

/// <summary>The database's verdict on a stake lock. Anything but <c>ok</c> means nothing was locked.</summary>
public sealed class StakeClaim
{
    public string Outcome { get; init; } = "";
    public Guid? BlockedUser { get; init; }
    public long AvailableA { get; init; }
    public long AvailableB { get; init; }

    public bool Locked => Outcome is "ok" or "already_locked";

    /// <summary>What the players are told. Deliberately vague about WHICH of them is short: the two are
    /// strangers matched by a queue, and "your opponent cannot afford this" is nobody's business.</summary>
    public string Message(long stakeSun) => Outcome switch
    {
        "insufficient" => $"This match needs {stakeSun / 1e6:0.##} TRX available from both players, and one of you is short.",
        "daily_cap" => "One of you has reached the daily staking limit.",
        "account_blocked" => "This match cannot be played for a stake right now.",
        "free_play" => "This is a free match.",
        _ => "The stake for this match could not be held, so it was not started.",
    };
}

public sealed class SettlementResult
{
    public string Outcome { get; init; } = "";
    public long PotSun { get; init; }
    public long RakeSun { get; init; }
    public long PayoutSun { get; init; }
    /// <summary>What actually has to move on-chain: <c>stake − rake</c>. The rest of the payout is the
    /// winner's own stake, which never left their wallet.</summary>
    public long TransferSun { get; init; }
}

/// <summary>A settled match whose coin has not provably landed yet.</summary>
public sealed class SettlingMatch
{
    public Guid MatchId { get; init; }
    public string Network { get; init; } = "";
    /// <summary>Which game this match belongs to — decides WHICH wallet's money this is.</summary>
    public string GameSlug { get; init; } = "";
    public long StakeSun { get; init; }
    public long RakeSun { get; init; }
    public Guid WinnerId { get; init; }
    public Guid LoserId { get; init; }
    public Guid? CollectTxId { get; init; }
    public Guid? PayoutTxId { get; init; }
    public string? CollectStatus { get; init; }
    public string? PayoutStatus { get; init; }
}
