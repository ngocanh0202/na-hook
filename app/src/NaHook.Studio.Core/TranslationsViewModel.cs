using System.Text.Json;

namespace NaHook.Studio.Core;

/// <summary>The row was changed by someone else while it was being edited here.</summary>
public sealed record RowConflict(TranslationRow Theirs, string? Review, bool SourceChanged);

/// <summary>The "Bản dịch" screen. It outlives the page, so text that was typed is still there when the user comes back.</summary>
public sealed class TranslationsViewModel : ViewModel
{
    public const int PageSize = 100;
    public static IReadOnlyList<string> Filters { get; } = ["all", "untranslated", "needs_review", "unreviewed", "changes_requested", "flagged", "approved", "update_delta"];

    private readonly HashSet<string> _checked = [];
    private Func<Task>? _next;
    private bool _active, _missed;
    private int _load, _typed, _show, _position;

    public TranslationsViewModel(INaHook hook) : base(hook) => hook.Event += OnEvent;

    public string? Root { get; private set; }
    public string Filter { get; private set; } = "untranslated";
    public string Source { get; private set; } = "";
    public string Locator { get; private set; } = "";
    public string Query { get; private set; } = "";
    public IReadOnlyList<RowSource> Sources { get; private set; } = [];
    public RowPage? Page { get; private set; }

    /// <summary>A page is being read; the previous one stays in sight.</summary>
    public bool Loading { get; private set; }

    public int PageNumber => Page is { } page ? page.Offset / PageSize + 1 : 1;
    public int PageCount => Page is { } page ? Math.Max(1, (page.Matched + PageSize - 1) / PageSize) : 1;

    /// <summary>The row in the edit panel, as it was last read: what a save compares with.</summary>
    public RowDetail? Current { get; private set; }
    public string Draft { get; private set; } = "";
    public string Note { get; private set; } = "";
    public bool Dirty => Current is not null && (TextChanged || NoteChanged);
    private bool TextChanged => Current is { } current && Text(current.Item) != current.Item.Value;
    private bool NoteChanged => Current is { } current && Note.Trim() != (current.Item.Note ?? "");

    /// <summary>Why the last save was refused.</summary>
    public IReadOnlyList<RowIssue> Refused { get; private set; } = [];
    public RowConflict? Conflict { get; private set; }
    public bool Saving { get; private set; }

    /// <summary>What was last done, for a status line: a text key and its numbers.</summary>
    public (string Key, object?[] Args)? Done { get; private set; }

    /// <summary>Writes under way; the app waits for them before it closes.</summary>
    public Task Writes { get; private set; } = Task.CompletedTask;

    /// <summary>The user wants to go elsewhere while text is not saved: save, drop, or stay.</summary>
    public bool Leaving => _next is not null;

    public TimeSpan TypingPause { get; init; } = TimeSpan.FromMilliseconds(300);

    public bool IsChecked(string id) => _checked.Contains(id);
    public int CheckedCount => _checked.Count;
    public bool AllChecked => Page is { Items.Count: > 0 } page && _checked.Count == page.Items.Count;

    /// <summary>The screen came into sight, or went out of it: changes by others are read only while it is seen.</summary>
    public async Task SetActiveAsync(bool active)
    {
        _active = active;
        if (active && _missed) await RefreshAsync().ConfigureAwait(false);
    }

    public Task OpenAsync(string root)
    {
        if (root == Root) return RefreshAsync();
        return GuardAsync(async () =>
        {
            Root = root;
            (Filter, Source, Locator, Query, Sources, Page, Done) = ("untranslated", "", "", "", [], null, null);
            Forget();
            await LoadAsync(0).ConfigureAwait(false);
            await LoadSourcesAsync().ConfigureAwait(false);
        });
    }

    /// <summary>The open project left the list.</summary>
    public void Close()
    {
        Root = null;
        Page = null;
        _load++;
        Loading = false;
        Forget();
        Notify();
    }

    public Task SetFilterAsync(string filter) { Filter = filter; return LoadAsync(0); }
    public Task SetSourceAsync(string source) { Source = source; return LoadAsync(0); }
    public Task SetQueryAsync(string query) { Query = query; return AfterTypingAsync(); }
    public Task SetLocatorAsync(string locator) { Locator = locator; return AfterTypingAsync(); }

    /// <summary>Every row of the scene that the open row belongs to, in the order of the game's file.</summary>
    public Task ShowSceneAsync()
    {
        if (Current is not { Scene: { } scene } current) return Task.CompletedTask;
        (Filter, Query, Source, Locator) = ("all", "", current.Item.Source ?? "", scene);
        return LoadAsync(0);
    }

    public Task GoAsync(int number) => GuardAsync(() => LoadAsync((Math.Clamp(number, 1, PageCount) - 1) * PageSize));

    public async Task RefreshAsync()
    {
        _missed = false;
        await LoadAsync(Page?.Offset ?? 0).ConfigureAwait(false);
        // Text that is being typed keeps the version it was started from: a save then notices the change.
        if (Current is { } current && !Dirty && !Saving) await ShowAsync(current.Item.Id, onlyClean: true).ConfigureAwait(false);
    }

    public Task SelectAsync(string id) => id == Current?.Item.Id ? Task.CompletedTask : GuardAsync(() => ShowAsync(id));

    /// <summary>The next or previous row of the list, also on the next page.</summary>
    public Task MoveAsync(int step) => GuardAsync(async () =>
    {
        if (Page is not { } page) return;
        var here = Position(page);
        // A row that left the list after a save: the one after it took its place.
        var target = here >= 0 ? here + step : step > 0 ? _position : _position - 1;
        if (target < 0 && PageNumber > 1) { await LoadAsync(page.Offset - PageSize).ConfigureAwait(false); target = PageSize - 1; }
        else if (target >= page.Items.Count && PageNumber < PageCount) { await LoadAsync(page.Offset + PageSize).ConfigureAwait(false); target = 0; }
        if (Page is { Items: var items } && target >= 0 && target < items.Count) await ShowAsync(items[target].Id).ConfigureAwait(false);
    });

    public void SetDraft(string text) { Draft = text; Refused = []; Notify(); }
    public void SetNote(string text) { Note = text; Notify(); }

    /// <summary>Save the open row. review: "approved", "changes_requested", or null to save only.</summary>
    public Task<bool> SaveAsync(string? review = null)
    {
        if (Current is not { } current || Saving) return Task.FromResult(false);
        var saving = SaveAsync(current.Item, review);
        Writes = Task.WhenAll(Writes, saving);
        return saving;
    }

    private async Task<bool> SaveAsync(TranslationRow row, string? review)
    {
        var value = TextChanged ? Text(row) : null;
        var note = Note.Trim();
        // A note belongs to a decision; alone it can only change the one that is there.
        if (review is null && value is null && NoteChanged) review = row.Review;
        if (value is null && review is null)
        {
            if (NoteChanged) { Done = ("Rows_NoteAlone", []); Notify(); }
            return !NoteChanged;
        }
        (Saving, Refused, Conflict, Done) = (true, [], null, null);
        Notify();
        var saved = false;
        await TryAsync(async () =>
        {
            RowsSaved result;
            try
            {
                result = await Hook.CallAsync<RowsSaved>("rows.apply", new { root = Root, entries = new[] { new { id = row.Id, expected_key = row.Key, expected_value = row.Value, value, review = review is null ? null : new { state = review, note } } } }).ConfigureAwait(false);
            }
            catch (NaHookException) when (Root is not null)
            {
                // The answer was lost: look before saying that nothing was saved, and never send it again by itself.
                if (await FindAsync(row.Id).ConfigureAwait(false) is not { } found || found.Item.Value != (value ?? row.Value) || review is not null && found.Item.Review != review) throw;
                Take(found);
                saved = true;
                return;
            }
            if (result.Rejected.Count > 0) Refused = result.Rejected[0].Issues;
            else if (result.Conflicts.Count > 0)
            {
                if (await FindAsync(row.Id).ConfigureAwait(false) is { } theirs) Conflict = new(theirs.Item, review, theirs.Item.Key != row.Key);
                else Refused = [new("gone", [])];
            }
            else
            {
                var typed = note;
                if (await FindAsync(row.Id).ConfigureAwait(false) is { } found) Take(found);
                saved = true;
                Done = ("Rows_Saved", []);
                if (review is null && typed.Length > 0 && typed != Note) { Note = typed; Done = ("Rows_NoteAlone", []); }
            }
        }).ConfigureAwait(false);
        Saving = false;
        Notify();
        if (saved) await KeepProblemAsync(() => LoadAsync(Page?.Offset ?? 0)).ConfigureAwait(false);
        return saved && !Dirty;
    }

    /// <summary>Give up the typed text for what the other one saved.</summary>
    public Task UseTheirsAsync()
    {
        if (Conflict is not { } conflict) return Task.CompletedTask;
        Conflict = null;
        return ShowAsync(conflict.Theirs.Id);
    }

    /// <summary>Send the typed text again, over exactly the version that was shown.</summary>
    public Task<bool> UseMineAsync()
    {
        if (Conflict is not { } conflict) return Task.FromResult(false);
        KeepEditing();
        return Dirty || conflict.Review is not null ? SaveAsync(conflict.Review) : Task.FromResult(true);
    }

    /// <summary>Back to the text box; the next save is compared with the version that was shown.</summary>
    public void KeepEditing()
    {
        if (Conflict is not { } conflict || Current is not { } current) return;
        var text = Text(current.Item);
        Current = current with { Item = conflict.Theirs };
        (Draft, Conflict) = (text, null);
        Notify();
    }

    public void Check(string id, bool on)
    {
        if (on) _checked.Add(id); else _checked.Remove(id);
        Notify();
    }

    public void CheckAll(bool on)
    {
        _checked.Clear();
        if (on && Page is { } page) _checked.UnionWith(page.Items.Select(row => row.Id));
        Notify();
    }

    /// <summary>Approve the checked rows, or ask for changes. A row that changed since it was shown is left alone and counted.</summary>
    public Task ReviewCheckedAsync(string review)
    {
        if (Page is not { } page || Saving) return Task.CompletedTask;
        TranslationRow[] rows = [.. page.Items.Where(row => _checked.Contains(row.Id))];
        if (rows.Length == 0) return Task.CompletedTask;
        var work = ReviewAsync(rows, review);
        Writes = Task.WhenAll(Writes, work);
        return work;
    }

    private async Task ReviewAsync(TranslationRow[] rows, string review)
    {
        (Saving, Done) = (true, null);
        var ok = await TryAsync(async () =>
        {
            var entries = rows.Select(row => new { id = row.Id, expected_key = row.Key, expected_value = row.Value, review = new { state = review, note = review == "changes_requested" ? row.Note : null } }).ToArray();
            var result = await Hook.CallAsync<RowsSaved>("rows.apply", new { root = Root, entries }).ConfigureAwait(false);
            _checked.Clear();
            Done = result.Applied == rows.Length ? ("Rows_Reviewed", [result.Applied]) : ("Rows_ReviewedSome", [result.Applied, rows.Length - result.Applied]);
        }).ConfigureAwait(false);
        Saving = false;
        Notify();
        if (ok) await RefreshAsync().ConfigureAwait(false);
    }

    /// <summary>Do it now, or after the user decided about the text that is not saved.</summary>
    public Task GuardAsync(Func<Task> action)
    {
        if (!Dirty) return action();
        _next = action;
        Notify();
        return Task.CompletedTask;
    }

    public void Stay() { _next = null; Notify(); }

    public Task DropAndLeaveAsync()
    {
        var next = _next;
        _next = null;
        Drop();
        return next?.Invoke() ?? Task.CompletedTask;
    }

    public async Task SaveAndLeaveAsync()
    {
        var next = _next;
        _next = null;
        if (await SaveAsync().ConfigureAwait(false) && next is not null) await next().ConfigureAwait(false);
    }

    /// <summary>Back to what is saved.</summary>
    public void Drop()
    {
        if (Current is { } current) Take(current);
        (Refused, Conflict) = ([], null);
        Notify();
    }

    private async Task AfterTypingAsync()
    {
        var typed = ++_typed;
        await Task.Delay(TypingPause).ConfigureAwait(false);
        if (typed == _typed) await LoadAsync(0).ConfigureAwait(false);
    }

    private async Task LoadAsync(int offset)
    {
        if (Root is not { } root) return;
        var load = ++_load;
        Loading = true;
        Notify();
        RowPage? page = null;
        Problem? problem = null;
        try { page = await Hook.CallAsync<RowPage>("rows.page", new { root, only = Filter, source = Source, locator = Locator.Trim(), query = Query, offset, limit = PageSize }).ConfigureAwait(false); }
        catch (NaHookException error) { problem = Problem.From(error); }
        // Only the last request counts: an earlier one may answer later.
        if (load != _load) return;
        Loading = false;
        Problem = problem;
        if (page is not null)
        {
            Page = page;
            _checked.IntersectWith(page.Items.Select(row => row.Id));
            if (Position(page) is >= 0 and var position) _position = position;
        }
        Notify();
    }

    private async Task LoadSourcesAsync()
    {
        var root = Root;
        try
        {
            var sources = await Hook.CallAsync<List<RowSource>>("rows.sources", new { root }).ConfigureAwait(false);
            if (root == Root) Sources = sources;
        }
        catch (NaHookException) { /* the page has shown the same problem */ }
        Notify();
    }

    private Task<RowDetail?> FindAsync(string id) => Hook.CallAsync<RowDetail?>("rows.detail", new { root = Root, id });

    /// <summary>onlyClean: read again what is shown, unless the user has started to type.</summary>
    private async Task ShowAsync(string id, bool onlyClean = false)
    {
        var show = ++_show;
        RowDetail? found = null;
        Problem? problem = null;
        try { found = await FindAsync(id).ConfigureAwait(false); }
        catch (NaHookException error) { problem = Problem.From(error); }
        if (show != _show || onlyClean && (Dirty || Current?.Item.Id != id)) return;
        if (problem is not null) { Problem = problem; Notify(); return; }
        if (!onlyClean) (Refused, Conflict, Done) = ([], null, null);
        if (found is null) Forget(); else Take(found);
        if (Page is { } page && Position(page) is >= 0 and var position) _position = position;
        Notify();
    }

    private void Take(RowDetail detail) => (Current, Draft, Note) = (detail, detail.Item.Value, detail.Item.Note ?? "");

    private void Forget()
    {
        _show++;
        (Current, Draft, Note, Refused, Conflict) = (null, "", "", [], null);
        _checked.Clear();
        _position = 0;
    }

    private int Position(RowPage page)
    {
        for (var index = 0; index < page.Items.Count; index++) if (page.Items[index].Id == Current?.Item.Id) return index;
        return -1;
    }

    /// <summary>A text box turns every line break into \n; the game's own kind goes back in.</summary>
    private string Text(TranslationRow row)
    {
        if (Draft == row.Value) return Draft;
        var plain = Draft.Replace("\r\n", "\n");
        return (row.Value.Length > 0 ? row.Value : row.Key).Contains("\r\n") ? plain.Replace("\n", "\r\n") : plain;
    }

    private async Task KeepProblemAsync(Func<Task> action)
    {
        var problem = Problem;
        await action().ConfigureAwait(false);
        Problem ??= problem;
    }

    private void OnEvent(string name, JsonElement data)
    {
        if (name != "project.changed" || Root is null || data.To<ProjectChanged>().Root != Root) return;
        if (_active) _ = RefreshAsync(); else _missed = true;
    }
}
