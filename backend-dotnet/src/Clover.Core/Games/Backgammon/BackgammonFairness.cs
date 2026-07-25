using System.Globalization;
using System.Security.Cryptography;
using System.Text;

namespace Clover.Core.Games.Backgammon;

/// <summary>
/// Where the dice come from, and why anyone can check them. Games Phase 4.
///
/// <para>Deliberately tiny and dependency-free — SHA-256 and HMAC-SHA-256 over UTF-8, lowercase hex
/// out — because the entire point is that this same algorithm is re-implemented in JavaScript
/// (<c>webapp/lib/games/backgammon-verify.ts</c>) and must land on the identical numbers. The same
/// discipline, for the same reason, as <c>DrawCrypto</c> ↔ <c>draw-verify.ts</c>: a derivation that
/// two languages compute differently proves nothing.</para>
///
/// <para><b>Commit → anchor → reveal.</b>
/// <list type="number">
///   <item>The two players are matched. The server generates <see cref="NewSeedHex"/> and publishes
///     <see cref="Commit"/> of it. From that instant the server is bound to one seed.</item>
///   <item>A TRON block height is chosen that has NOT been produced. This is the link the commit
///     alone does not provide: a server could otherwise generate a thousand seeds, simulate the game
///     under each, and commit to the one that wins. You cannot simulate what depends on a block
///     nobody has mined yet.</item>
///   <item>Each player contributes a seed of their own, so a player who trusts neither the platform
///     nor the chain still knows their own bytes went in.</item>
///   <item>At the end the seed is revealed and every roll recomputes from public data.</item>
/// </list></para>
/// </summary>
public static class BackgammonFairness
{
    /// <summary>
    /// Bumped only for a change that alters the derived numbers. Stored per match, so a match played
    /// under an older scheme keeps verifying under the rules it was actually played by — rather than
    /// silently turning red the day the format moves.
    /// </summary>
    public const int Version = 1;

    /// <summary>
    /// The largest multiple of 6 that fits in a byte. Bytes at or above it are DISCARDED rather than
    /// reduced, which is what makes the die exactly uniform instead of merely nearly so: 256 is not a
    /// multiple of 6, so <c>byte % 6</c> alone would make 1–4 very slightly likelier than 5–6. The
    /// bias is tiny and would never be noticed — which is exactly why it has to be removed rather than
    /// argued about, on a surface whose whole claim is that the arithmetic is checkable.
    /// </summary>
    private const int RejectAtOrAbove = 252;   // 6 × 42

    /// <summary>A fresh 256-bit secret, lowercase hex. Secret until the match ends.</summary>
    public static string NewSeedHex()
    {
        Span<byte> b = stackalloc byte[32];
        RandomNumberGenerator.Fill(b);
        return Convert.ToHexStringLower(b);
    }

    /// <summary>
    /// A client seed the player did not have to think about. Overridable — a player who wants to
    /// supply their own bytes may, and a player who does not still gets an unpredictable contribution
    /// rather than a blank.
    /// </summary>
    public static string NewClientSeedHex()
    {
        Span<byte> b = stackalloc byte[16];
        RandomNumberGenerator.Fill(b);
        return Convert.ToHexStringLower(b);
    }

    /// <summary>The public commitment: SHA256(server_seed), published before the first roll.</summary>
    public static string Commit(string serverSeedHex) => Sha256Hex(serverSeedHex);

    /// <summary>
    /// The exact message HMAC'd for one block of the roll stream.
    ///
    /// <para><c>bgm-roll|v1|{matchId}|{blockHash}|{seedA}|{seedB}|{rollIndex}|{counter}</c></para>
    ///
    /// <para>Every field is lowercase, invariant, and pipe-separated with no optional parts: an
    /// unanchored match carries an EMPTY block hash rather than omitting the field, so the two
    /// implementations cannot disagree about how many separators there are. The domain tag
    /// <c>bgm-roll</c> and the version make this stream distinct from any other HMAC in the platform,
    /// so a seed can never be made to produce two different meanings.</para>
    /// </summary>
    public static string RollMessage(
        string matchId, string? beaconBlockHash, string clientSeedA, string clientSeedB, int rollIndex, int counter)
        => string.Create(CultureInfo.InvariantCulture,
            $"bgm-roll|v{Version}|{matchId.ToLowerInvariant()}|{(beaconBlockHash ?? "").ToLowerInvariant()}|{clientSeedA}|{clientSeedB}|{rollIndex}|{counter}");

    /// <summary>
    /// The two dice for roll number <paramref name="rollIndex"/>.
    ///
    /// <para>Bytes are taken from an HMAC-SHA-256 counter stream keyed by the UTF-8 bytes of the
    /// server seed's hex string, and each die takes the first byte below
    /// <see cref="RejectAtOrAbove"/>. Rejection can in principle exhaust a block; the loop simply
    /// reads the next one, so the function is total. (The chance of even one 32-byte block being
    /// entirely rejected is about 2⁻¹⁷⁴.)</para>
    /// </summary>
    public static DiceRoll Roll(FairnessInputs inputs, int rollIndex)
    {
        ArgumentOutOfRangeException.ThrowIfNegative(rollIndex);

        var key = Encoding.UTF8.GetBytes(inputs.ServerSeedHex);
        var dice = new int[2];
        var found = 0;
        var counter = 0;

        while (found < 2)
        {
            var block = HMACSHA256.HashData(key, Encoding.UTF8.GetBytes(
                RollMessage(inputs.MatchId, inputs.BeaconBlockHash, inputs.ClientSeedA, inputs.ClientSeedB, rollIndex, counter)));

            foreach (var b in block)
            {
                if (b >= RejectAtOrAbove) continue;
                dice[found++] = (b % 6) + 1;
                if (found == 2) break;
            }
            counter++;
        }

        return new DiceRoll(dice[0], dice[1]);
    }

    /// <summary>
    /// Does this seed match the commitment that was published before the match began? The first thing
    /// a verifier checks, and the one that makes everything after it mean something.
    /// </summary>
    public static bool CommitHolds(string serverSeedHex, string commit)
        => !string.IsNullOrEmpty(serverSeedHex)
        && !string.IsNullOrEmpty(commit)
        && CryptographicOperations.FixedTimeEquals(
               Encoding.UTF8.GetBytes(Commit(serverSeedHex)),
               Encoding.UTF8.GetBytes(commit.Trim().ToLowerInvariant()));

    public static string Sha256Hex(string input)
        => Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(input)));
}

/// <summary>
/// Everything the roll derivation reads. All of it is public once the match is over — that is the
/// deal: the inputs are published, so the output can be recomputed by anyone.
/// </summary>
public sealed record FairnessInputs(
    string MatchId,
    string ServerSeedHex,
    string ClientSeedA,
    string ClientSeedB,
    string? BeaconBlockHash);
