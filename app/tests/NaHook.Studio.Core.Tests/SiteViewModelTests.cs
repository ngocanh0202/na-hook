using NaHook.Studio.Core;
using Xunit;

namespace NaHook.Studio.Core.Tests;

public class SiteViewModelTests
{
    private static (FakeHook, JobsViewModel, SiteViewModel) Make(SiteOptions options, SitePlan? plan = null)
    {
        var hook = new FakeHook().On("site.options", _ => options).On("site.plan", _ => plan).On("jobs.start", _ => new JobStarted("1"));
        var jobs = new JobsViewModel(hook);
        return (hook, jobs, new(hook, jobs));
    }

    [Fact]
    public async Task A_page_made_elsewhere_is_replaced_only_when_the_user_agrees()
    {
        var (hook, jobs, site) = Make(new(false, true, "index.html", null, null));
        Assert.False(site.CanBuild);
        await site.LoadAsync("root");
        Assert.False(await site.BuildAsync());
        await site.PreviewAsync();
        Assert.Equal((0, 0), (hook.Count("jobs.start"), hook.Count("site.plan")));
        site.Adopt = true;
        Assert.True(await site.BuildAsync());
        Assert.Equal(("site", true), (hook.Last("jobs.start").GetProperty("kind").GetString(), hook.Last("jobs.start").GetProperty("adopt").GetBoolean()));
        hook.Raise("job.done", new { job = "1", status = "ok", result = new SiteResult("i.html", "website-backup", ["style.css"], 10, 4, []) });
        Assert.Equal(("website-backup", 4L), (jobs.For("root")!.Site!.Backup, jobs.For("root")!.Site!.Translated));
    }

    [Fact]
    public async Task Publishing_sends_the_code_of_the_preview_that_was_shown()
    {
        var (hook, jobs, site) = Make(new(true, false, "index.html", null, null), new("abc", "text", false, "Me/game"));
        await site.LoadAsync("root");
        Assert.False(await site.ConfirmAsync());
        (site.Repo, site.Version, site.WithInstaller) = (" my-page ", "", false);
        await site.PreviewAsync();
        Assert.Equal("my-page", hook.Last("site.plan").GetProperty("repo").GetString());
        site.Back();
        Assert.False(await site.ConfirmAsync());
        await site.PreviewAsync();
        Assert.True(await site.ConfirmAsync());
        var sent = hook.Last("jobs.start");
        Assert.Equal(("site-publish", "abc", "my-page", true, false),
            (sent.GetProperty("kind").GetString(), sent.GetProperty("confirm").GetString(), sent.GetProperty("repo").GetString(), sent.GetProperty("noInstaller").GetBoolean(), sent.GetProperty("down").GetBoolean()));
        Assert.Null(sent.GetProperty("version").GetString());
        hook.Raise("job.done", new { job = "1", status = "ok", result = new PublishResult("Me/game", "https://me.github.io/game/", true, null, false) });
        Assert.True(jobs.For("root")!.Published!.Live);
    }

    [Fact]
    public async Task Nothing_new_and_refusals_cannot_be_confirmed()
    {
        var (hook, _, site) = Make(new(true, false, "index.html", "https://me.github.io/game/", "Me/game"), new("abc", "text", true, "Me/game"));
        await site.LoadAsync("root");
        await site.PreviewAsync(down: true);
        Assert.True(site.Down);
        Assert.False(await site.ConfirmAsync());
        hook.On("site.plan", _ => throw new NaHookException("GITHUB_SIGN_IN", "no"));
        await site.PreviewAsync();
        Assert.Equal((null, false, false), (site.Plan, site.Checking, site.CanConfirm));
        Assert.Contains("gh auth login", site.Problem!.Text);
        Assert.Equal(0, hook.Count("jobs.start"));
    }
}
