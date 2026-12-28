using System.Net;
using System.Security.Cryptography;
using System.Text;
using NaHook.Studio.Core;

namespace NaHook.Studio.Core.Tests;

public sealed class UpdatesViewModelTests : IDisposable
{
    private const string Files = "https://github.com/ngocanh0202/na-hook/releases/download/v1.2.0/";
    private const string Setup = "NaHookStudio-Setup-1.2.0.exe";
    private static readonly byte[] Program = Encoding.UTF8.GetBytes(new string('x', 300_000));

    private readonly string _folder = Path.Combine(Directory.CreateTempSubdirectory("na-hook-updates-").FullName, "updates");
    private readonly GitHub _web = new();
    private readonly Clock _clock = new();

    public void Dispose() => Directory.Delete(Path.GetDirectoryName(_folder)!, recursive: true);

    private UpdatesViewModel View(string current = "1.1.0+abc") => new(new HttpClient(_web), _folder, current, time: _clock);

    private string[] Saved() => [.. Directory.GetFiles(_folder).Select(file => Path.GetFileName(file)).Order(StringComparer.Ordinal)];

    [Theory]
    [InlineData("1.1.0+abc", true)]
    [InlineData("1.10.0", false)]   // numbers, not text
    [InlineData("1.2.0+abc", false)]
    [InlineData("1.3.0", false)]
    public async Task Offers_only_a_newer_version(string current, bool offered)
    {
        var view = View(current);
        await view.CheckAsync();
        Assert.Equal(offered ? "1.2.0" : null, view.Available?.Version);
        Assert.Equal(offered ? null : Text.T("Update_None"), view.Message);
        Assert.Null(view.Problem);
    }

    [Fact]
    public async Task Asks_at_most_once_a_day_by_itself()
    {
        await View().CheckDailyAsync();
        _clock.Now += TimeSpan.FromHours(23);
        await View().CheckDailyAsync();
        Assert.Equal(1, _web.Asked);
        _clock.Now += TimeSpan.FromHours(2);
        await View().CheckDailyAsync();
        Assert.Equal(2, _web.Asked);
    }

    [Fact]
    public async Task A_known_update_is_still_offered_after_a_restart_until_it_is_installed()
    {
        await View().CheckDailyAsync();
        Assert.Equal("1.2.0", View().Available?.Version);
        Assert.Null(View("1.2.0").Available);
    }

    [Fact]
    public async Task Turned_off_it_asks_only_when_told_to()
    {
        View().SetAuto(false);
        var view = View();
        Assert.False(view.Auto);
        await view.CheckDailyAsync();
        Assert.Equal(0, _web.Asked);
        await view.CheckAsync();
        Assert.NotNull(view.Available);
        Assert.False(View().Auto);
    }

    [Fact]
    public async Task Offline_the_daily_check_stays_silent_and_is_tried_again()
    {
        _web.Offline = true;
        var view = View();
        await view.CheckDailyAsync();
        Assert.Null(view.Problem);
        await view.CheckAsync();
        Assert.Equal("UPDATE_CHECK", view.Problem?.Code);
        _web.Offline = false;
        await view.CheckDailyAsync();
        Assert.NotNull(view.Available);
        Assert.Null(view.Problem);
    }

    [Fact]
    public async Task A_release_whose_installer_is_still_being_built_is_asked_about_again()
    {
        var all = _web.Assets;
        _web.Assets = ["na-hook.zip", Setup];
        var view = View();
        await view.CheckDailyAsync();
        Assert.Null(view.Available);
        _web.Assets = all;
        await view.CheckDailyAsync();
        Assert.NotNull(view.Available);
    }

    [Theory]
    [InlineData("https://example.com/v1.2.0/")]
    [InlineData("http://github.com/ngocanh0202/na-hook/releases/download/v1.2.0/")]
    [InlineData("https://github.com/someone/na-hook/releases/download/v1.2.0/")]
    public async Task Files_from_anywhere_else_are_not_offered(string address)
    {
        _web.Address = address;
        var view = View();
        await view.CheckAsync();
        Assert.Null(view.Available);
    }

    [Theory]
    [InlineData("{")]
    [InlineData("[]")]
    [InlineData("{\"tag_name\":5}")]
    [InlineData("{\"tag_name\":\"nightly\",\"assets\":[]}")]
    public async Task An_answer_it_cannot_read_is_a_failed_check(string reply)
    {
        _web.Reply = reply;
        var view = View();
        await view.CheckAsync();
        Assert.Null(view.Available);
        Assert.Equal("UPDATE_CHECK", view.Problem?.Code);
    }

    [Fact]
    public async Task Downloads_the_installer_and_compares_its_hash()
    {
        var view = View();
        await view.CheckAsync();
        var percents = new List<int>();
        view.Changed += () => percents.Add(view.Percent);
        await view.DownloadAsync();
        Assert.Null(view.Problem);
        Assert.Equal(UpdateState.Ready, view.State);
        Assert.Equal(Program, File.ReadAllBytes(view.Installer!));
        Assert.Equal(100, percents[^1]);
        Assert.Equal(percents.Order(), percents);
        Assert.Equal([Setup, "state.json"], Saved());
    }

    [Theory]
    [InlineData("0000000000000000000000000000000000000000000000000000000000000000  " + Setup)]
    [InlineData("not a hash")]
    [InlineData("")]
    public async Task An_installer_with_another_hash_is_thrown_away(string checksum)
    {
        _web.Checksum = checksum;
        var view = View();
        await view.CheckAsync();
        await view.DownloadAsync();
        Assert.Equal("UPDATE_HASH", view.Problem?.Code);
        Assert.Null(view.Installer);
        Assert.Equal(UpdateState.Idle, view.State);
        Assert.Equal(["state.json"], Saved());
    }

    [Fact]
    public async Task A_download_can_be_cancelled_and_started_again()
    {
        var view = View();
        await view.CheckAsync();
        _web.Held = new TaskCompletionSource();
        var download = view.DownloadAsync();
        await _web.Reached.Task.WaitAsync(TimeSpan.FromSeconds(10));
        Assert.Equal(UpdateState.Downloading, view.State);
        view.Cancel();
        await download.WaitAsync(TimeSpan.FromSeconds(10));
        Assert.Equal((UpdateState.Idle, null, null), (view.State, view.Problem, view.Installer));
        Assert.Equal(["state.json"], Saved());
        _web.Held = null;
        await view.DownloadAsync();
        Assert.Equal(UpdateState.Ready, view.State);
    }

    [Fact]
    public async Task A_broken_download_can_be_tried_again()
    {
        var view = View();
        await view.CheckAsync();
        _web.Offline = true;
        await view.DownloadAsync();
        Assert.Equal(("UPDATE_DOWNLOAD", UpdateState.Idle), (view.Problem?.Code, view.State));
        _web.Offline = false;
        await view.DownloadAsync();
        Assert.Equal((null, UpdateState.Ready), (view.Problem, view.State));
    }

    [Fact]
    public async Task The_next_start_removes_the_used_installer()
    {
        var view = View();
        await view.CheckAsync();
        await view.DownloadAsync();
        File.WriteAllText(Path.Combine(_folder, Setup + ".part"), "x");
        _ = View("1.2.0");
        Assert.Equal(["state.json"], Saved());
    }

    [Theory]
    [InlineData("{\"Auto\":")]
    [InlineData("{\"Known\":{\"Version\":\"1.2.0\"}}")]
    public async Task Damaged_settings_count_as_new_ones(string saved)
    {
        Directory.CreateDirectory(_folder);
        File.WriteAllText(Path.Combine(_folder, "state.json"), saved);
        var view = View();
        Assert.True(view.Auto);
        await view.CheckDailyAsync();
        Assert.NotNull(view.Available);
    }

    [Theory]
    [InlineData("UPDATE_CHECK")]
    [InlineData("UPDATE_DOWNLOAD")]
    [InlineData("UPDATE_HASH")]
    [InlineData("UPDATE_START")]
    public void Every_problem_has_text(string code) => Assert.NotEqual(Text.T("Error_Unknown"), ErrorText.For(code));

    private sealed class Clock : TimeProvider
    {
        public DateTimeOffset Now = new(2026, 12, 28, 8, 0, 0, TimeSpan.Zero);
        public override DateTimeOffset GetUtcNow() => Now;
    }

    /// <summary>Answers as GitHub does for one release.</summary>
    private sealed class GitHub : HttpMessageHandler
    {
        public string[] Assets = ["na-hook.zip", Setup, Setup + ".sha256"];
        public string Address = Files;
        public string Checksum = Convert.ToHexStringLower(SHA256.HashData(Program)) + "  " + Setup + "\r\n";
        public string? Reply;
        public bool Offline;
        public int Asked;
        /// <summary>When set, the installer stops halfway until it is cancelled.</summary>
        public TaskCompletionSource? Held;
        public readonly TaskCompletionSource Reached = new(TaskCreationOptions.RunContinuationsAsynchronously);

        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            if (Offline) throw new HttpRequestException("offline");
            Assert.NotEmpty(request.Headers.UserAgent);   // GitHub refuses requests without one
            HttpContent content;
            if (request.RequestUri!.AbsoluteUri == "https://api.github.com/repos/ngocanh0202/na-hook/releases/latest")
            {
                Asked++;
                content = new StringContent(Reply ?? System.Text.Json.JsonSerializer.Serialize(new
                {
                    tag_name = "v1.2.0",
                    assets = Assets.Select(name => new { name, size = name == Setup ? Program.Length : 90, browser_download_url = Address + name }),
                }));
            }
            else if (request.RequestUri.AbsoluteUri == Files + Setup + ".sha256") content = new StringContent(Checksum);
            else if (request.RequestUri.AbsoluteUri == Files + Setup) content = Held is null ? new ByteArrayContent(Program) : new StreamContent(new Stalled(this));
            else return Task.FromResult(new HttpResponseMessage(HttpStatusCode.NotFound));
            return Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK) { Content = content });
        }

        private sealed class Stalled(GitHub web) : MemoryStream(Program)
        {
            public override async ValueTask<int> ReadAsync(Memory<byte> buffer, CancellationToken ct = default)
            {
                if (Position == 0) return Read(buffer.Span[..1000]);
                web.Reached.TrySetResult();
                await web.Held!.Task.WaitAsync(ct);
                return 0;
            }
        }
    }
}
