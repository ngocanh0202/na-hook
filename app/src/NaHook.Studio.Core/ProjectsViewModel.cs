using System.Text.Json;

namespace NaHook.Studio.Core;

public sealed class ProjectRow(ProjectItem item)
{
    public string Root => item.Root;
    public string Name => item.Name;
    public string? GameRoot => item.GameRoot;

    /// <summary>Why the project cannot be opened, or null.</summary>
    public string? Error { get; internal set; } = item.Error;
    public ProjectProgress? Progress { get; internal set; }

    /// <summary>Rounded down: 100 only when every row is translated.</summary>
    public int Percent => Progress is { Total: > 0 } p ? (int)(p.Translated * 100 / p.Total) : 0;
}

public sealed class ProjectsViewModel : ViewModel
{
    private readonly SemaphoreSlim _counting = new(1, 1);

    public ProjectsViewModel(INaHook hook) : base(hook) => hook.Event += OnEvent;

    public IReadOnlyList<ProjectRow> Items { get; private set; } = [];
    public bool Loaded { get; private set; }
    public string Query { get; set; } = "";

    public IReadOnlyList<ProjectRow> Visible => string.IsNullOrWhiteSpace(Query) ? Items
        : [.. Items.Where(row => row.Name.Contains(Query.Trim(), StringComparison.CurrentCultureIgnoreCase) || row.Root.Contains(Query.Trim(), StringComparison.CurrentCultureIgnoreCase))];

    /// <summary>Read the list, then count one project after another.</summary>
    public async Task LoadAsync()
    {
        var known = Items.ToDictionary(row => row.Root, row => row.Progress);
        var ok = await TryAsync(async () =>
        {
            var list = await Hook.CallAsync<List<ProjectItem>>("projects.list").ConfigureAwait(false);
            Items = [.. list.Select(item => new ProjectRow(item) { Progress = known.GetValueOrDefault(item.Root) })];
            Loaded = true;
        }).ConfigureAwait(false);
        if (!ok) return;
        foreach (var row in Items) await CountAsync(row).ConfigureAwait(false);
    }

    public Task<bool> HideAsync(string root) => TryAsync(async () =>
    {
        await Hook.CallAsync<object?>("projects.hide", new { root }).ConfigureAwait(false);
        Items = [.. Items.Where(row => row.Root != root)];
    });

    /// <summary>Add a project folder, or the projects directly inside a folder. Returns how many were added.</summary>
    public async Task<int> AddAsync(string dir)
    {
        var added = 0;
        await TryAsync(async () => added = (await Hook.CallAsync<AddedProjects>("projects.add", new { dir }).ConfigureAwait(false)).Added.Count).ConfigureAwait(false);
        if (added > 0) await LoadAsync().ConfigureAwait(false);
        return added;
    }

    public async Task<bool> SetGameAsync(string root, string gameDir, bool confirmed)
    {
        var ok = await TryAsync(() => Hook.CallAsync<RelinkedProject>("projects.setGame", new { root, gameDir, confirmed })).ConfigureAwait(false);
        if (ok) await LoadAsync().ConfigureAwait(false);
        return ok;
    }

    /// <summary>The address of the browser editor, or null when it could not start.</summary>
    public async Task<Uri?> OpenEditorAsync(string root)
    {
        Uri? url = null;
        await TryAsync(async () => url = new((await Hook.CallAsync<EditorAddress>("editor.open", new { root }).ConfigureAwait(false)).Url)).ConfigureAwait(false);
        return url;
    }

    private void OnEvent(string name, JsonElement data)
    {
        if (name != "project.changed") return;
        var root = data.To<ProjectChanged>().Root;
        if (Items.FirstOrDefault(row => row.Root == root) is { } row) _ = CountAsync(row);
    }

    private async Task CountAsync(ProjectRow row)
    {
        if (row.Error is "PROJECT_MISSING") return;
        await _counting.WaitAsync().ConfigureAwait(false);
        try
        {
            row.Progress = await Hook.CallAsync<ProjectProgress>("projects.progress", new { root = row.Root }).ConfigureAwait(false);
            row.Error = null;
        }
        catch (NaHookException error) { row.Error = error.Code; }
        finally { _counting.Release(); }
        Notify();
    }
}
