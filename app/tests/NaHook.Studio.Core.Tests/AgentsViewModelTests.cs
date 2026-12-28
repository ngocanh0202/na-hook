using NaHook.Studio.Core;

namespace NaHook.Studio.Core.Tests;

public class AgentsViewModelTests
{
    private static AgentItem Agent(string id, string status = "none", bool detected = true) => new(id, id.ToUpperInvariant(), detected, status, @"C:\x\" + id, [], [], "{}");

    [Theory]
    [InlineData("none", "Kết nối")]
    [InlineData("connected", "Kiểm tra, Ngắt")]
    [InlineData("other", "Chuyển sang app, Kiểm tra, Ngắt")]
    [InlineData("broken", "Kết nối lại, Ngắt")]
    [InlineData("disabled", "Kết nối lại, Ngắt")]
    [InlineData("unreadable", "Xem cách làm")]
    public void Every_agent_status_has_its_own_action(string status, string actions)
    {
        Assert.Equal(actions, string.Join(", ", AgentRow.For(status).Select(action => Text.T("Action_" + action))));
        Assert.NotEqual(status, Text.Named("Status", status));
    }

    [Fact]
    public async Task Check_success_text_claims_only_what_was_checked()
    {
        var hook = new FakeHook().On("agents.list", _ => new[] { Agent("codex", "connected"), Agent("cursor", "connected") })
            .On("agents.check", args => args.GetProperty("id").GetString() == "codex" ? new McpCheck(true, "1.0.0", 57, null, null) : new McpCheck(false, null, null, "TIMEOUT", "stderr text"));
        var view = new AgentsViewModel(hook);
        await view.LoadAsync();
        await view.CheckAsync("codex");
        await view.CheckAsync("cursor");
        Assert.Equal("na-hook khởi động được, có 57 công cụ.", view.Items[0].Message);
        Assert.Equal(("TIMEOUT", "stderr text"), (view.Items[1].Problem!.Code, view.Items[1].Problem!.Detail));
        Assert.All(view.Items, row => Assert.False(row.Busy));
    }

    [Fact]
    public async Task Connecting_reads_the_status_again_and_says_to_restart()
    {
        var status = "none";
        var hook = new FakeHook().On("agents.list", _ => new[] { Agent("cursor", status), Agent("gemini", detected: false) })
            .On("agents.connect", _ => { status = "connected"; return new AgentChange("cursor", "p", "file", "p.na-hook.bak"); });
        var view = new AgentsViewModel(hook);
        await view.LoadAsync();
        await view.ConnectAsync("cursor");
        Assert.Equal("connected", view.Found.Single().Item.Status);
        Assert.StartsWith("Khởi động lại CURSOR để nhận thay đổi.", view.Items[0].Message);
        Assert.Equal("gemini", view.NotFound.Single().Id);
    }

    [Fact]
    public async Task Changes_completes_only_when_no_config_is_being_changed()
    {
        var slow = new TaskCompletionSource<object?>();
        var hook = new FakeHook().On("agents.list", _ => new[] { Agent("cursor"), Agent("codex") })
            .OnAsync("agents.connect", args => args.GetProperty("id").GetString() == "cursor" ? slow.Task : throw new NaHookException("AGENT_CONFIG", "x"));
        var view = new AgentsViewModel(hook);
        await view.LoadAsync();
        Assert.True(view.Changes.IsCompleted);
        var first = view.ConnectAsync("cursor");
        await view.ConnectAsync("codex");
        Assert.False(view.Changes.IsCompleted);
        slow.SetResult(new AgentChange("cursor", "p", "file", null));
        await first;
        await view.Changes.WaitAsync(TimeSpan.FromSeconds(5));
    }

    [Fact]
    public async Task A_refused_change_is_shown_on_its_own_row()
    {
        var hook = new FakeHook().On("agents.list", _ => new[] { Agent("cursor"), Agent("codex") }).On("agents.connect", _ => throw new NaHookException("AGENT_CONFIG", "comments"));
        var view = new AgentsViewModel(hook);
        await view.LoadAsync();
        await view.ConnectAsync("cursor");
        Assert.Equal("AGENT_CONFIG", view.Items[0].Problem!.Code);
        Assert.Null(view.Items[1].Problem);
        Assert.False(view.Items[0].Busy);
    }
}
