using NaHook.Studio.Core;
using NaHook.Studio.Services;

namespace NaHook.Studio;

public partial class App : Application
{
    private readonly CloseGuard _guard;

    /// <summary>The installer made this copy: only that one can be updated.</summary>
    public static bool Installed { get; } = File.Exists(Path.Combine(AppContext.BaseDirectory, "..", "unins000.exe"));

    public App(CloseGuard guard, NaHookProcess server, UpdatesViewModel updates)
    {
        InitializeComponent();
        _guard = guard;
        _ = Task.Run(server.StartAsync);
        if (Installed) _ = Task.Run(() => WatchUpdatesAsync(updates));
    }

    /// <summary>Hourly, since the app may stay open for days or start offline; it asks GitHub at most once a day.</summary>
    private static async Task WatchUpdatesAsync(UpdatesViewModel updates)
    {
        using var timer = new PeriodicTimer(TimeSpan.FromHours(1));
        do await updates.CheckDailyAsync(); while (await timer.WaitForNextTickAsync());
    }

    protected override Window CreateWindow(IActivationState? activationState)
    {
        var window = new Window(new MainPage()) { Title = "na-hook Studio", Width = 1120, Height = 760, MinimumWidth = 720, MinimumHeight = 520 };
        _guard.Watch(window);
        return window;
    }
}
