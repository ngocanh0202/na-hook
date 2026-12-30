using System.Text.Json;

namespace NaHook.Studio.Core;

public sealed class RemoteRow(RemoteItem item)
{
    public string Id => item.Id;
    public string Name => item.Name;
    public string Machine => item.Machine;
    public string Who => item.Who;
    public ProjectProgress? Progress { get; internal set; }

    /// <summary>Why the other computer cannot be used now, or null.</summary>
    public Problem? Error { get; internal set; }
    public bool Checking { get; internal set; }
    public int Percent => Progress is { Total: > 0 } p ? (int)(p.Translated * 100 / p.Total) : 0;
}

/// <summary>Projects that stay on other computers.</summary>
public sealed class RemotesViewModel : ViewModel
{
    public RemotesViewModel(INaHook hook) : base(hook) => hook.Event += OnEvent;

    public IReadOnlyList<RemoteRow> Items { get; private set; } = [];
    public bool Adding { get; private set; }

    public IReadOnlyList<RemoteRow> Matching(string query) => string.IsNullOrWhiteSpace(query) ? Items
        : [.. Items.Where(row => row.Name.Contains(query.Trim(), StringComparison.CurrentCultureIgnoreCase) || row.Machine.Contains(query.Trim(), StringComparison.CurrentCultureIgnoreCase))];

    public async Task LoadAsync()
    {
        var known = Items.ToDictionary(row => row.Id, row => row.Progress);
        if (!await TryAsync(async () =>
        {
            var list = await Hook.CallAsync<List<RemoteItem>>("remotes.list").ConfigureAwait(false);
            Items = [.. list.Select(item => new RemoteRow(item) { Progress = known.GetValueOrDefault(item.Id) })];
        }).ConfigureAwait(false)) return;
        // Other computers: one that is off must not hold up the rest.
        await Task.WhenAll(Items.Select(RefreshAsync)).ConfigureAwait(false);
    }

    /// <summary>Add a project by its code, or renew the entry of the same project.</summary>
    public async Task<bool> AddAsync(string code, string who)
    {
        if (Adding) return false;
        Adding = true;
        Notify();
        var ok = await TryAsync(() => Hook.CallAsync<RemoteItem>("remotes.add", new { code, who })).ConfigureAwait(false);
        Adding = false;
        Notify();
        if (ok) await LoadAsync().ConfigureAwait(false);
        return ok;
    }

    public async Task<bool> RenameAsync(string id, string who)
    {
        var ok = await TryAsync(() => Hook.CallAsync<RemoteItem>("remotes.rename", new { id, who })).ConfigureAwait(false);
        if (ok) await LoadAsync().ConfigureAwait(false);
        return ok;
    }

    public Task<bool> RemoveAsync(string id) => TryAsync(async () =>
    {
        await Hook.CallAsync<object?>("remotes.remove", new { id }).ConfigureAwait(false);
        Items = [.. Items.Where(row => row.Id != id)];
    });

    /// <summary>The address of the editor on this computer, or null when the other computer does not answer.</summary>
    public async Task<Uri?> OpenEditorAsync(string id)
    {
        Uri? url = null;
        await TryAsync(async () => url = new((await Hook.CallAsync<EditorAddress>("remotes.editor", new { id }).ConfigureAwait(false)).Url)).ConfigureAwait(false);
        return url;
    }

    public async Task RefreshAsync(RemoteRow row)
    {
        if (row.Checking) return;
        row.Checking = true;
        Notify();
        try
        {
            row.Progress = await Hook.CallAsync<ProjectProgress>("remotes.progress", new { id = row.Id }).ConfigureAwait(false);
            row.Error = null;
        }
        catch (NaHookException error) { row.Error = Problem.From(error); }
        row.Checking = false;
        Notify();
    }

    private void OnEvent(string name, JsonElement data)
    {
        if (name != "remote.changed") return;
        var id = data.To<RemoteChanged>().Id;
        if (Items.FirstOrDefault(row => row.Id == id) is { } row) _ = RefreshAsync(row);
    }
}
