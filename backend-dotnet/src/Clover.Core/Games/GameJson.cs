using System.Text.Json;
using System.Text.Json.Serialization;

namespace Clover.Core.Games;

/// <summary>
/// The one <see cref="JsonSerializerOptions"/> used for everything a match writes into a jsonb column.
///
/// <para>Stated once, in a single place, because these blobs are READ BACK by later deploys: a match
/// can be in flight while the API restarts, and Phase 6's crash recovery reads rows written months
/// earlier. If two call sites disagreed about casing, the disagreement would surface as a silently
/// empty field in a recovered game rather than as an error — so the options are not a formatting
/// preference here, they are part of the storage format.</para>
///
/// <para>Case-insensitive reads on top of camelCase writes: writing is exact, reading forgives, which
/// is the direction that lets the shape be tightened later without stranding rows already on disk.</para>
/// </summary>
public static class GameJson
{
    public static readonly JsonSerializerOptions Options = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        PropertyNameCaseInsensitive = true,
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
    };

    public static string Serialize<T>(T value) => JsonSerializer.Serialize(value, Options);

    public static T? Deserialize<T>(string json) => JsonSerializer.Deserialize<T>(json, Options);
}
