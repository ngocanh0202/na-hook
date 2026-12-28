namespace NaHook.Studio.Core;

public enum AgentAction { Connect, Reconnect, Switch, Check, Disconnect, Manual }

public sealed class AgentRow(AgentItem item)
{
    public AgentItem Item { get; internal set; } = item;
    public string Id => Item.Id;
    public string Name => Item.Name;
    public bool Busy { get; internal set; }
    public bool Checking { get; internal set; }
    public Problem? Problem { get; internal set; }

    /// <summary>What the last check or change found, or null.</summary>
    public string? Message { get; internal set; }

    public IReadOnlyList<AgentAction> Actions => For(Item.Status);

    /// <summary>The first action is the main one.</summary>
    public static IReadOnlyList<AgentAction> For(string status) => status switch
    {
        "none" => [AgentAction.Connect],
        "connected" => [AgentAction.Check, AgentAction.Disconnect],
        "other" => [AgentAction.Switch, AgentAction.Check, AgentAction.Disconnect],
        "broken" or "disabled" => [AgentAction.Reconnect, AgentAction.Disconnect],
        _ => [AgentAction.Manual],
    };
}

public sealed class AgentsViewModel(INaHook hook) : ViewModel(hook)
{
    public IReadOnlyList<AgentRow> Items { get; private set; } = [];
    public bool Loaded { get; private set; }
    public IEnumerable<AgentRow> Found => Items.Where(row => row.Item.Detected);
    public IEnumerable<AgentRow> NotFound => Items.Where(row => !row.Item.Detected);

    public Task LoadAsync() => TryAsync(async () =>
    {
        var list = await Hook.CallAsync<List<AgentItem>>("agents.list").ConfigureAwait(false);
        var known = Items.ToDictionary(row => row.Id);
        foreach (var item in list) if (known.TryGetValue(item.Id, out var row)) row.Item = item;
        Items = [.. list.Select(item => known.GetValueOrDefault(item.Id) ?? new AgentRow(item))];
        Loaded = true;
    });

    public Task ConnectAsync(string id) => ChangeAsync(id, "agents.connect");
    public Task DisconnectAsync(string id) => ChangeAsync(id, "agents.disconnect");

    public Task CheckAsync(string id) => WithAsync(id, checking: true, async row =>
    {
        var check = await Hook.CallAsync<McpCheck>("agents.check", new { id }).ConfigureAwait(false);
        if (check.Ok) row.Message = Text.T("Check_Ok", check.Tools);
        else row.Problem = new(check.Code!, ErrorText.For(check.Code!), check.Detail ?? "");
    });

    /// <summary>Completes when no config is being changed. The app must not end before that.</summary>
    public Task Changes { get; private set; } = Task.CompletedTask;

    private Task ChangeAsync(string id, string method)
    {
        var change = ApplyAsync(id, method);
        Changes = Task.WhenAll(Changes, change);
        return change;
    }

    private Task ApplyAsync(string id, string method) => WithAsync(id, checking: false, async row =>
    {
        var change = await Hook.CallAsync<AgentChange>(method, new { id }).ConfigureAwait(false);
        row.Message = Text.T("Agents_Restart", row.Name) + (change.Backup is null ? "" : " " + Text.T("Agents_Backup", change.Backup));
        await LoadAsync().ConfigureAwait(false);
    });

    private async Task WithAsync(string id, bool checking, Func<AgentRow, Task> action)
    {
        if (Items.FirstOrDefault(row => row.Id == id) is not { Busy: false } row) return;
        (row.Busy, row.Checking, row.Message, row.Problem) = (true, checking, null, null);
        Notify();
        try { await action(row).ConfigureAwait(false); }
        catch (NaHookException error) { row.Problem = Problem.From(error); }
        (row.Busy, row.Checking) = (false, false);
        Notify();
    }
}
