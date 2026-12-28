using System.Diagnostics;
using System.Runtime.InteropServices;
using NaHook.Studio.Core;

namespace NaHook.Studio.Core.Tests;

public sealed class RuntimeCleanerTests : IDisposable
{
    private readonly string _root = Directory.CreateTempSubdirectory("na-hook-runtime-").FullName;

    public void Dispose() => Directory.Delete(_root, recursive: true);

    private string Put(string path, string text = "x")
    {
        var file = Path.Combine(_root, path);
        Directory.CreateDirectory(Path.GetDirectoryName(file)!);
        File.WriteAllText(file, text);
        return file;
    }

    private string[] Files() => [.. Directory.GetFiles(_root, "*", SearchOption.AllDirectories).Select(file => Path.GetRelativePath(_root, file).Replace('\\', '/')).Order(StringComparer.Ordinal)];

    [Fact]
    public void Removes_older_versions_and_set_aside_files_only()
    {
        Put("node/other.exe"); Put("node/node.exe.na-hook-old-1"); Put("mcp.js"); Put("versions/1.0.0/a/b.js"); Put("versions/1.1.0/a.js"); Put("versions/1.1.0/x.node.na-hook-old-2");
        Put("current.json", "{\"version\":\"1.1.0\"}");
        RuntimeCleaner.Clean(_root);
        Assert.Equal(["current.json", "mcp.js", "node/other.exe", "versions/1.1.0/a.js"], Files());
    }

    [Theory]
    [InlineData("{")]
    [InlineData("{}")]
    [InlineData("{\"version\":\"9.9.9\"}")]
    public void Removes_nothing_when_the_current_version_is_unclear(string current)
    {
        Put("versions/1.0.0/a.js"); Put("versions/1.1.0/a.js"); Put("current.json", current);
        RuntimeCleaner.Clean(_root);
        Assert.Equal(["current.json", "versions/1.0.0/a.js", "versions/1.1.0/a.js"], Files());
    }

    [Fact]
    public async Task Waits_while_an_agent_still_runs_the_earlier_version()
    {
        if (!OperatingSystem.IsWindows()) return;
        Directory.CreateDirectory(Path.Combine(_root, "node"));
        var node = Path.Combine(_root, "node", "node.exe");
        File.Copy(NodeOnPath(), node);
        Put("versions/1.0.0/a.js"); Put("versions/1.1.0/a.js");
        using var agent = Process.Start(new ProcessStartInfo(node, ["-e", "setInterval(() => {}, 1000)"]) { CreateNoWindow = true })!;
        try
        {
            await Task.Delay(100);
            File.Move(node, node + ".na-hook-old-1");   // as the installer does, while it runs
            var current = Put("current.json", "{\"version\":\"1.1.0\"}");
            RuntimeCleaner.Clean(_root);
            Assert.Equal(4, Files().Length);
            agent.Kill();
            await agent.WaitForExitAsync();
            // Windows may hold a program for a moment after it ended. The app tries again at its next start, so the test does too.
            var logs = Directory.CreateTempSubdirectory("na-hook-runtime-log-").FullName;
            try
            {
                var log = new AppLog(logs);
                for (var i = 0; i < 100 && Files().Length != 2; i++)
                {
                    if (i > 0) await Task.Delay(100);
                    RuntimeCleaner.Clean(_root, log);
                }
                Assert.True(Files() is ["current.json", "versions/1.1.0/a.js"], string.Join(", ", Files()) + "\n" + string.Concat(Directory.GetFiles(logs).Select(File.ReadAllText)));
            }
            finally { Directory.Delete(logs, recursive: true); }
        }
        finally { if (!agent.HasExited) { agent.Kill(); agent.WaitForExit(); } }
    }

    [Fact]
    public void Another_Node_that_cannot_be_looked_into_does_not_keep_the_earlier_version()
    {
        if (!OperatingSystem.IsWindows()) return;
        // Held before its first instruction, it has no modules yet: the same as one that is just ending.
        var startup = new StartupInfo { Size = Marshal.SizeOf<StartupInfo>() };
        Assert.True(CreateProcess(NodeOnPath(), null, 0, 0, false, 0x08000004 /* no window, suspended */, 0, null, ref startup, out var started));
        using var other = Process.GetProcessById(started.ProcessId);
        try
        {
            Put("versions/1.0.0/a.js"); Put("versions/1.1.0/a.js"); Put("current.json", "{\"version\":\"1.1.0\"}");
            RuntimeCleaner.Clean(_root);
            Assert.Equal(["current.json", "versions/1.1.0/a.js"], Files());
        }
        finally { other.Kill(); other.WaitForExit(); CloseHandle(started.Thread); CloseHandle(started.Process); }
    }

    private static string NodeOnPath() =>
        Environment.GetEnvironmentVariable("PATH")!.Split(Path.PathSeparator).Select(dir => Path.Combine(dir.Trim('"'), "node.exe")).First(File.Exists);

    [StructLayout(LayoutKind.Sequential)]
    private struct StartupInfo
    {
        public int Size;
        public nint Reserved, Desktop, Title;
        public int X, Y, XSize, YSize, XCountChars, YCountChars, FillAttribute, Flags;
        public short ShowWindow, Reserved2Size;
        public nint Reserved2, Input, Output, Error;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct ProcessInformation
    {
        public nint Process, Thread;
        public int ProcessId, ThreadId;
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, EntryPoint = "CreateProcessW")]
    private static extern bool CreateProcess(string program, string? command, nint processSecurity, nint threadSecurity, bool inherit, uint flags, nint environment, string? directory, ref StartupInfo startup, out ProcessInformation started);

    [DllImport("kernel32.dll")]
    private static extern bool CloseHandle(nint handle);
}
