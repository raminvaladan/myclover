using System.Net;
using System.Text;
using Clover.Api.Services;

namespace Clover.ContractTests;

/// <summary>
/// How <see cref="WalletServiceClient.GetTransactionOutcomeAsync"/> reads the chain's verdict — the input
/// the payout reconciler acts on.
///
/// The distinction under test is null vs Pending, and it is not pedantry. "The chain says it is not mined
/// yet" and "we could not reach the chain" arrive through the same call and mean opposite things: the
/// first is a real answer to keep waiting on, the second is no answer at all. Collapse them and an outage
/// starts the stuck-payout escalation clock on perfectly healthy transfers. The far worse mistake — ever
/// mapping "don't know" onto a verdict — would let an outage clear a live transfer's hash and re-pay it.
/// </summary>
public class TxOutcomeClientTests
{
    private sealed class StubHandler(HttpStatusCode status, string body) : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
            => Task.FromResult(new HttpResponseMessage(status)
            {
                Content = new StringContent(body, Encoding.UTF8, "application/json"),
            });
    }

    private sealed class ThrowingHandler : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
            => throw new HttpRequestException("wallet service unreachable");
    }

    private static WalletServiceClient ClientFor(HttpMessageHandler handler)
        => new(new HttpClient(handler) { BaseAddress = new Uri("http://wallet.test/") });

    [Theory]
    [InlineData("success", TxOutcome.Success)]
    [InlineData("reverted", TxOutcome.Reverted)]
    [InlineData("pending", TxOutcome.Pending)]
    public async Task Maps_each_verdict_the_go_service_can_return(string outcome, TxOutcome expected)
    {
        var client = ClientFor(new StubHandler(HttpStatusCode.OK, $$"""{"tx_hash":"abc","outcome":"{{outcome}}"}"""));

        Assert.Equal(expected, await client.GetTransactionOutcomeAsync("abc", "tron_nile"));
    }

    [Fact]
    public async Task Unreachable_wallet_service_is_no_answer_not_pending()
    {
        var client = ClientFor(new ThrowingHandler());

        Assert.Null(await client.GetTransactionOutcomeAsync("abc", "tron_nile"));
    }

    [Fact]
    public async Task Chain_unreachable_503_is_no_answer_not_pending()
    {
        // Go answers 503 when it cannot ask the chain. Reading that as Pending would eventually escalate a
        // healthy payout as "stuck" purely because TronGrid was down for a while.
        var client = ClientFor(new StubHandler(HttpStatusCode.ServiceUnavailable, """{"error":"get tx info: dial timeout"}"""));

        Assert.Null(await client.GetTransactionOutcomeAsync("abc", "tron_nile"));
    }

    [Fact]
    public async Task Unrecognised_verdict_is_no_answer_never_a_guess()
    {
        var client = ClientFor(new StubHandler(HttpStatusCode.OK, """{"tx_hash":"abc","outcome":"banana"}"""));

        Assert.Null(await client.GetTransactionOutcomeAsync("abc", "tron_nile"));
    }

    [Fact]
    public async Task Garbage_body_is_no_answer_not_an_exception()
    {
        // A tick that throws is swallowed by IntervalService — reconciliation would just stop, quietly.
        var client = ClientFor(new StubHandler(HttpStatusCode.OK, "<html>gateway error</html>"));

        Assert.Null(await client.GetTransactionOutcomeAsync("abc", "tron_nile"));
    }
}
