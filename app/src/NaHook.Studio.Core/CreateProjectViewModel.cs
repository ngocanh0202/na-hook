namespace NaHook.Studio.Core;

public enum CreateStep { PickGame, Review, Creating, Created }

public sealed class CreateProjectViewModel : ViewModel
{
    private GameInspection? _seen;

    public CreateProjectViewModel(INaHook hook) : base(hook)
    {
        Folder = new(hook);
        Folder.Changed += OnFolder;
    }

    public GameFolderViewModel Folder { get; }
    public CreateStep Step { get; private set; } = CreateStep.PickGame;

    /// <summary>Where the project will be saved.</summary>
    public string Dir { get; set; } = "";
    public string? Exe { get; set; }
    public string? Root { get; private set; }

    /// <summary>False when the folder already held this game's project, which was opened again.</summary>
    public bool IsNew { get; private set; }

    public IReadOnlyList<string> ExeCandidates => Folder.Inspection?.ExeCandidates ?? [];
    public bool MustChooseExe => Exe is null && ExeCandidates.Count > 1;
    public bool CanCreate => Step == CreateStep.Review && Folder.Usable && !string.IsNullOrWhiteSpace(Dir) && !MustChooseExe;
    public bool CanExtract => Folder.CanExtract;

    public async Task CreateAsync()
    {
        if (!CanCreate) return;
        Step = CreateStep.Creating;
        Notify();
        var ok = await TryAsync(async () =>
        {
            var made = await Hook.CallAsync<CreatedProject>("projects.create", new { gameDir = Folder.Inspection!.GameDir, dir = Dir.Trim().Trim('"'), exe = Exe }).ConfigureAwait(false);
            (Root, IsNew) = (made.Root, made.Created);
            Step = CreateStep.Created;
        }).ConfigureAwait(false);
        if (ok) return;
        Step = CreateStep.Review;
        Notify();
    }

    private void OnFolder()
    {
        if (!ReferenceEquals(_seen, Folder.Inspection) && Step is CreateStep.PickGame or CreateStep.Review)
        {
            // Checking the same game again keeps what the person already filled in.
            var same = _seen is not null && _seen.GameDir == Folder.Inspection?.GameDir;
            if (Folder.Inspection is { } seen)
            {
                if (!same || Dir.Length == 0) Dir = seen.DefaultDir;
                if (!same || Exe is null) Exe = seen.Exe;
                _seen = seen;
            }
            Step = Folder.Inspection is null ? CreateStep.PickGame : CreateStep.Review;
        }
        else if (Folder.Inspection is null && Step == CreateStep.Review) Step = CreateStep.PickGame;
        Notify();
    }
}
