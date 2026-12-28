using Microsoft.UI.Windowing;
using NaHook.Studio.Core;

namespace NaHook.Studio.Services;

/// <summary>Asks before the window closes during a job, and stops the app-server before the app ends.</summary>
public sealed class CloseGuard(JobsViewModel jobs, NaHookProcess server)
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
        await server.DisposeAsync();
        Application.Current?.Quit();
    }
}
