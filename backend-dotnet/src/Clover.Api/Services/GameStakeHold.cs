using Dapper;
using Npgsql;

namespace Clover.Api.Services;

/// <summary>
/// One question, asked by every path that can spend a user's coin: <b>how much of this balance is
/// already promised to a game?</b> Games Phase 5.
///
/// <para>The games escrow is a HOLD, not a transfer — a staked match does not move anyone's money until
/// it ends (see <see cref="GameEscrowService"/> for why). The coin therefore sits in the player's own
/// wallet, visible to the chain, spendable by anything that does not know to look. This is how the
/// other money paths look.</para>
///
/// <para><b>A hold only some paths respect is not a hold</b>, and the failure mode is not a refused
/// transfer — it is a winner who cannot be paid because the loser spent the stake mid-game. So this
/// lives in one place, is subtracted identically everywhere, and every call site says so in a comment
/// rather than looking like a spare line somebody could tidy away. The withdrawal path does the same
/// subtraction inside <c>claim_withdrawal</c>, where it also has a row lock.</para>
/// </summary>
internal static class GameStakeHold
{
    /// <summary>
    /// Sun held by live game stakes for this user on this network. Zero for anyone not in a staked
    /// match, which is almost everyone, almost always — the query is a partial-index lookup.
    /// </summary>
    public static async Task<long> SunAsync(
        NpgsqlConnection conn, string userId, string network, CancellationToken ct)
        => await conn.ExecuteScalarAsync<long?>(new CommandDefinition(
            "select public.game_escrow_hold_sun(@uid::uuid, @net)",
            new { uid = userId, net = network }, cancellationToken: ct)) ?? 0;

    /// <summary>The same figure in whole coins, for comparing against the human-scaled balance the
    /// wallet service returns.</summary>
    public static async Task<double> NativeAsync(
        NpgsqlConnection conn, string userId, string network, double scale, CancellationToken ct)
        => await SunAsync(conn, userId, network, ct) / scale;
}
