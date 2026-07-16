using System.Net;
using System.Text;
using Clover.Api.Infrastructure;
using Clover.Api.Services;

namespace Clover.ContractTests;

/// <summary>
/// How <see cref="WalletServiceClient.WalletCallAsync"/> reports a transfer that failed — and whether the
/// caller can tell "the node refused it" from "we never found out".
///
/// This is the contract the payment handlers' release logic hangs on. Every one of them undoes its
/// reservation when the transfer throws: the ticket handler DELETES the buyer's reserved tickets. Do that
/// on a transfer that actually landed and the buyer loses their tickets while their coin sits in the
/// lottery wallet — no ledger row, no refund path, and it gets paid out to the other players. So the two
/// failures must arrive as two different types, not one type with different text.
/// </summary>
public class WalletAmbiguousTests
{
    private sealed class StubHandler(HttpStatusCode status, string body) : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
            => Task.FromResult(new HttpResponseMessage(status)
            {
                Content = new StringContent(body, Encoding.UTF8, "application/json"),
            });
    }

    private sealed class ThrowingHandler(Exception toThrow) : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
            => throw toThrow;
    }

    private static WalletServiceClient ClientFor(HttpStatusCode status, string body)
        => new(new HttpClient(new StubHandler(status, body)) { BaseAddress = new Uri("http://wallet.test/") });

    private static WalletServiceClient ClientThrowing(Exception e)
        => new(new HttpClient(new ThrowingHandler(e)) { BaseAddress = new Uri("http://wallet.test/") });

    [Fact]
    public async Task Ambiguous_500_throws_the_ambiguous_type_carrying_the_hash()
    {
        // Go's answer when the broadcast reply was lost and the caller did not opt in to a 202.
        var client = ClientFor(HttpStatusCode.InternalServerError,
            """{"error":"broadcast outcome unknown for tx abc123","ambiguous":true,"tx_hash":"abc123"}""");

        var ex = await Assert.ThrowsAsync<WalletAmbiguousException>(
            () => client.WalletCallAsync("/transfer/trx", new { }));
        Assert.Equal("abc123", ex.TxHash);
    }

    [Fact]
    public async Task Definite_failure_throws_the_ordinary_type_so_the_caller_may_release()
    {
        // The node answered and refused it: nothing was broadcast, so releasing the reservation is safe.
        var client = ClientFor(HttpStatusCode.InternalServerError,
            """{"error":"broadcast rejected: trongrid /wallet/broadcasttransaction → 429: rate limit"}""");

        await Assert.ThrowsAsync<BadRequestException>(
            () => client.WalletCallAsync("/transfer/trx", new { }));
    }

    [Fact]
    public async Task Ambiguous_without_a_hash_is_not_ambiguous_enough_to_act_on()
    {
        // The flag is meaningless without the hash — there would be nothing to reconcile against. Fall
        // back to the ordinary failure rather than inventing an unresolvable hold.
        var client = ClientFor(HttpStatusCode.InternalServerError, """{"error":"boom","ambiguous":true}""");

        await Assert.ThrowsAsync<BadRequestException>(
            () => client.WalletCallAsync("/transfer/trx", new { }));
    }

    [Fact]
    public async Task A_non_json_error_body_is_an_ordinary_failure()
    {
        // A proxy error page or an empty body carries no verdict — don't read one into it.
        var client = ClientFor(HttpStatusCode.BadGateway, "<html>502 Bad Gateway</html>");

        await Assert.ThrowsAsync<BadRequestException>(
            () => client.WalletCallAsync("/transfer/trx", new { }));
    }

    // Never hearing back is the MOST ambiguous outcome, not the least: the request may have arrived, been
    // signed and broadcast, and only the reply lost. The worker's HttpClient timeout is 60s *because*
    // transfers are slow, so blowing through it is the designed-for case — and it used to surface as a
    // plain exception, which the ticket handler read as "nothing moved" and released the buyer's tickets.
    [Fact]
    public async Task A_client_timeout_is_ambiguous_with_no_hash_to_check()
    {
        var client = ClientThrowing(new TaskCanceledException("The request was canceled due to the configured HttpClient.Timeout of 60 seconds elapsing."));

        var ex = await Assert.ThrowsAsync<WalletAmbiguousException>(
            () => client.WalletCallAsync("/transfer/trx", new { }));
        Assert.Null(ex.TxHash); // the wallet service never told us one — resolve via the sender's address
    }

    [Fact]
    public async Task A_dropped_connection_is_ambiguous_too()
    {
        var client = ClientThrowing(new HttpRequestException("Connection reset by peer"));

        var ex = await Assert.ThrowsAsync<WalletAmbiguousException>(
            () => client.WalletCallAsync("/transfer/trx", new { }));
        Assert.Null(ex.TxHash);
    }

    // Host shutdown is different in KIND, not in danger: our own token was cancelled, so this stays an
    // OperationCanceledException rather than being relabelled as the wallet service's uncertainty. It is
    // still just as unresolved — the request may already be at the node — so the handlers catch it around
    // the transfer and HOLD the reservation exactly like an ambiguous reply. What must never happen is it
    // reaching a general catch that reads "nothing moved" and releases the buyer's tickets.
    [Fact]
    public async Task Our_own_cancellation_stays_a_cancellation()
    {
        var client = ClientThrowing(new TaskCanceledException("shutting down"));
        using var cts = new CancellationTokenSource();
        await cts.CancelAsync();

        await Assert.ThrowsAnyAsync<OperationCanceledException>(
            () => client.WalletCallAsync("/transfer/trx", new { }, cts.Token));
    }

    [Fact]
    public async Task A_successful_transfer_still_just_returns_the_hash()
    {
        var client = ClientFor(HttpStatusCode.OK, """{"tx_hash":"def456","amount_sun":1000000}""");

        Assert.Equal("def456", await client.WalletCallAsync("/transfer/trx", new { }));
    }

    [Fact]
    public async Task A_202_is_a_success_carrying_the_hash_for_callers_that_opted_in()
    {
        // Opt-in callers (the payout paths) record this exactly like a 200: a hash whose outcome the
        // reconciler resolves. It must NOT surface as an exception to them.
        var client = ClientFor(HttpStatusCode.Accepted,
            """{"tx_hash":"ghi789","ambiguous":true,"error":"broadcast outcome unknown"}""");

        Assert.Equal("ghi789", await client.WalletCallAsync("/transfer/trx", new { }));
    }
}
