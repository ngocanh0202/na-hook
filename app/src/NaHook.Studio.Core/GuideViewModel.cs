using System.Text;

namespace NaHook.Studio.Core;

/// <summary>translation-guide.md of one project: who speaks how, names, terms. Every AI reads it before translating.</summary>
public sealed class GuideViewModel(INaHook hook) : ViewModel(hook)
{
    private string? _root, _hash;
    private string _saved = "";

    public bool Loaded { get; private set; }
    public bool Exists { get; private set; }
    public bool Busy { get; private set; }
    public string Content { get; private set; } = "";
    public int Limit { get; private set; }
    public int Bytes => Encoding.UTF8.GetByteCount(Content);
    public bool Dirty => Loaded && Content != _saved;
    public bool CanSave => Loaded && !Busy && Bytes <= Limit && (Dirty || !Exists || Theirs is not null);

    /// <summary>What someone else saved meanwhile, to merge by hand; saving again then replaces it.</summary>
    public string? Theirs { get; private set; }

    public Task<bool> LoadAsync(string root) => TryAsync(async () =>
    {
        var guide = await Hook.CallAsync<Guide>("guide.read", new { root }).ConfigureAwait(false);
        (_root, _hash, Exists, Limit, Loaded) = (root, guide.Hash, guide.Exists, guide.LimitBytes, true);
        Content = _saved = Plain(guide.Content);
    });

    public void SetContent(string content) { Content = Plain(content); Notify(); }

    public async Task<bool> SaveAsync()
    {
        if (!CanSave) return false;
        Busy = true;
        Notify();
        var saved = false;
        await TryAsync(async () =>
        {
            var content = Content;
            var result = await Hook.CallAsync<GuideSaved>("guide.write", new { root = _root, content, expectedHash = _hash }).ConfigureAwait(false);
            if (result.Conflict is { } conflict) (_hash, Theirs) = (conflict.Hash, Plain(conflict.Content));
            else (_hash, _saved, Exists, Theirs, saved) = (result.Hash, content, true, null, true);
        }).ConfigureAwait(false);
        Busy = false;
        Notify();
        return saved;
    }

    private static string Plain(string text) => text.Replace("\r\n", "\n");
}
