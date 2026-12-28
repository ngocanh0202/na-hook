using NaHook.Studio.Core;

namespace NaHook.Studio.Core.Tests;

public class ProjectsViewModelTests
{
    private static ProjectItem Item(string root, string? error = null) => new(root, "Tên " + root, @"D:\Game", error);
    private static string Root(System.Text.Json.JsonElement args) => args.GetProperty("root").GetString()!;

    [Fact]
    public async Task Progress_loads_one_project_at_a_time_and_a_failure_marks_only_that_row()
    {
        int running = 0, most = 0;
        var hook = new FakeHook().On("projects.list", _ => new[] { Item("a"), Item("b"), Item("c"), Item("gone", "PROJECT_MISSING") })
            .OnAsync("projects.progress", async args =>
            {
                most = Math.Max(most, Interlocked.Increment(ref running));
                await Task.Delay(20);
                Interlocked.Decrement(ref running);
                return Root(args) == "b" ? throw new NaHookException("WORKER_FAILED", "x") : new ProjectProgress(10, 5, 5, 0, 0);
            });
        var view = new ProjectsViewModel(hook);
        // An event in the middle of the first count must wait for its turn too.
        view.Changed += () => { if (view.Items.Count > 0 && hook.Count("projects.progress") == 0) hook.Raise("project.changed", new { root = "a" }); };
        await view.LoadAsync();
        Assert.Equal(1, most);
        Assert.Equal([null, "WORKER_FAILED", null, "PROJECT_MISSING"], view.Items.Select(row => row.Error));
        Assert.Equal(50, view.Items[0].Percent);
        Assert.DoesNotContain(hook.Calls, call => call.Method == "projects.progress" && Root(call.Args) == "gone");
        Assert.Null(view.Problem);
    }

    [Fact]
    public async Task Project_changed_event_reloads_only_that_project()
    {
        long translated = 1;
        var hook = new FakeHook().On("projects.list", _ => new[] { Item("a"), Item("b") }).On("projects.progress", _ => new ProjectProgress(10, translated, 0, 0, 0));
        var view = new ProjectsViewModel(hook);
        await view.LoadAsync();
        translated = 7;
        hook.Raise("project.changed", new { root = "b" });
        hook.Raise("project.changed", new { root = "not in the list" });
        Assert.Equal([1L, 7L], view.Items.Select(row => row.Progress!.Translated));
        Assert.Equal(3, hook.Count("projects.progress"));
    }

    [Theory]
    [InlineData(999, 1000, 99)]
    [InlineData(1000, 1000, 100)]
    [InlineData(0, 0, 0)]
    public async Task Percent_rounds_down_so_99_9_is_not_100(long translated, long total, int percent)
    {
        var view = new ProjectsViewModel(new FakeHook().On("projects.list", _ => new[] { Item("a") }).On("projects.progress", _ => new ProjectProgress(total, translated, 0, 0, 0)));
        await view.LoadAsync();
        Assert.Equal(percent, view.Items[0].Percent);
    }

    [Fact]
    public async Task Search_matches_name_or_folder_and_hiding_removes_only_the_row()
    {
        var hook = new FakeHook().On("projects.list", _ => new[] { Item(@"D:\Trò chơi"), Item(@"D:\Other") }).On("projects.progress", _ => new ProjectProgress(1, 0, 1, 0, 0)).On("projects.hide", _ => null);
        var view = new ProjectsViewModel(hook);
        await view.LoadAsync();
        view.Query = " TRÒ ";
        Assert.Equal(@"D:\Trò chơi", Assert.Single(view.Visible).Root);
        await view.HideAsync(@"D:\Trò chơi");
        Assert.Equal(@"D:\Other", Assert.Single(view.Items).Root);
    }

    [Fact]
    public async Task A_refused_action_is_shown_and_the_list_stays()
    {
        var hook = new FakeHook().On("projects.list", _ => new[] { Item("a") }).On("projects.progress", _ => new ProjectProgress(1, 0, 1, 0, 0))
            .On("projects.setGame", args => args.GetProperty("confirmed").GetBoolean() ? new RelinkedProject("a", "g") : throw new NaHookException("CONFIRM_GAME", "no exe"));
        var view = new ProjectsViewModel(hook);
        await view.LoadAsync();
        Assert.False(await view.SetGameAsync("a", "g", confirmed: false));
        Assert.Equal(("CONFIRM_GAME", "no exe"), (view.Problem!.Code, view.Problem.Detail));
        Assert.Single(view.Items);
        Assert.True(await view.SetGameAsync("a", "g", confirmed: true));
        Assert.Null(view.Problem);
    }
}
