using System.Text.Json;
using System.Text.Json.Serialization;

namespace NaHook.Studio.Core;

public sealed record Hello(int Protocol, string Version);

public sealed record ProjectItem(string Root, string Name, string? GameRoot, string? Error);
public sealed record AddedProjects(IReadOnlyList<string> Added);
public sealed record ProjectProgress(long Total, long Translated, long Untranslated, long NeedsReview, long Approved);
public sealed record GameCheck(string Id, bool? Ok, string? Code);
public sealed record GameInspection(
    string GameDir, string Name, string Engine, string Support, IReadOnlyList<string> Missing, string? Note,
    string DefaultDir, string? Exe, IReadOnlyList<string> ExeCandidates, IReadOnlyList<GameCheck> Checks, string ToolsDir);
public sealed record CreatedProject(string Root, bool Created);
public sealed record RelinkedProject(string Root, string GameRoot);
public sealed record EditorAddress(string Url);

public sealed record JobStarted(string Job);
public sealed record JobProgress(string Job, string? Step, string? Line);
public sealed record JobError(string Code, string Message, JsonElement? Details);
public sealed record JobDone(string Job, string Status, JsonElement? Result, JobError? Error);
public sealed record ProjectChanged(string Root);
public sealed record ExtractResult(long Added, long Retained, long NeedsReview, bool Complete, IReadOnlyList<string> Errors);
public sealed record PackageResult(
    string InstallerPath, long SizeBytes, string Sha256, long Shipped, long Untranslated,
    IReadOnlyDictionary<string, long> Held, IReadOnlyList<string> Warnings, string? Note);
public sealed record SubsOptions(string Title, string? Version);
public sealed record SubsResult(
    string File, long SizeBytes, long Entries, long Untranslated, IReadOnlyDictionary<string, long> Held,
    long SeveralTranslations, long ParagraphMismatch, string? Version);
public sealed record SiteOptions(bool Built, bool Foreign, string Index, string? Url, string? Repo);
public sealed record SiteResult(string Index, string? Backup, IReadOnlyList<string> Kept, long Total, long Translated, IReadOnlyList<string> Notes);
public sealed record SitePlan(string Code, string Preview, bool NothingToDo, string Repo);
public sealed record PublishResult(string Repo, string? Url, bool Live, string? Version, bool Down);
public sealed record PackageOptions(bool Supported, string? Reason, bool ApprovedOnly, string? Risk, string? Exe, IReadOnlyList<string> ExeCandidates);

public sealed record ShareOptions(string Mode, string? Address, int Port, bool Tunnel, string DownloadPage);
public sealed record ShareState(string Mode, int Port, string Code, IReadOnlyList<string> Clients);
public sealed record ShareChanged(string Root, ShareState? Share, JobError? Error);
public sealed record RemoteItem(string Id, string Name, string Game, string Machine, string Who);
public sealed record RemoteChanged(string Id);

public sealed record AgentItem(
    string Id, string Name, bool Detected, string Status, string Path, IReadOnlyList<string> Command, IReadOnlyList<string> EnvNames, string Snippet);
public sealed record AgentChange(string Id, string Path, string How, string? Backup);
public sealed record McpCheck(bool Ok, string? Version, int? Tools, string? Code, string? Detail);

internal static class Wire
{
    /// <summary>Results and events use snake_case, request parameters camelCase.</summary>
    public static readonly JsonSerializerOptions Read = new() { PropertyNamingPolicy = JsonNamingPolicy.SnakeCaseLower };
    public static readonly JsonSerializerOptions Write = new() { PropertyNamingPolicy = JsonNamingPolicy.CamelCase, DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull };

    public static T To<T>(this JsonElement element) => element.Deserialize<T>(Read)!;
}
