using System.Collections.Concurrent;
using System.Text.Json;

namespace NaHook.Studio.Core;

public enum ServerState { Starting, Ready, Restarting, Failed }

/// <summary>na-hook's app-server, as the rest of the app sees it.</summary>
public interface INaHook
{
    Task<T> CallAsync<T>(string method, object? args = null, CancellationToken ct = default);

    /// <summary>An event name and its data. Raised on a background thread.</summary>
    event Action<string, JsonElement>? Event;

    event Action<ServerState>? StateChanged;
}

/// <summary>JSON lines over one pair of streams. Ends when the reader ends.</summary>
public sealed class NaHookClient : INaHook
{
    private readonly ConcurrentDictionary<long, TaskCompletionSource<JsonElement>> _pending = new();
    private readonly SemaphoreSlim _writing = new(1, 1);
    private readonly TextWriter _output;
    private volatile bool _ended;
    private long _lastId;

    public NaHookClient(TextReader input, TextWriter output)
    {
        _output = output;
        Completion = Task.Run(() => ReadAsync(input));
    }

    public event Action<string, JsonElement>? Event;
    public event Action<ServerState>? StateChanged;

    /// <summary>Completes when the other side closes; every waiting call has failed by then.</summary>
    public Task Completion { get; }

    public async Task<T> CallAsync<T>(string method, object? args = null, CancellationToken ct = default)
    {
        var id = Interlocked.Increment(ref _lastId);
        var waiting = new TaskCompletionSource<JsonElement>(TaskCreationOptions.RunContinuationsAsynchronously);
        _pending[id] = waiting;
        try
        {
            if (_ended) throw Stopped();
            var line = JsonSerializer.Serialize(new { id, method, @params = args ?? new { } }, Wire.Write);
            await _writing.WaitAsync(ct).ConfigureAwait(false);
            try
            {
                await _output.WriteAsync(line + "\n").ConfigureAwait(false);
                await _output.FlushAsync(ct).ConfigureAwait(false);
            }
            catch (Exception error) when (error is IOException or ObjectDisposedException) { throw Stopped(); }
            finally { _writing.Release(); }
            var result = await waiting.Task.WaitAsync(ct).ConfigureAwait(false);
            return result.ValueKind == JsonValueKind.Null ? default! : result.To<T>();
        }
        finally { _pending.TryRemove(id, out _); }
    }

    private static NaHookException Stopped() => new(NaHookException.ServerStopped, "na-hook stopped");

    private async Task ReadAsync(TextReader input)
    {
        try
        {
            while (await input.ReadLineAsync().ConfigureAwait(false) is { } line)
            {
                try { Receive(line); }
                catch (JsonException) { /* not a protocol line */ }
            }
        }
        catch (Exception error) when (error is IOException or ObjectDisposedException) { /* closed */ }
        _ended = true;
        foreach (var waiting in _pending.Values) waiting.TrySetException(Stopped());
        StateChanged?.Invoke(ServerState.Failed);
    }

    private void Receive(string line)
    {
        using var document = JsonDocument.Parse(line);
        var message = document.RootElement;
        if (message.ValueKind != JsonValueKind.Object) return;
        if (message.TryGetProperty("event", out var name))
        {
            Event?.Invoke(name.GetString()!, message.GetProperty("data").Clone());
            return;
        }
        if (!message.TryGetProperty("id", out var id) || !id.TryGetInt64(out var number) || !_pending.TryGetValue(number, out var waiting)) return;
        if (message.TryGetProperty("error", out var error))
        {
            waiting.TrySetException(new NaHookException(error.GetProperty("code").GetString()!, error.GetProperty("message").GetString() ?? "",
                error.TryGetProperty("details", out var details) ? details.GetRawText() : null));
        }
        else waiting.TrySetResult(message.GetProperty("result").Clone());
    }
}
