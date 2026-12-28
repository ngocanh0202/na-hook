using System.Collections.Concurrent;
using System.Text.Json;
using NaHook.Studio.Core;

namespace NaHook.Studio.Core.Tests;

/// <summary>Real processes: small Node scripts, and na-hook's own app-server with a temporary home.</summary>
public sealed class NaHookProcessTests : IDisposable
{
    private readonly string _temp = Directory.CreateTempSubdirectory("na-hook-studio-").FullName;

    public void Dispose() => Directory.Delete(_temp, recursive: true);

    /// <summary>A server that answers hello, exits on "die", and writes each request to a file.</summary>
    private NaHookLaunch Fake(int protocol = 1)
    {
        var script = Path.Combine(_temp, "fake server.js");
        File.WriteAllText(script, $$"""
            const fs = require("fs"), log = __dirname + "/requests.txt";
            require("readline").createInterface({ input: process.stdin }).on("line", line => {
              const { id, method } = JSON.parse(line);
              fs.appendFileSync(log, method + "\n");
              if (method === "die") process.exit(1);
              console.log(JSON.stringify({ id, result: method === "hello" ? { protocol: {{protocol}}, version: "1.2.3" } : process.pid }));
            }).on("close", () => process.exit(0));
            """);
        return new("node", [script], _temp, ["node", "mcp.js"]);
    }

    private string[] Requests() => File.ReadAllLines(Path.Combine(_temp, "requests.txt"));

    private static async Task Until(Func<bool> done)
    {
        for (var i = 0; !done(); i++) { Assert.True(i < 400, "timed out"); await Task.Delay(25); }
    }

    [Fact]
    public async Task A_stopped_server_restarts_once_then_reports_Failed_and_can_be_retried()
    {
        await using var server = new NaHookProcess(() => Fake());
        var states = new ConcurrentQueue<ServerState>();
        server.StateChanged += states.Enqueue;
        await server.StartAsync();
        Assert.Equal("1.2.3", server.Version);
        var pid = await server.CallAsync<int>("pid");

        await Assert.ThrowsAsync<NaHookException>(() => server.CallAsync<int>("die"));
        await Until(() => states.Count(state => state == ServerState.Ready) == 2);
        Assert.NotEqual(pid, await server.CallAsync<int>("pid"));
        Assert.Single(Requests(), "die");   // never sent again

        await Assert.ThrowsAsync<NaHookException>(() => server.CallAsync<int>("die"));
        await Until(() => server.State == ServerState.Failed);
        Assert.Equal([ServerState.Starting, ServerState.Ready, ServerState.Restarting, ServerState.Ready, ServerState.Failed], states);
        Assert.Equal(NaHookException.ServerStopped, (await Assert.ThrowsAsync<NaHookException>(() => server.CallAsync<int>("pid"))).Code);

        await server.RetryAsync();
        Assert.Equal(ServerState.Ready, server.State);
        Assert.True(await server.CallAsync<int>("pid") > 0);
    }

    [Fact]
    public async Task A_server_that_ran_long_enough_may_restart_again()
    {
        await using var server = new NaHookProcess(() => Fake()) { StableAfter = TimeSpan.Zero };
        await server.StartAsync();
        for (var i = 0; i < 3; i++)
        {
            await Assert.ThrowsAsync<NaHookException>(() => server.CallAsync<int>("die"));
            await Until(() => server.State != ServerState.Ready);
            await Until(() => server.State == ServerState.Ready);
        }
    }

    [Fact]
    public async Task A_server_that_stops_right_after_hello_is_never_taken_as_ready_for_good()
    {
        for (var i = 0; i < 12; i++)
        {
            var folder = Directory.CreateDirectory(Path.Combine(_temp, "early" + i)).FullName;
            var script = Path.Combine(folder, "early.js");
            // The first one answers and ends at once; the one after it works.
            File.WriteAllText(script, """
                const fs = require("fs"), first = !fs.existsSync(__dirname + "/ran");
                fs.writeFileSync(__dirname + "/ran", "");
                require("readline").createInterface({ input: process.stdin }).on("line", line => {
                  const { id, method } = JSON.parse(line);
                  process.stdout.write(JSON.stringify({ id, result: method === "hello" ? { protocol: 1, version: "1" } : 7 }) + "\n", () => { if (first) process.exit(0); });
                }).on("close", () => process.exit(0));
                """);
            await using var server = new NaHookProcess(() => new("node", [script], folder, ["node"]));
            await server.StartAsync();
            var answer = 0;
            for (var tries = 0; answer != 7 && tries < 100; tries++)
            {
                try { answer = await server.CallAsync<int>("x").WaitAsync(TimeSpan.FromSeconds(10)); }
                catch (NaHookException) { await Task.Delay(20); }
            }
            Assert.Equal((7, ServerState.Ready), (answer, server.State));
        }
    }

    [Fact]
    public async Task A_different_protocol_number_gives_Failed_with_PROTOCOL_MISMATCH()
    {
        await using var server = new NaHookProcess(() => Fake(protocol: 2));
        await server.StartAsync();
        Assert.Equal((ServerState.Failed, NaHookException.ProtocolMismatch), (server.State, server.Failure?.Code));
        Assert.Equal(NaHookException.ProtocolMismatch, (await Assert.ThrowsAsync<NaHookException>(() => server.CallAsync<int>("pid"))).Code);
    }

    [Fact]
    public async Task A_missing_runtime_is_reported()
    {
        await using var server = new NaHookProcess(Path.Combine(_temp, "nothing"));
        await server.StartAsync();
        Assert.Equal("RUNTIME_MISSING", server.Failure?.Code);
        await using var broken = new NaHookProcess(() => new(Path.Combine(_temp, "no.exe"), [], _temp, []));
        await broken.StartAsync();
        Assert.Equal("RUNTIME_MISSING", broken.Failure?.Code);
    }

    [Fact]
    public void Runtime_layout_gives_the_server_and_the_fixed_mcp_command()
    {
        void Put(string path, string text = "") { var file = Path.Combine(_temp, path); Directory.CreateDirectory(Path.GetDirectoryName(file)!); File.WriteAllText(file, text); }
        Put("node/node.exe"); Put("versions/1.2.3/bin/na-hook.js"); Put("current.json", "{\"version\":\"1.2.3\"}");
        var launch = NaHookLaunch.FromRuntime(_temp);
        Assert.Equal([Path.Combine(_temp, "versions", "1.2.3", "bin", "na-hook.js"), "app-server"], launch.Arguments);
        Assert.Equal([Path.Combine(_temp, "node", "node.exe"), Path.Combine(_temp, "mcp.js")], launch.McpCommand);
    }

    [Fact]
    public async Task The_real_app_server_answers_every_kind_of_call_the_app_makes_first()
    {
        var repo = new DirectoryInfo(AppContext.BaseDirectory);
        while (!File.Exists(Path.Combine(repo!.FullName, "bin", "na-hook.js"))) repo = repo.Parent;
        var home = Path.Combine(_temp, "nhà của tôi");
        Directory.CreateDirectory(Path.Combine(home, ".cursor"));
        var game = Directory.CreateDirectory(Path.Combine(_temp, "Trò chơi & bạn")).FullName;
        Directory.CreateDirectory(Path.Combine(game, "data"));
        File.WriteAllText(Path.Combine(game, "data", "System.json"), "{\"gameTitle\":\"Hello\"}");
        await using var server = new NaHookProcess(() => new("node", [Path.Combine(repo.FullName, "bin", "na-hook.js"), "app-server"], _temp, ["node", "mcp.js"])
        {
            Environment = new Dictionary<string, string?>
            {
                ["USERPROFILE"] = home, ["HOME"] = home, ["APPDATA"] = Path.Combine(home, "Roaming"), ["LOCALAPPDATA"] = Path.Combine(home, "Local"),
            },
        });
        await server.StartAsync();
        Assert.Equal(ServerState.Ready, server.State);
        Assert.Empty(await server.CallAsync<List<ProjectItem>>("projects.list"));

        var seen = await server.CallAsync<GameInspection>("projects.inspect", new { gameDir = game });
        Assert.Equal(("rpgmaker", "auto", game), (seen.Engine, seen.Support, seen.GameDir));
        var made = await server.CallAsync<CreatedProject>("projects.create", new { gameDir = game, dir = seen.DefaultDir });
        Assert.True(made.Created);
        Assert.Equal(made.Root, Assert.Single(await server.CallAsync<List<ProjectItem>>("projects.list")).Root);

        var done = new TaskCompletionSource<JobDone>();
        server.Event += (name, data) => { if (name == "job.done") done.TrySetResult(data.Deserialize<JobDone>(new JsonSerializerOptions(JsonSerializerDefaults.Web))!); };
        await server.CallAsync<JobStarted>("jobs.start", new { kind = "extract", root = made.Root });
        Assert.Equal("ok", (await done.Task.WaitAsync(TimeSpan.FromSeconds(30))).Status);
        Assert.Equal(1, (await server.CallAsync<ProjectProgress>("projects.progress", new { root = made.Root })).Total);

        var agents = await server.CallAsync<List<AgentItem>>("agents.list");
        Assert.Equal(("none", true), agents.Where(agent => agent.Id == "cursor").Select(agent => (agent.Status, agent.Detected)).Single());
        Assert.Equal("no-translations", (await server.CallAsync<PackageOptions>("package.options", new { root = made.Root })).Reason);
    }
}
