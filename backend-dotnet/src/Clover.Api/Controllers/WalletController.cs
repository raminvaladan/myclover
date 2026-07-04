using Clover.Api.Auth;
using Clover.Api.Infrastructure;
using Clover.Api.Services;
using Microsoft.AspNetCore.Mvc;

namespace Clover.Api.Controllers;

/// <summary>
/// /api/v1/wallets/* — port of NestJS <c>WalletController</c>. Three JWT-authed reads. Write/Go-proxy
/// routes under /wallets/* are NOT mapped here, so they still fall through to NestJS via YARP.
/// </summary>
[ApiController]
[Route("wallets")]
public sealed class WalletController(WalletService wallet) : ControllerBase
{
    // GET /wallets/me — active wallet (6-key object) or JSON null.
    [HttpGet("me")]
    public async Task<IActionResult> Me(CancellationToken ct)
        => RawJson.Ok(await wallet.GetMyWalletJsonAsync(User.RequireUserId(), ct));

    // GET /wallets/me/balance — { usdt_balance, trx_balance, address } (Go failure ⇒ zeros).
    [HttpGet("me/balance")]
    public async Task<IActionResult> Balance(CancellationToken ct)
        => Ok(await wallet.GetBalanceAsync(User.RequireUserId(), ct));

    // GET /wallets/me/transactions — up to 100 newest transactions.
    [HttpGet("me/transactions")]
    public async Task<IActionResult> Transactions(CancellationToken ct)
        => RawJson.Ok(await wallet.GetMyTransactionsJsonAsync(User.RequireUserId(), ct));
}
