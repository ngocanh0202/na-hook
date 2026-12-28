using System.Diagnostics;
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
                    if (process.StartTime <= update && process.MainModule?.FileName.StartsWith(nodeDir + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase) != false) return true;
                }
                catch (InvalidOperationException) { /* it ended */ }
                catch (System.ComponentModel.Win32Exception) { return true; }   // not ours to look at: assume it does
            }
        }
        return false;
    }
}
