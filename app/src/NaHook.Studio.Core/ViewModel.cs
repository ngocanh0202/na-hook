namespace NaHook.Studio.Core;

/// <summary>State that screens show. Changed may come from a background thread.</summary>
public abstract class LiveModel
{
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

/// <summary>State of one screen that works through na-hook.</summary>
public abstract class ViewModel(INaHook hook) : LiveModel
{
    protected INaHook Hook { get; } = hook;
}
