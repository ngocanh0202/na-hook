using System.Diagnostics;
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
        var found = Environment.GetEnvironmentVariable("PATH")!.Split(Path.PathSeparator).Select(dir => Path.Combine(dir.Trim('"'), "node.exe")).First(File.Exists);
        Directory.CreateDirectory(Path.Combine(_root, "node"));
        var node = Path.Combine(_root, "node", "node.exe");
        File.Copy(found, node);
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
            RuntimeCleaner.Clean(_root);
            Assert.Equal(["current.json", "versions/1.1.0/a.js"], Files());
        }
        finally { if (!agent.HasExited) { agent.Kill(); agent.WaitForExit(); } }
    }
}
