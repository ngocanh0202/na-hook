using System.Text.Json;
using NaHook.Studio.Core;

namespace NaHook.Studio.Core.Tests;

public class TranslationsViewModelTests
{
    private const string Root = @"D:\Game-viethoa";

    /// <summary>A project in memory that answers like na-hook does.</summary>
    private sealed class Project
    {
        public List<TranslationRow> Rows = [Row("1", "Hello"), Row("2", "Bye"), Row("3", "<b>Go</b>")];
        public FakeHook Hook { get; } = new();

        public Project()
        {
            Hook.On("rows.page", args =>
            {
                var items = args.GetProperty("only").GetString() == "untranslated" ? Rows.Where(row => row.Value == "").ToList() : Rows;
                return new RowPage(1, Rows.Count, items.Count, 0, items);
            }).On("rows.sources", _ => Array.Empty<RowSource>()).On("rows.detail", args => Rows.Find(row => row.Id == args.GetProperty("id").GetString()) is { } row ? Detail(row) : null)
              .On("rows.apply", Apply);
        }

        public static TranslationRow Row(string id, string key, string value = "", string? review = null) => new(id, key, value, value == "" ? "untranslated" : "translated", review, null, null, "a.lsc", "a:s_" + id, false, [], [], []);
        public static RowDetail Detail(TranslationRow row) => new(row, null, null, null, null, [], "a:s_");
        public void Put(string id, string value) => Rows = [.. Rows.Select(row => row.Id == id ? row with { Value = value } : row)];

        public object? Apply(JsonElement args)
        {
            var (applied, conflicts, rejected) = (0, new List<string>(), new List<RowRefusal>());
            foreach (var entry in args.GetProperty("entries").EnumerateArray())
            {
                var id = entry.GetProperty("id").GetString()!;
                var row = Rows.Find(item => item.Id == id)!;
                var value = entry.TryGetProperty("value", out var sent) && sent.ValueKind == JsonValueKind.String ? sent.GetString()! : row.Value;
                if (entry.GetProperty("expected_value").GetString() != row.Value || entry.GetProperty("expected_key").GetString() != row.Key) { conflicts.Add(id); continue; }
                if (row.Key.Contains("<b>") && !value.Contains("<b>")) { rejected.Add(new(id, [new("tag", ["<b>", "1", "0"])])); continue; }
                var review = entry.TryGetProperty("review", out var decision) && decision.ValueKind == JsonValueKind.Object ? decision.GetProperty("state").GetString() : value == row.Value ? row.Review : null;
                Rows = [.. Rows.Select(item => item.Id == id ? item with { Value = value, Review = review, Status = "translated" } : item)];
                applied++;
            }
            return new RowsSaved(2, applied, 0, conflicts, rejected);
        }
    }

    private static async Task<TranslationsViewModel> Open(Project project, string? select = "1", string filter = "all")
    {
        var rows = new TranslationsViewModel(project.Hook) { TypingPause = TimeSpan.Zero };
        await rows.OpenAsync(Root);
        await rows.SetFilterAsync(filter);
        await rows.SetActiveAsync(true);
        if (select is not null) await rows.SelectAsync(select);
        return rows;
    }

    [Fact]
    public async Task A_save_sends_what_was_read_and_does_not_approve()
    {
        var project = new Project();
        var rows = await Open(project);
        rows.SetDraft("Chào");
        Assert.True(await rows.SaveAsync());
        var entry = project.Hook.Last("rows.apply").GetProperty("entries")[0];
        Assert.Equal(("Hello", "", "Chào"), (entry.GetProperty("expected_key").GetString(), entry.GetProperty("expected_value").GetString(), entry.GetProperty("value").GetString()));
        Assert.True(!entry.TryGetProperty("review", out var review) || review.ValueKind == JsonValueKind.Null);
        Assert.Equal(("Chào", false, "Chào"), (rows.Current!.Item.Value, rows.Dirty, rows.Page!.Items[0].Value));
        Assert.True(await rows.SaveAsync("approved"));
        Assert.Equal("approved", project.Rows[0].Review);
    }

    [Fact]
    public async Task A_refused_save_keeps_the_text_and_says_why()
    {
        var rows = await Open(new Project(), "3");
        rows.SetDraft("Đi");
        Assert.False(await rows.SaveAsync());
        Assert.Equal("Thẻ hoặc biến <b> có 1 lần ở tiếng gốc nhưng 0 lần ở bản dịch.", RowText.Issue(Assert.Single(rows.Refused)));
        Assert.Equal(("Đi", true), (rows.Draft, rows.Dirty));
    }

    [Fact]
    public async Task A_change_by_someone_else_is_shown_and_overwritten_only_when_asked()
    {
        var project = new Project();
        var rows = await Open(project);
        rows.SetDraft("Bản của tôi");
        project.Put("1", "Bản của AI");
        project.Hook.Raise("project.changed", new ProjectChanged(Root));
        Assert.Equal(("Bản của tôi", "Bản của AI"), (rows.Draft, rows.Page!.Items[0].Value));
        Assert.False(await rows.SaveAsync("approved"));
        Assert.Equal(("Bản của AI", false), (rows.Conflict!.Theirs.Value, rows.Conflict.SourceChanged));
        Assert.Equal("Bản của AI", project.Rows[0].Value);
        // It changes once more: still not overwritten.
        project.Put("1", "Bản thứ ba");
        Assert.False(await rows.UseMineAsync());
        Assert.Equal("Bản thứ ba", rows.Conflict!.Theirs.Value);
        Assert.True(await rows.UseMineAsync());
        Assert.Equal(("Bản của tôi", "approved"), (project.Rows[0].Value, project.Rows[0].Review));

        rows.SetDraft("Khác");
        project.Put("1", "Của họ");
        await rows.SaveAsync();
        await rows.UseTheirsAsync();
        Assert.Equal(("Của họ", false), (rows.Draft, rows.Dirty));
    }

    [Fact]
    public async Task Leaving_with_unsaved_text_asks_first()
    {
        var project = new Project();
        var rows = await Open(project);
        rows.SetDraft("Chào");
        await rows.SelectAsync("2");
        Assert.Equal((true, "1"), (rows.Leaving, rows.Current!.Item.Id));
        rows.Stay();
        Assert.Equal((false, "Chào"), (rows.Leaving, rows.Draft));
        await rows.SelectAsync("2");
        await rows.SaveAndLeaveAsync();
        Assert.Equal(("2", "Chào"), (rows.Current!.Item.Id, project.Rows[0].Value));
        rows.SetDraft("Tạm");
        await rows.OpenAsync(@"D:\Other");
        Assert.Equal(Root, rows.Root);
        await rows.DropAndLeaveAsync();
        Assert.Equal((@"D:\Other", "", null), (rows.Root, project.Rows[1].Value, rows.Current));
    }

    [Fact]
    public async Task A_lost_answer_is_checked_before_it_counts_as_a_failure()
    {
        var project = new Project();
        var rows = await Open(project);
        project.Hook.On("rows.apply", args => { project.Apply(args); throw new NaHookException("SERVER_STOPPED", "x"); });
        rows.SetDraft("Chào");
        Assert.True(await rows.SaveAsync());
        Assert.Null(rows.Problem);
        project.Hook.On("rows.apply", _ => throw new NaHookException("SERVER_STOPPED", "x"));
        rows.SetDraft("Khác");
        Assert.False(await rows.SaveAsync());
        Assert.Equal(("SERVER_STOPPED", "Khác", 2), (rows.Problem!.Code, rows.Draft, project.Hook.Count("rows.apply")));
    }

    [Fact]
    public async Task The_next_row_follows_also_after_the_saved_one_left_the_filter()
    {
        var rows = await Open(new Project(), "1", "untranslated");
        rows.SetDraft("Chào");
        await rows.SaveAsync();
        Assert.Equal("1", rows.Current!.Item.Id);
        await rows.MoveAsync(1);
        Assert.Equal("2", rows.Current!.Item.Id);
        await rows.MoveAsync(-1);
        Assert.Equal("2", rows.Current!.Item.Id);
    }

    [Fact]
    public async Task Approving_many_skips_and_counts_the_changed_ones()
    {
        var project = new Project();
        project.Put("1", "Chào");
        project.Put("2", "Tạm biệt");
        var rows = await Open(project, null);
        rows.Check("1", true);
        rows.Check("2", true);
        project.Put("2", "Đã đổi");
        await rows.ReviewCheckedAsync("approved");
        Assert.Equal(["approved", null, null], project.Rows.Select(row => row.Review));
        Assert.Equal(("Rows_ReviewedSome", 1, 1, 0), (rows.Done!.Value.Key, rows.Done.Value.Args[0], rows.Done.Value.Args[1], rows.CheckedCount));
    }

    [Fact]
    public async Task Only_the_last_search_counts()
    {
        var project = new Project();
        var rows = await Open(project, null);
        var slow = new TaskCompletionSource<object?>();
        project.Hook.OnAsync("rows.page", args => args.GetProperty("query").GetString() == "a" ? slow.Task : Task.FromResult<object?>(new RowPage(1, 3, 1, 0, [Project.Row("9", "ab")])));
        var first = rows.SetQueryAsync("a");
        await Task.Delay(50);
        await rows.SetQueryAsync("ab");
        slow.SetResult(new RowPage(1, 3, 0, 0, []));
        await first;
        Assert.Equal(("9", false), (Assert.Single(rows.Page!.Items).Id, rows.Loading));
    }

    [Fact]
    public async Task Line_breaks_of_the_game_survive_the_text_box()
    {
        var project = new Project { Rows = [Project.Row("1", "A\r\nB", "X\r\nY")] };
        var rows = await Open(project);
        rows.SetDraft("X\nY");
        Assert.False(rows.Dirty);
        rows.SetDraft("X\nZ");
        await rows.SaveAsync();
        Assert.Equal("X\r\nZ", project.Rows[0].Value);
    }

    [Fact]
    public async Task A_note_alone_is_not_lost_silently()
    {
        var rows = await Open(new Project());
        rows.SetDraft("Chào");
        rows.SetNote("xem lại giọng");
        Assert.False(await rows.SaveAsync());
        Assert.Equal(("Rows_NoteAlone", "xem lại giọng", "Chào"), (rows.Done!.Value.Key, rows.Note, rows.Current!.Item.Value));
    }

    [Fact]
    public void Text_is_cut_at_tags_and_line_breaks_only()
    {
        var parts = RowText.Parts("<b>Hi</b> {0}\r\n<i>", ["<b>", "</b>", "{0}"]);
        Assert.Equal(["tag", "", "tag", "", "tag", "break", ""], parts.Select(part => part.Kind));
        Assert.Equal("<b>Hi</b> {0}\r\n<i>", string.Concat(parts.Select(part => part.Text)));
    }

    [Fact]
    public async Task The_guide_shows_both_versions_when_someone_else_saved()
    {
        var hook = new FakeHook().On("guide.read", _ => new Guide("Cũ", "h1", true, 12288)).On("guide.write", _ => new GuideSaved(null, new("Của AI", "h2")));
        var guide = new GuideViewModel(hook);
        await guide.LoadAsync(Root);
        Assert.False(guide.CanSave);
        guide.SetContent("Của tôi");
        Assert.False(await guide.SaveAsync());
        Assert.Equal(("Của AI", "Của tôi"), (guide.Theirs, guide.Content));
        hook.On("guide.write", args => new GuideSaved(args.GetProperty("expectedHash").GetString() == "h2" ? "h3" : null, null));
        Assert.True(await guide.SaveAsync());
        Assert.False(guide.Dirty);
        guide.SetContent(new string('ă', 7000));
        Assert.False(guide.CanSave);
    }
}
