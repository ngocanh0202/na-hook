namespace NaHook.Studio.Core;

/// <summary>Choosing a game folder and looking at it: used to create a project and to point one at a moved game.</summary>
public sealed class GameFolderViewModel(INaHook hook) : ViewModel(hook)
{
    private int _request;

    /// <summary>The folder the person chose; the inspection may name a better one.</summary>
    public string Chosen { get; private set; } = "";
    public GameInspection? Inspection { get; private set; }
    public bool Inspecting { get; private set; }

    public IReadOnlyList<GameCheck> Checks => Inspection?.Checks ?? [];
    public IReadOnlyList<string> Missing => Inspection?.Missing ?? [];

    /// <summary>The folder may be used: for NIKKE its files and layout are right.</summary>
    public bool Usable => Inspection is not null && !Checks.Any(check => check is { Ok: false, Id: "files" or "layout" });

    public bool CanExtract => Inspection is { Support: "auto" } && Missing.Count == 0 && Checks.All(check => check.Ok == true);

    public Task InspectAgainAsync() => InspectAsync(Chosen);

    public async Task InspectAsync(string gameDir)
    {
        var request = Interlocked.Increment(ref _request);
        Chosen = gameDir.Trim().Trim('"');
        Inspection = null;
        Problem = null;
        Inspecting = Chosen.Length > 0;
        Notify();
        if (!Inspecting) return;
        GameInspection? seen = null;
        Problem? problem = null;
        try { seen = await Hook.CallAsync<GameInspection>("projects.inspect", new { gameDir = Chosen }).ConfigureAwait(false); }
        catch (NaHookException error) { problem = Problem.From(error); }
        if (request != _request) return;   // another folder was chosen meanwhile
        (Inspection, Problem, Inspecting) = (seen, problem, false);
        Notify();
    }
}
