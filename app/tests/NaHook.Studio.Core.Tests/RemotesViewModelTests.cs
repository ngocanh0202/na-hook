using NaHook.Studio.Core;

namespace NaHook.Studio.Core.Tests;

public class RemotesViewModelTests
{
    private static RemoteItem Item(string id) => new(id, "NIKKE", "NIKKE", "PC-" + id, "Lan");
    private static ProjectProgress Done(long translated) => new(1000, translated, 1000 - translated, 0, 0);

    [Fact]
    public async Task One_computer_that_is_off_does_not_hide_the_others()
    {
        long translated = 999;
        var hook = new FakeHook().On("remotes.list", _ => new[] { Item("a"), Item("b") })
            .On("remotes.progress", args => args.GetProperty("id").GetString() == "a" ? throw new NaHookException("REMOTE_OFFLINE", "x") : Done(translated));
        var remotes = new RemotesViewModel(hook);
        await remotes.LoadAsync();
        Assert.Equal(["REMOTE_OFFLINE", null], remotes.Items.Select(row => row.Error?.Code));
        Assert.Equal(99, remotes.Items[1].Percent);
        Assert.Null(remotes.Problem);
        Assert.Equal("b", Assert.Single(remotes.Matching("pc-b")).Id);
        translated = 1000;
        hook.Raise("remote.changed", new RemoteChanged("b"));
        Assert.Equal(100, remotes.Items[1].Percent);
    }

    [Fact]
    public async Task Adding_keeps_the_dialog_open_until_it_worked()
    {
        var hook = new FakeHook().On("remotes.add", _ => throw new NaHookException("REMOTE_CODE_INVALID", "x")).On("remotes.list", _ => new[] { Item("a") }).On("remotes.progress", _ => Done(1)).On("remotes.remove", _ => null);
        var remotes = new RemotesViewModel(hook);
        Assert.False(await remotes.AddAsync("abc", "Lan"));
        Assert.Equal((false, "REMOTE_CODE_INVALID", 0), (remotes.Adding, remotes.Problem!.Code, remotes.Items.Count));
        hook.On("remotes.add", _ => Item("a"));
        Assert.True(await remotes.AddAsync("nahook1-x", "Lan"));
        Assert.Single(remotes.Items);
        Assert.True(await remotes.RemoveAsync("a"));
        Assert.Empty(remotes.Items);
    }

    [Fact]
    public void An_agent_gets_the_remote_name_and_no_file_to_read()
    {
        var prompt = AgentPrompt.ForRemote("0123");
        Assert.Contains("\"remote:0123\"", prompt);
        Assert.DoesNotContain("AGENTS.md", prompt);
    }
}
