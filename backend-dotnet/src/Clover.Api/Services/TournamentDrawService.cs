using System.Text.Json;
using Clover.Api.Infrastructure;
using Clover.Core.Data;
using Clover.Core.Games;
using Dapper;

namespace Clover.Api.Services;

/// <summary>
/// Sealing a tournament and drawing its bracket, provably fairly. Tournaments Phase 2.
///
/// <para>Two steps that must be separated in TIME, and that is the whole mechanism:</para>
/// <list type="number">
///   <item><b>Seal</b> — registration closes. A secret seed is generated, its hash is published, the
///     field is hashed so nobody can be added or removed, and a TRON block height that <b>has not
///     been produced</b> is chosen. From this moment the platform is bound to one bracket it cannot
///     yet compute.</item>
///   <item><b>Draw</b> — once that block exists, its hash is folded in and the permutation falls out.
///     Anyone can recompute it from public data.</item>
/// </list>
///
/// <para>Sealing and drawing in one call would destroy the guarantee: the point of committing to a
/// FUTURE block is that the server cannot generate a thousand seeds, look at the bracket each one
/// produces, and keep the friendliest. <see cref="DrawAsync"/> therefore refuses while the block is
/// not final, and says so, rather than reaching for a block it can already see.</para>
///
/// <para>The arithmetic itself lives in <see cref="TournamentDraw"/> — pure, and mirrored in
/// <c>webapp/lib/games/tournament-verify.ts</c>. Nothing in this file may derive a pairing on its own.</para>
/// </summary>
public sealed class TournamentDrawService(Db db, TronBeaconClient beacon, ILogger<TournamentDrawService> logger)
{
    /// <summary>
    /// How far ahead the beacon height is chosen. TRON produces a block every ~3 s, so 20 blocks is
    /// about a minute — long enough that the height is genuinely unproduced when it is committed to,
    /// short enough that a live one-sitting tournament is not left waiting.
    /// </summary>
    private const int BeaconOffsetBlocks = 20;

    /* ═══════════════════════════════ seal ═══════════════════════════════ */

    /// <summary>
    /// Close registration and commit. Below <c>min_players</c> this cancels and releases the field
    /// instead — the target-based-lottery shape, and the only branch where a tournament ends here.
    ///
    /// <para>Everything happens under a row lock, for the same reason registration does: the field
    /// being hashed must not change between the count and the commitment, or the published
    /// <c>entries_hash</c> would describe a field that never played.</para>
    ///
    /// <para><paramref name="userId"/> is <b>null for the sweeper</b> (Tournaments Phase 3), which
    /// seals at the registration deadline whether or not the host is awake. Null cannot arrive from
    /// outside this process — the route requires authentication and passes the caller's own id — so
    /// "no user" unambiguously means "the platform's own clock", and it is authorized by construction
    /// rather than by a role lookup that would have to invent a service account.</para>
    /// </summary>
    public async Task<string> SealAsync(string? userId, Guid id, CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);

        var system = userId is null;

        // Resolved from the DATABASE, not from the JWT's `clover:role` claim. The claim comes out of
        // Supabase user_metadata and is only as fresh as the token: a demoted admin carries it until
        // their session refreshes. For a read that is tolerable; for "may this person seal somebody
        // else's tournament" it is not.
        var isAdmin = !system && await conn.ExecuteScalarAsync<bool>(new CommandDefinition(
            "select coalesce((select u.role::text = 'admin' from public.users u where u.id = @userId::uuid), false)",
            new { userId }, cancellationToken: ct));

        // 🚨 The beacon is read BEFORE the transaction opens, deliberately. It is a network call to
        // TronGrid that can take seconds or hang; holding a row lock across it would block every
        // registration on this tournament for the duration. The height it returns only gets more
        // conservative if the chain moves on while we take the lock — a height further in the future
        // is still a height nobody has mined, which is all the guarantee requires.
        var network = await conn.ExecuteScalarAsync<string?>(new CommandDefinition(
            "select network::text from public.game_tournaments where id = @id", new { id }, cancellationToken: ct));
        if (network is null) throw new NotFoundException("Tournament not found");

        var head = await beacon.GetHeadNumberAsync(network, ct);
        if (head is null)
            throw new ConflictException($"The chain beacon is unreachable on {network} — sealing will retry.");
        var beaconHeight = head.Value + BeaconOffsetBlocks;

        await using var tx = await conn.BeginTransactionAsync(ct);

        var t = await conn.QuerySingleOrDefaultAsync<SealRow>(new CommandDefinition("""
            -- 🩸 ALIASED, and this is where the lesson was paid for. Dapper does not strip
            -- underscores unless DefaultTypeMap.MatchNamesWithUnderscores is set, and this project
            -- does not set it: `t.min_players` arrived as 0, so the undersubscribed branch below
            -- was DEAD — a two-player field against a minimum of four sealed and drew instead of
            -- cancelling and refunding. A green build and 1000 unit tests walked past it; a live
            -- run with a real tournament found it in one tick.
            select t.id                as Id,
                   t.status            as Status,
                   t.creator_id::text  as CreatorId,
                   t.min_players       as MinPlayers,
                   t.capacity          as Capacity
              from public.game_tournaments t
             where t.id = @id
             for update
            """, new { id }, tx, cancellationToken: ct));

        if (t is null) throw new NotFoundException("Tournament not found");
        if (!system && !isAdmin && !string.Equals(t.CreatorId, userId, StringComparison.OrdinalIgnoreCase))
            throw new NotFoundException("Tournament not found");   // never 403 — see TournamentService
        if (t.Status != "registration")
            throw new ConflictException(t.Status == "draft"
                ? "This tournament has not been published yet."
                : "This tournament has already been sealed.");

        // The field, in the canonical order the hash commits to. Only `confirmed` is in the field: an
        // entry still paying is money not yet proven and must never occupy a seat.
        var entrants = (await conn.QueryAsync<string>(new CommandDefinition("""
            select e.user_id::text from public.game_tournament_entries e
             where e.tournament_id = @id and e.status = 'confirmed'
             order by e.user_id
            """, new { id }, tx, cancellationToken: ct))).ToList();

        if (entrants.Count < t.MinPlayers)
        {
            // Undersubscribed. Release the field BEFORE flipping the tournament, so a failure between
            // the two can never leave a cancelled tournament with entrants who still believe they are in.
            await conn.ExecuteAsync(new CommandDefinition("""
                update public.game_tournament_entries
                   set status = 'refunded', refunded_at = now()
                 where tournament_id = @id and status in ('pending_payment','confirming','confirmed')
                """, new { id }, tx, cancellationToken: ct));

            var cancelled = await conn.ExecuteAsync(new CommandDefinition("""
                update public.game_tournaments
                   set status = 'cancelled', cancelled_at = now(),
                       cancel_reason = @reason
                 where id = @id and status = 'registration'
                """, new
            {
                id,
                reason = $"Only {entrants.Count} of the {t.MinPlayers} players needed registered — everyone was refunded in full.",
            }, tx, cancellationToken: ct));

            if (cancelled != 1) throw new ConflictException("Could not cancel this tournament — try again.");
            await tx.CommitAsync(ct);

            logger.LogInformation("Tournament {Id} cancelled at seal: {N}/{Min} players", id, entrants.Count, t.MinPlayers);
            return await LoadProofJsonAsync(id, ct);
        }

        var serverSeed = TournamentDraw.NewSeedHex();
        var commitment = TournamentDraw.Commit(serverSeed);
        var entriesHash = TournamentDraw.EntriesHash(id.ToString(), entrants);

        var sealed_ = await conn.ExecuteAsync(new CommandDefinition("""
            update public.game_tournaments
               set status = 'drawing',
                   fairness_version = @version,
                   draw_commitment = @commit,
                   server_seed = @seed,
                   entries_hash = @entriesHash,
                   beacon_network = @network,
                   beacon_block_height = @height,
                   -- Tournaments Phase 4. Phase 0 specified prize_pool_sun as "a snapshot taken ONCE
                   -- at registration close, from the entries that reached finality by then" — and
                   -- nothing wrote it, so it was 0 on every row. This IS registration close, and it is
                   -- the same statement that freezes the field, so the advertised pool and the field
                   -- the commitment covers can never describe different sets of people.
                   --
                   -- ⚠️ An ADVERTISED figure, and only that. What is actually divided at the end is
                   -- Σ(tournament_entry) from the ledger — the money that provably arrived — because
                   -- dividing a number nobody paid is how a payout exceeds a balance.
                   prize_pool_sun = coalesce((
                     select sum(e.buy_in_sun) from public.game_tournament_entries e
                      where e.tournament_id = @id and e.status = 'confirmed'), 0)
             where id = @id and status = 'registration'
            """, new
        {
            id, version = TournamentDraw.Version, commit = commitment, seed = serverSeed,
            entriesHash, network, height = beaconHeight,
        }, tx, cancellationToken: ct));

        // The standing rule on any write that decides something: make it assert that it wrote.
        if (sealed_ != 1) throw new ConflictException("Could not seal this tournament — try again.");

        await tx.CommitAsync(ct);

        logger.LogInformation(
            "Tournament {Id} sealed: {N} entrants, commitment {Commit}, beacon block #{H} on {Net}",
            id, entrants.Count, commitment, beaconHeight, network);

        return await LoadProofJsonAsync(id, ct);
    }

    /* ═══════════════════════════════ draw ═══════════════════════════════ */

    /// <summary>
    /// Fold in the beacon block and write the bracket.
    ///
    /// <para>Idempotent by status: a second call on an already-drawn tournament returns the proof
    /// rather than redrawing, which matters because both the creator's button and (from Phase 3) the
    /// sweeper will call it.</para>
    ///
    /// <para>Refuses — and says why — while the committed block is not yet final. That refusal IS the
    /// guarantee: reaching for whatever block exists now would let the seed be shopped against a hash
    /// the server can already see.</para>
    /// </summary>
    public async Task<string> DrawAsync(Guid id, CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);

        var pre = await conn.QuerySingleOrDefaultAsync<DrawRow>(new CommandDefinition("""
            select t.id, t.status, t.server_seed as ServerSeed, t.entries_hash as EntriesHash,
                   t.beacon_network as BeaconNetwork, t.beacon_block_height as BeaconBlockHeight,
                   t.beacon_block_hash as BeaconBlockHash, t.match_lengths::text as MatchLengths
              from public.game_tournaments t where t.id = @id
            """, new { id }, cancellationToken: ct));

        if (pre is null) throw new NotFoundException("Tournament not found");
        if (pre.Status is "running" or "finished") return await LoadProofJsonAsync(id, ct);
        if (pre.Status != "drawing")
            throw new ConflictException("This tournament has not been sealed yet.");
        if (string.IsNullOrEmpty(pre.ServerSeed) || string.IsNullOrEmpty(pre.EntriesHash))
            throw new ConflictException("This tournament was sealed without a commitment — it cannot be drawn.");

        // Outside the transaction, for the same reason as in SealAsync: this is a network call.
        var blockHash = pre.BeaconBlockHash;
        if (string.IsNullOrEmpty(blockHash))
        {
            if (pre.BeaconBlockHeight is null)
                throw new ConflictException("This tournament is missing its beacon — it cannot be drawn.");

            blockHash = await beacon.GetBlockHashAsync(pre.BeaconNetwork, pre.BeaconBlockHeight.Value, ct);
            if (string.IsNullOrEmpty(blockHash))
                throw new ConflictException(
                    $"Beacon block #{pre.BeaconBlockHeight} is not final on {pre.BeaconNetwork} yet — the draw will retry.");
        }

        await using var tx = await conn.BeginTransactionAsync(ct);

        var t = await conn.QuerySingleOrDefaultAsync<DrawRow>(new CommandDefinition("""
            select t.id, t.status, t.server_seed as ServerSeed, t.entries_hash as EntriesHash,
                   t.beacon_network as BeaconNetwork, t.beacon_block_height as BeaconBlockHeight,
                   t.beacon_block_hash as BeaconBlockHash, t.match_lengths::text as MatchLengths
              from public.game_tournaments t where t.id = @id
             for update
            """, new { id }, tx, cancellationToken: ct));

        if (t is null) throw new NotFoundException("Tournament not found");
        if (t.Status is "running" or "finished") { await tx.RollbackAsync(ct); return await LoadProofJsonAsync(id, ct); }
        if (t.Status != "drawing") throw new ConflictException("This tournament has not been sealed yet.");

        // The field, read back in the SAME canonical order the seal hashed. Re-derived rather than
        // trusted: if a row moved between seal and draw, the entries hash below stops matching and the
        // draw refuses, instead of quietly seeding a field nobody committed to.
        var entrants = (await conn.QueryAsync<string>(new CommandDefinition("""
            select e.user_id::text from public.game_tournament_entries e
             where e.tournament_id = @id and e.status = 'confirmed'
             order by e.user_id
            """, new { id }, tx, cancellationToken: ct))).ToList();

        var recomputed = TournamentDraw.EntriesHash(id.ToString(), entrants);
        if (!string.Equals(recomputed, t.EntriesHash, StringComparison.OrdinalIgnoreCase))
            throw new ConflictException(
                "The field changed after this tournament was sealed — the draw is refused. " +
                $"Committed {t.EntriesHash}, now {recomputed}.");

        var master = TournamentDraw.MasterSeed(id.ToString(), t.ServerSeed!, blockHash, t.EntriesHash!);
        // The shuffle runs over the canonical (sorted, lowercased) list, which is what the JS verifier
        // will reconstruct from the published entrant list. Feeding it anything else — join order,
        // say — would make every recomputation disagree.
        var canonical = entrants.Select(e => e.ToLowerInvariant()).OrderBy(e => e, StringComparer.Ordinal).ToList();
        var seedOrder = TournamentDraw.Seed(master, canonical);
        var bracketSize = TournamentDraw.BracketSizeFor(seedOrder.Count);
        var rounds = TournamentDraw.RoundsFor(bracketSize);
        var ladder = LadderFrom(t.MatchLengths);

        // 1. every entrant's seat
        for (var i = 0; i < seedOrder.Count; i++)
        {
            var written = await conn.ExecuteAsync(new CommandDefinition("""
                update public.game_tournament_entries set seed = @seed
                 where tournament_id = @id and user_id = @uid::uuid
                """, new { id, uid = seedOrder[i], seed = i + 1 }, tx, cancellationToken: ct));
            if (written != 1)
                throw new ConflictException($"Could not seat entrant {seedOrder[i]} — the draw was rolled back.");
        }

        // 2. the whole tree, every round, created at once — the public bracket page draws from first
        //    round to final on day one, and a tree with missing branches is not a tree.
        var firstRound = TournamentDraw.FirstRound(seedOrder, bracketSize);
        for (var round = 1; round <= rounds; round++)
        {
            var slots = bracketSize >> round;
            var matchTo = TournamentSettings.ResolveRound(ladder, round, rounds);

            for (var slot = 0; slot < slots; slot++)
            {
                string? a = null, b = null, winner = null, status = "pending";

                if (round == 1)
                {
                    var p = firstRound[slot];
                    a = p.PlayerA;
                    b = p.PlayerB;
                    if (p.IsBye)
                    {
                        // There was never an opponent. NOT a walkover — that is "both were known and
                        // one did not show", which is somebody's fault. This is nobody's.
                        winner = p.PlayerA;
                        status = "bye";
                    }
                }

                await conn.ExecuteAsync(new CommandDefinition("""
                    insert into public.game_tournament_matches
                      (tournament_id, round, slot, player_a, player_b, winner, match_to, status, finished_at)
                    values (@id, @round, @slot, @a::uuid, @b::uuid, @winner::uuid, @matchTo, @status,
                            case when @status = 'bye' then now() end)
                    on conflict (tournament_id, round, slot) do nothing
                    """, new { id, round, slot, a, b, winner, matchTo, status }, tx, cancellationToken: ct));
            }
        }

        // 3. byes advance immediately. A bye's winner is known the moment the bracket is drawn, so
        //    leaving it for the engine would render an incomplete tree on the public page for no
        //    reason. Node (r,s) is fed by (r-1,2s) and (r-1,2s+1) — even slot feeds A, odd feeds B.
        if (rounds >= 2)
        {
            foreach (var p in firstRound.Where(p => p.IsBye))
            {
                // 🔒 The topology rule comes from TournamentDraw and is not restated here — Phase 3's
                // engine walks every other round forward with the same call, and two copies of it is how
                // a winner ends up in the wrong half of a bracket.
                var feed = TournamentDraw.FeedFrom(1, p.Slot);
                await conn.ExecuteAsync(new CommandDefinition($"""
                    update public.game_tournament_matches
                       set {feed.Column} = @winner::uuid
                     where tournament_id = @id and round = @round and slot = @slot
                    """, new { id, winner = p.PlayerA, round = feed.Round, slot = feed.Slot }, tx, cancellationToken: ct));
            }
        }

        var drawn = await conn.ExecuteAsync(new CommandDefinition("""
            update public.game_tournaments
               set status = 'running', bracket_size = @bracketSize, master_seed = @master,
                   beacon_block_hash = @blockHash, drawn_at = now()
             where id = @id and status = 'drawing'
            """, new { id, bracketSize, master, blockHash }, tx, cancellationToken: ct));

        if (drawn != 1) throw new ConflictException("Could not complete the draw — try again.");

        await tx.CommitAsync(ct);

        logger.LogInformation(
            "Tournament {Id} drawn: {N} entrants into a {B} bracket ({Byes} byes), master {Master}",
            id, seedOrder.Count, bracketSize, bracketSize - seedOrder.Count, master);

        return await LoadProofJsonAsync(id, ct);
    }

    /// <summary>
    /// The ladder as stored on the tournament. A missing or unreadable blob degrades to single games
    /// rather than failing the draw — a bracket that exists on the wrong match length is recoverable;
    /// one that never got drawn because a jsonb key was misspelt is not.
    /// </summary>
    private static TournamentSettings.Ladder LadderFrom(string? json)
    {
        if (string.IsNullOrWhiteSpace(json)) return TournamentSettings.Ladder.Single;
        try
        {
            using var doc = JsonDocument.Parse(json);
            int Rung(string key, int fallback)
                => doc.RootElement.TryGetProperty(key, out var el) && el.ValueKind == JsonValueKind.Number
                   && el.TryGetInt32(out var n) && n is >= 1 and <= MatchSettings.MaxMatchTo ? n : fallback;

            var d = Rung("default", 1);
            return new TournamentSettings.Ladder(
                Final: Rung("final", d), Semi: Rung("semi", d), Quarter: Rung("quarter", d), Default: d);
        }
        catch (JsonException)
        {
            return TournamentSettings.Ladder.Single;
        }
    }

    /* ═══════════════════════════════ the proof ═══════════════════════════════ */

    /// <summary>
    /// Everything a stranger needs to recompute the bracket — no account, no session.
    ///
    /// <para>🚨 <c>server_seed</c> is published <b>only once the draw has run</b>, and the SQL enforces
    /// that rather than a branch in C#: <c>case when t.drawn_at is not null then t.server_seed end</c>.
    /// Before the draw the query does not select the value at all, so there is no code path anywhere
    /// that could be edited into revealing a sealed tournament's seed — the same posture the match
    /// verifier takes, where a live match simply does not match the query.</para>
    /// </summary>
    public async Task<string> GetProofJsonAsync(Guid id, CancellationToken ct = default)
        => await LoadProofJsonAsync(id, ct);

    private async Task<string> LoadProofJsonAsync(Guid id, CancellationToken ct)
    {
        await using var conn = await db.OpenAsync(ct);
        var json = await conn.ExecuteScalarAsync<string>(new CommandDefinition("""
            select json_build_object(
              'tournament_id',      t.id,
              'title',              t.title,
              'status',             t.status,
              'fairness_version',   t.fairness_version,
              'draw_commitment',    t.draw_commitment,
              -- 🚨 revealed by the QUERY, not by a branch: before drawn_at this is not selected at all.
              'server_seed',        case when t.drawn_at is not null then t.server_seed end,
              'master_seed',        t.master_seed,
              'entries_hash',       t.entries_hash,
              'beacon_network',     t.beacon_network,
              'beacon_block_height',t.beacon_block_height,
              'beacon_block_hash',  t.beacon_block_hash,
              'drawn_at',           t.drawn_at,
              'bracket_size',       t.bracket_size,
              'capacity',           t.capacity,
              'min_players',        t.min_players,
              'cancelled_at',       t.cancelled_at,
              'cancel_reason',      t.cancel_reason,
              'entrants', coalesce((
                select json_agg(json_build_object(
                         'user_id', e.user_id, 'username', u.username, 'seed', e.seed
                       ) order by e.seed nulls last, e.user_id)
                  from public.game_tournament_entries e
                  join public.users u on u.id = e.user_id
                 where e.tournament_id = t.id and e.status = 'confirmed'
              ), '[]'::json),
              'first_round', coalesce((
                select json_agg(json_build_object(
                         'slot', m.slot,
                         'seed_a', (select e.seed from public.game_tournament_entries e
                                     where e.tournament_id = t.id and e.user_id = m.player_a),
                         'seed_b', (select e.seed from public.game_tournament_entries e
                                     where e.tournament_id = t.id and e.user_id = m.player_b),
                         'player_a', m.player_a, 'player_b', m.player_b, 'status', m.status
                       ) order by m.slot)
                  from public.game_tournament_matches m
                 where m.tournament_id = t.id and m.round = 1
              ), '[]'::json)
            )::text
            from public.game_tournaments t
            where t.id = @id and t.status <> 'draft'
            """, new { id }, cancellationToken: ct));

        return json ?? throw new NotFoundException("Tournament not found");
    }

    /* ═══════════════════════════════ rows ═══════════════════════════════ */

    // Classes of init properties, never positional records: Dapper matches a record POSITIONALLY and
    // strictly, and this project has been bitten three times by that — including by DateTimeOffset,
    // which Npgsql hands back as DateTime.
    private sealed class SealRow
    {
        public Guid Id { get; init; }
        public string Status { get; init; } = "";
        public string CreatorId { get; init; } = "";
        public int MinPlayers { get; init; }
        public int Capacity { get; init; }
    }

    private sealed class DrawRow
    {
        public Guid Id { get; init; }
        public string Status { get; init; } = "";
        public string? ServerSeed { get; init; }
        public string? EntriesHash { get; init; }
        public string? BeaconNetwork { get; init; }
        public long? BeaconBlockHeight { get; init; }
        public string? BeaconBlockHash { get; init; }
        public string? MatchLengths { get; init; }
    }
}
