namespace NaHook.Studio.Core;

/// <summary>State of one screen. Changed may come from a background thread.</summary>
public abstract class ViewModel(INaHook hook)
{
    protected INaHook Hook { get; } = hook;

    public event Action? Changed;

    /// <summary>The last failed action, or null.</summary>
    public Problem? Problem { get; protected set; }

    public void ClearProblem()
    {
        Problem = null;
        Notify();
    }

    protected void Notify() => Changed?.Invoke();

    /// <summary>Run an action; a refusal becomes Problem. Returns whether it worked.</summary>
    protected async Task<bool> TryAsync(Func<Task> action)
    {
        Problem = null;
        try { await action().ConfigureAwait(false); }
        catch (NaHookException error) { Problem = Problem.From(error); }
        Notify();
        return Problem is null;
    }
}
