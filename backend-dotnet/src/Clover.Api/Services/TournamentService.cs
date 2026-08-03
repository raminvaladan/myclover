using System.Text.Json;
using Clover.Api.Infrastructure;
using Clover.Core.Data;
using Clover.Core.Games;
using Dapper;

namespace Clover.Api.Services;

/// <summary>
/// Creator-hosted tournaments: create, publish, register, withdraw, cancel. Tournaments Phase 1.
///
/// <para><b>What this phase does NOT do.</b> There is no engine here — nothing draws a bracket, pairs
/// anyone or advances a round; that is Phase 3, and until it ships a filled tournament simply waits.
/// There is no money either: <c>tournaments.max_buy_in_sun</c> is 0 until Phase 4 can pay a prize out,
/// and <see cref="CreateAsync"/> refuses anything above it. Both facts are why the surface ships dark.</para>
///
/// <para><b>Why the visibility rule is re-stated in SQL.</b> The same reason
/// <see cref="GamesService"/> restates it: every backend tier connects as <c>postgres</c>, which owns
/// these tables and bypasses RLS, so the row policies in the migration protect the BROWSER and do
/// nothing for this code path. The filter here is not a convenience duplicate — without it this
/// endpoint would serve a dark surface to the public.</para>
///
/// <para>Response JSON is built in Postgres and returned verbatim, matching the rest of this API.</para>
/// </summary>
public sealed class TournamentService(Db db, TournamentMoneyService money)
{
    /* ═══════════════════════════════ shared SQL ═══════════════════════════════ */

    /// <summary>
    /// Who is asking, and is the surface open to them? An admin bypasses <c>enabled</c> entirely so a
    /// dark tournament can be operated and tested — the same bypass the games registry gives, for the
    /// same reason. `@userId` is null for a logged-out visitor; that is the guest group, not an error.
    /// </summary>
    private const string ViewerCte = """
        with viewer as (
          select (select u.role::text from public.users u where u.id = @userId::uuid) as role
        ),
        resolved as (
          select coalesce(role = 'admin', false) as is_admin,
                 coalesce(role in ('creator','admin'), false) as is_creator
          from viewer
        ),
        games_cfg as (
          select coalesce(s.value, '{}'::jsonb) as v
            from (select 1) o
            left join public.platform_settings s on s.key = 'games_settings'
        ),
        settings as (
          select coalesce((v ->> 'enabled')::boolean, false) as section_enabled,
                 coalesce((v #>> '{tournaments,enabled}')::boolean, false) as tournaments_enabled
            from games_cfg
        ),
        surface as (
          -- The one rule, stated once: the surface is open when the games section is on AND
          -- tournaments are on. Admins see it regardless.
          select (r.is_admin or (s.section_enabled and s.tournaments_enabled)) as open
            from resolved r, settings s
        )
        """;

    /// <summary>
    /// THIS caller's own entry, and the money that moved for it. Entry-receipt Phase 1.
    ///
    /// <para>Written once and used twice — embedded in <see cref="TournamentJson"/> and served alone by
    /// <see cref="GetMyEntryJsonAsync"/> — because the purchase modal polls the second while the page
    /// behind it reads the first, and two spellings of "what did this player pay" is how they end up
    /// disagreeing. <paramref name="tournamentRef"/> is the SQL expression naming the tournament:
    /// <c>t.id</c> when embedded, <c>@id</c> when standalone.</para>
    ///
    /// <para>⚠️ <b><c>amount_sun</c> comes from the TRANSACTION, never from <c>buy_in_sun</c>.</b> What
    /// a tournament advertises and what this player was actually charged are two different facts. They
    /// agree today; a receipt reading the advertised figure would keep agreeing right up until the day
    /// they diverge, and would then be a false document about somebody's money.</para>
    ///
    /// <para><b><c>left join</c>, not <c>join</c>.</b> A free entry has no transaction at all, and the
    /// object still has to exist — otherwise a client cannot tell "entered, paid nothing" from "not
    /// entered", which are opposite answers. The paid fields come back null and that is the truth.</para>
    ///
    /// <para>🩸 <b><c>payouts</c> reads <c>game_ledger.kind</c>, and it is the only place the kind can
    /// be read from.</b> Every tournament payout — prize, host fee and refund alike — is written as
    /// <c>tx_type = 'tournament_prize'</c>, so the transaction row genuinely cannot tell them apart.
    /// <c>game_tournament_entries.refund_transaction_id</c> and <c>prize_transaction_id</c> look like
    /// the obvious shortcut and are NEVER WRITTEN by any code path — reading them would report "no
    /// refund" for every refund that has ever been paid.</para>
    /// </summary>
    private static string EntryObjectSql(string tournamentRef) => $$"""
        select json_build_object(
                 'id',             e.id,
                 'tournament_id',  e.tournament_id,
                 'status',         e.status,
                 'seed',           e.seed,
                 'placement',      e.placement,
                 'joined_at',      e.created_at,
                 -- from the TRANSACTION. See the summary; this is the line the warning is about.
                 'amount_sun',     tx.amount,
                 'transaction_id', e.transaction_id,
                 'tx_hash',        tx.tx_hash,
                 'tx_status',      tx.status,
                 'network',        tx.network,
                 'paid_at',        tx.confirmed_at,
                 -- What came BACK, if anything: a prize, a host fee, a refund. Each with the kind the
                 -- ledger recorded and the transaction that carried it, so a receipt never has to guess.
                 'payouts', coalesce((
                   select json_agg(json_build_object(
                            'kind',           l.kind,
                            'amount_sun',     l.amount_sun,
                            'transaction_id', l.transaction_id,
                            'tx_hash',        ptx.tx_hash,
                            'tx_status',      ptx.status,
                            -- what LEFT the game wallet: the booked amount less the network fee
                            -- reserve. The ledger says what was owed, the chain says what arrived,
                            -- and a receipt that showed one as the other would be wrong by a fee.
                            'sent_sun',       ptx.amount,
                            'network',        l.network,
                            'booked_at',      l.created_at,
                            'paid_at',        ptx.confirmed_at)
                          order by l.created_at)
                     from public.game_ledger l
                     left join public.transactions ptx on ptx.id = l.transaction_id
                    where l.tournament_id = e.tournament_id
                      and l.user_id = e.user_id
                      and l.kind in ('tournament_prize','tournament_creator_fee','tournament_refund')
                 ), '[]'::json)
               )
          from public.game_tournament_entries e
          left join public.transactions tx on tx.id = e.transaction_id
         where e.tournament_id = {{tournamentRef}} and e.user_id = @userId::uuid
        """;

    /// <summary>
    /// The public shape of a tournament. <c>server_seed</c> is not here and must never be: it is the
    /// secret that would let someone predict the bracket draw, and it is served — if at all — only by
    /// the Phase 2 verify endpoint once the draw is over.
    ///
    /// <para><c>entries_confirmed</c> is COUNTED rather than read from a column. Phase 0 deliberately
    /// stored no counter: a denormalised count on a capacity gate is a drift shape, and the field is
    /// at most 1024 rows behind an index.</para>
    ///
    /// <para><b>THREE seat counts, because there are three questions.</b> See the block comment on
    /// <c>entries_held</c> below — they are not alternatives to pick from at random.</para>
    /// </summary>
    private static readonly string TournamentJson = $$"""
        json_build_object(
          'id',                     t.id,
          'game_slug',              (select g.slug from public.games g where g.id = t.game_id),
          'title',                  t.title,
          'description',            t.description,
          'cover_image_url',        t.cover_image_url,
          'share_code',             t.share_code,
          'type',                   t.tournament_type,
          'status',                 t.status,
          'creator', (
            -- `country` is an ISO 3166-1 alpha-2 code and nothing more. The browser turns it into a
            -- flag and a localised name itself (`lib/countries.ts` — flag-icons sprite plus
            -- Intl.DisplayNames), so the API ships two letters and no country NAME travels the wire
            -- in one language to be shown to a reader of another.
            select json_build_object('id', u.id, 'username', u.username,
                                     'avatar_url', u.avatar_url, 'country', u.country)
              from public.users u where u.id = t.creator_id
          ),
          'buy_in_sun',             t.buy_in_sun,
          'is_free',                t.buy_in_sun = 0,
          'network',                t.network,
          'prize_pool_sun',         t.prize_pool_sun,
          'prize_split',            t.prize_split,
          'creator_fee_bps',        t.creator_fee_bps,
          'rake_bps',               t.rake_bps,
          'capacity',               t.capacity,
          'min_players',            t.min_players,
          'bracket_size',           t.bracket_size,
          'entries_confirmed', (
            select count(*) from public.game_tournament_entries e
             where e.tournament_id = t.id and e.status = 'confirmed'
          ),
          -- 🩸 THREE counts, because until now the page and the capacity gate answered "how full is
          -- it?" differently and nobody could see it. `entries_confirmed` is money PROVEN — the number
          -- that decides min_players and who enters the draw. `entries_held` is what RegisterAsync
          -- decides capacity on, and with one buy-in in flight it is the larger of the two: a page
          -- showing 6 / 8 while the gate already sees 7 taken tells a player a seat is free and then
          -- refuses them. Whoever reads these: a SEAT question wants entries_held, a MONEY question
          -- wants entries_confirmed. `entries_paying` is the difference, so the surface can name it
          -- out loud rather than leaving a number that moves for no visible reason.
          'entries_held', (
            select count(*) from public.game_tournament_entries e
             where e.tournament_id = t.id and e.status in ('confirming','confirmed')
          ),
          'entries_paying', (
            select count(*) from public.game_tournament_entries e
             where e.tournament_id = t.id and e.status = 'confirming'
          ),
          'match_lengths',          t.match_lengths,
          'cube_enabled',           t.cube_enabled,
          'speed',                  coalesce(t.speed, 'standard'),
          'registration_closes_at', t.registration_closes_at,
          'starts_at',              t.starts_at,
          'round_window_hours',     t.round_window_hours,
          'drawn_at',               t.drawn_at,
          'finished_at',            t.finished_at,
          'cancelled_at',           t.cancelled_at,
          'cancel_reason',          t.cancel_reason,
          'draw_commitment',        t.draw_commitment,
          'created_at',             t.created_at,
          -- What THIS caller's relationship to it is, so no client has to work it out from three
          -- other fields and get it subtly wrong.
          'viewer', json_build_object(
            -- coalesce, because a logged-out visitor compares against NULL and JSON null reads as
            -- neither true nor false on the other side.
            'is_creator', coalesce(t.creator_id = @userId::uuid, false),
            'entry_status', (
              select e.status from public.game_tournament_entries e
               where e.tournament_id = t.id and e.user_id = @userId::uuid
            ),
            -- The same status, and everything a purchase modal or a receipt needs behind it. Scoped
            -- to @userId exactly like next_match, so a logged-out visitor gets JSON null — which is
            -- the honest answer to "what did YOU pay". `entry_status` stays: it is read by four
            -- surfaces and a null-safe `viewer.entry?.status` is not a reason to break them.
            'entry', ({{EntryObjectSql("t.id")}}),
            -- The round this caller owes, if any. Tournaments Phase 3: the engine opens a round
            -- without anybody pressing anything and puts a presence window on it, so the page has to
            -- be able to say "you are up, here is the board, here is how long you have". A
            -- logged-out visitor compares against NULL throughout and gets JSON null, which is the
            -- honest answer to "what is YOUR next match".
            'next_match', (
              select json_build_object(
                       -- Phase 6: the node's OWN id, because the reschedule routes act on a pairing
                       -- rather than on a round. Only ever served to one of that pairing's two
                       -- players — this whole object is scoped to @userId.
                       'node_id',        n.id,
                       'round',          n.round,
                       'slot',           n.slot,
                       'status',         n.status,
                       'match_id',       n.match_id,
                       'match_to',       n.match_to,
                       'scheduled_at',   n.scheduled_at,
                       'window_ends_at', n.window_ends_at,
                       -- Phase 6: the standing proposal, if there is one. Deliberately NOT on the
                       -- public bracket: two players negotiating a time is their business, and the
                       -- public page has no press that could act on it.
                       'proposed_start_at', n.proposed_start_at,
                       'proposed_by',       n.proposed_by,
                       'opponent', (
                         select json_build_object('id', u.id, 'username', u.username, 'avatar_url', u.avatar_url, 'country', u.country)
                           from public.users u
                          where u.id = case when n.player_a = @userId::uuid then n.player_b else n.player_a end
                       )
                     )
                from public.game_tournament_matches n
               where n.tournament_id = t.id
                 and n.status in ('pending','ready','in_progress')
                 and (n.player_a = @userId::uuid or n.player_b = @userId::uuid)
               order by n.round, n.slot
               limit 1
            )
          )
        )
        """;

    /* ═══════════════════════════════ reads ═══════════════════════════════ */

    /// <summary>
    /// The tournaments for one game that this caller may see: everything past draft, plus their own
    /// drafts. Newest registration deadline first, so the thing a visitor can still enter is at the top.
    ///
    /// <para><b>Search and the country filter are applied HERE, not in the browser.</b> A room that
    /// fetched every tournament and filtered client-side works perfectly at one tournament and stops
    /// working at a thousand — and it would have to fetch the whole table to do it, which is the
    /// actual cost. So <paramref name="search"/> and <paramref name="country"/> narrow the set before
    /// it is ranked, and the page comes back already correct.</para>
    ///
    /// <para><b>The country facet is deliberately NOT narrowed by the country filter.</b> It is
    /// computed from the set matching the search alone, so choosing "Iran" leaves the other countries
    /// still offered. A facet list that collapsed to the one option already chosen would be a
    /// dropdown you cannot change your mind in.</para>
    /// </summary>
    /// <para><b><paramref name="mine"/> is a filter on the HOST, and it fails closed.</b> Asked by a
    /// caller with no identity it returns nothing rather than everything: the question is "which of
    /// these are mine", and an anonymous "all of them" is the one answer that is certainly wrong.</para>
    public async Task<string> ListJsonAsync(string? userId, string slug, int limit, int offset,
        string? search = null, string? country = null, bool mine = false, CancellationToken ct = default)
    {
        if (string.IsNullOrWhiteSpace(slug)) throw new NotFoundException("Game not found");

        limit = Math.Clamp(limit, 1, 50);
        offset = Math.Max(0, offset);

        // `mine` is carried as a plain bool into the SQL alongside @userId. A null userId with
        // mine=true makes `t.creator_id = @userId::uuid` NULL for every row, which is not true, so
        // the list comes back empty — the failing-closed direction, reached without a special case.

        // Empty string and whitespace both mean "no filter". Passed as NULL so the SQL's `@search is
        // null` short-circuits rather than running an ILIKE against '%%', which matches everything
        // and cannot use the trigram index.
        var q = string.IsNullOrWhiteSpace(search) ? null : search.Trim();
        // Two letters, uppercased, or nothing. The column is normalised uppercase at signup, and
        // refusing anything else here means a junk value filters to empty rather than reaching the
        // planner as an unindexable comparison.
        var cc = country?.Trim().ToUpperInvariant();
        if (cc is not null && (cc.Length != 2 || !cc.All(char.IsAsciiLetterUpper))) cc = null;

        await using var conn = await db.OpenAsync(ct);
        var json = await conn.ExecuteScalarAsync<string>(new CommandDefinition($"""
            {ViewerCte},
            searched as (
              -- `cross join surface` and not a comma: a comma binds looser than JOIN, so writing
              -- `from game_tournaments t, surface s join games g on g.id = t.game_id` puts `t` out of
              -- scope inside that ON clause and the statement will not even parse.
              select t.* from public.game_tournaments t
              cross join surface s
              join public.games g on g.id = t.game_id
              where s.open
                and g.slug = @slug
                and (t.status <> 'draft' or t.creator_id = @userId::uuid)
                -- The "hosted by me" tab. Parenthesised and written as `not @mine or …` so it is a
                -- no-op when the flag is off; with a null @userId the equality is NULL rather than
                -- true, which is how an anonymous `mine=true` comes back empty instead of whole.
                and (not @mine or t.creator_id = @userId::uuid)
                -- The title, or the host's name. Someone looking for "a tournament by @mahdi" is
                -- searching for the person as often as for the event, and being told "no results"
                -- because only titles are indexed is a search box that lies about what it searches.
                and (@search is null
                     or t.title ilike '%' || @search || '%'
                     or exists (select 1 from public.users cu
                                 where cu.id = t.creator_id
                                   and cu.username ilike '%' || @search || '%'))
            ),
            visible as (
              -- Parenthesised on purpose. `a is null and true or exists(…)` happens to evaluate
              -- correctly because AND binds tighter than OR, but a filter whose correctness rests on
              -- operator precedence is one edit away from silently returning the whole table — and
              -- this predicate is the only thing standing between a country filter and "no filter".
              select t.* from searched t
              where (
                @country is null
                or exists (select 1 from public.users cu
                            where cu.id = t.creator_id and cu.country = @country)
              )
            ),
            ordered as (
              -- Ranked once, then paged BY THE RANK. A `limit` applied to a set with no ORDER BY of
              -- its own picks arbitrary rows and only looks sorted because the page is sorted
              -- afterwards — which is the kind of bug that shows up as "a tournament vanished from
              -- page 2" long after anyone remembers writing it.
              select t.*, row_number() over (
                       order by
                         -- What a visitor can act on, first: open registration, closing soonest.
                         case t.status when 'registration' then 0 when 'drawing' then 1
                                       when 'running' then 2 when 'draft' then 3 else 4 end,
                         t.registration_closes_at asc nulls last,
                         t.created_at desc
                     ) as ord
                from visible t
            )
            select json_build_object(
              'open',  (select open from surface),
              'total', (select count(*) from visible),
              -- The countries with something to show, and how many each has. From `searched`, so the
              -- dropdown keeps offering the alternatives after one is picked. Ordered by count so the
              -- busiest host countries are at the top of the list rather than alphabetically buried.
              'countries', coalesce((
                select json_agg(json_build_object('code', f.code, 'count', f.n)
                                order by f.n desc, f.code)
                  from (
                    select cu.country as code, count(*) as n
                      from searched t
                      join public.users cu on cu.id = t.creator_id
                     where cu.country is not null
                     group by cu.country
                  ) f
              ), '[]'::json),
              'tournaments', coalesce((
                select json_agg(page.x order by page.ord)
                  from (
                    select {TournamentJson} as x, t.ord
                      from ordered t
                     where t.ord > @offset and t.ord <= @offset + @limit
                  ) page
              ), '[]'::json)
            )::text
            """, new { userId, slug, limit, offset, search = q, country = cc, mine }, cancellationToken: ct));

        return json ?? """{"open":false,"total":0,"countries":[],"tournaments":[]}""";
    }

    /// <summary>
    /// <b>The leaderboard, and every column on it is a count of something that happened.</b>
    ///
    /// <para>Built from FINISHED tournaments and from <c>placement</c>, which the engine writes once a
    /// bracket resolves. There is no rating, no form curve and no partial credit for a tournament
    /// still in flight: this platform's whole claim is that what it shows can be recomputed by a
    /// stranger, and a leaderboard driven by a formula nobody can check would be the one screen that
    /// cannot. A cancelled tournament contributes nothing — its entries were refunded, so counting
    /// them as "played" would credit people for an event that did not take place.</para>
    ///
    /// <para><b>Ordered titles → podiums → prize → fewer tournaments.</b> Prize money is the third
    /// key and never the first, because it ranks by the buy-in somebody could afford rather than by
    /// how they played. The final tie-break prefers the player who needed fewer attempts.</para>
    ///
    /// <para>🚨 <c>prize_sun</c> is summed from the ENTRY rows, which is what the tournament awarded.
    /// It is deliberately not read from <c>transactions</c>: a prize that is still retrying on chain
    /// was still won, and a leaderboard that waits for a payout to confirm would silently demote a
    /// champion for an infrastructure delay.</para>
    /// </summary>
    public async Task<string> ListTopPlayersJsonAsync(string? userId, string slug, int limit,
        CancellationToken ct = default)
    {
        if (string.IsNullOrWhiteSpace(slug)) throw new NotFoundException("Game not found");

        limit = Math.Clamp(limit, 1, 50);

        await using var conn = await db.OpenAsync(ct);
        var json = await conn.ExecuteScalarAsync<string>(new CommandDefinition($"""
            -- 🚨 The SAME surface CTE every other read uses, not a second opinion about whether this
            -- section is open. That rule lives in one place (the master switch AND the tournaments
            -- switch, with admins exempt) and a leaderboard with its own copy of it is exactly how a
            -- dark section leaks through one route.
            {ViewerCte},
            played as (
              -- One row per player per FINISHED tournament they were confirmed in. `status` is the
              -- money lifecycle, so 'confirmed' is the only value that means "was actually in it";
              -- a refunded or withdrawn entry never took a seat.
              select e.user_id,
                     e.placement,
                     e.prize_sun
                from public.game_tournament_entries e
                join public.game_tournaments t on t.id = e.tournament_id
                join public.games g on g.id = t.game_id
               cross join surface s
               where s.open
                 and g.slug = @slug
                 and t.status = 'finished'
                 and e.status = 'confirmed'
            ),
            tally as (
              select user_id,
                     count(*)                                          as played,
                     count(*) filter (where placement = 1)             as titles,
                     count(*) filter (where placement between 1 and 3) as podiums,
                     coalesce(sum(prize_sun), 0)                       as prize_sun
                from played
               group by user_id
            ),
            ranked as (
              -- Ranked once, here, so the rank a player is shown is the rank they were paged by.
              -- `user_id` is the last tie-break for the same reason the room's list has one: without
              -- a total order, two equal players can swap places between two identical requests.
              select y.*,
                     row_number() over (order by y.titles desc, y.podiums desc,
                                                 y.prize_sun desc, y.played asc, y.user_id) as rank
                from tally y
            )
            select coalesce(json_agg(
                     json_build_object(
                       'rank',      r.rank,
                       'user',      json_build_object(
                                      'id',         u.id,
                                      'username',   u.username,
                                      'avatar_url', u.avatar_url,
                                      'country',    u.country
                                    ),
                       'played',    r.played,
                       'titles',    r.titles,
                       'podiums',   r.podiums,
                       'prize_sun', r.prize_sun,
                       -- Marks the row belonging to whoever is reading, so the page can point at it
                       -- without a second request. False for an anonymous reader.
                       'is_me',     coalesce(u.id = @userId::uuid, false)
                     ) order by r.rank
                   ), '[]'::json)::text
              -- 🩸 ORDER BY inside the subquery, not only in the aggregate. A LIMIT over a set with
              -- no order of its own takes ARBITRARY rows and merely looks sorted afterwards — the
              -- same trap the room's own paging carries a comment about.
              from (select * from ranked order by rank limit @limit) r
              join public.users u on u.id = r.user_id
            """, new { slug, limit, userId }, cancellationToken: ct));

        return $$"""{"players":{{json ?? "[]"}}}""";
    }

    /// <summary>
    /// One tournament, by id or by share code. 404 for anything this caller may not see — never 403,
    /// which would confirm that a dark surface has something on it.
    /// </summary>
    public async Task<string> GetJsonAsync(string? userId, string idOrCode, CancellationToken ct = default)
    {
        if (string.IsNullOrWhiteSpace(idOrCode)) throw new NotFoundException("Tournament not found");

        var isGuid = Guid.TryParse(idOrCode, out var id);

        await using var conn = await db.OpenAsync(ct);
        var json = await conn.ExecuteScalarAsync<string>(new CommandDefinition($"""
            {ViewerCte},
            visible as (
              select t.* from public.game_tournaments t, surface s
              where s.open
                and (case when @isGuid then t.id = @id::uuid else t.share_code = @code end)
                and (t.status <> 'draft' or t.creator_id = @userId::uuid)
            )
            select {TournamentJson}::text from visible t
            """, new { userId, isGuid, id = isGuid ? id : (Guid?)null, code = idOrCode }, cancellationToken: ct));

        return json ?? throw new NotFoundException("Tournament not found");
    }

    /// <summary>
    /// The field: who is in, in seed order once the draw has run and by join order before it.
    /// Deliberately a separate call from the tournament itself — a 1024-player field has no business
    /// riding along on every poll of a header.
    /// </summary>
    public async Task<string> ListEntriesJsonAsync(string? userId, Guid id, CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);
        var json = await conn.ExecuteScalarAsync<string>(new CommandDefinition($"""
            {ViewerCte},
            visible as (
              select t.id from public.game_tournaments t, surface s
              where s.open and t.id = @id
                and (t.status <> 'draft' or t.creator_id = @userId::uuid)
            )
            select json_build_object(
              'tournament_id', @id,
              'entries', coalesce((
                select json_agg(json_build_object(
                         'user', json_build_object('id', u.id, 'username', u.username, 'avatar_url', u.avatar_url, 'country', u.country),
                         'status', e.status,
                         'seed', e.seed,
                         'placement', e.placement,
                         'joined_at', e.created_at
                       ) order by e.seed nulls last, e.created_at)
                  from public.game_tournament_entries e
                  join public.users u on u.id = e.user_id
                 where e.tournament_id = @id
                   -- Only settled participants are public. An entry still paying is not in the field
                   -- yet, and listing it would let a bystander watch someone's payment succeed or fail.
                   and e.status = 'confirmed'
              ), '[]'::json)
            )::text
            where exists (select 1 from visible)
            """, new { userId, id }, cancellationToken: ct));

        return json ?? throw new NotFoundException("Tournament not found");
    }

    /// <summary>
    /// THIS caller's own entry in one tournament, or 404. The purchase modal's poll target.
    /// Entry-receipt Phase 1.
    ///
    /// <para>🩸 <b>404 here means "you have no entry", and that is a complete answer rather than an
    /// error.</b> A buy-in the chain reverts DELETES the entry row — so entry gone plus a failed
    /// transaction is exactly how "the payment did not go through" is recorded. A client that reads
    /// 404 as a bug shows a spinner forever.</para>
    ///
    /// <para>🚨 <b>Deliberately NOT behind the surface gate</b>, unlike every other read in this
    /// service. This is polled while a player's coin is in flight; if an operator turned the section
    /// dark mid-payment, a surface-gated route would answer 404 and the modal would tell them their
    /// payment failed while their money was actually on its way to the game wallet. There is nothing
    /// to leak either — the query is <c>@userId</c>-scoped to the caller's own row, and a stranger
    /// learns only that they themselves have not entered.</para>
    /// </summary>
    public async Task<string> GetMyEntryJsonAsync(string userId, Guid id, CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);
        var json = await conn.ExecuteScalarAsync<string>(new CommandDefinition($"""
            select ({EntryObjectSql("@id")})::text
            """, new { userId, id }, cancellationToken: ct));

        return json ?? throw new NotFoundException("You have no entry in this tournament");
    }

    /// <summary>
    /// What tournament money of this caller's sits behind the transactions in their wallet history —
    /// their buy-ins, and everything paid back out with the kind the LEDGER recorded.
    /// Entry-receipt Phase 1, widened in Phase 4.
    ///
    /// <para>🩸 <b>The payouts half exists because <c>tx_type</c> lies.</b>
    /// <c>TournamentMoneyService.PayOneAsync</c> inserts a prize, a host fee and a refund all as
    /// <c>tx_type = 'tournament_prize'</c>, so the wallet history — which reads transactions and
    /// labels them by their type — showed a player's cancelled-tournament refund as winnings. The
    /// notification layer was fixed in tournaments Phase 7 by reading <c>game_ledger.kind</c>; this
    /// is the same fix, made available to a browser.</para>
    ///
    /// <para><b>The entries half exists because a transaction cannot name its tournament.</b> A
    /// <c>tournament_entry</c> row carries no tournament id anywhere — not in a column, not in its
    /// note — so the wallet history had no way to open the receipt for the one row a player is most
    /// likely to click. Both halves are keyed by <c>transaction_id</c> so a client can join them onto
    /// rows it already has, and both deliberately carry only what is needed to IDENTIFY the
    /// tournament: the document itself is then built from the tournament and the entry, through the
    /// same mapping the tournament page uses.</para>
    ///
    /// <para>Rows without a transaction are omitted from both: an entry that has not paid, and a
    /// booked payout nobody has been sent yet, cannot be labels on transactions that do not exist.
    /// No surface gate — a player's own money history must not stop being readable because a section
    /// was turned dark.</para>
    /// </summary>
    public async Task<string> ListMyTournamentTransactionsJsonAsync(string userId, CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);
        var json = await conn.ExecuteScalarAsync<string>(new CommandDefinition("""
            select json_build_object(
              'entries', coalesce((
                select json_agg(json_build_object(
                         'transaction_id', e.transaction_id,
                         'tournament_id',  e.tournament_id,
                         'title',          t.title,
                         'share_code',     t.share_code,
                         'status',         e.status,
                         'entered_at',     e.created_at)
                       order by e.created_at desc)
                  from public.game_tournament_entries e
                  join public.game_tournaments t on t.id = e.tournament_id
                 where e.user_id = @userId::uuid
                   and e.transaction_id is not null
              ), '[]'::json),
              'payouts', coalesce((
                select json_agg(json_build_object(
                         'transaction_id', l.transaction_id,
                         'kind',           l.kind,
                         'tournament_id',  l.tournament_id,
                         'title',          t.title,
                         'share_code',     t.share_code,
                         'amount_sun',     l.amount_sun,
                         'network',        l.network,
                         'booked_at',      l.created_at)
                       order by l.created_at desc)
                  from public.game_ledger l
                  join public.game_tournaments t on t.id = l.tournament_id
                 where l.user_id = @userId::uuid
                   and l.tournament_id is not null
                   and l.transaction_id is not null
                   and l.kind in ('tournament_prize','tournament_creator_fee','tournament_refund')
              ), '[]'::json))::text
            """, new { userId }, cancellationToken: ct));

        return json ?? """{"entries":[],"payouts":[]}""";
    }

    /// <summary>
    /// <b>What this player owes a table RIGHT NOW, across every tournament they are in — or nothing.</b>
    ///
    /// <para>The question the whole app was missing. A tournament puts somebody on a clock they did not
    /// start, and until this endpoint the only two surfaces that knew were the tournament's own page and
    /// a notification bell the player has to decide to open. A player who registers, closes the tab and
    /// comes back an hour later had no way to find out that a board is dealt and a five-minute forfeit
    /// window is running — <c>viewer.next_match</c> answers it, but only for a tournament you have
    /// already opened, which is precisely the page they cannot find.</para>
    ///
    /// <para><b>One row, ranked, never a list.</b> A player can be in several tournaments at once, and a
    /// surface that shows all of them makes the reader do the triage. The ranking is by consequence: a
    /// board under way, then a forfeit clock, then an appointment, then anything merely informative. The
    /// tie-break inside a rank is the nearest deadline, so of two clocks the one about to expire wins.</para>
    ///
    /// <para>🚨 <b>No surface gate, deliberately, and it is the same rule as
    /// <see cref="ListMyTournamentTransactionsJsonAsync"/>.</b> Turning the tournaments section dark
    /// hides it from people BROWSING; it does not pause the engine, so a player already inside one can
    /// still be forfeited while it is off. A gate here would hide a running clock from the one person it
    /// can cost. Same for the network: an entry on testnet is still that player's entry.</para>
    ///
    /// <para><b>Eliminated players get nothing.</b> The `in_play` branch checks both stamps, so somebody
    /// knocked out in round one stops being told they are in a bracket that is still running.</para>
    /// </summary>
    public async Task<string?> GetMyCallJsonAsync(string userId, CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);
        return await conn.ExecuteScalarAsync<string?>(new CommandDefinition("""
            with mine as (
              -- Entries that are HELD, not merely started: `confirming` is money on the chain that the
              -- engine already counts, and a player whose buy-in is confirming is in the field as far
              -- as every clock is concerned. `pending_payment` is not — nothing has been paid.
              -- 🩸 `tournament_type`, NOT `type` — the column the JSON projection publishes as `type`
              -- is aliased. A live probe caught this; `dotnet build` cannot, because a wrong column
              -- name in a SQL string is a runtime error on a route nobody had called yet.
              select t.id, t.title, t.share_code, t.tournament_type, t.status, t.registration_closes_at,
                     g.slug, e.placement, e.eliminated_in_round
                from public.game_tournaments t
                join public.games g on g.id = t.game_id
                join public.game_tournament_entries e
                  on e.tournament_id = t.id
                 and e.user_id = @userId::uuid
                 and e.status in ('confirming','confirmed')
               where t.status in ('registration','drawing','running')
            ),
            node as (
              -- The pairing this player is part of that has not been decided. The draw writes the whole
              -- tree up front with the later rounds' players still null, so a node only appears here
              -- once a winner has actually been carried into it.
              select m.id as tournament_id, m.title, m.share_code, m.slug, m.tournament_type,
                     n.id as node_id, n.round, n.status as node_status, n.match_id, n.match_to,
                     n.scheduled_at, n.window_ends_at,
                     case when n.player_a = @userId::uuid then n.player_b else n.player_a end as opponent_id
                from mine m
                join public.game_tournament_matches n on n.tournament_id = m.id
               where (n.player_a = @userId::uuid or n.player_b = @userId::uuid)
                 and n.status in ('pending','ready','in_progress')
            ),
            call as (
              -- 1. Already playing. Nothing outranks a board with a live clock on it.
              select 1 as rank, 'resume' as kind, tournament_id, title, share_code, slug, round,
                     node_id, match_id, match_to, opponent_id, window_ends_at as at
                from node where node_status = 'in_progress'
              union all
              -- 2. 🚨 The one this whole feature exists for: the board is dealt and the presence window
              --    is running. `ready` is exactly "the game_matches row exists and nobody has moved".
              select 2, 'seat_now', tournament_id, title, share_code, slug, round,
                     node_id, match_id, match_to, opponent_id, window_ends_at
                from node where node_status = 'ready'
              union all
              -- 3. A scheduled pairing with an appointment that has not arrived. The board is NOT dealt
              --    yet, on purpose — a dealt board holds both players' seat platform-wide.
              select 3, 'appointment', tournament_id, title, share_code, slug, round,
                     node_id, match_id, match_to, opponent_id, scheduled_at
                from node where node_status = 'pending' and match_id is null and tournament_type = 'scheduled'
              union all
              -- 4. A live pairing between rounds: known opponent, no board yet. Informative, not urgent.
              select 4, 'waiting', tournament_id, title, share_code, slug, round,
                     node_id, match_id, match_to, opponent_id, scheduled_at
                from node where node_status = 'pending' and match_id is null and tournament_type = 'live'
              union all
              -- 5. In a running bracket but not in a decided pairing — the round they are waiting on is
              --    still being paired. Only for someone still IN it: both elimination stamps null.
              select 5, 'in_play', id, title, share_code, slug, null, null, null, null, null, null
                from mine
               where status = 'running' and placement is null and eliminated_in_round is null
              union all
              -- 6. Signed up, nothing has started. This is the state Ramin described: the player has
              --    registered, closed the page, and come back with no idea where the event lives.
              select 6,
                     case when status = 'registration' then 'enrolled' else 'drawing' end,
                     id, title, share_code, slug, null, null, null, null, null,
                     case when status = 'registration' then registration_closes_at end
                from mine where status in ('registration','drawing')
            )
            select json_build_object(
                     'kind',          c.kind,
                     'tournament_id', c.tournament_id,
                     'title',         c.title,
                     'share_code',    c.share_code,
                     'slug',          c.slug,
                     'round',         c.round,
                     'node_id',       c.node_id,
                     'match_id',      c.match_id,
                     'match_to',      c.match_to,
                     -- ONE time field, whatever this kind's clock happens to be: a forfeit deadline, an
                     -- appointment, or a registration close. A client that had to pick between three
                     -- nullable timestamps is a client with three chances to render the wrong one.
                     'at',            c.at,
                     'opponent', (
                       select json_build_object('username', u.username, 'avatar_url', u.avatar_url)
                         from public.users u where u.id = c.opponent_id
                     ))::text
              from call c
             order by c.rank, c.at nulls last
             limit 1
            """, new { userId }, cancellationToken: ct));
    }

    /// <summary>
    /// The bracket: every round, every node, in order. Tournaments Phase 3.
    ///
    /// <para>Read from <c>game_tournament_matches</c> and never re-derived. The tree was written whole
    /// by the provably-fair draw, and a page that recomputed pairings from a seed would be a second
    /// opinion about who is playing whom — which is exactly the disagreement the cross-language fixture
    /// contract exists to prevent.</para>
    ///
    /// <para>Live scores come from <c>game_matches</c> through a LEFT join rather than being copied
    /// onto the node: <c>score_a</c>/<c>score_b</c> stay the single source of truth, and a duplicate
    /// that updates on a different schedule is a bracket that disagrees with the board it links to.
    /// The join is LEFT because most nodes have no board — a bye never had one, a walkover's was
    /// released, and a future round's pairing is not known yet.</para>
    ///
    /// <para>A separate call from the tournament itself, exactly like the field: a 1024-player bracket
    /// is 1023 nodes and has no business riding along on every poll of a header.</para>
    /// </summary>
    public async Task<string> GetBracketJsonAsync(string? userId, Guid id, CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);
        var json = await conn.ExecuteScalarAsync<string>(new CommandDefinition($"""
            {ViewerCte},
            visible as (
              select t.id, t.bracket_size, t.status
                from public.game_tournaments t, surface s
               where s.open and t.id = @id
                 and (t.status <> 'draft' or t.creator_id = @userId::uuid)
            ),
            nodes as (
              select n.round,
                     json_agg(json_build_object(
                       'slot',            n.slot,
                       'status',          n.status,
                       'match_id',        n.match_id,
                       'match_to',        n.match_to,
                       'walkover_reason', n.walkover_reason,
                       'scheduled_at',    n.scheduled_at,
                       'window_ends_at',  n.window_ends_at,
                       'started_at',      n.started_at,
                       'finished_at',     n.finished_at,
                       'winner',          n.winner,
                       'player_a', (select json_build_object('id', u.id, 'username', u.username, 'avatar_url', u.avatar_url, 'country', u.country)
                                      from public.users u where u.id = n.player_a),
                       'player_b', (select json_build_object('id', u.id, 'username', u.username, 'avatar_url', u.avatar_url, 'country', u.country)
                                      from public.users u where u.id = n.player_b),
                       'score_a',         m.score_a,
                       'score_b',         m.score_b
                     ) order by n.slot) as slots
                from public.game_tournament_matches n
                left join public.game_matches m on m.id = n.match_id
               where n.tournament_id = @id
               group by n.round
            )
            select json_build_object(
              'tournament_id', @id,
              'bracket_size',  (select v.bracket_size from visible v),
              'rounds', coalesce((
                select json_agg(json_build_object('round', r.round, 'nodes', r.slots) order by r.round)
                  from nodes r
              ), '[]'::json)
            )::text
            where exists (select 1 from visible)
            """, new { userId, id }, cancellationToken: ct));

        return json ?? throw new NotFoundException("Tournament not found");
    }

    /// <summary>
    /// What a creator may choose from — capacities, prize splits, clocks, match lengths, and the
    /// current buy-in ceiling. A PROJECTION of the same allow-lists <see cref="CreateAsync"/> enforces,
    /// published so the creation form cannot offer a term the server would refuse.
    /// </summary>
    public async Task<object> GetOptionsAsync(string userId, CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);
        var (platformJson, isCreator) = await LoadContextAsync(conn, userId, ct);
        var s = TournamentSettings.FromPlatform(platformJson);

        return new
        {
            can_host = isCreator,
            enabled = s.Enabled,
            capacities = s.Capacities,
            // Tournaments Phase 6 — the scheduled type's own allow-lists, so the form offers exactly
            // what CreateAsync will accept and no more. `scheduled_capacities` is separate from
            // `capacities` on purpose: a 512-player one-sitting tournament is not on offer.
            scheduled_capacities = s.ScheduledCapacities,
            round_window_hours = s.RoundWindowHours,
            reminder_lead_minutes = s.ReminderLeadMinutes,
            // 🚨 The money gate, published so the form can disable the field rather than let a creator
            // type a number that will be refused.
            max_buy_in_sun = s.MaxBuyInSun,
            paid_tournaments_open = s.MaxBuyInSun > 0,
            rake_bps = s.RakeBps,
            // The host's cut, published so the form can STATE it rather than ask for it. Both numbers
            // go down the wire because the form shows the creator where every basis point of an entry
            // fee goes before they publish terms a trigger is about to freeze.
            creator_fee_bps = s.CreatorFeeBps,
            max_creator_fee_bps = s.MaxCreatorFeeBps,
            registration_min_minutes = s.RegistrationMinMinutes,
            registration_max_days = s.RegistrationMaxDays,
            prize_splits = s.PrizeSplits.ToDictionary(
                kv => kv.Key,
                kv => kv.Value.Select(p => new { place = p.Place, bps = p.Bps }).ToList()),
            // Keyed over BOTH lists (Phase 6): the form looks a capacity up here to cap the prize
            // split, and a 512-player scheduled bracket that is missing from this map would be a
            // creator told their split is invalid because the lookup returned nothing.
            max_paid_places = s.Capacities.Concat(s.ScheduledCapacities).Distinct()
                .ToDictionary(c => c.ToString(), TournamentSettings.MaxPaidPlaces),
            speed_presets = MatchSettings.SpeedsFrom(platformJson)
                .Select(o => new { name = o.Name, per_move_seconds = o.PerMoveSeconds, reserve_seconds = o.ReserveSeconds }),
            match_lengths = MatchSettings.MatchLengthsFrom(platformJson),
        };
    }

    /* ═══════════════════════════════ create ═══════════════════════════════ */

    /// <summary>
    /// Host a tournament. Creator-only, and every term is resolved against the platform's allow-lists
    /// rather than taken from the request — see <see cref="TournamentSettings"/> for why.
    ///
    /// <para>It is created as a <c>draft</c>. Publishing is a second, deliberate press
    /// (<see cref="OpenAsync"/>), for the reason the lobby redesign already recorded: a step that
    /// CREATES must be its branch's last press, and a creator must be able to look at what they have
    /// built before a stranger can enter it. It is also what the terms lock keys off — once a
    /// tournament leaves draft its buy-in, fees and split are frozen by a database trigger.</para>
    /// </summary>
    public async Task<string> CreateAsync(string userId, CreateTournamentInput input, CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);
        var (platformJson, isCreator) = await LoadContextAsync(conn, userId, ct);
        var s = TournamentSettings.FromPlatform(platformJson);

        if (!isCreator) throw new ForbiddenException("Only creators can host a tournament.");

        var r = ResolveTerms(input, s, platformJson);

        var gameSlug = string.IsNullOrWhiteSpace(input.Slug) ? "backgammon" : input.Slug.Trim();
        var startsAt = input.StartsAt ?? r.ClosesAt;

        var id = await conn.ExecuteScalarAsync<Guid?>(new CommandDefinition("""
            insert into public.game_tournaments (
              game_id, creator_id, title, description, cover_image_url,
              tournament_type, status,
              buy_in_sun, prize_split, creator_fee_bps, rake_bps,
              capacity, min_players, round_window_hours,
              match_lengths, cube_enabled, speed,
              registration_opens_at, registration_closes_at, starts_at
            )
            select g.id, @userId::uuid, @title, @description, @cover,
                   @type, 'draft',
                   @buyIn, @split::jsonb, @creatorFeeBps, @rakeBps,
                   @capacity, @minPlayers, @roundWindowHours,
                   @ladder::jsonb, @cube, @speed,
                   now(), @closesAt, @startsAt
              from public.games g
             where g.slug = @gameSlug
            returning id
            """, new
        {
            userId, r.Title, r.Description, cover = input.CoverImageUrl,
            r.Type, r.RoundWindowHours,
            buyIn = r.BuyInSun,
            split = JsonSerializer.Serialize(r.Split.Select(p => new { place = p.Place, bps = p.Bps })),
            creatorFeeBps = r.CreatorFeeBps,
            // Locked onto the row now, so retuning the platform never changes an event already
            // advertised. The DB trigger freezes it the moment this leaves draft.
            rakeBps = s.RakeBps,
            r.Capacity, r.MinPlayers,
            ladder = JsonSerializer.Serialize(r.Ladder.ToJsonShape()),
            cube = MatchSettings.CubeEnabledFrom(platformJson),
            r.Speed, r.ClosesAt, startsAt, gameSlug,
        }, cancellationToken: ct));

        // A missing game slug is the only way the insert selects no row. Asserting it rather than
        // returning a cheerful null is the section's standing rule: make a mutation prove it mutated.
        if (id is null) throw new NotFoundException("Game not found");

        return await GetJsonAsync(userId, id.Value.ToString(), ct);
    }

    /// <summary>
    /// Change a tournament that is still a DRAFT. Creator-only, and refused the moment it is published.
    ///
    /// <para>🩸 The draft state existed from Phase 1 but nothing could edit it, which made it a
    /// pointless extra press: create, look at it, and your only options were publish or cancel. The
    /// database has allowed this all along — <c>game_tournaments_guard()</c> freezes the fourteen
    /// advertised terms only <b>once the row has left draft</b> — so this endpoint adds no new power,
    /// it exposes one that was already there.</para>
    ///
    /// <para>Every term goes through <see cref="ResolveTerms"/>, the same resolver
    /// <see cref="CreateAsync"/> uses. A second copy of these rules would be a second thing to keep
    /// in step, and the one that drifted would be the one that lets a creator save something the
    /// publish step then refuses.</para>
    /// </summary>
    public async Task<string> UpdateDraftAsync(string userId, Guid id, CreateTournamentInput input,
        CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);
        var (platformJson, _) = await LoadContextAsync(conn, userId, ct);
        var s = TournamentSettings.FromPlatform(platformJson);

        // Ownership and state are read under the row's own lock: a publish landing between this read
        // and the update would otherwise let an edit through onto a live tournament.
        await using var tx = await conn.BeginTransactionAsync(ct);
        var row = await conn.QuerySingleOrDefaultAsync<(string Status, string CreatorId)?>(
            new CommandDefinition("""
                select t.status::text as Status, t.creator_id::text as CreatorId
                  from public.game_tournaments t
                 where t.id = @id
                 for update
                """, new { id }, tx, cancellationToken: ct));

        // 404 rather than 403 for someone else's tournament — the same posture the reschedule routes
        // take. A stranger learns nothing about what exists.
        if (row is null || !string.Equals(row.Value.CreatorId, userId, StringComparison.OrdinalIgnoreCase))
            throw new NotFoundException("Tournament not found");
        if (row.Value.Status != "draft")
            throw new ValidationException(["This tournament has been published — its terms are locked."]);

        var r = ResolveTerms(input, s, platformJson);

        var n = await conn.ExecuteAsync(new CommandDefinition("""
            update public.game_tournaments
               set title                 = @Title,
                   description           = @Description,
                   tournament_type       = @Type,
                   buy_in_sun            = @BuyInSun,
                   prize_split           = @split::jsonb,
                   creator_fee_bps       = @CreatorFeeBps,
                   -- 🩸 Re-snapshotted on edit, and it has to be. A draft created before the rake
                   -- moved to 10% still carries the old one, and the form now STATES the platform's
                   -- share rather than reading it off the row — so a draft the creator reopens must
                   -- come back out agreeing with what the form just promised them. Legal here and
                   -- nowhere else: `game_tournaments_guard()` freezes rake_bps the moment the row
                   -- leaves draft, and this statement only ever touches drafts.
                   rake_bps              = @rakeBps,
                   capacity              = @Capacity,
                   min_players           = @MinPlayers,
                   round_window_hours    = @RoundWindowHours,
                   match_lengths         = @ladder::jsonb,
                   speed                 = @Speed,
                   registration_closes_at = @ClosesAt,
                   starts_at             = @startsAt
             where id = @id and status = 'draft'
            """, new
        {
            id, r.Title, r.Description, r.Type, r.BuyInSun,
            split = JsonSerializer.Serialize(r.Split.Select(p => new { place = p.Place, bps = p.Bps })),
            r.CreatorFeeBps, rakeBps = s.RakeBps, r.Capacity, r.MinPlayers, r.RoundWindowHours,
            ladder = JsonSerializer.Serialize(r.Ladder.ToJsonShape()),
            r.Speed, r.ClosesAt, startsAt = input.StartsAt ?? r.ClosesAt,
        }, tx, cancellationToken: ct));

        // Make a mutation prove it mutated — the section's standing rule. `status = 'draft'` is
        // repeated in the WHERE so the lock above cannot be the only thing standing between an edit
        // and a published tournament.
        if (n != 1) throw new NotFoundException("Tournament not found");

        await tx.CommitAsync(ct);
        return await GetJsonAsync(userId, id.ToString(), ct);
    }

    /// <summary>What a request resolves to once every term has been checked against the platform.</summary>
    private sealed record ResolvedTerms(
        string Title, string? Description, string Type, int? RoundWindowHours,
        int Capacity, int MinPlayers, long BuyInSun, int CreatorFeeBps,
        IReadOnlyList<TournamentSettings.PrizeSlice> Split, string? Speed,
        TournamentSettings.Ladder Ladder, DateTimeOffset ClosesAt);

    /// <summary>
    /// Validate and resolve every term a creator may set, against the platform's allow-lists.
    ///
    /// <para>Shared by <see cref="CreateAsync"/> and <see cref="UpdateDraftAsync"/> so the two can
    /// never disagree about what is allowed. Throws <see cref="ValidationException"/> with EVERY
    /// problem at once rather than the first — a form that reports one error per round trip is a form
    /// people fill in four times.</para>
    /// </summary>
    private ResolvedTerms ResolveTerms(CreateTournamentInput input, TournamentSettings s, string platformJson)
    {
        var errors = new List<string>();

        var title = (input.Title ?? "").Trim();
        if (title.Length is < 3 or > 120) errors.Add("Title must be between 3 and 120 characters.");

        var description = string.IsNullOrWhiteSpace(input.Description) ? null : input.Description.Trim();
        if (description is { Length: > 2000 }) errors.Add("Description is too long.");

        // ── the format ──
        // A NAME resolved against the platform's two formats, exactly like a speed or a prize split.
        // Validated BEFORE the field, because which capacities are on offer depends on it: a
        // 512-player one-sitting tournament is not something this platform offers (Phase 6).
        var type = (input.Type ?? TournamentSettings.LiveType).Trim().ToLowerInvariant();
        if (!TournamentSettings.IsKnownType(type))
        {
            errors.Add($"Tournament type must be one of: {TournamentSettings.LiveType}, {TournamentSettings.ScheduledType}.");
            type = TournamentSettings.LiveType;   // so the checks below still say something useful
        }
        var isScheduled = type == TournamentSettings.ScheduledType;

        // The round window is the scheduled type's defining term, and it belongs to that type ALONE —
        // the DB CHECK `game_tournaments_window_is_scheduled` refuses one on a live row, so sending it
        // anyway is a client that has misunderstood something rather than one to quietly accommodate.
        int? roundWindowHours = null;
        if (isScheduled)
        {
            var hours = input.RoundWindowHours ?? 0;
            if (!s.AllowsRoundWindow(hours))
                errors.Add($"Round window must be one of: {string.Join(", ", s.RoundWindowHours)} hours.");
            else roundWindowHours = hours;
        }
        else if (input.RoundWindowHours is not null)
        {
            errors.Add("A live tournament plays in one sitting and has no round window.");
        }

        // ── the field ──
        var capacity = input.Capacity ?? 0;
        if (!s.AllowsCapacity(type, capacity))
            errors.Add($"Capacity must be one of: {string.Join(", ", s.CapacitiesFor(type))}.");

        // Below `min_players` at the deadline the tournament cancels and refunds in full. ABOVE it the
        // field always plays: a count that is not a power of two is filled out with byes drawn by the
        // same provably-fair permutation as the pairings, so nobody who entered is ever turned away.
        // See docs/games-tournaments-plan.md — "The undersubscribed field".
        var minPlayers = input.MinPlayers ?? capacity;
        if (minPlayers < TournamentSettings.MinCapacity || (capacity > 0 && minPlayers > capacity))
            errors.Add($"Minimum players must be between {TournamentSettings.MinCapacity} and the capacity.");

        // ── money ──
        var buyIn = input.BuyInSun ?? 0;
        if (buyIn < 0) errors.Add("Buy-in cannot be negative.");
        // 🚨 THE MONEY GATE, server-side. The plan's standing rule: money may not enter a system that
        // cannot yet pay it out, and prize settlement is Phase 4. `max_buy_in_sun` is 0 until then.
        if (buyIn > s.MaxBuyInSun)
        {
            errors.Add(s.MaxBuyInSun == 0
                ? "Paid tournaments are not open yet — the buy-in must be 0."
                : $"The buy-in may not exceed {s.MaxBuyInSun} sun.");
        }

        // 🚨 THE HOST'S CUT IS NOT READ FROM THE REQUEST — 2026-08-03. It is the platform's 10%, the
        // same ten a lottery pays its creator, and `input.CreatorFeeBps` is ignored on purpose rather
        // than validated. A creator does not negotiate the terms of the house; see
        // TournamentSettings.CreatorFeeBps. Free tournaments still pay nobody anything: with a zero
        // buy-in there is no pool for a percentage to be a percentage OF.
        var creatorFeeBps = s.CreatorFeeBps;

        // The split: the creator's own, if they drew one, else a preset NAME.
        //
        // 🩸 Note the ORDER, and that `Winners` being present is what decides — not whether it happens
        // to be valid. Falling back to the named preset when a drawn split fails validation would take
        // a creator who typed shares adding to 99% and quietly pay their field by a division they
        // never chose. A refusal they can see beats a silent substitution on a money term, always.
        IReadOnlyList<TournamentSettings.PrizeSlice>? split;
        if (input.Winners is { Count: > 0 })
        {
            split = TournamentSettings.ValidateCustomSplit(input.Winners, capacity, out var splitError);
            if (splitError is not null) errors.Add(splitError);
        }
        else
        {
            split = s.ResolvePrizeSplit(input.PrizeSplit);
            if (split is null)
                errors.Add($"Prize split must be one of: {string.Join(", ", s.PrizeSplits.Keys.Order())}.");
            else if (capacity > 0 && split.Count > TournamentSettings.MaxPaidPlaces(capacity))
                errors.Add($"A {capacity}-player tournament can pay at most {TournamentSettings.MaxPaidPlaces(capacity)} places.");
        }

        // ── play terms ──
        var settings = MatchSettings.FromPlatform(platformJson, 0);
        if (settings.WithSpeed(platformJson, input.Speed) is null)
            errors.Add("That clock is not on offer.");
        // `standard` is stored as NULL: the DB refuses the literal so the platform clock can never be
        // kept as a second copy that drifts. Lobby redesign Phase 4's lesson, enforced by a CHECK.
        var speed = string.IsNullOrWhiteSpace(input.Speed) || input.Speed.Trim().ToLowerInvariant() == MatchSettings.StandardSpeed
            ? null : input.Speed.Trim().ToLowerInvariant();

        var ladder = ResolveLadder(platformJson, input, errors);

        // ── the schedule ──
        var now = DateTimeOffset.UtcNow;
        var closesAt = input.RegistrationClosesAt;
        if (closesAt is null) errors.Add("Registration close time is required.");
        else if (closesAt < now.AddMinutes(s.RegistrationMinMinutes))
            errors.Add($"Registration must stay open for at least {s.RegistrationMinMinutes} minutes.");
        else if (closesAt > now.AddDays(s.RegistrationMaxDays))
            errors.Add($"Registration cannot close more than {s.RegistrationMaxDays} days from now.");

        if (errors.Count > 0) throw new ValidationException([.. errors]);

        // `split` and `closesAt` are only null on a path that already added an error, so the
        // null-forgiving operators below are guarded by the throw above rather than by optimism.
        return new ResolvedTerms(
            title, description, type, roundWindowHours,
            capacity, minPlayers, buyIn, creatorFeeBps,
            split!, speed, ladder, closesAt!.Value);
    }

    /// <summary>
    /// The ladder, resolved from the platform's match-length allow-list. Each rung is validated
    /// separately so a creator picking an unoffered final length is told which rung is wrong.
    /// </summary>
    private static TournamentSettings.Ladder ResolveLadder(
        string? platformJson, CreateTournamentInput input, List<string> errors)
    {
        int Rung(int? requested, string label, int fallback)
        {
            if (requested is null) return fallback;
            var resolved = MatchSettings.ResolveMatchTo(platformJson, requested);
            if (resolved is null)
            {
                errors.Add($"The {label} match length is not on offer.");
                return fallback;
            }
            return resolved.Value;
        }

        // The plan's ladder, and the world's: short early, longer as you go deeper.
        var deflt = Rung(input.MatchToDefault, "early-round", 3);
        var quarter = Rung(input.MatchToQuarter, "quarter-final", Math.Max(deflt, 5));
        var semi = Rung(input.MatchToSemi, "semifinal", Math.Max(quarter, 7));
        var final = Rung(input.MatchToFinal, "final", Math.Max(semi, 7));

        // Deliberately NOT enforced as an ascending ladder. A creator who wants a short final is
        // making an unusual choice, not an invalid one, and a CHECK on taste would be a second gate
        // behind the allow-list that is already the gate.
        return new TournamentSettings.Ladder(final, semi, quarter, deflt);
    }

    /* ═══════════════════════════════ publish ═══════════════════════════════ */

    /// <summary>
    /// Draft → registration. The moment this succeeds a stranger can see the tournament and enter it,
    /// and the database trigger freezes its advertised terms for good.
    /// </summary>
    public async Task<string> OpenAsync(string userId, Guid id, CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);

        var updated = await conn.ExecuteAsync(new CommandDefinition("""
            update public.game_tournaments
               set status = 'registration'
             where id = @id and creator_id = @userId::uuid and status = 'draft'
               -- Publishing a tournament whose registration window has already passed would open
               -- something that must immediately close. Refuse it here rather than let the sweeper
               -- cancel it a second later.
               and registration_closes_at > now()
            """, new { id, userId }, cancellationToken: ct));

        if (updated == 0)
        {
            // One message for every miss. Distinguishing "not yours" from "not a draft" from "the
            // window passed" would confirm the id belongs to somebody, which a 404 must not do.
            var mine = await conn.ExecuteScalarAsync<string?>(new CommandDefinition("""
                select status from public.game_tournaments where id = @id and creator_id = @userId::uuid
                """, new { id, userId }, cancellationToken: ct));

            throw mine is null
                ? new NotFoundException("Tournament not found")
                : new ConflictException(mine == "draft"
                    ? "Registration would close before it opened — move the deadline first."
                    : "This tournament has already been published.");
        }

        return await GetJsonAsync(userId, id.ToString(), ct);
    }

    /* ═══════════════════════════════ register ═══════════════════════════════ */

    /// <summary>
    /// Take a seat.
    ///
    /// <para><b>Why this runs in a transaction with the tournament row locked.</b> Capacity is a race:
    /// count-then-insert lets two simultaneous registrations both read 15 of 16 and both take the last
    /// seat. <c>SELECT … FOR UPDATE</c> on the tournament serialises registrations per tournament, so
    /// the count the decision is made on cannot change under it. The platform has already paid for
    /// this lesson once, on <c>claim_game_stakes</c> — a sequential probe of a count-then-write passes
    /// identically with the lock deleted, because it tests arithmetic rather than serialisation.</para>
    ///
    /// <para><b>Free today.</b> The entry is written straight to <c>confirmed</c> because there is
    /// nothing to pay — <c>max_buy_in_sun</c> is 0 until Phase 4. When it is not, this becomes
    /// <c>pending_payment</c> and the entry is counted only once the chain says the buy-in is FINAL:
    /// a `confirming` entry is money not yet proven and must never occupy a seat, exactly as a
    /// `confirming` lottery ticket is never a participant.</para>
    /// </summary>
    public async Task<string> RegisterAsync(string userId, Guid id, CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);
        await using var tx = await conn.BeginTransactionAsync(ct);

        var t = await conn.QuerySingleOrDefaultAsync<TournamentLock>(new CommandDefinition("""
            -- 🩸 EVERY snake_case column is ALIASED to its property name. Dapper does NOT strip
            -- underscores unless DefaultTypeMap.MatchNamesWithUnderscores is set, and this project
            -- does not set it — an unaliased `buy_in_sun` silently arrives as 0. See SealAsync.
            select t.id                        as Id,
                   t.status                    as Status,
                   t.capacity                  as Capacity,
                   t.creator_id::text          as CreatorId,
                   t.buy_in_sun                as BuyInSun,
                   t.registration_closes_at    as RegistrationClosesAt,
                   (select count(*) from public.game_tournament_entries e
                     where e.tournament_id = t.id and e.status in ('confirming','confirmed')) as Taken
              from public.game_tournaments t
             where t.id = @id
             for update
            """, new { id }, tx, cancellationToken: ct));

        if (t is null) throw new NotFoundException("Tournament not found");

        if (t.Status != "registration")
            throw new ConflictException(t.Status == "draft"
                ? "This tournament is not open yet."
                : "Registration for this tournament has closed.");

        if (t.RegistrationClosesAt is not null && t.RegistrationClosesAt <= DateTimeOffset.UtcNow)
            throw new ConflictException("Registration for this tournament has closed.");

        // Default #1 of the plan. The draw is provably fair, but perceived trust matters as much as
        // actual trust, and a host in their own bracket is the first thing a suspicious player sees.
        if (string.Equals(t.CreatorId, userId, StringComparison.OrdinalIgnoreCase))
            throw new ConflictException("You cannot enter a tournament you are hosting.");

        if (t.Taken >= t.Capacity)
            throw new ConflictException("This tournament is full.");

        // 🚨 The money gate, re-asked at the moment of entry. The terms are frozen on the row, so a
        // tournament published while the ceiling was high must not keep taking buy-ins after an
        // operator has lowered it — the ceiling is a live limit on what this platform will accept,
        // not a validation that ran once at creation.
        if (t.BuyInSun > 0)
        {
            var settings = TournamentSettings.FromPlatform(
                (await LoadContextAsync(conn, userId, ct)).PlatformJson);
            if (t.BuyInSun > settings.MaxBuyInSun)
                throw new ConflictException(settings.MaxBuyInSun == 0
                    ? "Paid tournaments are not open right now."
                    : $"This tournament's entry fee is above the current limit of {settings.MaxBuyInSun / 1e6:0.##} TRX.");
        }

        try
        {
            // A PAID entry is written as `pending_payment` — a status that deliberately does not
            // occupy a seat — and only becomes `confirming` when the transfer is broadcast and
            // `confirmed` when the chain calls it final. A free one is in immediately because there is
            // nothing to prove.
            var inserted = await conn.ExecuteAsync(new CommandDefinition("""
                insert into public.game_tournament_entries
                  (tournament_id, user_id, status, buy_in_sun, confirmed_at)
                values (@id, @userId::uuid,
                        case when @buyIn > 0 then 'pending_payment' else 'confirmed' end,
                        @buyIn,
                        case when @buyIn > 0 then null else now() end)
                """, new { id, userId, buyIn = t.BuyInSun }, tx, cancellationToken: ct));

            // The standing rule on every write that decides something: make it assert that it wrote.
            if (inserted != 1) throw new ConflictException("Could not take a seat — try again.");
        }
        catch (Npgsql.PostgresException e) when (e.SqlState == "23505")
        {
            // The (tournament_id, user_id) unique index. Two tabs, one player.
            throw new ConflictException("You are already registered for this tournament.");
        }

        await tx.CommitAsync(ct);

        // The charge happens AFTER the seat row exists and OUTSIDE the tournament's row lock: it is a
        // network call to the wallet service, and holding the lock across it would block every other
        // registration on this tournament for as long as the chain is slow.
        if (t.BuyInSun > 0)
        {
            var problem = await money.ChargeEntryAsync(id, Guid.Parse(userId), ct);
            if (problem is not null)
            {
                // A definite refusal: nothing moved. Remove the seat row so the player may simply try
                // again — the unique index would otherwise block a second attempt forever. Deliberately
                // NOT done for an unknown outcome, which leaves the entry `confirming` for the
                // reconciler; see TournamentMoneyService.
                await conn.ExecuteAsync(new CommandDefinition("""
                    delete from public.game_tournament_entries
                     where tournament_id = @id and user_id = @userId::uuid and status = 'pending_payment'
                    """, new { id, userId }, cancellationToken: ct));
                throw new BadRequestException($"Your entry fee could not be paid: {problem}");
            }
        }

        return await GetJsonAsync(userId, id.ToString(), ct);
    }

    /// <summary>
    /// Give a seat back before the draw.
    ///
    /// <para>An entry that never cost anything is DELETED rather than marked, which is what lets the
    /// player change their mind twice — the unique index is on (tournament, user), so a row left
    /// behind would block re-entry. It is the same choice <c>release_lottery_tickets</c> makes about
    /// an unpaid reservation.</para>
    ///
    /// <para>🚨 An entry that DID cost something is never deleted: it is money evidence about a user.
    /// Phase 4 turns that branch into a refund. The condition below is written as "nothing was ever
    /// paid", not as "the tournament is free", so it stays correct when it is not.</para>
    /// </summary>
    public async Task<string> WithdrawAsync(string userId, Guid id, CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);

        var status = await conn.ExecuteScalarAsync<string?>(new CommandDefinition("""
            select t.status from public.game_tournaments t where t.id = @id
            """, new { id }, cancellationToken: ct));

        if (status is null) throw new NotFoundException("Tournament not found");
        if (status != "registration")
            throw new ConflictException("You can only withdraw while registration is open.");

        var removed = await conn.ExecuteAsync(new CommandDefinition("""
            delete from public.game_tournament_entries e
             where e.tournament_id = @id and e.user_id = @userId::uuid
               and e.buy_in_sun = 0 and e.transaction_id is null
            """, new { id, userId }, cancellationToken: ct));

        if (removed == 0) throw new ConflictException("You are not registered for this tournament.");

        return await GetJsonAsync(userId, id.ToString(), ct);
    }

    /* ═══════════════════════════════ cancel ═══════════════════════════════ */

    /// <summary>
    /// Call the whole thing off. The host may do this until the draw runs; after that the bracket is
    /// live and a cancellation is an admin matter.
    ///
    /// <para>Every confirmed entry is released in the same statement that cancels the tournament, so
    /// there is no window in which a cancelled tournament still has a field. For a free tournament
    /// "released" is all it is; the status is <c>refunded</c> anyway, with <c>buy_in_sun = 0</c>
    /// telling the truth about the amount, because Phase 4 must not have to introduce a second code
    /// path for the case where the number is non-zero.</para>
    /// </summary>
    public async Task<string> CancelAsync(string userId, Guid id, string? reason, CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);
        await using var tx = await conn.BeginTransactionAsync(ct);

        var t = await conn.QuerySingleOrDefaultAsync<TournamentLock>(new CommandDefinition("""
            -- Aliased for the same reason as in RegisterAsync above.
            select t.id                     as Id,
                   t.status                 as Status,
                   t.capacity               as Capacity,
                   t.creator_id::text       as CreatorId,
                   t.buy_in_sun             as BuyInSun,
                   t.registration_closes_at as RegistrationClosesAt,
                   0                        as Taken
              from public.game_tournaments t
             where t.id = @id
             for update
            """, new { id }, tx, cancellationToken: ct));

        if (t is null) throw new NotFoundException("Tournament not found");
        if (!string.Equals(t.CreatorId, userId, StringComparison.OrdinalIgnoreCase))
            throw new NotFoundException("Tournament not found");   // never 403 — see OpenAsync
        if (t.Status is not ("draft" or "registration"))
            throw new ConflictException("This tournament has already started and cannot be cancelled here.");

        // 🚨 Release the field BEFORE the tournament flips. If this order were reversed and the second
        // statement failed, a cancelled tournament would keep a field of entries that believe they are
        // still in it — the shape of "write the claim row before the side effect", applied to a state
        // change rather than to a transfer.
        await conn.ExecuteAsync(new CommandDefinition("""
            update public.game_tournament_entries
               set status = 'refunded', refunded_at = now()
             where tournament_id = @id and status in ('pending_payment','confirming','confirmed')
            """, new { id }, tx, cancellationToken: ct));

        var updated = await conn.ExecuteAsync(new CommandDefinition("""
            update public.game_tournaments
               set status = 'cancelled', cancelled_at = now(), cancel_reason = @reason
             where id = @id and status in ('draft','registration')
            """, new { id, reason = Trim(reason, 300) }, tx, cancellationToken: ct));

        if (updated != 1) throw new ConflictException("Could not cancel this tournament — try again.");

        await tx.CommitAsync(ct);
        return await GetJsonAsync(userId, id.ToString(), ct);
    }

    /* ═══════════════════════════════ helpers ═══════════════════════════════ */

    private static string? Trim(string? s, int max)
    {
        if (string.IsNullOrWhiteSpace(s)) return null;
        var t = s.Trim();
        return t.Length <= max ? t : t[..max];
    }

    /// <summary>The settings blob and whether this caller may host, in one round trip.</summary>
    private static async Task<(string? PlatformJson, bool IsCreator)> LoadContextAsync(
        System.Data.Common.DbConnection conn, string? userId, CancellationToken ct)
    {
        var row = await conn.QuerySingleAsync<ContextRow>(new CommandDefinition("""
            select (select s.value::text from public.platform_settings s where s.key = 'games_settings') as PlatformJson,
                   coalesce((select u.role::text in ('creator','admin')
                               from public.users u where u.id = @userId::uuid), false) as IsCreator
            """, new { userId }, cancellationToken: ct));

        return (row.PlatformJson, row.IsCreator);
    }

    private sealed class ContextRow
    {
        public string? PlatformJson { get; init; }
        public bool IsCreator { get; init; }
    }

    /// <summary>
    /// The locked row a registration or cancellation decides on. A CLASS of init properties rather
    /// than a positional record on purpose: Dapper matches a record positionally and strictly, and
    /// this project has been bitten three times by that — including by
    /// <c>DateTimeOffset</c>, which Npgsql hands back as <c>DateTime</c>.
    /// </summary>
    private sealed class TournamentLock
    {
        public Guid Id { get; init; }
        public string Status { get; init; } = "";
        public int Capacity { get; init; }
        public string CreatorId { get; init; } = "";
        public long BuyInSun { get; init; }
        public DateTime? RegistrationClosesAt { get; init; }
        public long Taken { get; init; }
    }
}

/// <summary>
/// What a creator sends to host a tournament. Note what is NOT here: basis points, milliseconds of
/// clock, and a bracket the client built. Every term is a NAME or a number checked against an
/// allow-list, because these are the terms of an event other people pay to enter.
/// </summary>
/// <param name="PrizeSplit">
/// A preset NAME — <c>winner_takes_all</c>, <c>top_2</c>, <c>top_3</c>, <c>top_4</c>. Read only when
/// <paramref name="Winners"/> is absent, so an older client keeps working unchanged.
/// </param>
/// <param name="Winners">
/// The split the creator DREW: one entry per paid place, <c>place</c> 1..n with no gaps and
/// <c>bps</c> summing to exactly 10000. Added 2026-08-03 so hosting a tournament asks the same
/// question hosting a lottery does. Wins over <paramref name="PrizeSplit"/> when both are sent.
/// </param>
/// <param name="CreatorFeeBps">
/// 🚨 <b>IGNORED, and deliberately.</b> The host's cut is the platform's number
/// (<see cref="TournamentSettings.CreatorFeeBps"/>, 10%), not a field on a form — see that property
/// for why. Kept on the record so an older client that still sends it gets a tournament rather than a
/// 400, and so the reason it does nothing is written where somebody would look for it.
/// </param>
/// <param name="MinPlayers">
/// Below this many confirmed entries at the deadline the tournament cancels and refunds in full.
/// Defaults to the capacity. Above it the field always plays — a count that is not a power of two is
/// filled out with byes from the provably-fair draw, never trimmed by refusing people who entered.
/// </param>
public sealed record CreateTournamentInput(
    string? Slug,
    string? Title,
    string? Description,
    string? CoverImageUrl,
    string? Type,
    /// <summary>Tournaments Phase 6: the scheduled type's round window, in hours. Null for live.</summary>
    int? RoundWindowHours,
    int? Capacity,
    int? MinPlayers,
    long? BuyInSun,
    int? CreatorFeeBps,
    string? PrizeSplit,
    IReadOnlyList<TournamentSettings.PrizeSlice>? Winners,
    string? Speed,
    int? MatchToDefault,
    int? MatchToQuarter,
    int? MatchToSemi,
    int? MatchToFinal,
    DateTimeOffset? RegistrationClosesAt,
    DateTimeOffset? StartsAt);
