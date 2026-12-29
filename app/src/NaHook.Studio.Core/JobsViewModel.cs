using System.Text.Json;

namespace NaHook.Studio.Core;

public sealed class JobRow(string job)
{
    public string Job { get; } = job;
    public string Kind { get; internal set; } = "";

    /// <summary>The project, or null for setup jobs.</summary>
    public string? Root { get; internal set; }
    public string? Step { get; internal set; }
    public string? Line { get; internal set; }
    public DateTime Started { get; } = DateTime.UtcNow;

    /// <summary>running | ok | failed | cancelled</summary>
    public string Status { get; internal set; } = "running";
    public bool Running => Status == "running";
    public Problem? Problem { get; internal set; }

    /// <summary>From a server that stopped: a new server counts its job ids from the start again.</summary>
    internal bool Old { get; set; }
    internal JsonElement? Result { get; set; }
    public ExtractResult? Extracted => Kind == "extract" ? Result?.To<ExtractResult>() : null;
    public PackageResult? Packaged => Kind == "package" ? Result?.To<PackageResult>() : null;
    public SubsResult? Subtitles => Kind == "subs" ? Result?.To<SubsResult>() : null;
    public SiteResult? Site => Kind == "site" ? Result?.To<SiteResult>() : null;
    public PublishResult? Published => Kind == "site-publish" ? Result?.To<PublishResult>() : null;
}

public sealed class JobsViewModel : ViewModel
{
    private readonly Lock _gate = new();
    private readonly List<JobRow> _jobs = [];

    public JobsViewModel(INaHook hook) : base(hook)
    {
        hook.Event += OnEvent;
        // A stopped server took its jobs with it: they will never report again.
        hook.StateChanged += state =>
        {
            if (state is not (ServerState.Restarting or ServerState.Failed)) return;
            lock (_gate)
            {
                foreach (var row in _jobs)
                {
                    row.Old = true;
                    if (!row.Running) continue;
                    row.Status = "failed";
                    row.Problem = Problem.From(new NaHookException(NaHookException.ServerStopped, "na-hook stopped"));
                }
            }
            Notify();
        };
    }

    /// <summary>For the next extraction only; cleared as soon as it is sent.</summary>
    public string AesKey { get; set; } = "";

    public bool AnyRunning { get { lock (_gate) return _jobs.Any(row => row.Running); } }

    /// <summary>The latest job of a project, or null.</summary>
    public JobRow? For(string? root) { lock (_gate) return root is null ? null : _jobs.LastOrDefault(row => row.Root == root); }

    public JobRow? Setup { get { lock (_gate) return _jobs.LastOrDefault(row => row.Kind == "setup-python"); } }

    public async Task<JobRow?> StartExtractAsync(string root)
    {
        var aesKey = AesKey.Trim();
        AesKey = "";
        return await StartAsync("extract", root, new { kind = "extract", root, aesKey = aesKey.Length == 0 ? null : aesKey }).ConfigureAwait(false);
    }

    /// <param name="target">nikke or unity</param>
    public Task<JobRow?> SetupPythonAsync(string target) => StartAsync("setup-python", null, new { kind = "setup-python", target });

    public Task<JobRow?> StartPackageAsync(string root, bool requireApproved, string? exe, bool riskAccepted) =>
        StartAsync("package", root, new { kind = "package", root, requireApproved, exe, riskAccepted });

    public Task<JobRow?> StartSubsAsync(string root, bool approvedOnly, string? title, string? gameVersion) =>
        StartAsync("subs", root, new { kind = "subs", root, approvedOnly, title, gameVersion });

    public Task<JobRow?> StartSiteAsync(string root, bool adopt) => StartAsync("site", root, new { kind = "site", root, adopt });

    /// <param name="confirm">The code of the preview the user agreed to.</param>
    public Task<JobRow?> StartPublishAsync(string root, string confirm, string? repo, string? version, bool noInstaller, bool useExisting, bool down) =>
        StartAsync("site-publish", root, new { kind = "site-publish", root, confirm, repo, version, noInstaller, useExisting, down });

    public Task CancelAsync(string job) => TryAsync(() => Hook.CallAsync<object?>("jobs.cancel", new { job }));

    /// <summary>Forget a finished job's message.</summary>
    public void Dismiss(JobRow row)
    {
        lock (_gate) if (!row.Running) _jobs.Remove(row);
        Notify();
    }

    private async Task<JobRow?> StartAsync(string kind, string? root, object args)
    {
        JobRow? row = null;
        await TryAsync(async () =>
        {
            var id = (await Hook.CallAsync<JobStarted>("jobs.start", args).ConfigureAwait(false)).Job;
            lock (_gate)
            {
                row = Row(id);   // its first events may already be here
                (row.Kind, row.Root) = (kind, root);
                foreach (var old in _jobs.Where(item => item != row && !item.Running && item.Kind == kind && item.Root == root).ToList()) _jobs.Remove(old);
            }
        }).ConfigureAwait(false);
        return row;
    }

    private JobRow Row(string job)
    {
        var row = _jobs.FirstOrDefault(item => item.Job == job && !item.Old);
        if (row is null) _jobs.Add(row = new(job));
        return row;
    }

    private void OnEvent(string name, JsonElement data)
    {
        if (name == "job.progress")
        {
            var progress = data.To<JobProgress>();
            lock (_gate)
            {
                var row = Row(progress.Job);
                row.Step = progress.Step ?? row.Step;
                row.Line = progress.Line ?? row.Line;
            }
        }
        else if (name == "job.done")
        {
            var done = data.To<JobDone>();
            lock (_gate)
            {
                var row = Row(done.Job);
                (row.Status, row.Result, row.Problem) = (done.Status, done.Result, done.Error is null ? null : Problem.From(done.Error));
            }
        }
        else return;
        Notify();
    }
}
