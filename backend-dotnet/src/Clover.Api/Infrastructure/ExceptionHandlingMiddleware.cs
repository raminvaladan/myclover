using System.Text.Encodings.Web;
using System.Text.Json;

namespace Clover.Api.Infrastructure;

/// <summary>
/// Maps thrown exceptions to the same HTTP status + JSON body shape NestJS produced
/// ({ statusCode, message, error }). Typed <see cref="AppException"/>s carry their own status;
/// <see cref="UnauthorizedAccessException"/> → 401; anything else → 500 (details logged, not leaked).
/// </summary>
public sealed class ExceptionHandlingMiddleware(RequestDelegate next, ILogger<ExceptionHandlingMiddleware> logger)
{
    // Emit non-ASCII (Persian) verbatim like Express/NestJS error bodies, not \uXXXX.
    private static readonly JsonSerializerOptions JsonOpts = new() { Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping };

    public async Task InvokeAsync(HttpContext context)
    {
        try
        {
            await next(context);
        }
        catch (ValidationException ex)
        {
            // message as a JSON array (NestJS ValidationPipe parity). Must precede the AppException
            // catch below, since ValidationException derives from AppException.
            await WriteAsync(context, ex.StatusCode, ex.Messages, ex.Error);
        }
        catch (AppException ex)
        {
            await WriteAsync(context, ex.StatusCode, ex.Message, ex.Error);
        }
        catch (UnauthorizedAccessException ex)
        {
            await WriteAsync(context, 401, ex.Message, "Unauthorized");
        }
        catch (Exception ex)
        {
            logger.LogError(ex, "Unhandled exception for {Method} {Path}", context.Request.Method, context.Request.Path);
            await WriteAsync(context, 500, "Internal server error", "Internal Server Error");
        }
    }

    // message is object so it can be a scalar string OR a string[] (ValidationPipe array parity).
    private static async Task WriteAsync(HttpContext context, int status, object message, string error)
    {
        if (context.Response.HasStarted) return;
        context.Response.Clear();
        context.Response.StatusCode = status;
        context.Response.ContentType = "application/json; charset=utf-8";
        var payload = JsonSerializer.Serialize(new { statusCode = status, message, error }, JsonOpts);
        await context.Response.WriteAsync(payload);
    }
}
