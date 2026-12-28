using Microsoft.AspNetCore.Components;
using NaHook.Studio.Core;

namespace NaHook.Studio.Components;

/// <summary>Draws itself again when a view model it watches changes.</summary>
public abstract class LiveComponent : ComponentBase, IDisposable
{
    private readonly List<LiveModel> _watched = [];

    protected void Watch(params LiveModel[] models)
    {
        foreach (var model in models)
        {
            model.Changed += Redraw;
            _watched.Add(model);
        }
    }

    protected void Redraw() => _ = InvokeAsync(StateHasChanged);

    public virtual void Dispose()
    {
        foreach (var model in _watched) model.Changed -= Redraw;
        GC.SuppressFinalize(this);
    }
}
