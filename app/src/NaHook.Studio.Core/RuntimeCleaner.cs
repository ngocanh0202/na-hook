using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;

namespace NaHook.Studio.Core;

/// <summary>After an update, removes what the earlier version left: agents may have been running it at that time.</summary>
public static class RuntimeCleaner
{
    /// <summary>How the installer renames a file that was in use.</summary>
    private const string SetAside = "*.na-hook-old-*";

    public static void Clean(string runtimeDir, AppLog? log = null)
    {
        try
        {
            runtimeDir = Path.GetFullPath(runtimeDir);
            var current = Path.Combine(runtimeDir, "current.json");
            using var data = JsonDocument.Parse(File.ReadAllText(current));
            var version = data.RootElement.GetProperty("version").GetString()!;
            var versions = Path.Combine(runtimeDir, "versions");
            if (!Directory.Exists(Path.Combine(versions, version))) return;
            var old = Directory.GetDirectories(versions).Where(dir => !string.Equals(Path.GetFileName(dir), version, StringComparison.OrdinalIgnoreCase)).ToList();
            var files = Directory.GetFiles(runtimeDir, SetAside, SearchOption.AllDirectories);
            if (old.Count + files.Length == 0 || RunsSinceBefore(File.GetLastWriteTime(current), Path.Combine(runtimeDir, "node"))) return;
            foreach (var file in files) File.Delete(file);
            foreach (var dir in old) Directory.Delete(dir, recursive: true);
            log?.Write($"removed {old.Count} old version(s)");
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or JsonException or KeyNotFoundException or InvalidOperationException)
        {
            log?.Write("cleaning the runtime: " + error.GetType().Name);   // tried again at the next start
        }
    }

    /// <summary>Whether a Node from this folder was started before the update: it still loads files of its own version.</summary>
    private static bool RunsSinceBefore(DateTime update, string nodeDir)
    {
        foreach (var process in Process.GetProcessesByName("node"))
        {
            using (process)
            {
                try
                {
                    if (PathOf(process.Id)?.StartsWith(nodeDir + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase) == true && process.StartTime <= update) return true;
                }
                catch (Exception error) when (error is InvalidOperationException or System.ComponentModel.Win32Exception) { /* it ended meanwhile */ }
            }
        }
        return false;
    }

    /// <summary>Program of a process, also of an elevated one, which Process.MainModule refuses. Null when it is ending or belongs to another account.</summary>
    private static string? PathOf(int id)
    {
        if (!OperatingSystem.IsWindows()) return null;
        var handle = OpenProcess(QueryLimitedInformation, false, id);
        if (handle == 0) return null;
        try
        {
            var path = new StringBuilder(32768);
            var length = path.Capacity;
            return QueryFullProcessImageName(handle, 0, path, ref length) ? path.ToString() : null;
        }
        finally { CloseHandle(handle); }
    }

    private const uint QueryLimitedInformation = 0x1000;

    [DllImport("kernel32.dll")]
    private static extern nint OpenProcess(uint access, bool inherit, int id);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, EntryPoint = "QueryFullProcessImageNameW")]
    private static extern bool QueryFullProcessImageName(nint process, uint flags, StringBuilder path, ref int length);

    [DllImport("kernel32.dll")]
    private static extern bool CloseHandle(nint handle);
}
