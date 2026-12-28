namespace NaHook.Studio.Core;

/// <summary>The questions before a subtitle file for ScreenTrans is written.</summary>
public sealed class SubsViewModel(INaHook hook, JobsViewModel jobs) : ViewModel(hook)
{
    public string Root { get; private set; } = "";
    public bool Loaded { get; private set; }
    public string Title { get; set; } = "";
    public string Version { get; set; } = "";
    public bool ApprovedOnly { get; set; }

    public Task LoadAsync(string root)
    {
        (Root, Loaded, Title, Version, ApprovedOnly) = (root, false, "", "", false);
        return TryAsync(async () =>
        {
            var options = await Hook.CallAsync<SubsOptions>("subs.options", new { root }).ConfigureAwait(false);
            (Title, Version, Loaded) = (options.Title, options.Version ?? "", true);
        });
    }

    public async Task<bool> StartAsync()
    {
        if (!Loaded) return false;
        var row = await jobs.StartSubsAsync(Root, ApprovedOnly, Filled(Title), Filled(Version)).ConfigureAwait(false);
        Problem = row is null ? jobs.Problem : null;
        Notify();
        return row is not null;
    }

    /// <summary>An empty box means: whatever na-hook finds.</summary>
    private static string? Filled(string text) => string.IsNullOrWhiteSpace(text) ? null : text.Trim();
}
