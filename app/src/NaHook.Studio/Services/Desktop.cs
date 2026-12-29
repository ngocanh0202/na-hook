using System.Diagnostics;
using Windows.Storage.Pickers;

namespace NaHook.Studio.Services;

/// <summary>Things done outside the window: choose or show a folder, open a web page, copy text.</summary>
public sealed class Desktop
{
    /// <summary>The chosen folder, or null.</summary>
    public Task<string?> PickFolderAsync() => MainThread.InvokeOnMainThreadAsync(async () =>
    {
        var picker = new FolderPicker { SuggestedStartLocation = PickerLocationId.ComputerFolder };
        picker.FileTypeFilter.Add("*");
        var window = (Microsoft.UI.Xaml.Window)Application.Current!.Windows[0].Handler!.PlatformView!;
        WinRT.Interop.InitializeWithWindow.Initialize(picker, WinRT.Interop.WindowNative.GetWindowHandle(window));
        return (await picker.PickSingleFolderAsync())?.Path;
    });

    /// <summary>Show a folder, or select a file in its folder. False when it is not there.</summary>
    public bool Show(string path)
    {
        // Explorer reads its own command line: a path in quotes, since it may contain spaces and commas.
        if (Directory.Exists(path)) Explorer($"\"{path}\"");
        else if (File.Exists(path)) Explorer($"/select,\"{path}\"");
        else return false;
        return true;
    }

    public void OpenWeb(Uri address)
    {
        if (address.Scheme is "http" or "https") Process.Start(new ProcessStartInfo(address.AbsoluteUri) { UseShellExecute = true })?.Dispose();
    }

    /// <summary>Open a page of a project in the browser. False when it is not there.</summary>
    public bool OpenPage(string file)
    {
        if (!File.Exists(file) || !file.EndsWith(".html", StringComparison.OrdinalIgnoreCase)) return false;
        Process.Start(new ProcessStartInfo(file) { UseShellExecute = true })?.Dispose();
        return true;
    }

    public Task CopyAsync(string text) => MainThread.InvokeOnMainThreadAsync(() => Clipboard.Default.SetTextAsync(text));

    private static void Explorer(string arguments) => Process.Start(new ProcessStartInfo("explorer.exe", arguments))?.Dispose();
}
