namespace NaHook.Studio.Core;

/// <summary>The questions before a translation is packaged.</summary>
public sealed class PackageViewModel(INaHook hook, JobsViewModel jobs) : ViewModel(hook)
{
    public string Root { get; private set; } = "";
    public PackageOptions? Options { get; private set; }
    public bool RequireApproved { get; set; }
    public bool RiskAccepted { get; set; }
    public string? Exe { get; set; }

    /// <summary>Why packaging is not possible, or null.</summary>
    public string? Reason => Options?.Reason is { } reason ? Text.Named("Reason", reason) : null;

    public bool CanStart => Options is { Supported: true } options && !string.IsNullOrEmpty(Exe) && (options.Risk is null || RiskAccepted);

    public Task LoadAsync(string root)
    {
        (Root, Options, RequireApproved, RiskAccepted, Exe) = (root, null, false, false, null);
        return TryAsync(async () =>
        {
            Options = await Hook.CallAsync<PackageOptions>("package.options", new { root }).ConfigureAwait(false);
            Exe = Options.Exe;
        });
    }

    public async Task<bool> StartAsync()
    {
        if (!CanStart) return false;
        var row = await jobs.StartPackageAsync(Root, RequireApproved && Options!.ApprovedOnly, Exe, RiskAccepted).ConfigureAwait(false);
        Problem = row is null ? jobs.Problem : null;
        Notify();
        return row is not null;
    }
}
