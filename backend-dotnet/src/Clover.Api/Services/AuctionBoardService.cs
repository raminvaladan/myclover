using Clover.Core.Data;
using Dapper;

namespace Clover.Api.Services;

/// <summary>
/// What anybody may be told about an auction. Marketplace A2.
///
/// <para><b>Separate from <see cref="AuctionService"/> on purpose.</b> That class is the money half —
/// locks, holds, decisions. This one is a PROJECTION, and rule 7 of this initiative says projection
/// rules live where a row becomes a response, because <b>RLS cannot hide a COLUMN</b>. Every judgement
/// about what a stranger, a bidder and the seller are each allowed to see is made here, in one place,
/// rather than scattered across whatever happens to be selected at each call site.
/// </para>
///
/// <para><b>The three things this deliberately never says:</b></para>
/// <list type="bullet">
/// <item><b>The reserve price.</b> Only whether one exists and whether it has been met. A reserve whose
/// number is public is not a reserve — every bidder simply bids it.</item>
/// <item><b>The standing proxy maximum.</b> <c>auction_bids.max_sun</c> is served to its OWN bidder and
/// to nobody else. Publishing the leader's ceiling is exactly what makes proxy bidding pointless: the
/// next bidder would authorise one increment above it and never lose.</item>
/// <item><b>Who anybody is.</b> A bidder is "bidder N" for the life of this auction and nothing more.</item>
/// </list>
///
/// <para><b>🎯 Bidders are anonymous; the seller is not.</b> The handoff left this open, so A2 settles it
/// the way auction houses do: the price board is public, the people on it are not. Naming losers
/// alongside what they were willing to pay puts somebody's budget on an indexed page for ever, and it
/// cannot be taken back afterwards. The handle is a per-auction sequence number — stable, so a reader
/// can follow a bidding war between "bidder 1" and "bidder 2", and meaningless outside this one page.
/// The SELLER is named because they are the counterparty: you are buying from a person, and hiding who
/// is exactly the wrong trade. A winner is named to the seller (who has to post the item to them) and
/// to themselves; to everybody else a sold auction says only that it sold.</para>
///
/// <para><b>The surface switch is inside the query, not in front of it.</b> The same argument
/// <c>tournaments-public.ts</c> writes out at length: the switch lives in a settings row that no row
/// policy can see, so a reader that went to the tables directly would satisfy RLS and still serve an
/// auction from a surface the operator had switched off. Here there is no branch that could show a dark
/// auction — while dark the query returns nothing and the caller answers 404. Admins bypass, so the
/// surface can be operated and tested before it is opened.</para>
/// </summary>
public sealed class AuctionBoardService(Db db)
{
    /// <summary>
    /// The board, the bid history and this viewer's own position — one JSON document, built in SQL.
    ///
    /// <para><paramref name="viewerId"/> is null for a logged-out visitor, and that is an ordinary case
    /// rather than an error: an auction is a public object and a stranger may read it. Every
    /// viewer-dependent field is written to degrade to the public answer when it is null — note the
    /// <c>coalesce(… = v.id, false)</c> on each one, because <c>x = null</c> is NULL, not false, and a
    /// NULL landing in a boolean field would read as "unknown" to a client expecting a yes or no.</para>
    ///
    /// <para>🩸 <c>min_next_sun</c> RESTATES the rule <c>claim_auction_bid</c> decides under the row
    /// lock, including the exemption that lets the standing leader raise their own ceiling without
    /// having to outbid themselves. It exists so the bid box can show a number, and it is a PREDICTION:
    /// the board can move between this read and the bid. The server's <c>too_low:&lt;min&gt;</c> token
    /// is the truth, and the client believes that token over this field.</para>
    /// </summary>
    public async Task<string?> GetJsonAsync(Guid auctionId, string? viewerId, CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);

        return await conn.ExecuteScalarAsync<string?>(new CommandDefinition(
            """
            with viewer as (
              select @uid::uuid as id,
                     coalesce((select u.role::text = 'admin' from public.users u where u.id = @uid::uuid), false) as is_admin
            ),
            cfg as (
              select coalesce(((select s.value from public.platform_settings s
                                 where s.key = 'marketplace_settings') ->> 'auctions_enabled')::boolean, false) as is_on
            ),
            au as (
              -- The switch and the draft rule are BOTH here. Nothing downstream can re-admit a row this
              -- rejects, which is what makes "there is no branch that could show a dark auction" true.
              select a.*
                from public.auctions a, viewer v, cfg c
               where a.id = @aid::uuid
                 and (v.is_admin or c.is_on)
                 and (a.status <> 'draft' or v.is_admin or a.seller_id = v.id)
            ),
            -- The anonymous handle: the first bid decides the number and it never changes for this
            -- auction. Tie-broken by id so two bids in the same microsecond cannot swap identities
            -- between one poll and the next.
            seq as (
              select b.bidder_id, dense_rank() over (order by min(b.created_at), b.bidder_id) as n
                from public.auction_bids b
               where b.auction_id = @aid::uuid
               group by b.bidder_id
            ),
            hist as (
              select coalesce(json_agg(json_build_object(
                       'seq',        s.n,
                       'amount_sun', b.amount_sun,
                       'status',     b.status,
                       'kind',       b.kind,
                       'created_at', b.created_at,
                       'is_you',     coalesce(b.bidder_id = v.id, false)
                     ) order by b.created_at desc, b.id desc), '[]'::json) as j
                from public.auction_bids b
                join seq s on s.bidder_id = b.bidder_id
               cross join viewer v
               where b.auction_id = @aid::uuid
            ),
            -- This viewer's OWN live bid. `max_sun` is served here and in no other branch of this query.
            mine as (
              select b.max_sun, b.amount_sun
                from public.auction_bids b, viewer v
               where b.auction_id = @aid::uuid and b.bidder_id = v.id and b.status = 'active'
               limit 1
            ),
            myhold as (
              select coalesce(sum(l.amount_sun), 0)::bigint as sun
                from public.auction_ledger l, viewer v
               where l.auction_id = @aid::uuid and l.user_id = v.id
                 and l.kind = 'bid_hold' and l.released_at is null
            ),
            imgs as (
              select coalesce(json_agg(json_build_object(
                       'id', i.id, 'url', i.url, 'width', i.width, 'height', i.height
                     ) order by i.sort_order, i.created_at), '[]'::json) as j
                from public.product_images i, au
               where i.product_id = au.product_id
            ),
            -- A5. The Q&A, and the row set IS the projection rule.
            --
            -- 🩸 An ANSWERED question is public; a PENDING one is visible to its asker, to the seller
            -- and to an admin, and to nobody else. That is the product decision — a question is
            -- private until the seller answers it, and the answer publishes the pair — enforced here
            -- rather than by a status filter in four different callers.
            --
            -- 🎯 And NOBODY is named, not even by a sequence number. A2 made bidders permanently
            -- anonymous so that naming losers beside what they were willing to pay could not publish
            -- somebody's budget; a question with a handle on the same page as the bid board would let
            -- a reader align the two lists. The seller sees no name either — answering has never
            -- needed one, and a seller who could align it is a reader who could. `is_you` is what
            -- lets the asker find their own.
            qna as (
              select coalesce(json_agg(json_build_object(
                       'id',          q.id,
                       'body',        q.body,
                       'answer',      q.answer,
                       'status',      q.status,
                       'created_at',  q.created_at,
                       'answered_at', q.resolved_at,
                       'is_you',      coalesce(q.asker_id = v.id, false)
                     ) order by q.created_at), '[]'::json) as j
                from public.auction_questions q, au, viewer v
               where q.auction_id = au.id
                 and (q.status = 'answered'
                      or (q.status = 'pending'
                          and (q.asker_id = v.id or au.seller_id = v.id or v.is_admin)))
            )
            select json_build_object(
              'id',                 au.id,
              'status',             au.status,
              'network',            au.network,
              'starts_at',          au.starts_at,
              'ends_at',            au.ends_at,
              'ended_at',           au.ended_at,
              'anti_snipe_seconds', au.anti_snipe_seconds,
              'extension_count',    au.extension_count,
              'start_price_sun',    au.start_price_sun,
              'bid_increment_sun',  au.bid_increment_sun,
              'current_bid_sun',    au.current_bid_sun,
              -- Whether a reserve exists, and whether it is met. NEVER the number itself.
              'has_reserve',        (au.reserve_price_sun is not null),
              'reserve_met',        (au.reserve_price_sun is null
                                     or coalesce(au.current_bid_sun, 0) >= au.reserve_price_sun),
              -- 🩸 A5 — the ONE exception, and it is not a loosening of the rule above. The seller's
              -- own reserve is the seller's own number: they typed it, and showing a seller how far
              -- their board is from their own floor is the whole of "reserve UX" on their side. It is
              -- scoped to them and to an admin, which is rule 7 doing its job — RLS cannot hide a
              -- COLUMN, so "only its owner sees the reserve" has to live where a row becomes a
              -- response. To every other viewer it is null, exactly as it has always been.
              'your_reserve_sun',   case when v.is_admin or coalesce(au.seller_id = v.id, false)
                                         then au.reserve_price_sun else null end,
              -- A5 — the instant price, and whether it is still on offer.
              'buy_now_price_sun',  au.buy_now_price_sun,
              -- 🎯 A PREDICTION, restating what `auction_buy_now()` decides under the row lock —
              -- exactly the relationship `min_next_sun` has with `claim_auction_bid`. The rule: with
              -- no reserve the option dies on the first bid; with a reserve it survives until the
              -- reserve is MET. The board can move between this read and the press, and when it does
              -- the server's `buy_now_closed` token is the truth.
              'buy_now_available',  (au.buy_now_price_sun is not null
                                     and au.status = 'live'
                                     and au.ends_at > now()
                                     and (au.current_bid_sun is null
                                          or (au.reserve_price_sun is not null
                                              and au.current_bid_sun < au.reserve_price_sun))),
              'bid_count',          (select count(*) from public.auction_bids b where b.auction_id = au.id),
              'bidder_count',       (select count(*) from seq),
              -- A3: how many people are watching. A COUNT and never a list — a watcher is a person
              -- who has expressed interest without committing to anything, and naming them would be
              -- a worse disclosure than naming a bidder.
              'watch_count',        (select count(*) from public.auction_watchers w where w.auction_id = au.id),
              'seller', json_build_object(
                 'username',     su.username,
                 'display_name', su.display_name,
                 'avatar_url',   su.avatar_url,
                 'country',      su.country,
                 'is_you',       coalesce(su.id = v.id, false)
              ),
              'reputation', (select json_build_object(
                                'delivered', r.delivered, 'failed', r.failed,
                                'disputed_lost', r.disputed_lost, 'strikes', r.strikes,
                                'in_flight', r.in_flight)
                               from public.seller_fulfilment_stats(au.seller_id) r),
              -- A5 — the SUBJECTIVE layer, served BESIDE the objective record above and never
              -- instead of it. ⚠️ `average` is NULL when there are no ratings, and it stays NULL all
              -- the way to the UI: a brand-new seller and a seller everybody hated are different
              -- facts, and coalescing to 0 hands the renderer a number that looks like the worst
              -- possible score. P2's `hasTrackRecord()` scar, in its second form.
              'reviews', (select json_build_object(
                             'count', rv.res_count, 'average', rv.res_average,
                             'five', rv.res_five, 'four', rv.res_four, 'three', rv.res_three,
                             'two', rv.res_two, 'one', rv.res_one, 'latest', rv.res_latest)
                            from public.seller_review_stats(au.seller_id) rv),
              'product', json_build_object(
                 'id',                  p.id,
                 'title',               p.title,
                 'description',         p.description,
                 'condition',           p.condition,
                 'estimated_value_sun', p.estimated_value_sun,
                 'ships_worldwide',     p.ships_worldwide,
                 'ships_to',            to_jsonb(p.ships_to),
                 'cash_alternative',    p.cash_alternative,
                 'images',              (select j from imgs),
                 'category', case when c.id is null then null else json_build_object(
                    'id', c.id, 'slug', c.slug, 'name', c.name, 'name_i18n', c.name_i18n, 'icon', c.icon) end
              ),
              'bids', (select j from hist),
              -- A5. Answered pairs for everybody; a pending question only to its asker, the seller
              -- and an admin. Nobody is named — see the `qna` CTE.
              'questions', (select j from qna),
              'you', json_build_object(
                 'signed_in',  (v.id is not null),
                 'is_seller',  coalesce(au.seller_id = v.id, false),
                 'is_top',     coalesce(au.current_bidder = v.id, false),
                 -- Their OWN authorisation and their OWN hold. Both null/0 for everybody else.
                 'max_sun',    (select max_sun from mine),
                 'hold_sun',   (select sun from myhold),
                 -- The rule `claim_auction_bid` applies, restated for display only — see the summary.
                 'min_next_sun', case
                    when au.current_bid_sun is null then au.start_price_sun
                    when au.current_bidder is not distinct from v.id then au.current_bid_sun
                    else au.current_bid_sun + au.bid_increment_sun end,
                 -- And the rule `retract_bid` applies. Somebody with no live bid can never retract, so
                 -- the anti-snipe-window question is only asked of a viewer who could.
                 'can_retract', (au.status = 'live'
                                 and exists (select 1 from mine)
                                 and not (au.anti_snipe_seconds > 0
                                          and au.ends_at - now() < make_interval(secs => au.anti_snipe_seconds))),
                 -- A3. Their own bookmark, and only ever their own.
                 'watching', exists (select 1 from public.auction_watchers w
                                      where w.auction_id = au.id and w.user_id = v.id),
                 -- A4. The item, offered to THIS viewer after the winner could not pay.
                 --
                 -- 🩸 Scoped to `v.id` and therefore invisible to everybody else, which is rule 7 of
                 -- this initiative doing its job: RLS cannot hide a COLUMN, so "only the person being
                 -- asked sees the offer" has to be enforced where a row becomes a response. It is not
                 -- a nicety — an offer names an underbidder AND the maximum they were willing to pay,
                 -- and A2 made bidders permanently anonymous precisely so that number stays private.
                 'second_chance', (
                    select json_build_object('amount_sun', s.amount_sun, 'due_at', s.due_at)
                      from public.auction_second_chances s
                     where s.auction_id = au.id and s.user_id = v.id and s.status = 'offered')
              ),
              'winner', case
                 when au.winner_id is null then null
                 -- 🩸 A4. `winner_id` survives a failed capture — it is cleared only when the auction
                 -- goes unsold — so between a defaulted payment and the next bidder's answer this row
                 -- still names somebody who is no longer buying anything. Presenting them as the
                 -- winner would tell the seller their item had sold to a person who had just failed to
                 -- pay for it. The claim is live only while that bidder's own bid still says `won`,
                 -- which is the same condition `auction_settle_due()` tests.
                 when not exists (select 1 from public.auction_bids b
                                   where b.auction_id = au.id and b.bidder_id = au.winner_id
                                     and b.status = 'won') then null
                 when v.is_admin or au.seller_id = v.id or au.winner_id = v.id
                   then json_build_object('username', wu.username, 'display_name', wu.display_name,
                                          'avatar_url', wu.avatar_url, 'amount_sun', au.winning_bid_sun,
                                          'is_you', coalesce(au.winner_id = v.id, false))
                 else json_build_object('amount_sun', au.winning_bid_sun) end,
              -- The client counts down against ITS OWN clock but corrects the offset against this. A
              -- phone whose clock is two minutes fast would otherwise show an auction as over while it
              -- is still taking bids, and the bid box would be hidden at the one moment it matters.
              'server_time', now()
            )::text
              from au
             cross join viewer v
              join public.products p  on p.id  = au.product_id
              join public.users    su on su.id = au.seller_id
              left join public.users wu on wu.id = au.winner_id
              left join public.lottery_categories c on c.id = p.category_id
            """,
            new { aid = auctionId, uid = viewerId }, cancellationToken: ct));
    }

    /* ═══════════════════════════ A3 — the public list ═══════════════════════════ */

    /// <summary>How a visitor may order the list. A NAME, never a column — see the summary below.</summary>
    public enum AuctionSort { EndingSoon, Newest, PriceLow, PriceHigh }

    /// <summary>
    /// The public auction list. Marketplace A3.
    ///
    /// <para>Same switch, same place, same reason as <see cref="GetJsonAsync"/> — it is inside the
    /// query, so while the surface is dark this returns an empty page rather than a filtered one. An
    /// empty list IS what a dark section looks like from outside, and it is what the sitemap and the
    /// category pages then correctly decline to advertise.</para>
    ///
    /// <para>🩸 <b>The sort is an enum, not a string the caller supplies.</b> `sort=` arrives from a
    /// query string, and a column name taken from a query string is an injection even when it is
    /// interpolated "carefully". Every branch below is written out; an unrecognised value is not an
    /// error but the default, because a crawler following a mangled link should get the list rather
    /// than a 400. The same reasoning as speed presets in the games lobby: <b>a sort is a NAME</b>.</para>
    ///
    /// <para><b>What a card carries is deliberately less than the board.</b> One image, the price, the
    /// clock, the counts. No bid history, no viewer position, no seller reputation — a list of forty
    /// cards that each carried a bid history would be forty times the query for information nobody can
    /// read at that size.</para>
    /// </summary>
    public async Task<string> ListJsonAsync(
        string? viewerId, string? categorySlug, string? query, AuctionSort sort,
        int page, int pageSize, bool watchedOnly = false, string? sellerUsername = null,
        CancellationToken ct = default)
    {
        // Bounded here rather than trusted: `pageSize` comes off a query string, and an unbounded page
        // size is a way to ask the database for every auction ever listed in one request.
        pageSize = Math.Clamp(pageSize, 1, 60);
        page = Math.Max(page, 1);

        // The ORDER BY is chosen from a closed set. Nothing from the caller reaches the SQL text.
        var order = sort switch
        {
            AuctionSort.Newest    => "a.created_at desc",
            AuctionSort.PriceLow  => "coalesce(a.current_bid_sun, a.start_price_sun) asc, a.ends_at asc",
            AuctionSort.PriceHigh => "coalesce(a.current_bid_sun, a.start_price_sun) desc, a.ends_at asc",
            // Ending soonest is the default because it is the only order in which the top of the list
            // is the thing a bidder most needs to see.
            _                     => "a.ends_at asc",
        };

        await using var conn = await db.OpenAsync(ct);

        return await conn.ExecuteScalarAsync<string>(new CommandDefinition(
            $"""
            with viewer as (
              select @uid::uuid as id,
                     coalesce((select u.role::text = 'admin' from public.users u where u.id = @uid::uuid), false) as is_admin
            ),
            cfg as (
              select coalesce(((select s.value from public.platform_settings s
                                 where s.key = 'marketplace_settings') ->> 'auctions_enabled')::boolean, false) as is_on
            ),
            visible as (
              select a.*, p.title, p.category_id
                from public.auctions a
                join public.products p on p.id = a.product_id
               cross join viewer v cross join cfg c
               where (v.is_admin or c.is_on)
                 -- What a stranger may browse. `ended`/`settling`/`sold` are deliberately absent: a
                 -- list is for things you can still act on, and the item page remains reachable by
                 -- direct link for anyone following an old one.
                 and a.status in ('scheduled', 'live')
                 and (@cat::text is null or exists (
                        select 1 from public.lottery_categories lc
                         where lc.id = p.category_id and lc.slug = @cat))
                 -- Title search only. Descriptions are long, seller-written and unindexed, and
                 -- matching them would make every query a sequential scan over free text.
                 and (@q::text is null or p.title ilike '%' || @q || '%')
                 and (not @watched or exists (
                        select 1 from public.auction_watchers w
                         where w.auction_id = a.id and w.user_id = v.id))
                 -- 🩸 A5 — the seller filter, by USERNAME. It is what makes `/u/[username]` a seller
                 -- page rather than minting a second identity surface at `/seller/[id]`, and it is
                 -- here rather than in a new endpoint for one reason: the surface switch is in THIS
                 -- query. A separate "seller's listings" reader would have had to restate it, and
                 -- a restated switch is a switch that can be forgotten — the auction would then be
                 -- published from somebody's profile while the section was dark.
                 and (@seller::text is null or exists (
                        select 1 from public.users su
                         where su.id = a.seller_id and lower(su.username) = lower(@seller)))
            )
            select json_build_object(
              'total', (select count(*) from visible),
              -- The DATABASE's clock, so every card on the page counts down from one instant and the
              -- list agrees with the item page's `server_time`. It also keeps `Date.now()` out of a
              -- component's render, which `react-hooks/purity` refuses and is right to.
              'now',   now(),
              'page',  @page,
              'page_size', @size,
              'items', coalesce((
                select json_agg(json_build_object(
                  'id',                a.id,
                  'status',            a.status,
                  'ends_at',           a.ends_at,
                  'starts_at',         a.starts_at,
                  'start_price_sun',   a.start_price_sun,
                  'current_bid_sun',   a.current_bid_sun,
                  'bid_increment_sun', a.bid_increment_sun,
                  'has_reserve',       (a.reserve_price_sun is not null),
                  'reserve_met',       (a.reserve_price_sun is null
                                        or coalesce(a.current_bid_sun, 0) >= a.reserve_price_sun),
                  -- A5. The card carries the instant price AND whether it is still on offer, because
                  -- a "Buy it now" badge on a card whose option has already closed is a promise the
                  -- item page then breaks. Same predicate as the board — stated twice because a card
                  -- is a different query, and asserted identical by the deploy probe.
                  'buy_now_price_sun', a.buy_now_price_sun,
                  'buy_now_available', (a.buy_now_price_sun is not null
                                        and a.status = 'live'
                                        and a.ends_at > now()
                                        and (a.current_bid_sun is null
                                             or (a.reserve_price_sun is not null
                                                 and a.current_bid_sun < a.reserve_price_sun))),
                  'bid_count',   (select count(*) from public.auction_bids b where b.auction_id = a.id),
                  'watch_count', (select count(*) from public.auction_watchers w where w.auction_id = a.id),
                  'watching',    exists (select 1 from public.auction_watchers w
                                          where w.auction_id = a.id and w.user_id = (select id from viewer)),
                  'title',       a.title,
                  -- ONE image. A grid shows one thumbnail per card, and shipping six per card would
                  -- multiply the payload by six for pixels nobody renders.
                  'image',       (select i.url from public.product_images i
                                   where i.product_id = a.product_id
                                   order by i.sort_order, i.created_at limit 1),
                  'category',    (select case when lc.id is null then null else
                                    json_build_object('slug', lc.slug, 'name', lc.name,
                                                      'name_i18n', lc.name_i18n, 'icon', lc.icon) end
                                   from public.lottery_categories lc where lc.id = a.category_id),
                  'seller',      (select json_build_object('username', su.username,
                                                           'display_name', su.display_name)
                                   from public.users su where su.id = a.seller_id)
                ) order by {order})
                from (select * from visible a order by {order} offset @off limit @size) a
              ), '[]'::json)
            )::text
            """,
            new
            {
                uid = viewerId,
                cat = string.IsNullOrWhiteSpace(categorySlug) ? null : categorySlug.Trim(),
                q = string.IsNullOrWhiteSpace(query) ? null : query.Trim(),
                watched = watchedOnly,
                seller = string.IsNullOrWhiteSpace(sellerUsername) ? null : sellerUsername.Trim(),
                page,
                size = pageSize,
                off = (page - 1) * pageSize,
            }, cancellationToken: ct)) ?? """{"total":0,"items":[]}""";
    }
}
