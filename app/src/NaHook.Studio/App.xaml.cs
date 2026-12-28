using NaHook.Studio.Core;
using NaHook.Studio.Services;

namespace NaHook.Studio;

public partial class App : Application
{
    private readonly CloseGuard _guard;

    public App(CloseGuard guard, NaHookProcess server)
    {
        InitializeComponent();
        _guard = guard;
        _ = Task.Run(server.StartAsync);
    }

    protected override Window CreateWindow(IActivationState? activationState)
    {
        var window = new Window(new MainPage()) { Title = "na-hook Studio", Width = 1120, Height = 760, MinimumWidth = 720, MinimumHeight = 520 };
        _guard.Watch(window);
        return window;
    }
}
