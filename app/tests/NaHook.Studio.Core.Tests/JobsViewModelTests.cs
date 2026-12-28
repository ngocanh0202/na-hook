using NaHook.Studio.Core;

namespace NaHook.Studio.Core.Tests;

public class JobsViewModelTests
{
    private static readonly PackageOptions Ready = new(true, null, true, null, "Game.exe", ["Game.exe"]);

    [Fact]
    public async Task Aes_key_is_cleared_after_the_job_starts()
    {
        var hook = new FakeHook().On("jobs.start", _ => new JobStarted("1"));
        var jobs = new JobsViewModel(hook) { AesKey = " 0xSECRET " };
        await jobs.StartExtractAsync("root");
        Assert.Equal("0xSECRET", hook.Last("jobs.start").GetProperty("aesKey").GetString());
        Assert.Equal("", jobs.AesKey);
    }

    [Fact]
    public async Task Events_before_the_reply_belong_to_the_same_job()
    {
        var hook = new FakeHook();
        hook.On("jobs.start", _ =>
        {
            hook.Raise("job.progress", new { job = "1", step = "read", line = (string?)null });
            hook.Raise("job.done", new { job = "1", status = "ok", result = new ExtractResult(3, 2, 1, true, []) });
            return new JobStarted("1");
        });
        var jobs = new JobsViewModel(hook);
        await jobs.StartExtractAsync("root");
        var row = jobs.For("root")!;
        Assert.Equal(("ok", "read", 3L), (row.Status, row.Step, row.Extracted!.Added));
        Assert.False(jobs.AnyRunning);
        jobs.Dismiss(row);
        Assert.Null(jobs.For("root"));
    }

    [Fact]
    public async Task A_stopped_server_ends_its_jobs()
    {
        var hook = new FakeHook().On("jobs.start", _ => new JobStarted("1"));
        var jobs = new JobsViewModel(hook);
        await jobs.SetupPythonAsync("nikke");
        Assert.True(jobs.AnyRunning);
        hook.Raise(ServerState.Restarting);
        Assert.False(jobs.AnyRunning);
        Assert.Equal(("failed", "SERVER_STOPPED"), (jobs.Setup!.Status, jobs.Setup.Problem!.Code));

        // The new server counts its jobs from the start again.
        await jobs.StartExtractAsync("root");
        Assert.True(jobs.For("root")!.Running);
        Assert.Equal("failed", jobs.Setup.Status);
    }

    [Fact]
    public async Task A_refused_start_leaves_no_job()
    {
        var jobs = new JobsViewModel(new FakeHook().On("jobs.start", _ => throw new NaHookException("JOB_RUNNING", "busy")));
        Assert.Null(await jobs.StartExtractAsync("root"));
        Assert.Equal("JOB_RUNNING", jobs.Problem!.Code);
        Assert.Null(jobs.For("root"));
    }

    [Fact]
    public async Task Packaging_NIKKE_needs_the_risk_box_and_has_no_approved_only_option()
    {
        var hook = new FakeHook().On("package.options", _ => Ready with { ApprovedOnly = false, Risk = "nikke" }).On("jobs.start", _ => new JobStarted("1"));
        var package = new PackageViewModel(hook, new(hook));
        await package.LoadAsync("root");
        package.RequireApproved = true;
        Assert.False(package.CanStart);
        Assert.False(await package.StartAsync());
        package.RiskAccepted = true;
        Assert.True(await package.StartAsync());
        var sent = hook.Last("jobs.start");
        Assert.Equal((false, true), (sent.GetProperty("requireApproved").GetBoolean(), sent.GetProperty("riskAccepted").GetBoolean()));
        await package.LoadAsync("root");
        Assert.False(package.RiskAccepted);   // asked every time
    }

    [Theory]
    [InlineData("engine", "App chưa đóng gói được loại game này.")]
    [InlineData("no-translations", "Chưa có câu nào được dịch.")]
    public async Task Packaging_is_disabled_with_a_reason_for_unsupported_engines_and_empty_translations(string reason, string text)
    {
        var hook = new FakeHook().On("package.options", _ => Ready with { Supported = false, Reason = reason });
        var package = new PackageViewModel(hook, new(hook));
        await package.LoadAsync("root");
        Assert.Equal((false, text), (package.CanStart, package.Reason));
    }

    [Fact]
    public async Task Packaging_waits_for_an_executable()
    {
        var hook = new FakeHook().On("package.options", _ => Ready with { Exe = null, ExeCandidates = ["A.exe", "B.exe"] });
        var package = new PackageViewModel(hook, new(hook));
        await package.LoadAsync("root");
        Assert.False(package.CanStart);
        package.Exe = "A.exe";
        Assert.True(package.CanStart);
    }

    [Fact]
    public async Task Subtitles_offer_what_the_game_says_and_send_what_was_typed()
    {
        var hook = new FakeHook().On("subs.options", _ => new SubsOptions("NIKKE", null)).On("jobs.start", _ => new JobStarted("1"));
        var jobs = new JobsViewModel(hook);
        var subs = new SubsViewModel(hook, jobs);
        Assert.False(await subs.StartAsync());
        await subs.LoadAsync("root");
        Assert.Equal(("NIKKE", ""), (subs.Title, subs.Version));
        (subs.Title, subs.Version, subs.ApprovedOnly) = (" ", " 154.8.6 ", true);
        Assert.True(await subs.StartAsync());
        var sent = hook.Last("jobs.start");
        Assert.Equal(("subs", "154.8.6", true), (sent.GetProperty("kind").GetString(), sent.GetProperty("gameVersion").GetString(), sent.GetProperty("approvedOnly").GetBoolean()));
        Assert.Null(sent.GetProperty("title").GetString());

        hook.Raise("job.done", new { job = "1", status = "ok", result = new SubsResult("a.json", 10, 3, 2, new Dictionary<string, long> { ["invalid"] = 1 }, 4, 0, "154.8.6") });
        var row = jobs.For("root")!;
        Assert.Equal((3L, 4L, 1L), (row.Subtitles!.Entries, row.Subtitles.SeveralTranslations, row.Subtitles.Held["invalid"]));
        Assert.Null(row.Packaged);
    }
}
