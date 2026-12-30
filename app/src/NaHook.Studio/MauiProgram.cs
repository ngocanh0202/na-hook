using System.Reflection;
using NaHook.Studio.Core;
using NaHook.Studio.Services;

namespace NaHook.Studio;

public static class MauiProgram
{
    // The installer waits until no window holds this (AppMutex in app/installer/setup.iss).
    private static readonly Mutex Open = new(false, "na-hook-studio");

    public static MauiApp CreateMauiApp()
    {
        GC.KeepAlive(Open);
        var data = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "na-hook-studio");
        // WebView2 would otherwise write next to the program, which may be read-only. Must be set before the first window.
        Environment.SetEnvironmentVariable("WEBVIEW2_USER_DATA_FOLDER", Path.Combine(data, "webview"));

        var log = new AppLog(AppLog.DefaultFolder);
        // Types and stack only: a message may hold text from a project.
        AppDomain.CurrentDomain.UnhandledException += (_, e) => log.Write("crash: " + e.ExceptionObject.GetType() + Environment.NewLine + (e.ExceptionObject as Exception)?.StackTrace);

        var runtime = Environment.GetEnvironmentVariable("NA_HOOK_STUDIO_RUNTIME") is { Length: > 0 } dir ? dir : Path.Combine(AppContext.BaseDirectory, "..", "runtime");
        var server = new NaHookProcess(runtime, log);
        _ = Task.Run(() => RuntimeCleaner.Clean(runtime, log));

        // "0.16.0+commit", set by app/build.ps1.
        var version = typeof(MauiProgram).Assembly.GetCustomAttribute<AssemblyInformationalVersionAttribute>()?.InformationalVersion ?? "";
        var updates = new UpdatesViewModel(new HttpClient(), Path.Combine(data, "updates"), version, log);

        var builder = MauiApp.CreateBuilder();
        builder.UseMauiApp<App>();
        builder.Services.AddMauiBlazorWebView();
        builder.Services.AddSingleton(log).AddSingleton(server).AddSingleton<INaHook>(server).AddSingleton(updates);
        builder.Services.AddSingleton<ProjectsViewModel>().AddSingleton<JobsViewModel>().AddSingleton<ShareViewModel>().AddSingleton<RemotesViewModel>().AddSingleton<AgentsViewModel>().AddSingleton<TranslationsViewModel>();
        builder.Services.AddTransient<CreateProjectViewModel>().AddTransient<GameFolderViewModel>().AddTransient<PackageViewModel>().AddTransient<SubsViewModel>().AddTransient<SiteViewModel>().AddTransient<GuideViewModel>();
        builder.Services.AddSingleton<CloseGuard>().AddSingleton<Desktop>();
#if DEBUG
        builder.Services.AddBlazorWebViewDeveloperTools();
#endif
        return builder.Build();
    }
}
