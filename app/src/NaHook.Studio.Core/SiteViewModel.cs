namespace NaHook.Studio.Core;

/// <summary>The player website of one project: build, preview what becomes public, publish, take down.</summary>
public sealed class SiteViewModel(INaHook hook, JobsViewModel jobs) : ViewModel(hook)
{
    public string Root { get; private set; } = "";
    public SiteOptions? Options { get; private set; }
    public bool Adopt { get; set; }
    public string Repo { get; set; } = "";
    public string Version { get; set; } = "";
    public bool WithInstaller { get; set; } = true;
    public bool UseExisting { get; set; }

    /// <summary>What the user is looking at before anything is sent, or null.</summary>
    public SitePlan? Plan { get; private set; }
    public bool Checking { get; private set; }

    /// <summary>The plan takes the site down instead of publishing it.</summary>
    public bool Down { get; private set; }

    public bool CanBuild => Options is { } options && (!options.Foreign || Adopt) && !Checking;
    public bool CanPreview => Options is { Built: true } && !Checking;
    public bool CanConfirm => Plan is { NothingToDo: false } && !Checking;

    public Task LoadAsync(string root)
    {
        (Root, Options, Adopt, Repo, Version, WithInstaller, UseExisting, Plan, Down) = (root, null, false, "", "", true, false, null, false);
        return TryAsync(async () => Options = await Hook.CallAsync<SiteOptions>("site.options", new { root }).ConfigureAwait(false));
    }

    public async Task<bool> BuildAsync() => CanBuild && Started(await jobs.StartSiteAsync(Root, Adopt).ConfigureAwait(false));

    /// <summary>Nothing is sent: na-hook only says what would become public.</summary>
    public async Task PreviewAsync(bool down = false)
    {
        if (!CanPreview) return;
        (Checking, Plan, Down) = (true, null, down);
        Notify();
        await TryAsync(async () => Plan = await Hook.CallAsync<SitePlan>("site.plan", new { root = Root, repo = Filled(Repo), version = Filled(Version), noInstaller = !WithInstaller, useExisting = UseExisting, down }).ConfigureAwait(false)).ConfigureAwait(false);
        Checking = false;
        Notify();
    }

    public void Back()
    {
        Plan = null;
        ClearProblem();
    }

    public async Task<bool> ConfirmAsync() => CanConfirm &&
        Started(await jobs.StartPublishAsync(Root, Plan!.Code, Filled(Repo), Filled(Version), !WithInstaller, UseExisting, Down).ConfigureAwait(false));

    private bool Started(JobRow? row)
    {
        Problem = row is null ? jobs.Problem : null;
        Notify();
        return row is not null;
    }

    private static string? Filled(string text) => string.IsNullOrWhiteSpace(text) ? null : text.Trim();
}
