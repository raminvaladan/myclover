using System.Text.RegularExpressions;
using Clover.Api.Services;
using Xunit;

namespace Clover.ContractTests;

/// <summary>
/// The per-game wallet ROLE (Games Phase 10):
///   dotnet test --filter "FullyQualifiedName~GameWalletRoleTests"
///
/// <para>This string decides which wallet a match's money moves through. It is built in C#
/// (<see cref="GameEscrowService.RoleFor"/>), validated in the controller, and constrained again by the
/// <c>platform_wallets_role_check</c> CHECK in Postgres — three places that have to agree about the same
/// shape. They agree by construction today; these tests are what notice when someone changes one of
/// them.</para>
///
/// <para>Why it is worth pinning at all: a role that does not match produces no error anywhere obvious.
/// The wallet lookup simply returns no row, and the match refuses to start with "staked play is not
/// available" — an operations-looking message for what is really a typo. Worse, a role that matches the
/// CHECK but not what the settlement path builds would let an admin GENERATE a wallet that the game can
/// never find.</para>
/// </summary>
public class GameWalletRoleTests
{
    /// <summary>The shape the DB CHECK and the controller both enforce. Kept here verbatim so a change to
    /// either has to change this line too.</summary>
    private static readonly Regex Shape = new(@"^[a-z][a-z0-9_]*_wallet$");

    [Theory]
    [InlineData("backgammon", "backgammon_wallet")]
    [InlineData("chess", "chess_wallet")]
    [InlineData("go", "go_wallet")]
    public void The_role_is_the_slug_plus_wallet(string slug, string expected)
        => Assert.Equal(expected, GameEscrowService.RoleFor(slug));

    /// <summary>
    /// Anything <see cref="GameEscrowService.RoleFor"/> builds from a legal slug MUST satisfy the shape the
    /// database will accept — otherwise the settlement path looks for a role that could never have been
    /// inserted, and every staked match of that game refuses forever.
    /// </summary>
    [Theory]
    [InlineData("backgammon")]
    [InlineData("chess")]
    [InlineData("tic_tac_toe")]
    [InlineData("connect4")]
    public void Everything_it_builds_is_something_postgres_will_accept(string slug)
        => Assert.Matches(Shape, GameEscrowService.RoleFor(slug));

    /// <summary>
    /// The shape has to REFUSE things too, or it is not a constraint. The treasury roles are the ones that
    /// matter: if `platform_fee` matched the game-wallet pattern, the obligation-gated game sweep and the
    /// plain treasury sweep would both claim it — and the two have different safety rules.
    /// </summary>
    [Theory]
    [InlineData("platform_fee")]
    [InlineData("pro")]
    [InlineData("cold_external")]
    [InlineData("attacker_payout")]
    [InlineData("Backgammon_wallet")]   // uppercase
    [InlineData("1st_wallet")]          // leading digit
    [InlineData("wallet")]              // no game part
    [InlineData("backgammon_wallet ")]  // trailing space
    public void The_shape_refuses_what_is_not_a_game_wallet(string role)
        => Assert.DoesNotMatch(Shape, role);

    /// <summary>
    /// A game wallet is NEVER sweepable by the plain treasury route. That route's rule is "move the
    /// balance", which is true for platform_fee and pro and false for a wallet holding stakes in transit.
    /// </summary>
    [Theory]
    [InlineData("backgammon")]
    [InlineData("chess")]
    public void A_game_wallet_is_not_a_plain_sweepable_role(string slug)
    {
        var role = GameEscrowService.RoleFor(slug);
        Assert.NotEqual("platform_fee", role);
        Assert.NotEqual("pro", role);
    }
}
