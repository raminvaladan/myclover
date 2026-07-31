using System.Globalization;
using System.Security.Cryptography;
using Clover.Api.Infrastructure;
using Clover.Core.Data;
using Clover.Core.Games;
using Clover.Core.Games.Backgammon;
using Dapper;
using Npgsql;

namespace Clover.Api.Services;

/// <summary>
/// The match: matchmaking, the turn loop, the clock, and the transcript. Games Phase 3.
///
/// <para><b>The client proposes; this decides.</b> Every mutation re-derives what is legal from
/// <see cref="Clover.Core.Games.Backgammon"/> and the stored position, and writes the result itself.
/// A browser cannot roll, cannot choose which dice it got, cannot make a move the engine did not
/// offer, and cannot stop its own clock. The hub is a transport in front of this class and holds no
/// game state of its own — which is also why a reconnect is free: the truth was never in the socket.</para>
///
/// <para><b>Two independent guards make a double-submit impossible</b>, and they are independent on
/// purpose. Every mutating path opens a transaction and takes <c>SELECT … FOR UPDATE</c> on the match
/// row, so two actions on one match serialize. And the transcript carries
/// <c>UNIQUE (match_id, ply)</c>, so even if the lock were somehow lost, the second writer's INSERT is
/// refused by the database rather than producing a match with two ply 7s. A game that settles money
/// should not depend on a single mechanism being right.</para>
///
/// <para><b>Money, since Phase 5.</b> A staked match holds both stakes before the first roll and books
/// the result in the same transaction that ends the game — see <see cref="GameEscrowService"/> for the
/// whole argument. Two things about it belong here rather than there: a stake is only accepted at all
/// when the registry says this game is <c>live</c> (<c>free_only</c> means exactly what it says), and a
/// match that cannot hold both stakes is CANCELLED rather than started, because a game that has begun
/// with only one player's money at risk is not the game either of them agreed to.</para>
/// </summary>
public sealed class GameMatchService(Db db, TronBeaconClient beacon, GameEscrowService escrow,
    NotificationService notifications, ILogger<GameMatchService> log)
{
    /// <summary>The only game with an engine today. Phase 7's admin panel and chess will generalise this.</summary>
    public const string BackgammonSlug = "backgammon";

    /// <summary>Statuses a player can still be sitting in — one at a time, per game.</summary>
    private const string ActiveStatuses = "'open_challenge','matched','in_progress'";

    /// <summary>
    /// Statuses where a player has a GAME, as opposed to a request for one.
    ///
    /// <para>This is the distinction "one match at a time" actually rests on, and getting it wrong was
    /// a real bug: the rule exists because two running games mean two deadlines and a player can only
    /// answer one of them. An <c>open_challenge</c> has no clock, no opponent and no position — it is a
    /// note pinned to a board. Treating it as "you are already at a table" meant a player who had
    /// pressed "find a game" could not then accept a friend's link, and two people who had each posted
    /// a challenge would wait for each other forever, each looking at their own.</para>
    /// </summary>
    private const string RunningStatuses = "'matched','staking','in_progress'";

    /* ═══════════════════════════ matchmaking ═══════════════════════════ */

    /// <summary>
    /// Get this player into a game: resume the one they are already in, else take the oldest open
    /// challenge, else post one and wait.
    ///
    /// <para><b>The whole thing runs under one advisory lock keyed on the game.</b> Without it, two
    /// players pressing "play" in the same instant both look, both find nothing, and both post a
    /// challenge — two people waiting for each other in a lobby that has exactly the opponent each of
    /// them wanted. <c>FOR UPDATE SKIP LOCKED</c> alone does not fix that: it stops two joiners taking
    /// the SAME challenge, not two creators taking none. Matchmaking happens a handful of times a
    /// minute at most, so serializing it costs nothing and removes the case entirely.</para>
    /// </summary>
    public async Task<MatchSnapshot> QuickMatchAsync(
        string userId, string slug, long stakeSun, string? clientSeed = null, CancellationToken ct = default)
    {
        if (stakeSun < 0) throw new BadRequestException("A stake cannot be negative.");

        var uid = ParseUserId(userId);
        var mySeed = NormalizeClientSeed(clientSeed);

        await using var conn = await db.OpenAsync(ct);

        await PreflightStakeAsync(conn, uid, slug, stakeSun, ct);

        await using var tx = await conn.BeginTransactionAsync(ct);

        var game = await LoadPlayableGameAsync(conn, tx, uid, slug, ct);

        // Serialize matchmaking for this game. Transaction-scoped, so it is released on commit/rollback
        // whatever happens below — there is no unlock to forget.
        await conn.ExecuteAsync(new CommandDefinition(
            "select pg_advisory_xact_lock(hashtext('clover:matchmaking:' || @gameId::text))",
            new { gameId = game.Id }, tx, cancellationToken: ct));

        // Serialize this player's seat too, not only this game's queue — the "am I already at a table"
        // question is now platform-wide, so a per-game lock cannot serialize it on its own.
        await LockPlayerAsync(conn, tx, uid, ct);

        // Already in a GAME? Resume it — two live matches means two clocks and a player can only answer
        // one of them, so this is a fairness rule and not a UI convenience.
        //
        // Deliberately NOT including this player's own open challenge. Preferring a note they pinned to
        // the board over an opponent who is actually waiting is how two people sit in one lobby waiting
        // for each other, each staring at their own challenge. Theirs is resumed below, but only as a
        // fallback once nobody else turns out to be available.
        if (await FindRunningMatchAsync(conn, tx, uid, null, ct) is { } live)
        {
            // 🩸 The seat may be at ANOTHER game's table now that the rule is platform-wide, and then
            // resuming is the wrong answer twice over: this endpoint was asked for a backgammon match,
            // and handing back a snapshot of a different game would have the client draw a board for
            // rules it does not implement. Refused, naming where they actually are.
            if (live.GameId != game.Id)
            {
                await tx.RollbackAsync(ct);
                throw new ConflictException(
                    $"You are already at a table in {live.GameName}. Finish or leave that match first.");
            }

            var resumed = await LoadAsync(conn, tx, live.Id, ct);
            await tx.CommitAsync(ct);
            return await SnapshotAsync(resumed!, ct);
        }

        // Asked AFTER the resume branch, deliberately: a player whose tournament board already exists is
        // sitting in it, and the right answer to "find me a game" is to put them back at it rather than
        // to lecture them about it. What is left here is the player whose round is due but not yet
        // seated — and those are the ones a quick game would make late for their own match.
        await RequireNoTournamentRoundDueAsync(conn, tx, uid, ct);

        // Take the oldest waiting challenge from someone else at the same stake. The claimer's own
        // dice seed lands in the same statement: seat B's contribution is set by seat B, and seat A's
        // was set when they opened the challenge, so neither player's bytes are ever chosen for them.
        //
        // `visibility = 'public'` is Phase 9 and it is the whole reason that column exists: without it,
        // pressing "find a game" would take a challenge someone posted for one named friend, or one they
        // had just sent a link to. The person who arrived first would get a game; the person it was meant
        // for would arrive at a match already in progress between two strangers, having possibly funded a
        // stake to be there.
        var claimed = await conn.QuerySingleOrDefaultAsync<Guid?>(new CommandDefinition($"""
            update public.game_matches m
               set player_b = @uid, status = 'matched', client_seed_b = @mySeed
             where m.id = (
                     select c.id from public.game_matches c
                      where c.game_id = @gameId
                        and c.status = 'open_challenge'
                        and c.visibility = 'public'
                        and c.player_b is null
                        and c.player_a <> @uid
                        and c.stake_sun = @stakeSun
                      order by c.created_at
                      limit 1
                      for update skip locked
                   )
            returning m.id
            """, new { gameId = game.Id, uid, stakeSun, mySeed }, tx, cancellationToken: ct));

        // Nobody was waiting. If this player already has a challenge open AT THIS STAKE, that is the one
        // they are waiting on — hand it back rather than posting a second. A challenge at a DIFFERENT
        // stake is not what they just asked for, so it is withdrawn below instead.
        var mineHere = claimed is null
            ? await conn.QuerySingleOrDefaultAsync<Guid?>(new CommandDefinition("""
                select id from public.game_matches
                where game_id = @gameId and status = 'open_challenge'
                  and player_a = @uid and stake_sun = @stakeSun and visibility = 'public'
                order by created_at desc limit 1
                """, new { gameId = game.Id, uid, stakeSun }, tx, cancellationToken: ct))
            : null;

        // ⚠️ Snapshot site 1 of 2 (the other is in ChallengeAsync). This one takes NO speed, and that is
        // the whole pairing guarantee: the row it writes is `visibility = 'public'`, and a public
        // challenge is claimed by whoever presses play next — two strangers who never negotiated a
        // clock. So quick match is always the section's own, and speed is choosable only on a challenge
        // somebody accepts by taking it. Do not "improve" this into a speed filter on the queue.
        var matchId = claimed ?? mineHere ?? await conn.QuerySingleAsync<Guid>(new CommandDefinition("""
            insert into public.game_matches (game_id, player_a, stake_sun, status, settings, client_seed_a)
            values (@gameId, @uid, @stakeSun, 'open_challenge', @settings::jsonb, @mySeed)
            returning id
            """, new { gameId = game.Id, uid, stakeSun, mySeed, settings = game.Settings.ToJson() }, tx, cancellationToken: ct));

        // Whatever happened, this player now has exactly ONE thing outstanding. Withdrawing the rest in
        // the SAME transaction is what keeps "one at a time" literally true at every instant, instead of
        // being a rule that holds only until someone uses two entry points.
        await WithdrawOpenChallengesAsync(conn, tx, uid, matchId, ct);

        var row = await LoadAsync(conn, tx, matchId, ct);
        await tx.CommitAsync(ct);

        log.LogInformation("Games: {User} {Action} match {Match} ({Slug})",
            uid, claimed is not null ? "joined" : mineHere is not null ? "resumed" : "opened", matchId, slug);

        // The commit is published the moment there are two players — deliberately outside the
        // transaction above, because it makes an HTTP call to the chain and a network hop must never
        // be holding a row lock. Idempotent, so a retry or a second caller is a no-op.
        if (row!.Status == "matched" && row.ServerSeedCommit is null)
            row = await EnsureFairnessAsync(matchId, row.Network, ct) ?? row;

        // Somebody took a challenge that was sitting open — tell whoever posted it. Only on a genuine
        // JOIN: a resume is this player arriving at their own match and needs no announcement.
        if (claimed is not null && row.PlayerA is { } opener && opener != uid)
            await NotifyMatchStartedAsync(conn, opener, uid, slug, matchId, ct);

        return await SnapshotAsync(row, ct);
    }

    /// <summary>
    /// Everything that must be true before a player is allowed to put money on a match, asked once so
    /// the three entry points (quick match, posting a private challenge, taking one) cannot drift apart.
    ///
    /// <para>It runs BEFORE any transaction opens, because the affordability check reads the chain over
    /// HTTP and a network hop must never be holding the matchmaking lock. The order is deliberate:
    /// "this game does not take stakes" is a better answer than "you cannot afford it", and a player
    /// asking for a stake on a free-only game should hear the first one.</para>
    ///
    /// <para>The affordability check is advisory ONLY — the decision is <c>claim_game_stakes</c> under
    /// both players' row locks. Without it, though, a player with an empty wallet posts a challenge,
    /// waits for an opponent, and watches the match cancel itself the moment one arrives; telling them
    /// now costs one balance read and spares two people a pointless match.</para>
    /// </summary>
    private async Task PreflightStakeAsync(
        NpgsqlConnection conn, Guid uid, string slug, long stakeSun, CancellationToken ct)
    {
        if (stakeSun <= 0) return;

        var rules = await LoadPlayableGameAsync(conn, null, uid, slug, ct);
        RequireStakeAllowed(rules, stakeSun);
        // Phase 6: repeatedly abandoning STAKED games is refused before the wallet is even read. Free
        // play is deliberately untouched — a player who keeps closing the tab on a free game costs
        // nobody anything, and banning them for it would be a punishment in search of a harm.
        await RequireNotAbusingAsync(conn, uid, rules.SettingsJson, ct);
        await escrow.AssertCanAffordAsync(uid, stakeSun, ct);
    }

    /* ═══════════════════════════ challenges with a name on them ═══════════════════════════ */

    /// <summary>
    /// Post a challenge that is NOT for whoever arrives first. Games Phase 9.
    ///
    /// <para><c>link</c> is a challenge only someone holding the match id can take; <c>direct</c> names
    /// one player and nobody else may take it. <c>public</c> is deliberately refused here — that is what
    /// <see cref="QuickMatchAsync"/> already posts when nobody is waiting, and a second way to create the
    /// same row is a second place for the matchmaking rules to be stated.</para>
    ///
    /// <para><b>This one does not resume.</b> Quick match answers "get me into a game", so finding the
    /// player already in one and returning it is exactly right. This answers "challenge <i>that person</i>",
    /// and silently handing back an unrelated match in progress would not be that. A player already at a
    /// table is told so.</para>
    ///
    /// <para><b>It is also the only entry point that takes a speed</b> (lobby redesign Phase 4), because
    /// it is the only one where the other player accepts the terms by taking the invitation. The
    /// parameter is a preset NAME resolved against <see cref="MatchSettings.SpeedsFrom"/>; a number from
    /// the client would be a client-supplied stake term, since the clock decides when a staked match
    /// times out.</para>
    /// </summary>
    public async Task<MatchSnapshot> ChallengeAsync(
        string userId, string slug, long stakeSun, string visibility, string? invitedUsername,
        string? clientSeed = null, string? speed = null, int? matchTo = null, CancellationToken ct = default)
    {
        if (stakeSun < 0) throw new BadRequestException("A stake cannot be negative.");
        if (visibility is not ("link" or "direct"))
            throw new BadRequestException("A challenge is either for a link or for a named player.");
        if (visibility == "direct" && string.IsNullOrWhiteSpace(invitedUsername))
            throw new BadRequestException("Who do you want to challenge?");

        var uid = ParseUserId(userId);
        var mySeed = NormalizeClientSeed(clientSeed);

        await using var conn = await db.OpenAsync(ct);
        await PreflightStakeAsync(conn, uid, slug, stakeSun, ct);

        // Resolved before the transaction: it is a plain lookup, and the error a player most wants to
        // hear quickly is "no such player". Case-insensitive because usernames are displayed as typed
        // but addressed as spoken.
        Guid? invited = null;
        if (visibility == "direct")
        {
            invited = await conn.QuerySingleOrDefaultAsync<Guid?>(new CommandDefinition("""
                select id from public.users where lower(username) = lower(@name)
                """, new { name = invitedUsername!.Trim() }, cancellationToken: ct))
                ?? throw new NotFoundException($"No player called {invitedUsername!.Trim()}.");

            if (invited == uid) throw new BadRequestException("You cannot challenge yourself.");
        }

        await using var tx = await conn.BeginTransactionAsync(ct);
        var game = await LoadPlayableGameAsync(conn, tx, uid, slug, ct);

        // The speed is resolved HERE, against the platform's own allow-list, and an unrecognised name is
        // refused rather than quietly played as standard. Silently substituting would mean the invitation
        // says one clock and the match runs another — and on a staked match the clock is a term of the
        // bet. `game.Settings` is already the standard clock, so this only ever re-cuts it.
        var settings = game.Settings.WithSpeed(game.SettingsJson, speed)
            ?? throw new BadRequestException("That is not a speed this game offers.");

        // Same posture, same reason. A length is its own value rather than a name for one, so the
        // allow-list IS the guard: without it a client could post a ninety-nine-point match, and on a
        // staked game the length is what decides how long a stake stays held.
        var length = MatchSettings.ResolveMatchTo(game.SettingsJson, matchTo)
            ?? throw new BadRequestException("That is not a match length this game offers.");

        // The same lock quick match takes, for the same reason: the "am I already in a match" check and
        // the row that would make it true must not be able to interleave. Two paths creating matches for
        // one player need one gate, not two.
        await conn.ExecuteAsync(new CommandDefinition(
            "select pg_advisory_xact_lock(hashtext('clover:matchmaking:' || @gameId::text))",
            new { gameId = game.Id }, tx, cancellationToken: ct));

        await LockPlayerAsync(conn, tx, uid, ct);
        await RequireNotInAGameAsync(conn, tx, uid, null, ct);
        await RequireNoTournamentRoundDueAsync(conn, tx, uid, ct);

        // ⚠️ Snapshot site 2 of 2 (the other is in QuickMatchAsync). This is the one that carries the
        // chosen speed; miss it and half the matches on this platform would ignore the choice.
        var matchId = await conn.QuerySingleAsync<Guid>(new CommandDefinition("""
            insert into public.game_matches
              (game_id, player_a, stake_sun, status, settings, client_seed_a, visibility, invited_player, match_to)
            values
              (@gameId, @uid, @stakeSun, 'open_challenge', @settings::jsonb, @mySeed, @visibility, @invited, @length)
            returning id
            """,
            new { gameId = game.Id, uid, stakeSun, mySeed, visibility, invited, settings = settings.ToJson(), length },
            tx, cancellationToken: ct));

        // Posting a named challenge replaces whatever this player was previously waiting on — they
        // asked for one specific opponent, and leaving an open public challenge behind would let a
        // stranger take them off the board while their friend is still reading the invitation.
        await WithdrawOpenChallengesAsync(conn, tx, uid, matchId, ct);

        var row = await LoadAsync(conn, tx, matchId, ct);
        await tx.CommitAsync(ct);

        // A challenge with a name on it is the one kind the other player cannot discover by looking —
        // they are not in the lobby, that is the point of naming them.
        if (invited is Guid named)
            await NotifyChallengedAsync(conn, named, uid, slug, stakeSun, matchId, ct);

        log.LogInformation(
            "Games: {User} opened a {Visibility} challenge {Match} ({Slug}) at speed {Speed}, first to {Length}",
            uid, visibility, matchId, slug, settings.Speed, length);

        return await SnapshotAsync(row!, ct);
    }

    /// <summary>
    /// Take one NAMED challenge — the lobby's join button, the shared link, and the accepted rematch all
    /// arrive here. Games Phase 9.
    ///
    /// <para>The difference from <see cref="QuickMatchAsync"/> is which row is claimed: there the server
    /// picks the oldest match at the caller's stake, here the caller names one. Everything else — the
    /// stake pre-flight, the abuse check, the one-match-at-a-time rule, the fairness commitment — is the
    /// same code, because a game entered through a link is the same game.</para>
    ///
    /// <para><b>The visibility gate is the point of the method.</b> A <c>public</c> challenge is
    /// joinable by anyone; a <c>link</c> one by anyone who has the id, which is 122 bits of uuid and
    /// therefore is the credential; a <c>direct</c> one only by the person it names. A stranger who
    /// somehow has a direct challenge's id is told it is not found rather than forbidden — the same
    /// reasoning as everywhere else here, that "exists but not yours" confirms an id is real.</para>
    /// </summary>
    public async Task<MatchSnapshot> JoinAsync(
        string userId, Guid matchId, string? clientSeed = null, CancellationToken ct = default)
    {
        var uid = ParseUserId(userId);
        var mySeed = NormalizeClientSeed(clientSeed);

        await using var conn = await db.OpenAsync(ct);

        // Read once outside the transaction so the pre-flight's HTTP call is not holding a row lock.
        // Everything decided here is decided AGAIN under the lock below — this pass exists to know the
        // stake and the game, and to fail fast on the cases that need no lock at all.
        var peek = await LoadAsync(conn, null, matchId, ct) ?? throw new NotFoundException("Match not found");

        // Already sitting in it (a double-tapped link, a re-opened tab) — hand back the match rather
        // than an error. Joining is the kind of thing that gets clicked twice.
        if (peek.PlayerB == uid || (peek.PlayerA == uid && peek.Status != "open_challenge"))
            return await SnapshotAsync(peek, ct);
        if (peek.PlayerA == uid) throw new ConflictException("This is your own challenge.");

        // Checked BEFORE the status, and the order is the point. A stranger holding a direct
        // challenge's id must get the same answer whatever state it is in — "no longer open" would
        // confirm the id names a real match, which is the one thing 404 is here to avoid saying.
        RequireMayClaim(peek, uid);
        if (peek.Status != "open_challenge") throw new ConflictException("This challenge is no longer open.");

        await PreflightStakeAsync(conn, uid, peek.GameSlug, peek.StakeSun, ct);

        await using var tx = await conn.BeginTransactionAsync(ct);

        // The registry is re-checked under the transaction: between the peek and here an admin may have
        // taken the game dark or closed staking, and a match must not start on terms that no longer exist.
        var game = await LoadPlayableGameAsync(conn, tx, uid, peek.GameSlug, ct);
        if (peek.StakeSun > 0) RequireStakeAllowed(game, peek.StakeSun);

        await conn.ExecuteAsync(new CommandDefinition(
            "select pg_advisory_xact_lock(hashtext('clover:matchmaking:' || @gameId::text))",
            new { gameId = game.Id }, tx, cancellationToken: ct));

        // Re-read under FOR UPDATE. This is what stops two people taking one shared link at the same
        // instant: the second one arrives to find player_b already set and is told so, rather than
        // overwriting a seat somebody is already sitting in.
        var row = await LoadAsync(conn, tx, matchId, ct) ?? throw new NotFoundException("Match not found");
        if (row.PlayerA == uid) throw new ConflictException("This is your own challenge.");
        RequireMayClaim(row, uid);
        if (row.Status != "open_challenge" || row.PlayerB is not null)
            throw new ConflictException("Someone else took this challenge first.");

        await LockPlayerAsync(conn, tx, uid, ct);
        await RequireNotInAGameAsync(conn, tx, uid, matchId, ct);
        await RequireNoTournamentRoundDueAsync(conn, tx, uid, ct);

        // 🩸 The bug this replaced: a player who had pressed "find a game" was holding an open challenge
        // of their own, and the old guard counted that as "already at a table" — so opening a friend's
        // link was refused, and the page silently showed them their own challenge instead. An open
        // challenge is a request for a game, not a game. Taking a real one supersedes it, and the
        // withdrawal happens in THIS transaction so the player is never in two places at once.
        await WithdrawOpenChallengesAsync(conn, tx, uid, matchId, ct);

        await conn.ExecuteAsync(new CommandDefinition("""
            update public.game_matches
               set player_b = @uid, status = 'matched', client_seed_b = @mySeed
             where id = @matchId
            """, new { matchId, uid, mySeed }, tx, cancellationToken: ct));

        var joined = await LoadAsync(conn, tx, matchId, ct);
        await tx.CommitAsync(ct);

        log.LogInformation("Games: {User} joined {Visibility} match {Match}", uid, joined!.Visibility, matchId);

        // Same as quick match: the commitment is published the moment there are two players, and outside
        // the transaction because it makes an HTTP call to the chain. Idempotent.
        if (joined.Status == "matched" && joined.ServerSeedCommit is null)
            joined = await EnsureFairnessAsync(matchId, joined.Network, ct) ?? joined;

        return await SnapshotAsync(joined, ct);
    }

    /* ═══════════════════════════ tournament pairings (Tournaments Phase 3) ═══════════════════════════
     *
     * A tournament match is an ORDINARY free match. Nothing below teaches the table, the rules engine,
     * the clock or the settlement path that tournaments exist — the two methods here create and release
     * a `game_matches` row, and everything after that is the same code every casual match runs.
     *
     * They live in this class rather than in the tournament engine for one reason: the platform-wide
     * one-seat rule is enforced by private machinery here (the per-game matchmaking lock, the per-player
     * seat lock, FindRunningMatchAsync). An engine that wrote its own INSERT would bypass all three, and
     * the first symptom would be a player holding two clocks at once.
     */

    /// <summary>
    /// Seat one bracket pairing: a free match between two named players, pre-matched, at the node's
    /// frozen match length and the tournament's clock. Tournaments Phase 3.
    ///
    /// <para><b>Returns null instead of throwing when a player is already at a table</b>, and that is
    /// the design decision Phase 3 turns on. A tournament must not evict somebody from a casual game
    /// they are in the middle of, so "not now" is an ordinary answer the sweeper retries on its next
    /// tick — not an error. What stops that being unbounded is the pairing's presence window: when it
    /// closes, whoever is still elsewhere walks over, because being at another table is the player's
    /// own doing and is exactly what a no-show is.</para>
    ///
    /// <para>The two seat locks are taken in a fixed (id-ordered) sequence. Two pairings never share a
    /// player, so they cannot contend — but a fixed order costs nothing and removes the whole class of
    /// question, which is the same reason <see cref="LockPlayerAsync"/> is always taken after the
    /// matchmaking lock and never before.</para>
    ///
    /// <para>🩸 Both players' open challenges are withdrawn in this transaction. Not tidiness: a
    /// challenge left standing can be TAKEN by a stranger, and <see cref="JoinAsync"/> checks the
    /// joiner's seat rather than the poster's — so a player seated in a tournament while holding an
    /// open challenge would end up with two live clocks through no fault of their own.</para>
    /// </summary>
    public async Task<Guid?> SeatTournamentPairingAsync(
        string slug, Guid playerA, Guid playerB, string? speed, bool cube, int matchTo,
        CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);
        await using var tx = await conn.BeginTransactionAsync(ct);

        // Resolved against the registry exactly as every other entry point does. If the section or the
        // game has been taken dark since the draw, this throws and the sweeper retries — a tournament
        // whose game an operator has just switched off should stall, not quietly deal boards.
        var game = await LoadPlayableGameAsync(conn, tx, playerA, slug, ct);

        // A speed is a NAME resolved against the platform's allow-list — the same rule a challenge
        // follows. It was already validated when the tournament was created; re-resolving here rather
        // than storing milliseconds means a preset an operator has since retuned is honoured, and an
        // unrecognised name degrades to the section's own clock instead of failing a whole round.
        var settings = (game.Settings.WithSpeed(game.SettingsJson, speed) ?? game.Settings) with { Cube = cube };

        await conn.ExecuteAsync(new CommandDefinition(
            "select pg_advisory_xact_lock(hashtext('clover:matchmaking:' || @gameId::text))",
            new { gameId = game.Id }, tx, cancellationToken: ct));

        foreach (var uid in new[] { playerA, playerB }.OrderBy(u => u))
            await LockPlayerAsync(conn, tx, uid, ct);

        // The one-seat rule, asked rather than asserted. Either player being elsewhere means "not yet".
        if (await FindRunningMatchAsync(conn, tx, playerA, null, ct) is not null ||
            await FindRunningMatchAsync(conn, tx, playerB, null, ct) is not null)
        {
            await tx.RollbackAsync(ct);
            return null;
        }

        // `link` rather than `public`: this row is not a challenge anybody may claim — it already has
        // both its players — and describing it as public would be a lie about a row that is only
        // reachable by the two people the bracket named. (`direct` is refused by the schema without an
        // invited_player, and there is nobody to invite: they are both already sitting here.)
        var matchId = await conn.QuerySingleAsync<Guid>(new CommandDefinition("""
            insert into public.game_matches
              (game_id, player_a, player_b, stake_sun, status, settings, visibility, match_to)
            values
              (@gameId, @a, @b, 0, 'matched', @settings::jsonb, 'link', @matchTo)
            returning id
            """, new { gameId = game.Id, a = playerA, b = playerB, settings = settings.ToJson(), matchTo },
            tx, cancellationToken: ct));

        await WithdrawOpenChallengesAsync(conn, tx, playerA, matchId, ct);
        await WithdrawOpenChallengesAsync(conn, tx, playerB, matchId, ct);

        var row = await LoadAsync(conn, tx, matchId, ct);
        await tx.CommitAsync(ct);

        log.LogInformation(
            "Games: tournament pairing seated as match {Match} ({Slug}), {A} vs {B}, first to {Length}",
            matchId, slug, playerA, playerB, matchTo);

        // Outside the transaction, because it is an HTTP call to the chain — the same rule every other
        // path here follows. A match with no commitment cannot roll a verifiable die and so will not
        // start; StartIfReadyAsync retries this if it fails now.
        if (row!.ServerSeedCommit is null) await EnsureFairnessAsync(matchId, row.Network, ct);

        return matchId;
    }

    /// <summary>
    /// Release a tournament board nobody played — the walkover path. Tournaments Phase 3.
    ///
    /// <para>Refuses to touch a match that has STARTED: once the board is dealt the result belongs to
    /// the players and to <see cref="MatchClockSweeper"/>, which forfeits an abandoned game properly.
    /// This only ever cancels a row that never left <c>matched</c>.</para>
    ///
    /// <para>Cancelling matters beyond tidiness — an uncancelled row keeps holding both players' seats
    /// under the platform-wide one-seat rule, so the walked-over player could not be paired in the next
    /// round and the tournament would stall on a match that never happened.</para>
    /// </summary>
    public async Task<bool> ReleaseUnplayedTournamentMatchAsync(
        Guid matchId, string reason, CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);
        await using var tx = await conn.BeginTransactionAsync(ct);

        var row = await LoadAsync(conn, tx, matchId, ct);
        if (row is null || row.Status != "matched") { await tx.RollbackAsync(ct); return false; }

        var cancelled = await conn.ExecuteAsync(new CommandDefinition(
            "update public.game_matches set status = 'cancelled' where id = @matchId and status = 'matched'",
            new { matchId }, tx, cancellationToken: ct));

        if (cancelled != 1) { await tx.RollbackAsync(ct); return false; }

        // The explanation goes in the transcript, not only in a log line: the players are owed one and
        // the transcript is the one place both of them can read it. Best-effort — a row that somehow
        // already carries ply 0 must not stop the cancellation, which is the part that matters.
        try
        {
            await WritePlyAsync(conn, tx, matchId, 0, "system", null, "system", null,
                new { @event = "tournament_walkover", reason }, null, 0, ct);
        }
        catch (PostgresException e) when (e.SqlState == "23505")
        {
            // Unique (match_id, ply) — ply 0 is already written. Nothing to add.
        }

        await tx.CommitAsync(ct);
        log.LogInformation("Games: tournament match {Match} released unplayed — {Reason}", matchId, reason);
        return true;
    }

    /// <summary>
    /// Is this player sitting at a table right now? The platform-wide one-seat rule, asked as a
    /// question rather than enforced as a refusal. Tournaments Phase 3.
    ///
    /// <para>The tournament engine needs it to tell two very different facts apart at the moment a
    /// presence window closes on a pairing that never got a board: <b>"you were playing something
    /// else"</b>, which is a no-show and costs the player the match, and <b>"the server could not seat
    /// you"</b>, which is nobody's fault and must not. Advisory by nature — the seat is decided under
    /// the locks in <see cref="SeatTournamentPairingAsync"/>, never here.</para>
    /// </summary>
    public async Task<bool> IsSeatedAsync(Guid uid, CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);
        return await conn.ExecuteScalarAsync<bool>(new CommandDefinition($"""
            select exists (
              select 1 from public.game_matches m
               where m.status in ({RunningStatuses}) and (m.player_a = @uid or m.player_b = @uid)
            )
            """, new { uid }, cancellationToken: ct));
    }

    /// <summary>
    /// Refuse a CASUAL seat to a player who owes a tournament round. Tournaments Phase 3.
    ///
    /// <para>The other half of Phase 3's seating answer, and the half that keeps the first one from
    /// costing anybody a match. Without it, a player who wins a quarterfinal and wanders into a quick
    /// game during the break is at another table when their semifinal opens — and forfeits it. A
    /// tournament pairing is a table they have already agreed to sit at; the one-seat rule simply has
    /// to know that.</para>
    ///
    /// <para>Called only from the three casual entry points. The tournament seating path deliberately
    /// does NOT call it — the node it is seating is the very node that would refuse it.</para>
    /// </summary>
    private static async Task RequireNoTournamentRoundDueAsync(
        NpgsqlConnection conn, NpgsqlTransaction tx, Guid uid, CancellationToken ct)
    {
        var title = await conn.ExecuteScalarAsync<string?>(new CommandDefinition("""
            select t.title
              from public.game_tournament_matches n
              join public.game_tournaments t on t.id = n.tournament_id
             where t.status = 'running'
               and n.status in ('pending','ready','in_progress')
               and (n.player_a = @uid or n.player_b = @uid)
             order by n.round, n.slot
             limit 1
            """, new { uid }, tx, cancellationToken: ct));

        if (title is not null)
            throw new ConflictException(
                $"You are in a round of “{title}”. Play that match first — a tournament seat is a table you have already taken.");
    }

    /// <summary>
    /// The match this player is sitting at right now, <b>across every game on the platform</b>, or null.
    /// Not merely a challenge waiting — see <see cref="RunningStatuses"/> for why that distinction is the
    /// whole rule.
    ///
    /// <para><b>Deliberately NOT scoped to one game</b>, and that is Ramin's call (2026-07-30) rather
    /// than a tidy-up. The rule used to be "one at a time, per game", which is enough to stop two
    /// deadlines inside one game but not the thing that actually matters: <b>a player who is losing a
    /// staked match must not be able to sit down anywhere else</b>, because every table is a claim on the
    /// same wallet. Per-game, the day a second staking game ships, a losing player could put the same
    /// coin at risk twice.</para>
    ///
    /// <para>It returns the game's NAME as well as its id because the refusal has to say <i>where</i> they
    /// already are — "you are already at a table" is useless advice when the table is in a section they
    /// are not looking at.</para>
    /// </summary>
    private static async Task<RunningMatchRow?> FindRunningMatchAsync(
        NpgsqlConnection conn, NpgsqlTransaction tx, Guid uid, Guid? exceptId, CancellationToken ct)
        => await conn.QuerySingleOrDefaultAsync<RunningMatchRow>(new CommandDefinition($"""
            select m.id                                   as Id,
                   m.game_id                              as GameId,
                   coalesce(g.name_i18n ->> 'en', g.slug) as GameName
              from public.game_matches m
              join public.games g on g.id = m.game_id
             where m.status in ({RunningStatuses})
               and (m.player_a = @uid or m.player_b = @uid)
               and (@exceptId::uuid is null or m.id <> @exceptId::uuid)
             order by m.created_at desc limit 1
            """, new { uid, exceptId }, tx, cancellationToken: ct));

    /// <summary>A seat this player is already occupying. Sealed class of init properties, so Dapper
    /// matches BY NAME and an added column cannot silently shift a positional record's arguments.</summary>
    private sealed class RunningMatchRow
    {
        public Guid Id { get; init; }
        public Guid GameId { get; init; }
        public string GameName { get; init; } = "";
    }

    /// <summary>
    /// Refuse to seat a player who is already seated — anywhere on the platform.
    ///
    /// <para>⚠️ Every caller must hold BOTH the per-game matchmaking lock and
    /// <see cref="LockPlayerAsync"/> before asking. The per-game lock alone was sufficient only while
    /// the rule itself was per-game; a platform-wide check under a per-game lock can be raced by two
    /// entry points in two different games, and both would find nothing.</para>
    /// </summary>
    private static async Task RequireNotInAGameAsync(
        NpgsqlConnection conn, NpgsqlTransaction tx, Guid uid, Guid? exceptId, CancellationToken ct)
    {
        if (await FindRunningMatchAsync(conn, tx, uid, exceptId, ct) is { } running)
            throw new ConflictException(
                $"You are already at a table in {running.GameName}. Finish or leave that match first.");
    }

    /// <summary>
    /// Serialize everything that could seat this ONE player, whichever game it happens in.
    ///
    /// <para>Taken <b>after</b> the per-game matchmaking lock at every call site, always in that order —
    /// which is what keeps it deadlock-free: two operations in different games hold different game locks
    /// and then queue on the same player lock, so there is no cycle to close.</para>
    /// </summary>
    private static Task LockPlayerAsync(
        NpgsqlConnection conn, NpgsqlTransaction tx, Guid uid, CancellationToken ct)
        => conn.ExecuteAsync(new CommandDefinition(
            "select pg_advisory_xact_lock(hashtext('clover:seat:' || @uid::text))",
            new { uid }, tx, cancellationToken: ct));

    /// <summary>
    /// Withdraw every OTHER challenge this player has waiting on this board.
    ///
    /// <para>Called in the same transaction as whatever replaced them, which is what makes
    /// "one at a time" true at every instant rather than true only until somebody uses two entry
    /// points. Scoped to <c>player_a</c> because an <c>open_challenge</c> never has a player B — that
    /// is what makes it open.</para>
    /// </summary>
    /* ═══════════════════════════ telling people things happened ═══════════════════════════
     *
     * Both of these run AFTER the transaction has committed and both swallow their own failures — a
     * notification is a courtesy, and a courtesy that can roll back a match or throw out of a join is
     * not one. `NotificationService.SendAsync` already swallows DB errors; the try here covers the
     * name lookup, which is a second query and can fail on its own.
     */

    /// <summary>The display name to put in a message: username, falling back to something neutral.</summary>
    private static async Task<string> NameOfAsync(NpgsqlConnection conn, Guid userId, CancellationToken ct)
        => await conn.ExecuteScalarAsync<string?>(new CommandDefinition(
            "select coalesce(nullif(username,''), 'a player') from public.users where id = @userId",
            new { userId }, cancellationToken: ct)) ?? "a player";

    private async Task NotifyChallengedAsync(NpgsqlConnection conn, Guid invited, Guid challenger,
        string slug, long stakeSun, Guid matchId, CancellationToken ct)
    {
        try
        {
            var who = await NameOfAsync(conn, challenger, ct);
            await notifications.NotifyGameChallengeAsync(
                invited.ToString(), who, GameLabel(slug), stakeSun, matchId.ToString(), ct);
        }
        catch (Exception) { /* a courtesy that breaks the thing it announces is not one */ }
    }

    private async Task NotifyMatchStartedAsync(NpgsqlConnection conn, Guid opener, Guid joiner,
        string slug, Guid matchId, CancellationToken ct)
    {
        try
        {
            var who = await NameOfAsync(conn, joiner, ct);
            await notifications.NotifyGameMatchStartedAsync(
                opener.ToString(), who, GameLabel(slug), matchId.ToString(), ct);
        }
        catch (Exception) { /* same */ }
    }

    /// <summary>
    /// Tell both seats the match is over — AFTER the commit, always.
    ///
    /// A notification written inside the settling transaction would survive a rollback as an
    /// announcement of a match that never finished. It is cheap to get this wrong and expensive to
    /// explain, so every caller here sits below its own <c>CommitAsync</c>.
    /// </summary>
    private async Task NotifyFinishedAsync(NpgsqlConnection conn, MatchRow? row, CancellationToken ct)
    {
        if (row is null || row.Status != "finished" || row.Winner is not { } winner) return;
        // PlayerA is non-nullable — a match row cannot exist without its opener. PlayerB can be absent
        // (a challenge nobody took), and a match with one seat has no result to announce.
        if (row.PlayerB is not { } b) return;
        var a = row.PlayerA;
        var loser = winner == a ? b : a;

        try
        {
            var game = GameLabel(await SlugOfAsync(conn, row.GameId, ct));
            var winnerName = await NameOfAsync(conn, winner, ct);
            var loserName = await NameOfAsync(conn, loser, ct);
            await notifications.NotifyGameWonAsync(
                winner.ToString(), loserName, game, row.StakeSun, row.Id.ToString(), ct);
            await notifications.NotifyGameLostAsync(
                loser.ToString(), winnerName, game, row.StakeSun, row.Id.ToString(), ct);
        }
        catch (Exception) { /* a courtesy must never break a settled match */ }
    }

    private static async Task<string> SlugOfAsync(NpgsqlConnection conn, Guid gameId, CancellationToken ct)
        => await conn.ExecuteScalarAsync<string?>(new CommandDefinition(
            "select slug from public.games where id = @gameId",
            new { gameId }, cancellationToken: ct)) ?? "";

    /// <summary>A human name for a slug. Deliberately not a DB read — this is one word in a sentence.</summary>
    private static string GameLabel(string slug) =>
        slug.Length == 0 ? "the game" : char.ToUpperInvariant(slug[0]) + slug[1..];

    /// <summary>
    /// Withdraw every OTHER challenge this player has waiting, <b>on any game</b>.
    ///
    /// <para>🩸 <b>Platform-wide since 2026-07-30, and it is the half of the one-seat rule that is easy
    /// to miss.</b> <see cref="RequireNotInAGameAsync"/> only guards the player who is acting; nothing
    /// guards the OWNER of a challenge when a stranger takes it. So while this was per-game, a player
    /// could post a challenge on one game, sit down at another, and then be seated a second time the
    /// moment somebody accepted the challenge they had left behind — the exact hole the platform-wide
    /// rule exists to close, reached from the one direction the guard cannot see.</para>
    ///
    /// <para>Called in the same transaction as whatever replaced them, which is what makes "one at a
    /// time" true at every instant rather than true only until somebody uses two entry points. Scoped to
    /// <c>player_a</c> because an <c>open_challenge</c> never has a player B — that is what makes it
    /// open.</para>
    /// </summary>
    private static Task<int> WithdrawOpenChallengesAsync(
        NpgsqlConnection conn, NpgsqlTransaction tx, Guid uid, Guid keepId, CancellationToken ct)
        => conn.ExecuteAsync(new CommandDefinition("""
            update public.game_matches set status = 'cancelled'
             where status = 'open_challenge' and player_a = @uid and id <> @keepId
            """, new { uid, keepId }, tx, cancellationToken: ct));

    /// <summary>
    /// May this caller take this challenge? The one place the three visibilities are interpreted for a
    /// claim — <see cref="JoinAsync"/> checks it twice (before and under the lock) and both calls land
    /// here, so the rule cannot be enforced differently on the two passes.
    /// </summary>
    private static void RequireMayClaim(MatchRow row, Guid uid)
    {
        var mayClaim = row.Visibility switch
        {
            "public" => true,
            // Holding the id IS the credential. There is nothing further to check: it was minted by
            // gen_random_uuid and shared by the only person who had it.
            "link" => true,
            "direct" => row.InvitedPlayer == uid,
            // A visibility nobody has taught this method about is refused, not waved through. The DB
            // CHECK makes it unreachable today; the day someone adds a fourth, the safe answer is no.
            _ => false,
        };

        if (!mayClaim) throw new NotFoundException("Match not found");
    }

    /* ═══════════════════════════ provable fairness ═══════════════════════════ */

    /// <summary>
    /// Publish the commitment and pick the anchor block. Games Phase 4.
    ///
    /// <para>Order matters and it is the whole scheme: the seed is generated and its hash stored
    /// FIRST, and the block height chosen is one that has <b>not been produced</b>. A server that
    /// could see the block before committing could generate seeds until it found one that wins;
    /// committing to a future height removes that, because you cannot simulate a game that depends on
    /// a hash nobody has mined.</para>
    ///
    /// <para>Idempotent on <c>server_seed is null</c>, under the row lock — so two callers racing (the
    /// claimer's REST call and a hub join) cannot produce two commitments for one match.</para>
    /// </summary>
    private async Task<MatchRow?> EnsureFairnessAsync(Guid matchId, string? network, CancellationToken ct)
    {
        // Read the chain head BEFORE taking the lock. A null head (beacon unreachable) is not fatal:
        // the match records that it has no anchor and the verify page says so, rather than the platform
        // quietly claiming an anchor it does not have. Phase 5 refuses to START an unanchored staked
        // match — see StartIfReadyAsync.
        var head = await beacon.GetHeadNumberAsync(network, ct);

        // +2 rather than +1: our reading of "head" is already a moment old, and a height that turns out
        // to be the block being produced right now would shrink the unpredictability window to nothing.
        long? target = head is { } h ? h + 2 : null;

        await using var conn = await db.OpenAsync(ct);
        await using var tx = await conn.BeginTransactionAsync(ct);

        var row = await LoadAsync(conn, tx, matchId, ct);
        if (row is null || row.ServerSeed is not null) { await tx.RollbackAsync(ct); return row; }

        var seed = BackgammonFairness.NewSeedHex();
        await conn.ExecuteAsync(new CommandDefinition("""
            update public.game_matches
               set fairness_version    = @version,
                   server_seed         = @seed,
                   server_seed_commit  = @commit,
                   client_seed_a       = coalesce(client_seed_a, @fallbackA),
                   client_seed_b       = coalesce(client_seed_b, @fallbackB),
                   beacon_network      = @network,
                   beacon_block_number = @target
             where id = @matchId and server_seed is null
            """, new
        {
            matchId,
            version = BackgammonFairness.Version,
            seed,
            commit = BackgammonFairness.Commit(seed),
            fallbackA = BackgammonFairness.NewClientSeedHex(),
            fallbackB = BackgammonFairness.NewClientSeedHex(),
            network,
            target,
        }, tx, cancellationToken: ct));

        var after = await LoadAsync(conn, tx, matchId, ct);
        await tx.CommitAsync(ct);

        log.LogInformation("Games: match {Match} committed, anchor block {Block} on {Network}",
            matchId, target?.ToString(CultureInfo.InvariantCulture) ?? "none", network);
        return after;
    }

    /// <summary>
    /// Fetch the anchor block's hash. Retries briefly because the height was chosen two blocks ahead:
    /// TRON produces one every ~3s, so it is normally already there by the time both players have
    /// loaded the board, and when it is not, a few seconds' wait at the start of a game is a far better
    /// answer than starting without the anchor.
    /// </summary>
    private async Task<string?> ResolveAnchorAsync(string? network, long height, CancellationToken ct)
    {
        for (var attempt = 0; attempt < 4; attempt++)
        {
            var hash = await beacon.GetBlockHashAsync(network, height, ct);
            if (!string.IsNullOrEmpty(hash)) return hash;
            if (attempt < 3) await Task.Delay(TimeSpan.FromSeconds(1.5), ct);
        }
        log.LogWarning("Games: anchor block {Block} on {Network} never resolved", height, network);
        return null;
    }

    /// <summary>
    /// A client seed as the player supplied it, or a fresh one. Hex-ish and bounded rather than
    /// free-form: it goes into a canonical string the browser verifier re-derives byte for byte, so
    /// anything that could disagree about encoding, case or length is rejected at the door instead of
    /// producing a match nobody can verify.
    /// </summary>
    private static string NormalizeClientSeed(string? supplied)
    {
        if (string.IsNullOrWhiteSpace(supplied)) return BackgammonFairness.NewClientSeedHex();

        var seed = supplied.Trim().ToLowerInvariant();
        if (seed.Length is < 4 or > 64 || !seed.All(c => char.IsAsciiLetterOrDigit(c) || c is '-' or '_'))
            throw new BadRequestException("A dice seed must be 4–64 characters of letters, digits, - or _.");
        return seed;
    }

    /// <summary>Withdraw an open challenge nobody has taken. Anything further along is a game, not an offer.</summary>
    public async Task<MatchSnapshot> CancelAsync(Guid matchId, string userId, CancellationToken ct = default)
    {
        var uid = ParseUserId(userId);
        await using var conn = await db.OpenAsync(ct);
        await using var tx = await conn.BeginTransactionAsync(ct);

        var row = await LoadAsync(conn, tx, matchId, ct) ?? throw new NotFoundException("Match not found");
        RequirePlayer(row, uid);
        if (row.Status != "open_challenge")
            throw new ConflictException("This match has already started.");

        await conn.ExecuteAsync(new CommandDefinition(
            "update public.game_matches set status = 'cancelled' where id = @matchId",
            new { matchId }, tx, cancellationToken: ct));

        var after = await LoadAsync(conn, tx, matchId, ct);
        await tx.CommitAsync(ct);
        return await SnapshotAsync(after!, ct);
    }

    /* ═══════════════════════════ reads ═══════════════════════════ */

    /// <summary>One match, for a player in it. Anyone else is told it does not exist.</summary>
    public async Task<MatchSnapshot> GetAsync(Guid matchId, string userId, CancellationToken ct = default)
    {
        var uid = ParseUserId(userId);
        await using var conn = await db.OpenAsync(ct);
        var row = await LoadAsync(conn, null, matchId, ct) ?? throw new NotFoundException("Match not found");
        // Not ForbiddenException: a match id is a guessable-shaped uuid, and "exists but not yours" is a
        // free confirmation that a given id is real. Same reasoning as the registry's hidden games.
        if (row.PlayerA != uid && row.PlayerB != uid) throw new NotFoundException("Match not found");
        return await SnapshotAsync(row, ct);
    }

    /// <summary>
    /// A snapshot with NO caller check, for pushing to a hub group. Safe because the group is built from
    /// <see cref="GetAsync"/>, which already refused everyone who is not a player — this is the same
    /// audience, re-served. It is deliberately not reachable from a controller.
    /// </summary>
    internal async Task<MatchSnapshot?> GetForBroadcastAsync(Guid matchId, CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);
        var row = await LoadAsync(conn, null, matchId, ct);
        return row is null ? null : await SnapshotAsync(row, ct);
    }

    /// <summary>
    /// Everything needed to re-check a finished match, for anyone — no account, no session. Games
    /// Phase 4.
    ///
    /// <para>🚨 <b>The gate is the WHERE clause, not a conditional column.</b> This query simply does not
    /// match a row that is still playable, so a match in progress is reported as absent rather than
    /// returned with some fields blanked. One condition, in one place, deciding whether the seed exists
    /// in the result at all — a projection that conditionally nulls a secret is a projection somebody
    /// later edits without noticing what it was for.</para>
    ///
    /// <para>Built in Postgres and returned verbatim, like the rest of this API: the transcript reaches
    /// the verifier as the database holds it, with nothing re-serialized on the way and therefore
    /// nothing that can quietly differ from what was recorded.</para>
    /// </summary>
    public async Task<string> GetVerificationJsonAsync(Guid matchId, CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);
        var json = await conn.ExecuteScalarAsync<string>(new CommandDefinition("""
            select json_build_object(
              'matchId',    m.id,
              'gameSlug',   g.slug,
              'status',     m.status,
              'resultKind', m.result_kind,
              'winner',     case when m.winner is null then null
                                 when m.winner = m.player_a then 'a' else 'b' end,
              'stakeSun',   m.stake_sun,
              'network',    m.network,
              'startedAt',  m.started_at,
              'finishedAt', m.finished_at,
              -- Match play. The verifier recomputes the score from the transcript and compares it with
              -- these, so publishing them is what makes the claim checkable rather than asserted.
              'matchTo',    m.match_to,
              'scoreA',     m.score_a,
              'scoreB',     m.score_b,
              'players', json_build_object(
                'a', json_build_object('username', ua.username, 'displayName', ua.display_name, 'avatarUrl', ua.avatar_url),
                'b', case when ub.id is null then null else
                     json_build_object('username', ub.username, 'displayName', ub.display_name, 'avatarUrl', ub.avatar_url) end
              ),
              'fairness', json_build_object(
                'version',           m.fairness_version,
                'commit',            m.server_seed_commit,
                'clientSeedA',       m.client_seed_a,
                'clientSeedB',       m.client_seed_b,
                'beaconNetwork',     m.beacon_network,
                'beaconBlockNumber', m.beacon_block_number,
                'beaconBlockHash',   m.beacon_block_hash,
                'rollIndex',         m.roll_index,
                'serverSeed',        m.server_seed
              ),
              'transcript', coalesce((
                select json_agg(json_build_object(
                  'ply',            p.ply,
                  'side',           p.side,
                  'kind',           p.kind,
                  'dice',           p.dice,
                  'move',           p.move,
                  'stateHashAfter', p.state_hash_after,
                  'serverTs',       p.server_ts
                ) order by p.ply)
                from public.game_moves p where p.match_id = m.id
              ), '[]'::json)
            )::text
              from public.game_matches m
              join public.games g on g.id = m.game_id
              left join public.users ua on ua.id = m.player_a
              left join public.users ub on ub.id = m.player_b
             where m.id = @matchId
               -- A match anyone could still be playing is NOT verifiable yet, and must not be, because
               -- the seed is in this payload. Named as the live set rather than the terminal one so a
               -- new terminal status cannot accidentally leave a finished match unverifiable forever.
               and m.status not in ('open_challenge','matched','staking','in_progress')
            """, new { matchId }, cancellationToken: ct));

        return json ?? throw new NotFoundException("No verifiable match with that id.");
    }

    /// <summary>The match this player is currently in for a game, or null. Drives "resume" on page load.</summary>
    public async Task<MatchSnapshot?> GetActiveAsync(string userId, string slug, CancellationToken ct = default)
    {
        var uid = ParseUserId(userId);
        await using var conn = await db.OpenAsync(ct);
        var id = await conn.QuerySingleOrDefaultAsync<Guid?>(new CommandDefinition($"""
            select m.id from public.game_matches m
              join public.games g on g.id = m.game_id
             where g.slug = @slug and m.status in ({ActiveStatuses}) and (m.player_a = @uid or m.player_b = @uid)
             order by m.created_at desc limit 1
            """, new { slug, uid }, cancellationToken: ct));

        if (id is null) return null;
        var row = await LoadAsync(conn, null, id.Value, ct);
        return row is null ? null : await SnapshotAsync(row, ct);
    }

    /* ═══════════════════════════ the lobby, history and the tally ═══════════════════════════ */

    /// <summary>
    /// The challenges this player may act on. Games Phase 9.
    ///
    /// <para><b>What a lobby reveals is a decision, and here it is.</b> A waiting challenge carries a
    /// stake, so its owner is worth thinking about before they are listed. Three rows appear: public
    /// challenges posted by other people, challenges addressed to this caller, and this caller's own
    /// (so the page can show their share link and let them withdraw it). Nothing else — a
    /// <c>link</c> challenge belonging to somebody else is absent, which is the entire point of it.</para>
    ///
    /// <para>Each row names the challenger by <c>username</c>, <c>display_name</c> and
    /// <c>avatar_url</c>: all three are already public on this platform at <c>/u/[username]</c>, and
    /// naming them is what makes "rematch" and "challenge by username" mean anything. What is NOT here
    /// is the challenger's user id — a uuid that appears on no other public surface — nor any balance,
    /// wallet or history. The stake shown is the stake of the match, which the joiner is about to match
    /// and therefore has to see.</para>
    ///
    /// <para>Authenticated only, by route. There is no guest lobby: a logged-out visitor gets the
    /// anonymized counts from <c>GamesService.GetLobbyJsonAsync</c> instead, which names nobody.</para>
    /// </summary>
    public async Task<string> ListChallengesJsonAsync(string userId, string slug, CancellationToken ct = default)
    {
        var uid = ParseUserId(userId);
        await using var conn = await db.OpenAsync(ct);

        // The registry gate first: a dark game has no lobby, and says so the same way every other games
        // route does — 404, never an empty list, which would confirm the slug exists.
        var game = await LoadPlayableGameAsync(conn, null, uid, slug, ct);

        var json = await conn.ExecuteScalarAsync<string>(new CommandDefinition("""
            select json_build_object(
              'slug', @slug,
              'challenges', coalesce((
                select json_agg(x.payload order by x.mine desc, x.for_me desc, x.created_at)
                  from (
                    select
                      (m.player_a = @uid)                             as mine,
                      coalesce(m.invited_player = @uid, false)        as for_me,
                      m.created_at,
                      json_build_object(
                        'matchId',    m.id,
                        'stakeSun',   m.stake_sun,
                        'visibility', m.visibility,
                        -- 🩸 Match play added the biggest term of the offer and did not put it here, so
                        -- for a week the lobby asked strangers to accept a bet without saying whether it
                        -- was one game or fifteen. On a staked challenge that decides how long their coin
                        -- stays held. Every row that predates match play carries 1, which reads as the
                        -- single game it was.
                        'matchTo',    m.match_to,
                        'mine',       m.player_a = @uid,
                        'forMe',      coalesce(m.invited_player = @uid, false),
                        'createdAt',  m.created_at,
                        'challenger', json_build_object(
                          'username',    u.username,
                          'displayName', u.display_name,
                          'avatarUrl',   u.avatar_url
                        )
                      ) as payload
                      from public.game_matches m
                      join public.users u on u.id = m.player_a
                     where m.game_id = @gameId
                       and m.status = 'open_challenge'
                       and m.player_b is null
                       and (
                             (m.visibility = 'public' and m.player_a <> @uid)
                          or m.invited_player = @uid
                          or m.player_a = @uid
                       )
                     order by (m.player_a = @uid) desc,
                              coalesce(m.invited_player = @uid, false) desc,
                              m.created_at
                     limit 60
                  ) x
              ), '[]'::json)
            )::text
            """, new { slug, uid, gameId = game.Id }, cancellationToken: ct));

        return json ?? """{"challenges":[]}""";
    }

    /// <summary>
    /// This player's own matches, newest first. Games Phase 9.
    ///
    /// <para>Scoped to the caller by the WHERE clause rather than filtered afterwards, so there is no
    /// arrangement of arguments that returns somebody else's games. <c>verifiable</c> mirrors the exact
    /// condition <see cref="GetVerificationJsonAsync"/> gates on, so a row the history offers a verify
    /// link for is a row that page will actually serve.</para>
    ///
    /// <para><c>netSun</c> is what the match did to this player's balance, and it is computed here
    /// rather than in the browser because it is the one number a player will check against their wallet.
    /// A voided match is zero — the stakes went back — and free play is zero because nothing moved.</para>
    /// </summary>
    public async Task<string> ListHistoryJsonAsync(
        string userId, string slug, int limit, int offset, CancellationToken ct = default)
    {
        var uid = ParseUserId(userId);
        // Clamped rather than validated: a page asking for 10 000 rows is a bug in the page, not an
        // attack to refuse, and answering with 50 is more useful than answering with a 400.
        var take = Math.Clamp(limit, 1, 50);
        var skip = Math.Max(0, offset);

        await using var conn = await db.OpenAsync(ct);
        await LoadPlayableGameAsync(conn, null, uid, slug, ct);

        var json = await conn.ExecuteScalarAsync<string>(new CommandDefinition("""
            with mine as (
              select m.*
                from public.game_matches m
                join public.games g on g.id = m.game_id
               where g.slug = @slug
                 and (m.player_a = @uid or m.player_b = @uid)
                 -- An open challenge is not history; it is the lobby, and it has its own endpoint.
                 and m.status <> 'open_challenge'
            )
            select json_build_object(
              'slug',  @slug,
              'total', (select count(*) from mine),
              'matches', coalesce((
                select json_agg(payload order by sort_at desc)
                  from (
                    select coalesce(m.finished_at, m.started_at, m.created_at) as sort_at,
                      json_build_object(
                        'matchId',    m.id,
                        'status',     m.status,
                        'resultKind', m.result_kind,
                        'stakeSun',   m.stake_sun,
                        'payoutSun',  m.payout_sun,
                        'rakeSun',    m.rake_sun,
                        'plyCount',   m.ply_count,
                        'network',    m.network,
                        'startedAt',  m.started_at,
                        'finishedAt', m.finished_at,
                        'createdAt',  m.created_at,
                        -- null = no result (voided, cancelled, still being adjudicated), which is a
                        -- genuinely different thing from a loss and is drawn differently.
                        'won',        case when m.winner is null then null else m.winner = @uid end,
                        'netSun',     case
                                        when m.status <> 'finished' or m.stake_sun = 0 or m.winner is null then 0
                                        when m.winner = @uid then m.payout_sun - m.stake_sun
                                        else -m.stake_sun
                                      end,
                        'verifiable', m.server_seed is not null
                                      and m.status not in ('open_challenge','matched','staking','in_progress'),
                        'opponent',   case
                                        when o.id is null then null
                                        else json_build_object(
                                          'username',    o.username,
                                          'displayName', o.display_name,
                                          'avatarUrl',   o.avatar_url)
                                      end
                      ) as payload
                      from mine m
                      left join public.users o
                             on o.id = case when m.player_a = @uid then m.player_b else m.player_a end
                     order by coalesce(m.finished_at, m.started_at, m.created_at) desc
                     limit @take offset @skip
                  ) p
              ), '[]'::json)
            )::text
            """, new { slug, uid, take, skip }, cancellationToken: ct));

        return json ?? """{"matches":[],"total":0}""";
    }

    /// <summary>
    /// The player's tally for one game. Games Phase 9.
    ///
    /// <para>Derived on every read rather than kept in a column, and that is the same argument Phase 6
    /// made for the abuse counter: a stored aggregate needs something to maintain it, and the day that
    /// something stops running the number is quietly wrong in a place a player is looking. This is a
    /// handful of counts over one player's own rows on an index that already exists.</para>
    ///
    /// <para><c>played</c> counts finished matches only. A voided match is reported separately instead
    /// of being folded into losses, because a player who was refunded did not lose.</para>
    /// </summary>
    public async Task<string> GetStatsJsonAsync(string userId, string slug, CancellationToken ct = default)
    {
        var uid = ParseUserId(userId);
        await using var conn = await db.OpenAsync(ct);
        await LoadPlayableGameAsync(conn, null, uid, slug, ct);

        var json = await conn.ExecuteScalarAsync<string>(new CommandDefinition("""
            select json_build_object(
              'slug',         @slug,
              'played',       count(*) filter (where m.status = 'finished'),
              'won',          count(*) filter (where m.status = 'finished' and m.winner = @uid),
              'lost',         count(*) filter (where m.status = 'finished' and m.winner is not null and m.winner <> @uid),
              'voided',       count(*) filter (where m.status = 'voided'),
              'stakedPlayed', count(*) filter (where m.status = 'finished' and m.stake_sun > 0),
              'stakedWon',    count(*) filter (where m.status = 'finished' and m.stake_sun > 0 and m.winner = @uid),
              'wageredSun',   coalesce(sum(m.stake_sun) filter (where m.status = 'finished'), 0),
              'netSun',       coalesce(sum(case
                                when m.status <> 'finished' or m.stake_sun = 0 or m.winner is null then 0
                                when m.winner = @uid then m.payout_sun - m.stake_sun
                                else -m.stake_sun
                              end), 0),
              'lastPlayedAt', max(coalesce(m.finished_at, m.started_at, m.created_at))
                                filter (where m.status <> 'open_challenge')
            )::text
              from public.game_matches m
              join public.games g on g.id = m.game_id
             where g.slug = @slug and (m.player_a = @uid or m.player_b = @uid)
            """, new { slug, uid }, cancellationToken: ct));

        return json ?? """{"played":0,"won":0}""";
    }

    /* ═══════════════════════════ the turn loop ═══════════════════════════ */

    /// <summary>
    /// Both seats are connected — deal the position and start the clock. Idempotent: called on every
    /// join, and does nothing once the match is already running.
    ///
    /// <para>The clock starts HERE, not when the challenge was accepted, because a player who has not
    /// loaded the board yet is not thinking — they are downloading. Starting it any earlier would let a
    /// fast connection take time off a slow one before either had seen a checker.</para>
    /// </summary>
    public async Task<MatchSnapshot?> StartIfReadyAsync(Guid matchId, CancellationToken ct = default)
    {
        // Look before locking. Resolving the anchor is an HTTP call to a TRON node with a retry, and
        // holding a row lock across a network hop would block the other player's every action for as
        // long as the chain is slow.
        MatchRow? peek;
        await using (var peekConn = await db.OpenAsync(ct))
            peek = await LoadAsync(peekConn, null, matchId, ct);

        if (peek is null || peek.Status != "matched" || peek.PlayerB is null) return null;

        // A match with no commitment cannot roll a verifiable die, so it must not start. Normally set
        // by the claimer's own call; this is the retry for the case where that one failed.
        if (peek.ServerSeed is null)
        {
            peek = await EnsureFairnessAsync(matchId, peek.Network, ct);
            if (peek?.ServerSeed is null) return null;
        }

        var anchor = peek.BeaconBlockHash;
        if (anchor is null && peek.BeaconBlockNumber is { } height)
            anchor = await ResolveAnchorAsync(peek.BeaconNetwork ?? peek.Network, height, ct);

        // Free play may proceed unanchored — the commit alone still binds the server to a seed it chose
        // before either client seed was known, and the verify page states plainly that the chain link is
        // missing. MONEY may not: with a stake on the table, "we could not reach the chain" is not a
        // reason to fall back to a weaker guarantee. Dead code until Phase 5, and deliberately written
        // now so the money path cannot inherit the lenient branch by default.
        if (anchor is null && peek.StakeSun > 0)
            throw new ConflictException("The fairness anchor is unavailable — a staked match will not start without it.");

        // Read both players' balances and resolve the escrow wallet BEFORE opening the transaction. Same
        // rule as the anchor above: everything that talks to the network happens while no row is locked.
        StakePreparation? prep = null;
        long dailyCap = 0;
        if (peek.StakeSun > 0)
        {
            prep = await escrow.PrepareAsync(matchId, ct);
            // Unavailable ⇒ return null and change nothing: the match stays at `matched` and the next
            // join retries. Refused ⇒ this match can never be funded, so say so and cancel it.
            if (prep.Outcome == StakeOutcome.Unavailable) return null;
            if (prep.Outcome == StakeOutcome.Refused)
                return await AbandonStakedMatchAsync(matchId, prep.Reason!, ct);
            dailyCap = await ReadDailyCapAsync(ct);
        }

        await using var conn = await db.OpenAsync(ct);
        await using var tx = await conn.BeginTransactionAsync(ct);

        var row = await LoadAsync(conn, tx, matchId, ct);
        if (row is null || row.Status != "matched" || row.PlayerB is null)
        {
            await tx.RollbackAsync(ct);
            return null;
        }

        // 🔒 The stake is taken HERE, in the transaction that deals the position — so a match either
        // starts with both stakes held or does not start. There is no ordering in which one player is
        // committed and the other is not, and no window in which a dealt board exists without an escrow
        // behind it.
        if (row.StakeSun > 0)
        {
            var claim = await escrow.LockAsync(conn, tx, matchId, prep!, dailyCap, ct);
            if (!claim.Locked)
            {
                await tx.RollbackAsync(ct);
                return await AbandonStakedMatchAsync(matchId, claim.Message(row.StakeSun), ct);
            }
        }

        var now = DateTimeOffset.UtcNow;
        var settings = MatchSettings.FromJson(row.Settings);
        // Who opens. Real backgammon opens with a single die each and the higher plays that roll; v1
        // draws for it instead and records the draw as ply 0, so the transcript still answers "why did
        // A start?" without a rule the UI has no way to show yet.
        var first = RandomNumberGenerator.GetInt32(0, 2) == 0 ? Side.A : Side.B;
        var state = BackgammonMatchState.New(first);
        var clock = MatchClock.Start(settings.PerMoveMs, settings.ReserveMs, now);

        await conn.ExecuteAsync(new CommandDefinition("""
            update public.game_matches
               set status = 'in_progress', started_at = @now, state = @state::jsonb, clock = @clock::jsonb,
                   ply_count = 1, beacon_block_hash = @anchor
             where id = @matchId
            """, new { matchId, now = now.UtcDateTime, state = state.ToJson(), clock = clock.ToJson(), anchor },
            tx, cancellationToken: ct));

        // Ply 0 carries the fairness header as well as who opens, so the transcript is self-describing:
        // a verifier reading it from the top learns the commitment and the anchor before the first roll,
        // in the same order the players did.
        await WritePlyAsync(conn, tx, matchId, 0, "system", null, "system", null, new
        {
            @event = "start",
            first = first.Token(),
            fairnessVersion = row.FairnessVersion,
            commit = row.ServerSeedCommit,
            clientSeedA = row.ClientSeedA,
            clientSeedB = row.ClientSeedB,
            beaconNetwork = row.BeaconNetwork,
            beaconBlock = row.BeaconBlockNumber,
            beaconHash = anchor,
            matchTo = row.MatchTo,
        }, state.Game.StateHash(), 0, ct);

        var after = await LoadAsync(conn, tx, matchId, ct);
        await tx.CommitAsync(ct);
        log.LogInformation("Games: match {Match} started, {First} opens, anchor {Anchor}",
            matchId, first.Token(), anchor ?? "none");
        return await SnapshotAsync(after!, ct);
    }

    /// <summary>
    /// A staked match that could not hold its stakes. Cancelled — not started, and not left sitting at
    /// <c>matched</c> where two people would stare at a board that never deals.
    ///
    /// <para>The reason is written into the transcript as ply 0 rather than only into a log line,
    /// because the players are owed an explanation and the transcript is the one place both of them can
    /// read. Nothing was locked (the claim failed or never ran), so there is nothing to refund — which
    /// is exactly why this is <c>cancelled</c> and not <c>voided</c>.</para>
    /// </summary>
    private async Task<MatchSnapshot?> AbandonStakedMatchAsync(Guid matchId, string reason, CancellationToken ct)
    {
        await using var conn = await db.OpenAsync(ct);
        await using var tx = await conn.BeginTransactionAsync(ct);

        var row = await LoadAsync(conn, tx, matchId, ct);
        if (row is null || row.Status != "matched") { await tx.RollbackAsync(ct); return null; }

        await conn.ExecuteAsync(new CommandDefinition(
            "update public.game_matches set status = 'cancelled' where id = @matchId and status = 'matched'",
            new { matchId }, tx, cancellationToken: ct));

        // Best-effort: a match that has somehow already recorded ply 0 must not fail to cancel because
        // of it. The cancellation is the point; the explanation is a courtesy.
        try
        {
            await WritePlyAsync(conn, tx, matchId, 0, "system", null, "system", null,
                new { @event = "stake_failed", reason }, null, 0, ct);
        }
        catch (PostgresException e) when (e.SqlState == "23505")
        {
            log.LogWarning("Games: match {Match} already had a ply 0 when the stake failed", matchId);
        }

        var after = await LoadAsync(conn, tx, matchId, ct);
        await tx.CommitAsync(ct);
        log.LogWarning("Games: match {Match} cancelled before dealing — {Reason}", matchId, reason);
        return await SnapshotAsync(after!, ct) with { Problem = reason };
    }

    /// <summary>The live per-user daily staking ceiling. See <see cref="DailyCapOf"/> for why it is not snapshotted.</summary>
    private async Task<long> ReadDailyCapAsync(CancellationToken ct)
    {
        await using var conn = await db.OpenAsync(ct);
        var json = await conn.ExecuteScalarAsync<string?>(new CommandDefinition(
            "select value::text from public.platform_settings where key = 'games_settings'",
            cancellationToken: ct));
        return DailyCapOf(json);
    }

    /// <summary>
    /// Roll the dice for the side on roll.
    ///
    /// <para><b>The numbers are DERIVED, not drawn.</b> Since Phase 4 they are a function of the seed
    /// the server committed to before either client seed was known, both players' seeds, a chain block
    /// nobody had mined at commit time, and the roll's index — so "the server rolled again until it
    /// liked the result" is not a thing that can be done quietly, it is a thing that fails a hash.</para>
    ///
    /// <para>The roll is written to the transcript as its own ply BEFORE the player has chosen
    /// anything, carrying its index. That ordering is the point: a verifier can see the roll was fixed
    /// at the moment it was published, independently of what was played with it.</para>
    ///
    /// <para>A match with no fairness inputs cannot roll at all. There is no CSPRNG fallback and there
    /// must never be one — a fallback that produces unverifiable dice under load or after a partial
    /// failure is exactly the shape of an excuse nobody could disprove.</para>
    /// </summary>
    public Task<MatchSnapshot> RollAsync(Guid matchId, string userId, CancellationToken ct = default)
        => MutateAsync(matchId, userId, static (ctx) =>
        {
            if (!ctx.State.CanRoll) throw new ConflictException("The dice are already rolled.");
            if (ctx.Fairness is null)
                throw new ConflictException("This match has no published dice commitment and cannot be played.");

            var index = ctx.RollIndex;
            var dice = BackgammonFairness.Roll(ctx.Fairness, index);
            ctx.State = ctx.State.WithRoll(dice);
            ctx.NextRollIndex = index + 1;
            ctx.Plies.Add(new PendingPly("roll", dice, new { rollIndex = index }, ctx.State.Game.StateHash()));

            // A roll with nothing playable is a real, ordinary outcome — the turn passes. Committing it
            // here rather than making the player press something means they are never asked to
            // acknowledge a move they cannot make while their own clock runs.
            if (ctx.State.TurnComplete) ctx.CommitTurn();
        }, ct);

    /// <summary>
    /// Play one checker. The turn commits itself the moment the engine has nothing left to offer.
    ///
    /// <para><b>The client names a square, not a move.</b> It sends from/to/die and the server picks the
    /// matching move out of what the engine just offered — so the <c>hit</c> flag, which decides whether
    /// a checker goes to the bar, is derived from the real position rather than accepted from the
    /// browser. A client that could assert "this was not a hit" could quietly un-hit its opponent.</para>
    ///
    /// <para><paramref name="die"/> may be 0 for "whichever works". Only bear-offs are ever ambiguous
    /// (a 6 and a 5 can both take a checker off the 4-point), and there the lower die is chosen, which is
    /// the courteous default — every option here is already on a maximal path, so none of them is a
    /// rules violation.</para>
    /// </summary>
    public Task<MatchSnapshot> MoveAsync(
        Guid matchId, string userId, int from, int to, int die, CancellationToken ct = default)
        => MutateAsync(matchId, userId, ctx =>
        {
            if (ctx.State.Dice is null) throw new ConflictException("Roll before moving.");

            var chosen = ctx.State.LegalNextMoves()
                .Where(m => m.From == from && m.To == to && (die == 0 || m.Die == die))
                .OrderBy(m => m.Die)
                .Cast<CheckerMove?>()
                .FirstOrDefault()
                ?? throw new BadRequestException($"Illegal move {from}/{to}.");

            ctx.State = ctx.State.WithMove(chosen);
            if (ctx.State.TurnComplete) ctx.CommitTurn();
        }, ct);

    /// <summary>
    /// Take back the last checker of an unfinished turn. Safe by construction: nothing about a turn
    /// reaches the transcript until it is complete, so there is nothing to un-write. Once the last die
    /// is spent the turn commits and this stops being possible — which is the same moment a player
    /// picks up the dice on a real board.
    /// </summary>
    public Task<MatchSnapshot> UndoAsync(Guid matchId, string userId, CancellationToken ct = default)
        => MutateAsync(matchId, userId, static (ctx) =>
        {
            if (ctx.State.Played.Count == 0) throw new ConflictException("Nothing to take back.");
            ctx.State = ctx.State.Undo();
        }, ct);

    /* ═══════════════════════════ the doubling cube (Phase 8) ═══════════════════════════ */

    /// <summary>
    /// Offer a double: this game becomes worth twice as much, if the opponent accepts it.
    ///
    /// <para><b>The value does not change here.</b> A cube on the table is worth what it was worth
    /// until the answer arrives, which is exactly why a DROPPED double scores at the old value. The
    /// engine models it that way (<see cref="BackgammonCube.Double"/> only records who offered), so
    /// this endpoint has no arithmetic to get wrong.</para>
    ///
    /// <para><b>The clock passes to the answerer.</b> Offering spends the offerer's turn time and
    /// starts the opponent's, so thinking about a double costs the person thinking — and a double
    /// cannot be used to stop your own clock. Every path that asks who may be flagged reads
    /// <see cref="OnClock"/>, which knows about this.</para>
    ///
    /// <para>Legality is the engine's, and it answers with a REASON rather than a boolean, so the
    /// refusal a player sees names the actual rule: not your cube, not before you have rolled, not in
    /// the Crawford game, not on a one-point match, not while the platform has the cube switched off.</para>
    /// </summary>
    public Task<MatchSnapshot> DoubleAsync(Guid matchId, string userId, CancellationToken ct = default)
        => MutateAsync(matchId, userId, static (ctx) =>
        {
            var veto = ctx.Cube.MayDouble(ctx.Mover, ctx.CubeContext);
            if (veto != CubeVeto.None) throw new ConflictException(CubeRefusal(veto));

            ctx.Cube = ctx.Cube.Double(ctx.Mover, ctx.CubeContext);
            ctx.Plies.Add(new PendingPly("double", null,
                new { @event = "double", from = ctx.Cube.Value, to = ctx.Cube.OfferedValue },
                ctx.State.Game.StateHash()));
            ctx.PassClock();
        }, ct, requireTurn: false);

    /// <summary>
    /// Accept the double: the value doubles and <b>the cube becomes yours</b> — only you may turn it
    /// next. That transfer is the whole strategic content of the cube, and it is what makes accepting
    /// a real decision rather than a free upgrade.
    ///
    /// <para>The clock passes back to the doubler, whose turn it still is and who now rolls.</para>
    /// </summary>
    public Task<MatchSnapshot> TakeAsync(Guid matchId, string userId, CancellationToken ct = default)
        => MutateAsync(matchId, userId, static (ctx) =>
        {
            var veto = ctx.Cube.MayAnswer(ctx.Mover);
            if (veto != CubeVeto.None) throw new ConflictException(CubeRefusal(veto));

            ctx.Cube = ctx.Cube.Take(ctx.Mover);
            ctx.Plies.Add(new PendingPly("take", null,
                new { @event = "take", cube = ctx.Cube.Value, owner = ctx.Cube.OwnerToken },
                ctx.State.Game.StateHash()));
            ctx.PassClock();
        }, ct, requireTurn: false, allowWhileDoubling: true);

    /// <summary>
    /// Decline the double: the game ends now and the doubler takes it at the value <b>before</b> the
    /// double — a dropped 2 is worth 2, not 4.
    ///
    /// <para>⚠️ Recorded as <c>drop</c> and never as <c>pass</c>. <c>pass</c> has meant "a turn with no
    /// legal move" since the first game this platform ever ran, and a declined double filed under it
    /// would read to both replayers as an unplayable roll.</para>
    ///
    /// <para>Scored as a normal win, because a game nobody finished cannot have produced a gammon —
    /// however hopeless the position looked when the double arrived.</para>
    /// </summary>
    public Task<MatchSnapshot> DropAsync(Guid matchId, string userId, CancellationToken ct = default)
        => MutateAsync(matchId, userId, static (ctx) =>
        {
            var veto = ctx.Cube.MayAnswer(ctx.Mover);
            if (veto != CubeVeto.None) throw new ConflictException(CubeRefusal(veto));

            var (winner, points) = ctx.Cube.Drop(ctx.Mover);
            ctx.Plies.Add(new PendingPly("drop", null,
                new { @event = "drop", cube = ctx.Cube.Value, points, winner = winner.Token() },
                ctx.State.Game.StateHash()));

            // The offer has been answered, so it is no longer pending — but the VALUE stays where it
            // was, and that is the value the game scores at. Clearing the offer here also means the
            // finished row cannot be left looking like a match frozen mid-decision.
            ctx.Cube = BackgammonCube.Resume(ctx.Cube.Value, ctx.Cube.Owner);
            ctx.FinishGame(winner, BackgammonResult.Normal, "drop");
        }, ct, requireTurn: false, allowWhileDoubling: true);

    /// <summary>
    /// A cube refusal in words a player can act on. The engine's veto is an enum precisely so the
    /// message can be written once here instead of being reconstructed at each call site — and so
    /// Phase 9's disabled button can explain itself with the same vocabulary.
    /// </summary>
    private static string CubeRefusal(CubeVeto veto) => veto switch
    {
        CubeVeto.Disabled => "This match is played without the doubling cube.",
        CubeVeto.SingleGame => "There is no cube in a one-game match.",
        CubeVeto.MatchOver => "This match is over.",
        CubeVeto.GameOver => "This game is over.",
        CubeVeto.DecisionPending => "There is already a double on the table.",
        CubeVeto.CrawfordGame => "No doubling in the Crawford game.",
        CubeVeto.NotOnRoll => "You can only double on your own turn.",
        CubeVeto.AlreadyRolled => "Double before you roll, not after.",
        CubeVeto.NotYourCube => "The cube is not yours.",
        CubeVeto.AtCeiling => "The cube is already at 64.",
        CubeVeto.NoOffer => "There is no double to answer.",
        _ => "That is not a legal cube action.",
    };

    /// <summary>
    /// Concede the whole MATCH. Recorded as a ply so the transcript explains the result without a
    /// footnote.
    ///
    /// <para>No points are awarded: the match was not won on the board, and a score claiming otherwise
    /// would be a lie about what was played. In a one-point match this is indistinguishable from
    /// <see cref="ResignGameAsync"/>, which is why the existing endpoint keeps this meaning — "I give
    /// up" has always ended the whole thing here, and it still does.</para>
    /// </summary>
    public Task<MatchSnapshot> ResignAsync(Guid matchId, string userId, CancellationToken ct = default)
        => MutateAsync(matchId, userId, static (ctx) =>
        {
            ctx.Plies.Add(new PendingPly("resign", null, new { @event = "resign", scope = "match" },
                ctx.State.Game.StateHash()));
            ctx.FinishMatch(ctx.Mover.Opponent(), "resign");
            // Allowed with a double on the table: giving up is never something to be locked out of, and
            // a player who would rather concede the match than answer is entitled to.
        }, ct, requireTurn: false, allowWhileDoubling: true);

    /// <summary>
    /// Concede THIS GAME. The opponent scores it and the match plays on.
    ///
    /// <para>Scored as a normal loss — 1 point <b>times the cube</b>, so conceding a game that has been
    /// doubled to 4 concedes 4 points, which is what the doubling was for. There is no separate
    /// arithmetic for a concession, and this version does not offer conceding at a higher level, so
    /// the only thing that differs from a game played out is what <c>result_kind</c> would record if
    /// this happened to be the game that decided the match.</para>
    ///
    /// <para>On a one-point match it is exactly <see cref="ResignAsync"/> — the award ends the match on
    /// the spot — so a client may offer whichever of the two it likes without special-casing.</para>
    /// </summary>
    public Task<MatchSnapshot> ResignGameAsync(Guid matchId, string userId, CancellationToken ct = default)
        => MutateAsync(matchId, userId, static (ctx) =>
        {
            ctx.Plies.Add(new PendingPly("resign", null, new { @event = "resign", scope = "game" },
                ctx.State.Game.StateHash()));
            // At the current cube: conceding a game that has been doubled to 4 concedes 4 points, which
            // is what the doubling was for. MutateAsync reads the multiplier off ctx.Cube for every
            // game ending, so there is nothing to pass here — and nothing to forget.
            ctx.FinishGame(ctx.Mover.Opponent(), BackgammonResult.Normal, "resign");
            // With a double pending this is equivalent to dropping it, and is allowed for the same
            // reason: a player may always give up.
        }, ct, requireTurn: false, allowWhileDoubling: true);

    /// <summary>
    /// The clock ran out. Called by <see cref="MatchClockSweeper"/>, never by a player — so it takes the
    /// row lock and re-checks the deadline itself rather than trusting the caller's reading of it. If a
    /// move landed in the meantime, the flag simply does not fall and this returns null.
    /// </summary>
    public async Task<MatchSnapshot?> FlagTimeoutAsync(Guid matchId, CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);
        await using var tx = await conn.BeginTransactionAsync(ct);

        var row = await LoadAsync(conn, tx, matchId, ct);
        if (row is null || row.Status != "in_progress") { await tx.RollbackAsync(ct); return null; }

        var state = ReadState(row);
        var clock = MatchClock.FromJson(row.Clock);
        var now = DateTimeOffset.UtcNow;
        var cube = CubeOf(row);
        // Whoever is actually on the clock — which, with a double awaiting an answer, is the answerer
        // and not the side on roll. Flagging state.Turn here would take the match away from the player
        // who was waiting for a decision.
        var flagging = OnClock(state, cube);
        if (clock is null || !clock.HasFlagged(flagging, now)) { await tx.RollbackAsync(ct); return null; }

        var loser = flagging;
        var winnerId = loser == Side.A ? row.PlayerB!.Value : row.PlayerA;
        await WritePlyAsync(conn, tx, matchId, row.PlyCount, loser.Token(), PlayerIdOf(row, loser),
            "timeout", null, new { @event = "timeout" }, state.Game.StateHash(), row.GameIndex, ct);
        // 🩸 A flag ends the MATCH, not the game, and the score is NOT awarded for it. Two reasons, and
        // both are decisions rather than shortcuts: the match was won on the clock rather than on
        // points, so recording points would be a lie; and if a flag only ended the game, abandoning a
        // 15-point match would force the opponent to sit through fifteen consecutive timeouts.
        await FinishAsync(conn, tx, matchId, row.PlyCount + 1, state, clock.EndTurn(loser, now), winnerId,
            "timeout", ScoreOf(row), cube, now, ct);

        var after = await LoadAsync(conn, tx, matchId, ct);
        await tx.CommitAsync(ct);
        log.LogInformation("Games: match {Match} — {Loser} flagged", matchId, loser.Token());
        await NotifyFinishedAsync(conn, after, ct);
        return await SnapshotAsync(after!, ct);
    }

    /* ═══════════════════════════ fair play (Phase 6) ═══════════════════════════ */

    /// <summary>
    /// A player's socket dropped. Spend the match's one reconnection floor, if it is worth spending.
    ///
    /// <para><b>The policy this implements is "only the clock loses games", not "disconnects are
    /// forgiven".</b> The reserve already absorbs an ordinary drop; this exists for the one case the
    /// reserve cannot help with — dropping with seconds left, where a flaky mobile connection and
    /// deliberate stalling look identical and the honest player loses a staked game to their carrier.
    /// Thirty seconds, once per match, and only for the player actually on roll: see
    /// <see cref="MatchClock.CanArmGrace"/> for why both conditions are load-bearing.</para>
    ///
    /// <para>Returns null when nothing was armed, which is the ordinary case — most disconnects happen
    /// with plenty of reserve, or on the opponent's turn where nothing is at risk.</para>
    /// </summary>
    public async Task<MatchSnapshot?> ArmGraceAsync(Guid matchId, Guid userId, CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);
        await using var tx = await conn.BeginTransactionAsync(ct);

        var row = await LoadAsync(conn, tx, matchId, ct);
        if (row is null || row.Status != "in_progress" || (row.PlayerA != userId && row.PlayerB != userId))
        {
            await tx.RollbackAsync(ct);
            return null;
        }

        var clock = MatchClock.FromJson(row.Clock);
        BackgammonMatchState state;
        try { state = ReadState(row); }
        catch (Exception e) when (e is FormatException or ConflictException)
        {
            // An unreadable position is the recovery sweeper's problem, not the grace floor's.
            await tx.RollbackAsync(ct);
            return null;
        }

        var settings = MatchSettings.FromJson(row.Settings);
        var now = DateTimeOffset.UtcNow;
        var side = SideOf(row, userId);

        // OnClock, not state.Turn: a player who drops while a double awaits THEIR answer is the one
        // with something to lose, and is exactly who the reconnection floor exists for.
        if (clock is null || !clock.CanArmGrace(side, OnClock(state, CubeOf(row)), now, settings.GraceTriggerMs))
        {
            await tx.RollbackAsync(ct);
            return null;
        }

        var armed = clock.ArmGrace(now, settings.GraceFloorMs);
        await conn.ExecuteAsync(new CommandDefinition(
            "update public.game_matches set clock = @clock::jsonb where id = @matchId",
            new { matchId, clock = armed.ToJson() }, tx, cancellationToken: ct));

        var after = await LoadAsync(conn, tx, matchId, ct);
        await tx.CommitAsync(ct);
        log.LogInformation("Games: match {Match} — {Side} dropped on low reserve, grace floor armed for {Ms}ms",
            matchId, side.Token(), settings.GraceFloorMs);
        return await SnapshotAsync(after!, ct);
    }

    /// <summary>
    /// Rebuild a match whose stored position cannot be read, from its own append-only transcript — or
    /// void it and refund both players. Games Phase 6, driven by <c>GameRecoverySweeper</c>.
    ///
    /// <para><b>Voiding is the fallback, not the reflex.</b> A staked match should not be refunded
    /// because a JSON field moved in a deploy: the transcript is the source of truth and it is still
    /// there. Only when the replay cannot reproduce the recorded position — the transcript itself is
    /// incomplete, or contains something the rules do not allow — is the result genuinely unknowable,
    /// and then the only honest outcome is that nobody won and everybody gets their stake back.</para>
    ///
    /// <para>The rebuilt clock deliberately starts a FRESH turn at the moment of recovery. The old
    /// <c>TurnStartedAt</c> is however long the outage lasted ago, and charging a player for a period in
    /// which the server could not have accepted their move would be the clock taking a game away from
    /// someone for the platform's own failure.</para>
    /// </summary>
    public async Task<string> RecoverAsync(Guid matchId, CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);
        await using var tx = await conn.BeginTransactionAsync(ct);

        var row = await LoadAsync(conn, tx, matchId, ct);
        if (row is null || row.Status != "in_progress") { await tx.RollbackAsync(ct); return "not_in_progress"; }

        var plies = (await conn.QueryAsync<TranscriptRow>(new CommandDefinition("""
            select ply as PlyNumber, kind as Kind, dice::text as DiceJson,
                   move::text as MoveJson, state_hash_after as StateHashAfter, side as Side
              from public.game_moves where match_id = @matchId order by ply
            """, new { matchId }, tx, cancellationToken: ct))).ToList();

        // `side` is selected since Phase 8: who doubled and who answered is not derivable from the
        // payload the way a move's mover is from the turn, and a cube ply that cannot be attributed is
        // refused rather than guessed at.
        var replay = BackgammonReplay.Rebuild(
            [.. plies.Select(p => new BackgammonReplay.Ply(p.PlyNumber, p.Kind, p.DiceJson, p.MoveJson, p.StateHashAfter, p.Side))]);

        if (!replay.Ok || replay.State is null)
        {
            await tx.RollbackAsync(ct);
            log.LogError("Games: match {Match} could NOT be rebuilt after {Plies} plies — {Problem}",
                matchId, replay.PliesApplied, replay.Problem);
            return $"unrebuildable:{replay.Problem}";
        }

        // 🩸 The transcript's own arithmetic against the columns that will decide who gets paid.
        //
        // The score is recomputed from the game boundaries in the record, never read from the row. If
        // the two disagree, the honest answer is to REFUSE the rebuild and leave the match for a human:
        // restoring a position while the score behind it is disputed would hand the settlement a number
        // nobody can justify. A single-game match closes no games, so both sides are 0–0 and this is a
        // no-op for every match played before match play existed.
        if (replay.Score.ScoreA != row.ScoreA || replay.Score.ScoreB != row.ScoreB)
        {
            await tx.RollbackAsync(ct);
            log.LogError(
                "Games: match {Match} rebuild REFUSED — the transcript scores {TA}–{TB} but the row says {RA}–{RB}",
                matchId, replay.Score.ScoreA, replay.Score.ScoreB, row.ScoreA, row.ScoreB);
            return $"score_mismatch:transcript {replay.Score.ScoreA}-{replay.Score.ScoreB} vs row {row.ScoreA}-{row.ScoreB}";
        }

        var settings = MatchSettings.FromJson(row.Settings);
        var now = DateTimeOffset.UtcNow;
        var existing = MatchClock.FromJson(row.Clock);
        // Keep whatever reserve the players had banked if the clock survived; a clock that did not
        // survive is restarted whole, because inventing a reserve would be inventing a result.
        var clock = existing is null
            ? MatchClock.Start(settings.PerMoveMs, settings.ReserveMs, now)
            : existing with { TurnStartedAt = now };

        await conn.ExecuteAsync(new CommandDefinition("""
            update public.game_matches
               set state = @state::jsonb, clock = @clock::jsonb, recovered_at = now()
             where id = @matchId
            """, new { matchId, state = replay.State.ToJson(), clock = clock.ToJson() }, tx, cancellationToken: ct));

        await tx.CommitAsync(ct);
        log.LogWarning("Games: match {Match} rebuilt from its transcript ({Plies} plies replayed)", matchId, replay.PliesApplied);
        return "rebuilt";
    }

    /// <summary>
    /// Matches whose stored position or clock cannot be read, so nothing is currently able to end them.
    /// The recovery sweeper's work list — and the reason a staked match cannot quietly hang forever.
    /// </summary>
    public async Task<IReadOnlyList<Guid>> ListUnreadableAsync(CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);
        var rows = await conn.QueryAsync<(Guid Id, string? State, string? Clock)>(new CommandDefinition("""
            select id as Id, state::text as State, clock::text as Clock
              from public.game_matches where status = 'in_progress'
            """, cancellationToken: ct));

        var broken = new List<Guid>();
        foreach (var r in rows)
        {
            try
            {
                if (r.State is null or "" or "{}") { broken.Add(r.Id); continue; }
                _ = BackgammonMatchState.FromJson(r.State);
                if (MatchClock.FromJson(r.Clock) is null) broken.Add(r.Id);
            }
            catch (FormatException)
            {
                broken.Add(r.Id);
            }
        }
        return broken;
    }

    /// <summary>
    /// How many staked matches this player has lost on time recently, and the limit that bars them from
    /// staking again for a while.
    ///
    /// <para>Derived from the matches themselves rather than kept as a score, so it decays by
    /// arithmetic. A stored score needs a job to wind it down, and a job that quietly stops running
    /// turns a 24-hour ban into a permanent one that nobody chose and only the banned player notices.</para>
    /// </summary>
    private async Task RequireNotAbusingAsync(NpgsqlConnection conn, Guid uid, string? settingsJson, CancellationToken ct)
    {
        var (limit, hours) = AbuseKnobs(settingsJson);
        if (limit <= 0) return;

        var count = await conn.ExecuteScalarAsync<int>(new CommandDefinition(
            "select public.game_staked_timeout_count(@uid, @hours)",
            new { uid, hours }, cancellationToken: ct));

        if (count >= limit)
            throw new ConflictException(
                $"You have lost {count} staked matches on time in the last {hours} hours, so staked play is paused for now. Free games are unaffected.");
    }

    private static (int Limit, int Hours) AbuseKnobs(string? settingsJson)
    {
        if (string.IsNullOrWhiteSpace(settingsJson)) return (3, 24);
        try
        {
            using var doc = System.Text.Json.JsonDocument.Parse(settingsJson);
            var limit = doc.RootElement.TryGetProperty("abuse_timeout_limit", out var l) && l.TryGetInt32(out var lv) ? lv : 3;
            var hours = doc.RootElement.TryGetProperty("abuse_window_hours", out var h) && h.TryGetInt32(out var hv) ? hv : 24;
            return (limit, hours > 0 ? hours : 24);
        }
        catch (System.Text.Json.JsonException)
        {
            return (3, 24);
        }
    }

    private sealed class TranscriptRow
    {
        public int PlyNumber { get; init; }
        public string Kind { get; init; } = "";
        public string? DiceJson { get; init; }
        public string? MoveJson { get; init; }
        public string? StateHashAfter { get; init; }
        /// <summary>a | b | system. Needed by the cube plies — see <see cref="RecoverAsync"/>.</summary>
        public string? Side { get; init; }
    }

    /// <summary>Matches whose clock the sweeper must watch. Read once at startup and after every restart.</summary>
    public async Task<IReadOnlyList<(Guid MatchId, DateTimeOffset Deadline)>> ListRunningDeadlinesAsync(CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);
        var rows = await conn.QueryAsync<(Guid Id, string State, string Clock, string? CubeOffer)>(new CommandDefinition("""
            select id as Id, state::text as State, clock::text as Clock, cube_offer as CubeOffer
              from public.game_matches where status = 'in_progress'
            """, cancellationToken: ct));

        var live = new List<(Guid, DateTimeOffset)>();
        foreach (var r in rows)
        {
            try
            {
                var clock = MatchClock.FromJson(r.Clock);
                if (clock is null) continue;
                // The deadline belongs to whoever is on the clock. With a double pending that is the
                // ANSWERER, so `cube_offer` is selected purely to get this one question right: a
                // sweeper watching the wrong seat would let an unanswered double sit forever.
                var turn = BackgammonMatchState.FromJson(r.State).Turn;
                var onClock = TokenSide(r.CubeOffer) is { } offerer ? offerer.Opponent() : turn;
                live.Add((r.Id, clock.DeadlineFor(onClock)));
            }
            catch (FormatException e)
            {
                // A match whose state will not parse cannot be clocked. Phase 6 owns voiding these; the
                // sweeper's job is to not pretend it is watching something it cannot read.
                log.LogError(e, "Games: match {Match} has unreadable state — not being clocked", r.Id);
            }
        }
        return live;
    }

    /* ═══════════════════════ the shared mutation path ═══════════════════════ */

    /// <summary>
    /// Everything a player does goes through here, so the guards are written once: lock the row, check
    /// the match is running, check it is the caller's turn, and — before anything else — check whether
    /// their clock had already run out.
    ///
    /// <para><b>The clock is checked first and it wins.</b> A move that arrives after the flag has
    /// fallen is not a move, and the difference between "the sweeper got there first" and "the packet
    /// got here first" must not decide a game. Both paths reach the same verdict from the same stored
    /// deadline, so the result does not depend on who looked.</para>
    /// </summary>
    private async Task<MatchSnapshot> MutateAsync(
        Guid matchId, string userId, Action<TurnContext> mutate, CancellationToken ct,
        bool requireTurn = true, bool allowWhileDoubling = false)
    {
        var uid = ParseUserId(userId);
        await using var conn = await db.OpenAsync(ct);
        await using var tx = await conn.BeginTransactionAsync(ct);

        var row = await LoadAsync(conn, tx, matchId, ct) ?? throw new NotFoundException("Match not found");
        RequirePlayer(row, uid);
        if (row.Status != "in_progress") throw new ConflictException("This match is not in progress.");

        var state = ReadState(row);
        var clock = MatchClock.FromJson(row.Clock) ?? throw new ConflictException("This match has no readable clock.");
        var now = DateTimeOffset.UtcNow;
        var caller = SideOf(row, uid);
        var cube = CubeOf(row);
        // Not state.Turn — see OnClock. With a double on the table the answerer is the one thinking,
        // and therefore the one whose flag can fall.
        var onClock = OnClock(state, cube);

        if (clock.HasFlagged(onClock, now))
        {
            var loser = onClock;
            await WritePlyAsync(conn, tx, matchId, row.PlyCount, loser.Token(), PlayerIdOf(row, loser),
                "timeout", null, new { @event = "timeout" }, state.Game.StateHash(), row.GameIndex, ct);
            await FinishAsync(conn, tx, matchId, row.PlyCount + 1, state, clock.EndTurn(loser, now),
                loser == Side.A ? row.PlayerB!.Value : row.PlayerA, "timeout", ScoreOf(row), cube, now, ct);
            var flagged = await LoadAsync(conn, tx, matchId, ct);
            await tx.CommitAsync(ct);
            await NotifyFinishedAsync(conn, flagged, ct);
            return await SnapshotAsync(flagged!, ct);
        }

        // 🩸 A double on the table freezes the board. Without this the doubler could roll and move
        // while their opponent was still deciding whether to take — the answer would then be a
        // decision about a position that had already changed, which is not the wager the cube is.
        // Take, drop and the two resignations are the only things that may happen here.
        if (cube.IsPending && !allowWhileDoubling)
            throw new ConflictException("There is a double on the table. It has to be answered first.");

        if (requireTurn && caller != state.Turn) throw new ConflictException("It is not your turn.");

        var ctx = new TurnContext(state, clock, caller, now, FairnessOf(row), row.RollIndex, cube,
            MatchSettings.FromJson(row.Settings).Cube, ScoreOf(row));
        mutate(ctx);

        var ply = row.PlyCount;
        foreach (var pending in ctx.Plies)
        {
            await WritePlyAsync(conn, tx, matchId, ply++, ctx.Mover.Token(), PlayerIdOf(row, ctx.Mover),
                pending.Kind, pending.Dice, pending.Payload ?? new { }, pending.StateHash, row.GameIndex, ct);
        }

        // ── the three ways out, in the order of how much they end ──
        //
        // A MATCH ending (resign the match, and the flagged clock above) does NOT award points: it was
        // not won on the board, and the score must not claim otherwise. A GAME ending awards, and only
        // then is it asked whether that decided the match.
        if (ctx.MatchWinner is { } matchWinner)
        {
            await FinishAsync(conn, tx, matchId, ply, ctx.State, ctx.Clock,
                PlayerIdOf(row, matchWinner)!.Value, ctx.MatchResultKind!, ScoreOf(row), ctx.Cube, now, ct);
        }
        else if (ctx.GameWinner is { } gameWinner)
        {
            // The cube the GAME was played at — read before anything resets it. A drop leaves it at
            // the value before the double, which is exactly the value that scores.
            var cubeUsed = ctx.Cube.Value;
            var scored = ScoreOf(row).Award(gameWinner, ctx.GameResult!.Value, cubeUsed);

            // 🩸 The boundary is recorded for EVERY game of a match, including the one that ends it.
            // Writing it only when the match continues would leave the last game's points out of the
            // transcript, and the verifier — which recomputes the score from these plies — would then
            // call every finished match short by its final game.
            //
            // In a one-point match nothing is written at all. Those transcripts end with the last move
            // and always have; every match ever recorded here is one, and leaving them untouched is
            // what keeps them verifying byte for byte.
            if (row.MatchTo > 1)
                ply = await WriteGameEndAsync(conn, tx, row, ply, gameWinner, ctx, scored, cubeUsed, ct);

            if (scored.IsOver)
            {
                await FinishAsync(conn, tx, matchId, ply, ctx.State, ctx.Clock,
                    PlayerIdOf(row, gameWinner)!.Value, ctx.GameResultKind!, scored, ctx.Cube, now, ct);
            }
            else
            {
                ply = await NextGameAsync(conn, tx, row, ply, ctx, scored, now, ct);
            }
        }
        else
        {
            await conn.ExecuteAsync(new CommandDefinition("""
                update public.game_matches
                   set state = @state::jsonb, clock = @clock::jsonb, ply_count = @ply, roll_index = @rollIndex,
                       cube_value = @cubeValue, cube_owner = @cubeOwner, cube_offer = @cubeOffer
                 where id = @matchId
                """, new
            {
                matchId,
                state = ctx.State.ToJson(),
                clock = ctx.Clock.ToJson(),
                ply,
                rollIndex = ctx.NextRollIndex,
                // Written on every ordinary turn, not only on a cube action: this is the one update
                // path a double, a take and a drop all take, and a cube written anywhere else would be
                // a second place for it to be forgotten.
                cubeValue = ctx.Cube.Value,
                cubeOwner = ctx.Cube.OwnerToken,
                cubeOffer = ctx.Cube.OfferToken,
            }, tx, cancellationToken: ct));
        }

        var after = await LoadAsync(conn, tx, matchId, ct);
        await tx.CommitAsync(ct);
        await NotifyFinishedAsync(conn, after, ct);

        var snapshot = await SnapshotAsync(after!, ct);
        // The moment between games, carried by the message that announces it rather than stored. See
        // MatchSnapshot.LastGame: this is what lets the table name a result by its KIND instead of
        // inferring it from the points, which the cube made ambiguous.
        return ctx.GameWinner is { } finished && row.MatchTo > 1
            ? snapshot with
            {
                LastGame = new FinishedGameView(
                    row.GameIndex, finished.Token(), ctx.GameResultKind!, ctx.Cube.Value,
                    BackgammonMatchScore.PointsFor(ctx.GameResult!.Value, ctx.Cube.Value),
                    snapshot.ScoreA, snapshot.ScoreB),
            }
            : snapshot;
    }

    /// <summary>
    /// The mutable scratchpad one player action works on. It exists so the individual actions above read
    /// as the rule they implement instead of as five copies of the same load/validate/save.
    /// </summary>
    private sealed class TurnContext(
        BackgammonMatchState state, MatchClock clock, Side mover, DateTimeOffset now,
        FairnessInputs? fairness, int rollIndex, BackgammonCube cube, bool cubeEnabled,
        BackgammonMatchScore score)
    {
        public BackgammonMatchState State { get; set; } = state;
        public MatchClock Clock { get; private set; } = clock;
        public Side Mover { get; } = mover;
        public List<PendingPly> Plies { get; } = [];

        /// <summary>The cube, as it stands. Set by the three cube actions and by nothing else; every
        /// write path persists it, so an action that changes it here cannot fail to reach the row.</summary>
        public BackgammonCube Cube { get; set; } = cube;

        /// <summary>The terms this match was created under, so a cube switched on today cannot reach a
        /// match that started yesterday.</summary>
        public bool CubeEnabled { get; } = cubeEnabled;

        /// <summary>The series as the columns have it, including whether Crawford has been played.</summary>
        public BackgammonMatchScore Score { get; } = score;

        /// <summary>Everything outside the cube that decides whether it may be turned right now.</summary>
        public CubeContext CubeContext => new()
        {
            Score = Score,
            OnRoll = State.Turn,
            Enabled = CubeEnabled,
            DiceInHand = State.Dice is not null,
            GameOver = State.IsOver,
        };

        /// <summary>Hand the clock over without touching the board — what a cube decision does. The
        /// offerer's turn time is spent and the answerer's starts running, which is the whole reason a
        /// double is not free to sit on.</summary>
        public void PassClock() => Clock = Clock.EndTurn(Mover, now);

        /// <summary>
        /// Set when a GAME ended. In a single-game match that is also the end of the match, but the two
        /// are recorded separately because in a match to N they are different events — and conflating
        /// them is exactly how "first to 5" would quietly become "first to 1, played five times".
        /// </summary>
        public Side? GameWinner { get; private set; }

        /// <summary>What the game was worth, for the score. Null unless <see cref="GameWinner"/> is set.</summary>
        public BackgammonResult? GameResult { get; private set; }

        /// <summary>
        /// What <c>result_kind</c> records if this game turns out to end the match. Usually the result's
        /// own token — but a conceded game is scored as <c>Normal</c> and recorded as <c>resign</c>,
        /// because those are two different questions about the same event.
        /// </summary>
        public string? GameResultKind { get; private set; }

        /// <summary>Set when the MATCH ended outright, with no points awarded — a resignation of the
        /// whole match. The flagged clock takes the same path, in <c>MutateAsync</c>.</summary>
        public Side? MatchWinner { get; private set; }
        public string? MatchResultKind { get; private set; }

        /// <summary>The published inputs every roll derives from, or null on a match with no commitment.</summary>
        public FairnessInputs? Fairness { get; } = fairness;
        /// <summary>The index this turn's roll uses.</summary>
        public int RollIndex { get; } = rollIndex;
        /// <summary>What the counter becomes. Unchanged unless a roll actually happened.</summary>
        public int NextRollIndex { get; set; } = rollIndex;

        /// <summary>
        /// Close the turn: run the accumulated moves through the engine as one play, record it, charge
        /// the clock and hand over. If the play ended the game the engine says how — normal, gammon or
        /// backgammon — and that is what the match records.
        /// </summary>
        public void CommitTurn()
        {
            var dice = State.Dice!.Value;
            var (next, play) = State.Commit();
            Plies.Add(new PendingPly(
                play.IsPass ? "pass" : "move",
                dice,
                new { play = play.Canonical(), moves = play.Moves.Select(m => new { f = m.From, t = m.To, d = m.Die, h = m.Hit }) },
                next.Game.StateHash()));

            State = next;
            Clock = Clock.EndTurn(Mover, now);
            if (next.Game.IsOver)
            {
                var result = next.Game.Result!.Value;
                FinishGame(next.Game.Winner!.Value, result, BackgammonGame.ResultToken(result));
            }
        }

        /// <summary>
        /// A game ended on the board — or was conceded. The clock stops where it is; a finished game's
        /// clock is evidence.
        /// </summary>
        public void FinishGame(Side winner, BackgammonResult result, string resultKind)
        {
            GameWinner = winner;
            GameResult = result;
            GameResultKind = resultKind;
        }

        /// <summary>The whole match is over with no points awarded — see <see cref="MatchWinner"/>.</summary>
        public void FinishMatch(Side winner, string resultKind)
        {
            MatchWinner = winner;
            MatchResultKind = resultKind;
        }
    }

    private sealed record PendingPly(string Kind, DiceRoll? Dice, object? Payload, string StateHash);

    /* ═══════════════════════════ persistence helpers ═══════════════════════════ */

    /// <summary>
    /// Append one ply. <paramref name="gameIndex"/> says which game INSIDE the match it belongs to;
    /// <paramref name="ply"/> stays match-wide and monotonic, which is what keeps
    /// <c>UNIQUE (match_id, ply)</c> and the append-only trigger exactly as they were.
    /// </summary>
    private static async Task WritePlyAsync(
        NpgsqlConnection conn, NpgsqlTransaction tx, Guid matchId, int ply, string side, Guid? player,
        string kind, DiceRoll? dice, object move, string? stateHash, int gameIndex, CancellationToken ct)
    {
        await conn.ExecuteAsync(new CommandDefinition("""
            insert into public.game_moves (match_id, ply, side, player, kind, dice, move, state_hash_after, game_index)
            values (@matchId, @ply, @side, @player, @kind, @dice::jsonb, @move::jsonb, @stateHash, @gameIndex)
            """, new
        {
            matchId,
            ply,
            side,
            player,
            kind,
            dice = dice is null ? null : GameJson.Serialize(new[] { dice.Value.D1, dice.Value.D2 }),
            move = GameJson.Serialize(move),
            stateHash,
            gameIndex,
        }, tx, cancellationToken: ct));
    }

    /// <summary>
    /// End the match and, if there is money on it, book the money — in ONE transaction with the final
    /// ply the caller has just written.
    ///
    /// <para><b>That is the entire answer to "what if we crash between finishing and settling".</b> There
    /// is no between: either both happen or neither does, whichever of the three ways a game can end
    /// (played out, resigned, flagged) got here. <c>settle_game_match</c> answers <c>free_play</c> and
    /// does nothing when the stake is zero, so this is called unconditionally rather than behind a check
    /// somebody could forget to copy into the fourth ending.</para>
    /// </summary>
    private async Task FinishAsync(
        NpgsqlConnection conn, NpgsqlTransaction tx, Guid matchId, int plyCount,
        BackgammonMatchState state, MatchClock clock, Guid winnerId, string resultKind,
        BackgammonMatchScore score, BackgammonCube cube, DateTimeOffset now, CancellationToken ct)
    {
        await conn.ExecuteAsync(new CommandDefinition("""
            update public.game_matches
               set status = 'finished', winner = @winnerId, result_kind = @resultKind,
                   state = @state::jsonb, clock = @clock::jsonb, ply_count = @plyCount, finished_at = @now,
                   score_a = @scoreA, score_b = @scoreB, game_index = @gameIndex,
                   crawford_done = @crawfordDone,
                   cube_value = @cubeValue, cube_owner = @cubeOwner, cube_offer = @cubeOffer
             where id = @matchId
            """, new
        {
            matchId,
            winnerId,
            resultKind,
            state = state.ToJson(),
            clock = clock.ToJson(),
            plyCount,
            now = now.UtcDateTime,
            scoreA = score.ScoreA,
            scoreB = score.ScoreB,
            gameIndex = score.GameIndex,
            crawfordDone = score.CrawfordDone,
            // The cube the last game was played at, left standing on the finished row. It is evidence:
            // a match that ended 8–0 should be able to say the 8 came from a cube at 4 and a gammon.
            cubeValue = cube.Value,
            cubeOwner = cube.OwnerToken,
            cubeOffer = cube.OfferToken,
        }, tx, cancellationToken: ct));

        // Unchanged, and that is the headline of this whole initiative: ONE settlement, at the end of
        // the MATCH, on a flat pot. Points and the cube multiply the score, never the stake, so
        // settle_game_match did not have to learn that matches can now take several games.
        await escrow.SettleAsync(conn, tx, matchId, winnerId, ct);
    }

    /// <summary>
    /// A game ended and the match did not. Close the game in the transcript, deal the next one, and
    /// leave the match <c>in_progress</c> — which is what keeps the dice secret sealed (see
    /// <see cref="ProjectFairness"/>: the gate is the MATCH's status, and between games it has not
    /// moved).
    ///
    /// <para>Returns the new ply count. Everything here happens in the caller's transaction, so a
    /// crash between "game 2 is over" and "game 3 is dealt" cannot exist.</para>
    /// </summary>
    /// <summary>
    /// Close a game in the transcript: who won it, what it was worth, and the running score after it.
    /// This is what the replayers read to reconstruct a match's score **without trusting the columns**
    /// — so it is written for every game of a match, the last one included.
    /// </summary>
    private static async Task<int> WriteGameEndAsync(
        NpgsqlConnection conn, NpgsqlTransaction tx, MatchRow row, int ply, Side gameWinner,
        TurnContext ctx, BackgammonMatchScore scored, int cube, CancellationToken ct)
    {
        await WritePlyAsync(conn, tx, row.Id, ply, "system", null, "system", null, new
        {
            @event = "game_end",
            gameIndex = row.GameIndex,
            winner = gameWinner.Token(),
            resultKind = ctx.GameResultKind,
            // 🩸 Both replayers RECOMPUTE this cube from the double/take plies before this one and
            // refuse the transcript if it disagrees — so this field is a claim they check, not a claim
            // they believe. It is also why writing it wrongly fails loudly instead of quietly
            // multiplying somebody's score.
            points = BackgammonMatchScore.PointsFor(ctx.GameResult!.Value, cube),
            cube,
            scoreA = scored.ScoreA,
            scoreB = scored.ScoreB,
            matchTo = row.MatchTo,
            // The Crawford game is named in the record, because "why could nobody double in game 4?"
            // is a question a reader of the transcript should not have to reconstruct.
            crawford = ctx.Score.IsCrawfordGame,
        }, ctx.State.Game.StateHash(), row.GameIndex, ct);
        return ply + 1;
    }

    private async Task<int> NextGameAsync(
        NpgsqlConnection conn, NpgsqlTransaction tx, MatchRow row, int ply,
        TurnContext ctx, BackgammonMatchScore scored, DateTimeOffset now, CancellationToken ct)
    {
        var settings = MatchSettings.FromJson(row.Settings);
        // Who opens the next game, drawn exactly the way game one is drawn and recorded in the
        // transcript for the same reason. ⚠️ It is NOT taken from the fairness stream: game one's
        // opener is not either, and making the opening provable is a change that must be made for ALL
        // games at once and taught to both replayers — see the plan's Phase 6 note.
        var first = RandomNumberGenerator.GetInt32(0, 2) == 0 ? Side.A : Side.B;
        var state = BackgammonMatchState.New(first);

        // A fresh reserve each game — otherwise a fifteen-point match is decided by whoever still had
        // reserve left in game one.
        //
        // 🩸 But GraceUsed is CARRIED, not reset. The reconnection floor is a MATCH-level entitlement,
        // spent once; a fresh clock per game would hand a fifteen-point match fifteen of them, which is
        // precisely the drop-reconnect-drop exploit the once-per-match rule exists to prevent.
        var clock = MatchClock.Start(settings.PerMoveMs, settings.ReserveMs, now)
            with { GraceUsed = ctx.Clock.GraceUsed };

        await conn.ExecuteAsync(new CommandDefinition("""
            update public.game_matches
               set state = @state::jsonb, clock = @clock::jsonb, ply_count = @plyCount,
                   roll_index = @rollIndex, score_a = @scoreA, score_b = @scoreB, game_index = @gameIndex,
                   crawford_done = @crawfordDone,
                   cube_value = 1, cube_owner = null, cube_offer = null
             where id = @matchId
            """, new
        {
            matchId = row.Id,
            state = state.ToJson(),
            clock = clock.ToJson(),
            plyCount = ply + 1,
            // 🩸 The cube goes back to the centre with the board — it is per-GAME state. Crawford does
            // NOT: it is a fact about the match, and `Award` set it on the game that was played under
            // it. Carrying the cube across a boundary would let a game be worth 4 before anybody
            // doubled in it; forgetting Crawford would hand out a second free game.
            crawfordDone = scored.CrawfordDone,
            // 🩸 The dice stream CONTINUES across games — it is one commitment for the whole match.
            // Resetting this to 0 would replay game one's dice in game two, and the seed is not
            // published until the match is over, so nobody would notice until the verifier ran.
            rollIndex = ctx.NextRollIndex,
            scoreA = scored.ScoreA,
            scoreB = scored.ScoreB,
            gameIndex = scored.GameIndex,
        }, tx, cancellationToken: ct));

        await WritePlyAsync(conn, tx, row.Id, ply, "system", null, "system", null, new
        {
            @event = "game_start",
            gameIndex = scored.GameIndex,
            first = first.Token(),
            scoreA = scored.ScoreA,
            scoreB = scored.ScoreB,
            matchTo = row.MatchTo,
            // Whether the game being dealt is the Crawford one — recorded at the moment it is dealt,
            // so the transcript says why the cube was unavailable rather than leaving it to be inferred.
            crawford = scored.IsCrawfordGame,
        }, state.Game.StateHash(), scored.GameIndex, ct);

        log.LogInformation(
            "Games: match {Match} — game {Game} closed, score {A}–{B} of {To}, {First} opens next",
            row.Id, row.GameIndex, scored.ScoreA, scored.ScoreB, row.MatchTo, first.Token());

        return ply + 1;
    }

    /// <summary>
    /// The series, as the columns have it. Throws when they cannot have been produced by play — which
    /// the recovery sweeper turns into the unreadable-match path, exactly as an unreadable state blob
    /// already does. See <see cref="BackgammonMatchScore.Resume"/> for why guessing is worse.
    /// </summary>
    private static BackgammonMatchScore ScoreOf(MatchRow row)
        => BackgammonMatchScore.Resume(row.MatchTo, row.ScoreA, row.ScoreB, row.GameIndex, row.CrawfordDone);

    /// <summary>
    /// The cube, as the columns have it. Throws on a combination no legal sequence of doubles could
    /// produce — same posture as <see cref="ScoreOf"/>, and the database holds the identical pair of
    /// invariants in a CHECK, so a row would have to be edited past both to get here.
    /// </summary>
    private static BackgammonCube CubeOf(MatchRow row)
        => BackgammonCube.Resume(row.CubeValue, TokenSide(row.CubeOwner), TokenSide(row.CubeOffer));

    private static Side? TokenSide(string? token)
        => token switch { "a" => Side.A, "b" => Side.B, _ => null };

    /// <summary>
    /// Whose clock is running. <b>Not always the side on roll</b>, and this is the single most
    /// forgettable consequence of the cube: while a double sits on the table the ANSWERER is the one
    /// thinking, so they are the one who can flag — while <c>state.Turn</c> still names the doubler,
    /// who has not finished their turn and will roll if the double is taken.
    ///
    /// <para>Every path that asks a clock question goes through here — the mutation guard, the sweeper's
    /// flag, the deadline list, the grace floor and the snapshot. If any one of them read
    /// <c>state.Turn</c> instead, a player could be flagged while their opponent was the one deciding,
    /// or could sit on an unanswered double forever. Stated once so it cannot be half-applied.</para>
    /// </summary>
    private static Side OnClock(BackgammonMatchState state, BackgammonCube cube)
        => cube.Answerer ?? state.Turn;

    private static async Task<MatchRow?> LoadAsync(
        NpgsqlConnection conn, NpgsqlTransaction? tx, Guid matchId, CancellationToken ct)
        // `for update of m` and not a bare `for update`: the join also names public.games, and locking
        // the registry row on every move of every match would make an admin toggling a game's visibility
        // queue behind live play.
        => await conn.QuerySingleOrDefaultAsync<MatchRow>(new CommandDefinition($"""
            select m.id                  as Id,
                   m.game_id             as GameId,
                   m.status              as Status,
                   m.player_a            as PlayerA,
                   m.player_b            as PlayerB,
                   m.visibility          as Visibility,
                   m.invited_player      as InvitedPlayer,
                   m.stake_sun           as StakeSun,
                   m.network::text       as Network,
                   m.state::text         as State,
                   m.clock::text         as Clock,
                   m.settings::text      as Settings,
                   m.ply_count           as PlyCount,
                   m.winner              as Winner,
                   m.result_kind         as ResultKind,
                   -- Match play. `match_to = 1` on every row that predates it, which reads as the
                   -- single game the section has always played.
                   m.match_to            as MatchTo,
                   m.score_a             as ScoreA,
                   m.score_b             as ScoreB,
                   m.game_index          as GameIndex,
                   -- The cube (Phase 8). A centred 1 with no owner and no offer on every row that
                   -- predates it, which is the cube every match here has actually been played with.
                   m.cube_value          as CubeValue,
                   m.cube_owner          as CubeOwner,
                   m.cube_offer          as CubeOffer,
                   m.crawford_done       as CrawfordDone,
                   m.fairness_version    as FairnessVersion,
                   m.server_seed         as ServerSeed,
                   m.server_seed_commit  as ServerSeedCommit,
                   m.client_seed_a       as ClientSeedA,
                   m.client_seed_b       as ClientSeedB,
                   m.beacon_network      as BeaconNetwork,
                   m.beacon_block_number as BeaconBlockNumber,
                   m.beacon_block_hash   as BeaconBlockHash,
                   m.roll_index          as RollIndex,
                   m.rake_sun            as RakeSun,
                   m.payout_sun          as PayoutSun,
                   -- Booleans, not timestamps: Npgsql hands a timestamptz back as DateTime and this row
                   -- deliberately carries none (see the class remarks). The UI wants the FACTS anyway —
                   -- "settled" and "the coin arrived" — not the instants.
                   (m.settled_at is not null)   as Settled,
                   (m.disbursed_at is not null) as Paid,
                   (m.stake_sun > 0 and exists (
                      select 1 from public.game_ledger l
                       where l.match_id = m.id and l.kind = 'stake_lock' and l.released_at is null
                   ))                    as StakeHeld,
                   g.slug                as GameSlug
              from public.game_matches m
              join public.games g on g.id = m.game_id
             where m.id = @matchId
             {(tx is null ? "" : "for update of m")}
            """, new { matchId }, tx, cancellationToken: ct));

    /// <summary>
    /// The registry row, checked for playability by THIS viewer — the same rule
    /// <see cref="GamesService"/> reads with, restated because every tier here connects as
    /// <c>postgres</c> and bypasses RLS. Without it, a dark game would be playable by anyone who
    /// guessed the slug, which is exactly the hole a dark launch is supposed to close.
    /// </summary>
    private static async Task<PlayableGame> LoadPlayableGameAsync(
        NpgsqlConnection conn, NpgsqlTransaction? tx, Guid uid, string slug, CancellationToken ct)
    {
        var row = await conn.QuerySingleOrDefaultAsync<GameRow>(new CommandDefinition("""
            select g.id            as Id,
                   g.status        as Status,
                   g.rake_bps      as RakeBps,
                   g.min_stake_sun as MinStakeSun,
                   g.max_stake_sun as MaxStakeSun,
                   g.hidden_for_groups @> to_jsonb(
                     case when u.role = 'creator' then 'creator' else 'authenticated' end
                   )          as HiddenForMe,
                   coalesce(u.role = 'admin', false) as IsAdmin,
                   coalesce(
                     (select (value ->> 'enabled')::boolean from public.platform_settings where key = 'games_settings'),
                     false
                   )          as SectionEnabled,
                   coalesce(
                     (select value::text from public.platform_settings where key = 'games_settings'),
                     '{}'
                   )          as SettingsJson
              from public.games g
              left join public.users u on u.id = @uid
             where g.slug = @slug
            """, new { slug, uid }, tx, cancellationToken: ct))
            ?? throw new NotFoundException("Game not found");

        // Stated as a RULE, never as a list of "playable" statuses: the moment someone adds a status the
        // list would go stale silently, which is how sealed lotteries once fell off the public grid.
        var playable = row.Status is not ("hidden" or "coming_soon");
        var visible = row.IsAdmin || (row.SectionEnabled && playable && !row.HiddenForMe);
        if (!visible)
            throw new NotFoundException("Game not found");

        return new PlayableGame(
            row.Id,
            row.SettingsJson,
            MatchSettings.FromPlatform(row.SettingsJson, row.RakeBps),
            // 'live' is the ONE status that opens staking, and it is named positively on purpose. The
            // visibility rule above is a rule ("not hidden"); this is genuinely an allow-list of one,
            // because the safe default for a status nobody has thought about yet is "no money".
            AllowsStakes: row.Status == "live",
            MinStakeSun: row.MinStakeSun,
            MaxStakeSun: row.MaxStakeSun,
            DailyStakeCapSun: DailyCapOf(row.SettingsJson));
    }

    /// <summary>
    /// May this player put this much on this game? Bounds only — whether they can AFFORD it is a
    /// different question, asked under a row lock by <c>claim_game_stakes</c>.
    /// </summary>
    private static void RequireStakeAllowed(PlayableGame game, long stakeSun)
    {
        if (!game.AllowsStakes)
            throw new BadRequestException("This game is open for free play only right now.");
        if (game.MinStakeSun > 0 && stakeSun < game.MinStakeSun)
            throw new BadRequestException($"The minimum stake is {game.MinStakeSun / 1e6:0.##} TRX.");
        if (game.MaxStakeSun > 0 && stakeSun > game.MaxStakeSun)
            throw new BadRequestException($"The maximum stake is {game.MaxStakeSun / 1e6:0.##} TRX.");
    }

    /// <summary>
    /// The per-user daily staking ceiling from <c>games_settings</c>, read LIVE rather than snapshotted
    /// into the match. It is a risk control, not a term of the bet: an operator who lowers it means it
    /// to apply to the next match, not only to matches created after the next deploy.
    /// </summary>
    private static long DailyCapOf(string? settingsJson)
    {
        if (string.IsNullOrWhiteSpace(settingsJson)) return 0;
        try
        {
            using var doc = System.Text.Json.JsonDocument.Parse(settingsJson);
            return doc.RootElement.TryGetProperty("daily_stake_cap_sun", out var cap)
                && cap.TryGetInt64(out var value) && value > 0 ? value : 0;
        }
        catch (System.Text.Json.JsonException)
        {
            // A half-edited settings row must not remove the cap silently; 0 is "no cap", so it cannot
            // be the fallback for "unreadable". Refuse instead — staking is the one place where a
            // missing limit is worse than an outage.
            throw new ConflictException("The staking limits could not be read, so staked play is paused.");
        }
    }

    /* ═══════════════════════════ projection ═══════════════════════════ */

    /// <summary>
    /// What a client is told. Both players get the SAME payload — backgammon is a perfect-information
    /// game, so there is nothing here one seat may see and the other may not, and sending one message
    /// removes a whole class of "the two boards disagree" bug. The board is drawn from each player's own
    /// seat by the client; which seat that is, is the one thing the two differ on and it is a prop.
    /// </summary>
    private async Task<MatchSnapshot> SnapshotAsync(MatchRow row, CancellationToken ct)
    {
        BackgammonMatchState? state = null;
        MatchClock? clock = null;
        string? problem = null;
        try
        {
            if (row.State is not (null or "" or "{}")) state = BackgammonMatchState.FromJson(row.State);
            clock = MatchClock.FromJson(row.Clock);
        }
        catch (FormatException e)
        {
            // Reported, never repaired. A snapshot that quietly showed an opening position for a match
            // 40 plies in would be the worst possible answer here.
            problem = "This match's state could not be read.";
            log.LogError(e, "Games: unreadable state on match {Match}", row.Id);
        }

        var players = await LoadPlayersAsync(row, ct);
        var now = DateTimeOffset.UtcNow;
        var legal = state?.LegalNextMoves() ?? [];

        // The cube, and — separately — whether this match is allowed one at all. A row whose columns
        // contradict each other is treated like an unreadable state: reported, not repaired.
        BackgammonCube? cube = null;
        try { cube = CubeOf(row); }
        catch (FormatException e)
        {
            problem ??= "This match's cube could not be read.";
            log.LogError(e, "Games: unreadable cube on match {Match}", row.Id);
        }

        return new MatchSnapshot
        {
            MatchId = row.Id.ToString(),
            GameSlug = row.GameSlug,
            Status = row.Status,
            StakeSun = row.StakeSun,
            Visibility = row.Visibility,
            PlayerA = players.GetValueOrDefault(row.PlayerA),
            PlayerB = row.PlayerB is { } b ? players.GetValueOrDefault(b) : null,
            Invited = row.InvitedPlayer is { } inv ? players.GetValueOrDefault(inv) : null,
            Board = (state?.DisplayBoard() ?? BoardState.Starting()).Canonical(),
            Turn = state?.Turn.Token(),
            Ply = state?.Game.Ply ?? 0,
            Over = state?.IsOver ?? false,
            Winner = row.Winner is { } w ? (w == row.PlayerA ? "a" : "b") : null,
            ResultKind = row.ResultKind,
            MatchTo = row.MatchTo,
            ScoreA = row.ScoreA,
            ScoreB = row.ScoreB,
            GameIndex = row.GameIndex,
            // Read off the STATUS, not off the score. A match can end without anyone reaching the
            // target — a flagged clock, a resignation, an admin void — and in those the score stands
            // where it was, which is the honest record of what was played.
            MatchOver = row.Status is not ("open_challenge" or "matched" or "staking" or "in_progress"),
            Dice = state?.Dice is { } d ? [d.D1, d.D2] : null,
            DiceSpent = [.. state?.DiceSpent() ?? []],
            Played = [.. (state?.Played ?? []).Select(m => new MatchMoveDto(m.From, m.To, m.Die, m.Hit))],
            // 🩸 A double on the table freezes the board for BOTH seats — the doubler must not be able
            // to roll into a position the answerer is still deciding about. The server refuses it
            // either way (MutateAsync), but a client that offered the button would be inviting an error.
            CanRoll = row.Status == "in_progress" && (state?.CanRoll ?? false) && !(cube?.IsPending ?? false),
            LegalMoves = [.. legal.Select(m => new MatchMoveDto(m.From, m.To, m.Die, m.Hit))],
            Cube = ProjectCube(row, state, cube),
            // OnClock, not Turn: with a double pending the countdown on screen belongs to the answerer.
            Clock = clock is null ? null
                : Project(clock, state is null || cube is null ? Side.A : OnClock(state, cube),
                    row.Status == "in_progress", now),
            Fairness = ProjectFairness(row),
            Stake = ProjectStake(row),
            Problem = problem,
        };
    }

    /// <summary>
    /// The cube as a client draws it, or null on a match played without one.
    ///
    /// <para>Null when the match was created with the cube switched off — a snapshotted term, not the
    /// live platform setting, so switching it on today cannot put a cube on a match already in flight.
    /// A client seeing null draws no cube and offers no double, which is exactly how every match played
    /// before Phase 8 continues to behave.</para>
    ///
    /// <para>The two <c>CanDouble</c> flags are asked of the ENGINE, once per seat, rather than
    /// reconstructed by the browser from turn/dice/score. There is one legality, it lives in
    /// <see cref="BackgammonCube.MayDouble"/>, and the client renders its answer.</para>
    /// </summary>
    private static CubeView? ProjectCube(MatchRow row, BackgammonMatchState? state, BackgammonCube? cube)
    {
        if (cube is null || !MatchSettings.FromJson(row.Settings).Cube) return null;

        var score = ScoreOf(row);
        var context = new CubeContext
        {
            Score = score,
            OnRoll = state?.Turn ?? Side.A,
            Enabled = true,
            DiceInHand = state?.Dice is not null,
            GameOver = state?.IsOver ?? true,
        };

        var vetoA = cube.MayDouble(Side.A, context);
        var vetoB = cube.MayDouble(Side.B, context);
        var live = row.Status == "in_progress";

        return new CubeView(
            cube.Value,
            cube.OwnerToken,
            cube.OfferToken,
            cube.Answerer?.Token(),
            cube.OfferedValue,
            CanDoubleA: live && vetoA == CubeVeto.None,
            CanDoubleB: live && vetoB == CubeVeto.None,
            // The reason belonging to whoever is on roll — the only seat for which a double could be
            // legal, so the other seat's "not your turn" is noise rather than information.
            Veto: VetoToken(context.OnRoll == Side.A ? vetoA : vetoB),
            Crawford: score.IsCrawfordGame);
    }

    /// <summary>A stable camelCase token per veto, so the client's copy keys off a name rather than a
    /// number that would silently re-point if the enum ever gained a member.</summary>
    private static string VetoToken(CubeVeto veto) => veto switch
    {
        CubeVeto.None => "",
        CubeVeto.Disabled => "disabled",
        CubeVeto.SingleGame => "singleGame",
        CubeVeto.MatchOver => "matchOver",
        CubeVeto.GameOver => "gameOver",
        CubeVeto.DecisionPending => "decisionPending",
        CubeVeto.CrawfordGame => "crawfordGame",
        CubeVeto.NotOnRoll => "notOnRoll",
        CubeVeto.AlreadyRolled => "alreadyRolled",
        CubeVeto.NotYourCube => "notYourCube",
        CubeVeto.AtCeiling => "atCeiling",
        CubeVeto.NoOffer => "noOffer",
        _ => "unavailable",
    };

    /// <summary>
    /// The money, or null on free play. Before the match ends the rake and payout columns are still 0,
    /// so they are computed from the snapshotted terms — a player deciding whether to play on wants to
    /// know what is at stake NOW, not after they have lost.
    /// </summary>
    private static StakeView? ProjectStake(MatchRow row)
    {
        if (row.StakeSun <= 0) return null;

        var terms = new StakeTerms(row.StakeSun, MatchSettings.FromJson(row.Settings).RakeBps);

        // Once the match is settled the LEDGER's numbers are shown, not the recomputed ones. They agree —
        // StakeTerms mirrors settle_game_match and the tests pin that — but if they ever did not, the
        // figure a player sees must be the one that moved their coin.
        var rake = row.Settled ? row.RakeSun : terms.RakeSun;
        var payout = row.Settled ? row.PayoutSun : terms.PayoutSun;

        return new StakeView(row.StakeSun, terms.PotSun, terms.RakeBps, rake, payout, row.StakeHeld, row.Settled, row.Paid);
    }

    /// <summary>
    /// 🚨 <b>The single gate on the dice secret.</b> Everything else in this projection is public from
    /// the moment the match is dealt — it is a commitment, publishing it is the point. The server seed
    /// is what turns those values into the actual rolls, so it is released only once the match has
    /// reached a terminal state and there is nothing left to predict.
    ///
    /// <para>Stated as a rule about what is FINISHED rather than a list of statuses: adding a terminal
    /// status later must not silently keep a completed match's seed sealed, and adding a live one must
    /// not accidentally open it. The live set is small, closed, and named here.</para>
    /// </summary>
    private static FairnessView? ProjectFairness(MatchRow row)
    {
        if (row.ServerSeedCommit is null) return null;

        var stillPlayable = row.Status is "open_challenge" or "matched" or "staking" or "in_progress";
        return new FairnessView(
            row.FairnessVersion,
            row.ServerSeedCommit,
            row.ClientSeedA,
            row.ClientSeedB,
            row.BeaconNetwork,
            row.BeaconBlockNumber,
            row.BeaconBlockHash,
            row.RollIndex,
            stillPlayable ? null : row.ServerSeed);
    }

    /// <summary>
    /// The clock as the UI shows it. A match that is not running is frozen at
    /// <c>TurnStartedAt</c> rather than at <c>now</c> — otherwise a finished game's loser would appear to
    /// keep bleeding reserve every time anyone re-opened the result, and a challenge nobody has accepted
    /// yet would show a clock ticking down before the opponent exists.
    /// </summary>
    private static MatchClockView Project(MatchClock clock, Side onRoll, bool running, DateTimeOffset now)
    {
        var at = running ? now : clock.TurnStartedAt;
        return new MatchClockView(
            clock.PerMoveMs,
            clock.PerMoveRemainingMs(at),
            clock.ReserveRemainingMs(Side.A, onRoll, at),
            clock.ReserveRemainingMs(Side.B, onRoll, at),
            clock.TurnStartedAt.ToString("O", CultureInfo.InvariantCulture),
            now.ToString("O", CultureInfo.InvariantCulture),
            running ? clock.GraceRemainingMs(now) : 0);
    }

    private async Task<Dictionary<Guid, MatchPlayer>> LoadPlayersAsync(MatchRow row, CancellationToken ct)
    {
        // The invitee joins the same lookup rather than getting one of their own: a `direct` challenge
        // has to name them on the waiting table, and one query for up to three ids costs what one query
        // for two costs. `Distinct` because the invitee becomes player B the moment they accept.
        Guid[] ids = [.. new[] { row.PlayerA, row.PlayerB, row.InvitedPlayer }
            .Where(id => id is not null).Select(id => id!.Value).Distinct()];
        await using var conn = await db.OpenAsync(ct);
        var users = await conn.QueryAsync<MatchPlayerRow>(new CommandDefinition("""
            select id as Id, username as Username, display_name as DisplayName, avatar_url as AvatarUrl
              from public.users where id = any(@ids)
            """, new { ids }, cancellationToken: ct));

        return users.ToDictionary(
            u => u.Id,
            u => new MatchPlayer(u.Id.ToString(), u.Username, u.DisplayName, u.AvatarUrl));
    }

    /* ═══════════════════════════ small helpers ═══════════════════════════ */

    private static Guid ParseUserId(string userId)
        => Guid.TryParse(userId, out var id) ? id : throw new UnauthorizedException("Invalid user id.");

    /// <summary>
    /// The position, or a refusal. Only <c>in_progress</c> matches have one — a row still at
    /// <c>open_challenge</c> holds the schema default <c>{}</c> — so a missing state on a path that needs
    /// one is a broken match, not an empty board to start playing on.
    /// </summary>
    private static BackgammonMatchState ReadState(MatchRow row)
        => string.IsNullOrEmpty(row.State) || row.State == "{}"
            ? throw new ConflictException("This match has not been dealt yet.")
            : BackgammonMatchState.FromJson(row.State);

    private static void RequirePlayer(MatchRow row, Guid uid)
    {
        if (row.PlayerA != uid && row.PlayerB != uid) throw new NotFoundException("Match not found");
    }

    private static Side SideOf(MatchRow row, Guid uid) => row.PlayerA == uid ? Side.A : Side.B;

    private static Guid? PlayerIdOf(MatchRow row, Side side) => side == Side.A ? row.PlayerA : row.PlayerB;

    /// <summary>
    /// Columns are aliased one by one in every query above rather than relying on Dapper's name
    /// matching — snake_case does not map to PascalCase by default in this codebase, and the failure
    /// mode is a silently-null field rather than an error.
    ///
    /// <para>A class with named properties, not a positional record: Npgsql hands a <c>timestamptz</c>
    /// back as <c>DateTime</c>, and a positional record's constructor match is strict enough that a
    /// <c>DateTimeOffset</c> parameter throws at runtime. This row therefore carries no timestamps at
    /// all — nothing in the turn loop needs them, and the ones the UI wants come from the clock.</para>
    /// </summary>
    private sealed class MatchRow
    {
        public Guid Id { get; init; }
        public Guid GameId { get; init; }
        public string Status { get; init; } = "";
        public Guid PlayerA { get; init; }
        public Guid? PlayerB { get; init; }
        public long StakeSun { get; init; }

        // Phase 9. Only meaningful while status is open_challenge; nothing re-reads them after a match
        // is claimed, which is why no other phase's logic had to learn about them.
        public string Visibility { get; init; } = "public";
        public Guid? InvitedPlayer { get; init; }
        public string? Network { get; init; }
        public string? State { get; init; }
        public string? Clock { get; init; }
        public string? Settings { get; init; }
        public int PlyCount { get; init; }
        public Guid? Winner { get; init; }
        public string? ResultKind { get; init; }
        public string GameSlug { get; init; } = "";

        // Match play. The SERIES lives in these columns rather than in the state blob — one truth,
        // written in the same transaction as the blob, and the blob's version therefore never had to
        // change for match play. See docs/games-match-play-plan.md, Phase 2.
        public int MatchTo { get; init; } = 1;
        public int ScoreA { get; init; }
        public int ScoreB { get; init; }
        public int GameIndex { get; init; }

        // Match play, Phase 8 — the cube, in columns for the same reason the series is. CubeValue
        // defaults to 1 and the two tokens to null, so a row written before this phase reads as the
        // centred, unturned cube every match on this platform has actually been played with.
        public int CubeValue { get; init; } = 1;
        public string? CubeOwner { get; init; }
        public string? CubeOffer { get; init; }
        public bool CrawfordDone { get; init; }

        // Phase 4. ServerSeed is the one field on this row that must never reach a client while the
        // match is running — see FairnessOf/SnapshotAsync for the single place it is allowed out.
        public int? FairnessVersion { get; init; }
        public string? ServerSeed { get; init; }
        public string? ServerSeedCommit { get; init; }
        public string? ClientSeedA { get; init; }
        public string? ClientSeedB { get; init; }
        public string? BeaconNetwork { get; init; }
        public long? BeaconBlockNumber { get; init; }
        public string? BeaconBlockHash { get; init; }
        public int RollIndex { get; init; }

        // Phase 5. Zero on free play, which is what makes StakeView null there.
        public long RakeSun { get; init; }
        public long PayoutSun { get; init; }
        public bool Settled { get; init; }
        public bool Paid { get; init; }
        public bool StakeHeld { get; init; }
    }

    /// <summary>
    /// The roll derivation's inputs, or null when the match has no commitment. Null is what stops a
    /// roll from happening at all — there is no fallback source of dice.
    /// </summary>
    private static FairnessInputs? FairnessOf(MatchRow row)
        => row.ServerSeed is { Length: > 0 } seed
        && row.ClientSeedA is { Length: > 0 } a
        && row.ClientSeedB is { Length: > 0 } b
            ? new FairnessInputs(row.Id.ToString(), seed, a, b, row.BeaconBlockHash)
            : null;

    private sealed class GameRow
    {
        public Guid Id { get; init; }
        public string Status { get; init; } = "";
        public int RakeBps { get; init; }
        public long MinStakeSun { get; init; }
        public long MaxStakeSun { get; init; }
        public bool HiddenForMe { get; init; }
        public bool IsAdmin { get; init; }
        public bool SectionEnabled { get; init; }
        public string SettingsJson { get; init; } = "{}";
    }

    private sealed class MatchPlayerRow
    {
        public Guid Id { get; init; }
        public string? Username { get; init; }
        public string? DisplayName { get; init; }
        public string? AvatarUrl { get; init; }
    }

    private sealed record PlayableGame(
        Guid Id, string SettingsJson, MatchSettings Settings, bool AllowsStakes,
        long MinStakeSun, long MaxStakeSun, long DailyStakeCapSun);
}
