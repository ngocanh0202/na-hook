namespace NaHook.Studio.Core;

/// <summary>A refusal from na-hook, or a problem reaching it. <see cref="Code"/> is stable; the message is na-hook's own text.</summary>
public sealed class NaHookException(string code, string message, string? details = null) : Exception(message)
{
    public const string ServerStopped = "SERVER_STOPPED";
    public const string ProtocolMismatch = "PROTOCOL_MISMATCH";

    public string Code { get; } = code;

    /// <summary>JSON text of the error's details, when there are any.</summary>
    public string? Details { get; } = details;
}
