using Microsoft.UI.Windowing;
using NaHook.Studio.Core;

namespace NaHook.Studio.Services;

/// <summary>Asks before the window closes during a job, lets a config change finish, and stops the app-server before the app ends.</summary>
public sealed class CloseGuard(JobsViewModel jobs, AgentsViewModel agents, NaHookProcess server)
{
    private Window? _window;
    private bool _closing;

    /// <summary>The window wants to close while a job is running.</summary>
    public event Action? Asked;

    public void Watch(Window window)
    {
        _window = window;
        window.HandlerChanged += (_, _) =>
        {
            if (window.Handler?.PlatformView is Microsoft.UI.Xaml.Window native) native.AppWindow.Closing += OnClosing;
        };
    }

    private async void OnClosing(AppWindow sender, AppWindowClosingEventArgs args)
    {
        args.Cancel = true;
        if (_closing) return;
        if (jobs.AnyRunning && Asked is not null) Asked.Invoke();
        else await CloseAsync();
    }

    /// <summary>Close now; a running job is cancelled.</summary>
    public async Task CloseAsync()
    {
        if (_closing) return;
        _closing = true;
        (_window?.Handler?.PlatformView as Microsoft.UI.Xaml.Window)?.AppWindow.Hide();
        // An agent's own CLI may take a while; stopping it halfway would leave the agent without na-hook.
        await Task.WhenAny(agents.Changes, Task.Delay(TimeSpan.FromMinutes(5)));
        await server.DisposeAsync();
        Application.Current?.Quit();
    }
}
