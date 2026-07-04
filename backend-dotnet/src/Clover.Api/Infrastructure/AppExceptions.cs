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

/// <summary>
/// 400 whose body carries <c>message</c> as a JSON <b>array</b> — matching the NestJS global
/// ValidationPipe ({ statusCode:400, message:[…], error:'Bad Request' }). Thrown for DTO/field
/// validation so the shape stays parity with class-validator; plain business-rule 400s use
/// <see cref="BadRequestException"/> (scalar message).
/// </summary>
public sealed class ValidationException(params string[] messages)
    : AppException(400, messages.Length > 0 ? messages[0] : "Bad Request", "Bad Request")
{
    public string[] Messages { get; } = messages;
}
public sealed class UnauthorizedException(string message = "Unauthorized") : AppException(401, message, "Unauthorized");
public sealed class ForbiddenException(string message = "Forbidden") : AppException(403, message, "Forbidden");
public sealed class NotFoundException(string message = "Not Found") : AppException(404, message, "Not Found");
public sealed class ConflictException(string message) : AppException(409, message, "Conflict");
