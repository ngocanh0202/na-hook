using System.IO.Pipelines;
using System.Text;
using System.Text.Json;
using NaHook.Studio.Core;

namespace NaHook.Studio.Core.Tests;

public sealed class NaHookClientTests : IDisposable
{
    private readonly Pipe _toServer = new(), _toClient = new();
    private readonly StreamReader _requests;
    private readonly StreamWriter _replies;
    private readonly NaHookClient _client;

    public NaHookClientTests()
    {
        var utf8 = new UTF8Encoding(false);
        _requests = new(_toServer.Reader.AsStream(), utf8);
        _replies = new(_toClient.Writer.AsStream(), utf8) { AutoFlush = true };
        _client = new(new StreamReader(_toClient.Reader.AsStream(), utf8), new StreamWriter(_toServer.Writer.AsStream(), utf8));
    }

    public void Dispose() => _replies.Dispose();

    private async Task<JsonElement> NextRequest() => JsonDocument.Parse((await _requests.ReadLineAsync())!).RootElement;

    [Fact]
    public async Task Replies_out_of_order_reach_their_callers()
    {
        var first = _client.CallAsync<string>("a");
        var one = (await NextRequest()).GetProperty("id").GetInt64();
        var second = _client.CallAsync<string>("b");
        var two = (await NextRequest()).GetProperty("id").GetInt64();
        await _replies.WriteLineAsync($"{{\"id\":{two},\"result\":\"second\"}}");
        await _replies.WriteLineAsync("not json");
        await _replies.WriteLineAsync($"{{\"id\":{one},\"result\":\"first\"}}");
        Assert.Equal("first", await first);
        Assert.Equal("second", await second);
    }

    [Fact]
    public async Task Error_reply_becomes_NaHookException_with_code()
    {
        var call = _client.CallAsync<string>("a");
        var id = (await NextRequest()).GetProperty("id").GetInt64();
        await _replies.WriteLineAsync($"{{\"id\":{id},\"error\":{{\"code\":\"PROJECT_EXISTS\",\"message\":\"there\",\"details\":[\"x\"]}}}}");
        var error = await Assert.ThrowsAsync<NaHookException>(() => call);
        Assert.Equal(("PROJECT_EXISTS", "there", "[\"x\"]"), (error.Code, error.Message, error.Details));
    }

    [Fact]
    public async Task Vietnamese_text_round_trips()
    {
        const string path = @"D:\Trò chơi & bạn\Đường";
        var call = _client.CallAsync<CreatedProject>("projects.create", new { gameDir = path, exe = (string?)null });
        var request = await NextRequest();
        Assert.Equal(path, request.GetProperty("params").GetProperty("gameDir").GetString());
        Assert.False(request.GetProperty("params").TryGetProperty("exe", out _));
        await _replies.WriteLineAsync(JsonSerializer.Serialize(new { id = request.GetProperty("id").GetInt64(), result = new { root = path, created = true } }));
        Assert.Equal(new CreatedProject(path, true), await call);
    }

    [Fact]
    public async Task Events_are_raised_and_null_results_are_accepted()
    {
        var seen = new TaskCompletionSource<string>();
        _client.Event += (name, data) => seen.TrySetResult(name + " " + data.GetProperty("root").GetString());
        await _replies.WriteLineAsync("{\"event\":\"project.changed\",\"data\":{\"root\":\"r\"}}");
        Assert.Equal("project.changed r", await seen.Task.WaitAsync(TimeSpan.FromSeconds(5)));
        var call = _client.CallAsync<object?>("projects.hide");
        await _replies.WriteLineAsync($"{{\"id\":{(await NextRequest()).GetProperty("id").GetInt64()},\"result\":null}}");
        Assert.Null(await call);
    }

    [Fact]
    public async Task Pending_calls_fail_with_SERVER_STOPPED_when_the_stream_ends()
    {
        var call = _client.CallAsync<string>("a");
        await NextRequest();
        _replies.Dispose();
        Assert.Equal(NaHookException.ServerStopped, (await Assert.ThrowsAsync<NaHookException>(() => call)).Code);
        await _client.Completion;
        Assert.Equal(NaHookException.ServerStopped, (await Assert.ThrowsAsync<NaHookException>(() => _client.CallAsync<string>("b"))).Code);
    }
}
