using System.Diagnostics;
using Microsoft.UI.Windowing;
using NaHook.Studio.Core;

namespace NaHook.Studio.Services;

/// <summary>Asks before the window closes during a job, while others are connected or with text that is not saved, lets a config change or a save finish, and stops the app-server before the app ends.</summary>
public sealed class CloseGuard(JobsViewModel jobs, ShareViewModel share, AgentsViewModel agents, TranslationsViewModel rows, NaHookProcess server)
{
    private Window? _window;
    private bool _closing;

    /// <summary>The window wants to close while a job is running, another computer is connected or text is not saved.</summary>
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
        if ((jobs.AnyRunning || share.AnyConnected || rows.Dirty) && Asked is not null) Asked.Invoke();
        else await CloseAsync();
    }

    /// <summary>Close now; a running job is cancelled.</summary>
    public async Task CloseAsync() => await CloseAsync(null);

    /// <summary>Start the installer of a newer version and close; it waits for this app to end, and opens the new one. Returns why it could not, or null.</summary>
    public Task<string?> InstallAsync(string installer) => CloseAsync(installer);

    private async Task<string?> CloseAsync(string? installer)
    {
        if (_closing) return null;
        _closing = true;
        var window = (_window?.Handler?.PlatformView as Microsoft.UI.Xaml.Window)?.AppWindow;
        window?.Hide();
        // An agent's own CLI may take a while; stopping it halfway would leave the agent without na-hook.
        await Task.WhenAny(Task.WhenAll(agents.Changes, rows.Writes), Task.Delay(TimeSpan.FromMinutes(5)));
        if (installer is not null)
        {
            // /UPDATE: see IsUpdate in app/installer/setup.iss.
            try { Process.Start(new ProcessStartInfo(installer, "/SILENT /SP- /NORESTART /UPDATE=1") { UseShellExecute = true })?.Dispose(); }
            catch (Exception error) when (error is System.ComponentModel.Win32Exception or IOException)
            {
                _closing = false;
                window?.Show();
                return error.Message;
            }
        }
        await server.DisposeAsync();
        Application.Current?.Quit();
        return null;
    }
}
