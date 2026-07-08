using System.Numerics;
using System.Security.Cryptography;
using System.Text;

namespace Clover.Core.Draw;

/// <summary>
/// The cryptographic primitives behind the provably-fair draw. Deliberately tiny + dependency-free so
/// the exact same algorithm can be re-implemented in JavaScript for the public verifier (Phase 5): every
/// step is UTF-8 in, lowercase-hex out, using only SHA-256 + HMAC-SHA-256.
///
/// Commit → reveal:
///   • at seal: publish <see cref="Commit"/>(server_seed) and freeze the participants (their hash);
///   • pick a FUTURE chain block — nobody can know its hash yet;
///   • at draw: reveal server_seed, take the now-final block hash, and derive
///     <see cref="MasterSeed"/> = SHA256(server_seed | block_hash | participants_hash).
/// Neither the platform (committed the seed before the block) nor a block producer (doesn't know the
/// seed) can steer the result.
/// </summary>
public static class DrawCrypto
{
    public static string Sha256Hex(string input)
        => Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(input)));

    /// <summary>A fresh 256-bit secret (lowercase hex). Kept secret until the draw, then revealed.</summary>
    public static string NewServerSeedHex()
    {
        Span<byte> b = stackalloc byte[32];
        RandomNumberGenerator.Fill(b);
        return Convert.ToHexStringLower(b);
    }

    /// <summary>The public commitment published at seal time: SHA256(server_seed).</summary>
    public static string Commit(string serverSeedHex) => Sha256Hex(serverSeedHex);

    /// <summary>The seed that drives every pick: SHA256(server_seed | block_hash | participants_hash).</summary>
    public static string MasterSeed(string serverSeedHex, string beaconBlockHashHex, string participantsHash)
        => Sha256Hex($"{serverSeedHex}|{beaconBlockHashHex}|{participantsHash}");

    /// <summary>
    /// A deterministic, near-uniform integer in <c>[0, bound)</c> derived from the master seed and a
    /// label (e.g. <c>"place:1"</c>). Uses an HMAC-SHA-256 counter stream keyed by the UTF-8 bytes of the
    /// master-seed hex string, reads <c>byteLen(bound) + 8</c> bytes big-endian, and reduces mod bound —
    /// the 64 extra bits make the modulo bias ≤ 2⁻⁶⁴ (cryptographically negligible). Reproducible in JS:
    /// <c>HMAC_SHA256(masterSeedHex, `${label}:${i}`)</c> for i = 0,1,… concatenated, first N bytes,
    /// big-endian, mod bound.
    /// </summary>
    public static BigInteger UniformBelow(string masterSeedHex, string label, BigInteger bound)
    {
        if (bound <= BigInteger.Zero) throw new ArgumentOutOfRangeException(nameof(bound), "bound must be positive");

        var key = Encoding.UTF8.GetBytes(masterSeedHex);
        var need = bound.GetByteCount(isUnsigned: true) + 8;
        var bytes = new byte[need];

        var filled = 0;
        var counter = 0;
        while (filled < need)
        {
            var block = HMACSHA256.HashData(key, Encoding.UTF8.GetBytes($"{label}:{counter}"));
            var take = Math.Min(block.Length, need - filled);
            Array.Copy(block, 0, bytes, filled, take);
            filled += take;
            counter++;
        }

        var candidate = new BigInteger(bytes, isUnsigned: true, isBigEndian: true);
        return candidate % bound;
    }
}
