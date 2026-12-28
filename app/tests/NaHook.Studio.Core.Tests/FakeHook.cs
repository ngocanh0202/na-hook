using System.Collections.Concurrent;
using System.Text.Json;
using NaHook.Studio.Core;

namespace NaHook.Studio.Core.Tests;

/// <summary>Answers calls from a table and records them. Answers and events travel as JSON, like the real ones.</summary>
public sealed class FakeHook : INaHook
{
    public static readonly JsonSerializerOptions Snake = new() { PropertyNamingPolicy = JsonNamingPolicy.SnakeCaseLower };
    private static readonly JsonSerializerOptions Camel = new() { PropertyNamingPolicy = JsonNamingPolicy.CamelCase };
    private readonly Dictionary<string, Func<JsonElement, Task<object?>>> _answers = [];

    public ConcurrentQueue<(string Method, JsonElement Args)> Calls { get; } = new();
    public event Action<string, JsonElement>? Event;
    public event Action<ServerState>? StateChanged;

    public FakeHook On(string method, Func<JsonElement, object?> answer) => OnAsync(method, args => Task.FromResult(answer(args)));
    public FakeHook OnAsync(string method, Func<JsonElement, Task<object?>> answer) { _answers[method] = answer; return this; }

    public void Raise(string name, object data) => Event?.Invoke(name, JsonSerializer.SerializeToElement(data, Snake));
    public void Raise(ServerState state) => StateChanged?.Invoke(state);

    public int Count(string method) => Calls.Count(call => call.Method == method);
    public JsonElement Last(string method) => Calls.Last(call => call.Method == method).Args;

    public async Task<T> CallAsync<T>(string method, object? args = null, CancellationToken ct = default)
    {
        var sent = JsonSerializer.SerializeToElement(args ?? new { }, Camel);
        Calls.Enqueue((method, sent));
        var answer = await _answers[method](sent);
        return answer is null ? default! : JsonSerializer.SerializeToElement(answer, Snake).Deserialize<T>(Snake)!;
    }

    public static GameInspection Game(string engine = "rpgmaker", string support = "auto", string[]? missing = null, string? exe = "Game.exe", string[]? candidates = null, GameCheck[]? checks = null, string dir = @"D:\Game") =>
        new(dir, "Game", engine, support, missing ?? [], null, dir + "-viethoa", exe, candidates ?? ["Game.exe"], checks ?? [], @"C:\tools");
}
