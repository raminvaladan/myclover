namespace Clover.Api.Infrastructure;

/// <summary>
/// Typed HTTP exceptions mirroring NestJS's HttpException family. Services throw these; the
/// <see cref="ExceptionHandlingMiddleware"/> maps them to the same status codes + JSON body
/// ({ statusCode, message, error }) that clients observe today.
/// </summary>
public class AppException(int statusCode, string message, string error) : Exception(message)
{
    public int StatusCode { get; } = statusCode;
    public string Error { get; } = error;
}

public sealed class BadRequestException(string message) : AppException(400, message, "Bad Request");
public sealed class UnauthorizedException(string message = "Unauthorized") : AppException(401, message, "Unauthorized");
public sealed class ForbiddenException(string message = "Forbidden") : AppException(403, message, "Forbidden");
public sealed class NotFoundException(string message = "Not Found") : AppException(404, message, "Not Found");
public sealed class ConflictException(string message) : AppException(409, message, "Conflict");
