using System.Diagnostics;
using System.Text;
using System.Text.Json;

namespace NaHook.Studio.Core;

/// <summary>How to start the app-server, and the MCP command to register with agents.</summary>
public sealed record NaHookLaunch(string FileName, IReadOnlyList<string> Arguments, string WorkingDirectory, IReadOnlyList<string> McpCommand)
{
    /// <summary>Environment changes for the server; a null value removes the variable.</summary>
    public IReadOnlyDictionary<string, string?> Environment { get; init; } = new Dictionary<string, string?>();

    /// <summary>The layout made by app/build.ps1.</summary>
    public static NaHookLaunch FromRuntime(string runtimeDir)
    {
        runtimeDir = Path.GetFullPath(runtimeDir);
        var node = Path.Combine(runtimeDir, "node", "node.exe");
        try
        {
            using var current = JsonDocument.Parse(File.ReadAllText(Path.Combine(runtimeDir, "current.json")));
            var version = current.RootElement.GetProperty("version").GetString()!;
            var entry = Path.Combine(runtimeDir, "versions", version, "bin", "na-hook.js");
            if (!File.Exists(node) || !File.Exists(entry)) throw new FileNotFoundException(entry);
            return new(node, [entry, "app-server"], runtimeDir, [node, Path.Combine(runtimeDir, "mcp.js")]);
        }
        catch (Exception error) when (error is IOException or JsonException or KeyNotFoundException or InvalidOperationException or UnauthorizedAccessException)
        {
            throw new NaHookException("RUNTIME_MISSING", "The na-hook runtime is missing or damaged: " + runtimeDir);
        }
    }
}

/// <summary>Runs the app-server and starts it again once when it stops by itself.</summary>
public sealed class NaHookProcess(Func<NaHookLaunch> launch, AppLog? log = null) : INaHook, IAsyncDisposable
{
    public const int Protocol = 1;

    private readonly Lock _gate = new();
    private TaskCompletionSource<NaHookClient> _ready = NewReady();
    private Process? _process;
    private bool _restarted;
    private bool _disposed;

    public NaHookProcess(string runtimeDir, AppLog? log = null) : this(() => NaHookLaunch.FromRuntime(runtimeDir), log) { }

    public event Action<string, JsonElement>? Event;
    public event Action<ServerState>? StateChanged;

    public ServerState State { get; private set; } = ServerState.Starting;
    public string? Version { get; private set; }

    /// <summary>Why the state is Failed.</summary>
    public NaHookException? Failure { get; private set; }

    /// <summary>After running this long, a stop counts as the first one again.</summary>
    public TimeSpan StableAfter { get; init; } = TimeSpan.FromSeconds(60);

    public Task StartAsync() => LaunchAsync(ServerState.Starting);

    /// <summary>Start again after a failure.</summary>
    public Task RetryAsync()
    {
        lock (_gate)
        {
            if (State != ServerState.Failed) return Task.CompletedTask;
            _restarted = false;
            _ready = NewReady();
        }
        return LaunchAsync(ServerState.Starting);
    }

    public async Task<T> CallAsync<T>(string method, object? args = null, CancellationToken ct = default)
    {
        Task<NaHookClient> ready;
        lock (_gate) ready = _ready.Task;
        var client = await ready.WaitAsync(ct).ConfigureAwait(false);
        return await client.CallAsync<T>(method, args, ct).ConfigureAwait(false);
    }

    private static TaskCompletionSource<NaHookClient> NewReady()
    {
        var ready = new TaskCompletionSource<NaHookClient>(TaskCreationOptions.RunContinuationsAsynchronously);
        _ = ready.Task.ContinueWith(task => _ = task.Exception, TaskContinuationOptions.OnlyOnFaulted);   // observed: nobody may be waiting
        return ready;
    }

    private async Task LaunchAsync(ServerState state)
    {
        SetState(state);
        Process? process = null;
        try
        {
            process = Start(launch(), out var command);
            var client = new NaHookClient(process.StandardOutput, process.StandardInput);
            client.Event += (name, data) => Event?.Invoke(name, data);
            var started = DateTime.UtcNow;
            _ = client.Completion.ContinueWith(_ => OnStopped(process, started), TaskScheduler.Default);
            var hello = await client.CallAsync<Hello>("hello", new { mcpCommand = command }).ConfigureAwait(false);
            if (hello.Protocol != Protocol)
            {
                Fail(new(NaHookException.ProtocolMismatch, $"protocol {hello.Protocol}, expected {Protocol}"));
                End(process);
                return;
            }
            lock (_gate)
            {
                // It may have stopped right after answering: OnStopped then has started another one, or will.
                if (_process != process || client.Completion.IsCompleted) return;
                Version = hello.Version;
                State = ServerState.Ready;
                _ready.TrySetResult(client);
            }
            StateChanged?.Invoke(ServerState.Ready);
        }
        catch (NaHookException error) when (process is not null && error.Code == NaHookException.ServerStopped) { /* OnStopped decides */ }
        catch (NaHookException error)
        {
            Fail(error);
            if (process is not null) End(process);
        }
        catch (Exception error) when (error is System.ComponentModel.Win32Exception or IOException or InvalidOperationException)
        {
            Fail(new("RUNTIME_MISSING", error.Message));
        }
    }

    private Process Start(NaHookLaunch start, out IReadOnlyList<string> mcpCommand)
    {
        mcpCommand = start.McpCommand;
        var utf8 = new UTF8Encoding(encoderShouldEmitUTF8Identifier: false);
        var info = new ProcessStartInfo(start.FileName, start.Arguments)
        {
            WorkingDirectory = start.WorkingDirectory, UseShellExecute = false, CreateNoWindow = true,
            RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true,
            StandardInputEncoding = utf8, StandardOutputEncoding = utf8, StandardErrorEncoding = utf8,
        };
        foreach (var (name, value) in start.Environment)
        {
            if (value is null) info.Environment.Remove(name); else info.Environment[name] = value;
        }
        var process = new Process { StartInfo = info };
        process.ErrorDataReceived += (_, line) => { if (!string.IsNullOrWhiteSpace(line.Data)) log?.Write(line.Data); };
        lock (_gate)
        {
            ObjectDisposedException.ThrowIf(_disposed, this);
            process.Start();
            _process = process;
        }
        process.BeginErrorReadLine();
        return process;
    }

    private void OnStopped(Process process, DateTime started)
    {
        bool again;
        lock (_gate)
        {
            if (_disposed || _process != process || State == ServerState.Failed) return;
            if (DateTime.UtcNow - started >= StableAfter) _restarted = false;
            again = !_restarted;
            _restarted = true;
            if (_ready.Task.IsCompleted) _ready = NewReady();
        }
        log?.Write(again ? "app-server stopped, starting it again" : "app-server stopped again");
        if (again) _ = LaunchAsync(ServerState.Restarting);
        else Fail(new(NaHookException.ServerStopped, "na-hook stopped twice"));
    }

    private void Fail(NaHookException error)
    {
        TaskCompletionSource<NaHookClient> ready;
        lock (_gate)
        {
            Failure = error;
            if (_ready.Task.IsCompletedSuccessfully) _ready = NewReady();
            ready = _ready;
        }
        log?.Write("failed: " + error.Code);
        SetState(ServerState.Failed);
        ready.TrySetException(error);
    }

    private void SetState(ServerState state)
    {
        lock (_gate) State = state;
        StateChanged?.Invoke(state);
    }

    private static void End(Process process)
    {
        try { process.Kill(entireProcessTree: true); }
        catch (Exception error) when (error is InvalidOperationException or System.ComponentModel.Win32Exception) { /* already gone */ }
    }

    /// <summary>Close the server's input so it stops its workers, and end it only if that takes more than five seconds.</summary>
    public async ValueTask DisposeAsync()
    {
        Process? process;
        lock (_gate)
        {
            if (_disposed) return;
            _disposed = true;
            process = _process;
        }
        if (process is null) return;
        try
        {
            process.StandardInput.Close();
            using var limit = new CancellationTokenSource(TimeSpan.FromSeconds(5));
            await process.WaitForExitAsync(limit.Token).ConfigureAwait(false);
        }
        catch (OperationCanceledException) { End(process); }
        catch (Exception error) when (error is InvalidOperationException or IOException) { /* already gone */ }
        process.Dispose();
    }
}
