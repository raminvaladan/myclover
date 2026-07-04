namespace Clover.Api.Infrastructure;

/// <summary>Route/query validation mirroring the NestJS pipes so error responses stay in parity.</summary>
public static class Validate
{
    /// <summary>
    /// NestJS <c>ParseUUIDPipe</c> equivalent: a non-UUID route segment must return <b>400</b> with
    /// the exact message NestJS emits — NOT a 404 (which is what an ASP.NET <c>:guid</c> route
    /// constraint would produce). Returns the value unchanged when valid.
    /// </summary>
    public static string Uuid(string value)
        => Guid.TryParse(value, out _) ? value : throw new BadRequestException("Validation failed (uuid is expected)");
}
