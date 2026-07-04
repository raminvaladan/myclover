namespace Clover.Api.Infrastructure;

/// <summary>
/// Minimal security headers (helmet-equivalent). NestJS used <c>helmet()</c> with defaults;
/// this reproduces the headers that matter for a JSON API behind a separate web origin.
/// </summary>
public sealed class SecurityHeadersMiddleware(RequestDelegate next)
{
    public async Task InvokeAsync(HttpContext context)
    {
        var headers = context.Response.Headers;
        headers["X-Content-Type-Options"] = "nosniff";
        headers["X-Frame-Options"] = "SAMEORIGIN";
        headers["X-DNS-Prefetch-Control"] = "off";
        headers["Referrer-Policy"] = "no-referrer";
        headers["Cross-Origin-Opener-Policy"] = "same-origin";
        headers.Remove("X-Powered-By");
        await next(context);
    }
}
