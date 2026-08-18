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
              'bid_count',          (select count(*) from public.auction_bids b where b.auction_id = au.id),
              'bidder_count',       (select count(*) from seq),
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
                                          and au.ends_at - now() < make_interval(secs => au.anti_snipe_seconds)))
              ),
              'winner', case
                 when au.winner_id is null then null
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
}
