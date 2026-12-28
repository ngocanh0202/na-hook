using NaHook.Studio.Core;

namespace NaHook.Studio.Core.Tests;

public class CreateProjectViewModelTests
{
    private static async Task<CreateProjectViewModel> Inspected(GameInspection seen, FakeHook? hook = null)
    {
        var view = new CreateProjectViewModel((hook ?? new FakeHook()).On("projects.inspect", _ => seen));
        await view.Folder.InspectAsync(seen.GameDir);
        return view;
    }

    [Fact]
    public async Task Missing_tools_block_extraction_but_not_creation()
    {
        var view = await Inspected(FakeHook.Game("unity", missing: ["python"]));
        Assert.Equal((CreateStep.Review, true, false), (view.Step, view.CanCreate, view.CanExtract));
        Assert.Equal(["python"], view.Folder.Missing);
        var other = await Inspected(FakeHook.Game("other", "agent"));
        Assert.Equal((true, false), (other.CanCreate, other.CanExtract));
    }

    [Fact]
    public async Task Create_waits_for_an_executable_when_several_are_likely()
    {
        var hook = new FakeHook().On("projects.create", _ => new CreatedProject("root", true));
        var view = await Inspected(FakeHook.Game(exe: null, candidates: ["A.exe", "B.exe"]), hook);
        Assert.False(view.CanCreate);
        await view.CreateAsync();
        Assert.Equal(0, hook.Count("projects.create"));
        view.Exe = "B.exe";
        Assert.True(view.CanCreate);
        await view.CreateAsync();
        Assert.Equal((CreateStep.Created, "root", "B.exe"), (view.Step, view.Root, hook.Last("projects.create").GetProperty("exe").GetString()));
    }

    [Theory]
    [InlineData("files", false, false)]
    [InlineData("layout", false, false)]
    [InlineData("catalog", true, false)]
    [InlineData("text", true, false)]
    [InlineData("none", true, true)]
    public async Task Nikke_checks_decide_CanCreate_and_CanExtract(string failed, bool create, bool extract)
    {
        var after = false;   // checks after a failed one were not made: null
        GameCheck[] checks = [.. new[] { "files", "layout", "catalog", "text" }.Select(id =>
        {
            bool? ok = after ? null : id != failed;
            after |= id == failed;
            return new GameCheck(id, ok, ok == false ? "NIKKE_X" : null);
        })];
        var view = await Inspected(FakeHook.Game("nikke", checks: checks));
        Assert.Equal((create, extract), (view.CanCreate, view.CanExtract));
        Assert.Equal(4, view.Folder.Checks.Count);
    }

    [Fact]
    public async Task Checking_again_uses_the_folder_the_user_chose()
    {
        var hook = new FakeHook().On("projects.inspect", _ => FakeHook.Game("nikke", dir: @"D:\Nikke\NIKKE\game"));
        var view = new CreateProjectViewModel(hook);
        await view.Folder.InspectAsync(@" ""D:\Nikke"" ");
        view.Dir = @"E:\My project";
        await view.Folder.InspectAgainAsync();
        Assert.Equal([@"D:\Nikke", @"D:\Nikke"], hook.Calls.Select(call => call.Args.GetProperty("gameDir").GetString()));
        Assert.Equal(@"E:\My project", view.Dir);   // what was typed stays
    }

    [Fact]
    public async Task A_slow_answer_for_an_earlier_folder_is_ignored()
    {
        var slow = new TaskCompletionSource<object?>();
        var hook = new FakeHook().OnAsync("projects.inspect", args => args.GetProperty("gameDir").GetString() == "slow" ? slow.Task : Task.FromResult<object?>(FakeHook.Game(dir: "quick")));
        var view = new CreateProjectViewModel(hook);
        var first = view.Folder.InspectAsync("slow");
        await view.Folder.InspectAsync("quick");
        slow.SetResult(FakeHook.Game(dir: "slow"));
        await first;
        Assert.Equal(("quick", "quick-viethoa"), (view.Folder.Inspection!.GameDir, view.Dir));
    }

    [Fact]
    public async Task A_refused_folder_keeps_the_form_open_with_the_reason()
    {
        var view = await Inspected(FakeHook.Game(), new FakeHook().On("projects.create", _ => throw new NaHookException("PROJECT_IN_GAME", "inside")));
        await view.CreateAsync();
        Assert.Equal((CreateStep.Review, "PROJECT_IN_GAME", true), (view.Step, view.Problem!.Code, view.CanCreate));
    }
}
