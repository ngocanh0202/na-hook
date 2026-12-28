using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace NaHook.Studio.Core;

public enum UpdateState { Idle, Checking, Downloading, Ready }

/// <summary>A newer version, and where its installer and that file's SHA-256 are.</summary>
public sealed record UpdateRelease(string Version, string Installer, string Checksum, long Size);

/// <summary>
/// Asks GitHub for a newer version, at most once a day by itself, and downloads its installer when told to.
/// Sends nothing about the user or their projects. It does not start the installer: the app has to close first.
/// </summary>
public sealed class UpdatesViewModel : LiveModel
{
    private const string Latest = "https://api.github.com/repos/ngocanh0202/na-hook/releases/latest";
    private const string Files = "https://github.com/ngocanh0202/na-hook/releases/download/";
    public const string Releases = "https://github.com/ngocanh0202/na-hook/releases/tag/v";

    private readonly HttpClient _http;
    private readonly string _folder;
    private readonly Version? _current;
    private readonly AppLog? _log;
    private readonly TimeProvider _time;
    private readonly Lock _gate = new();
    private Saved _saved;
    private CancellationTokenSource? _download;

    /// <param name="folder">Of its own: installers in it are removed at the start.</param>
    /// <param name="current">The app's version; "+commit" at its end is ignored.</param>
    public UpdatesViewModel(HttpClient http, string folder, string current, AppLog? log = null, TimeProvider? time = null)
    {
        (_http, _folder, _current, _log, _time) = (http, folder, Parse(current), log, time ?? TimeProvider.System);
        _http.DefaultRequestHeaders.UserAgent.ParseAdd("na-hook-studio");   // GitHub refuses requests without one
        _saved = Load();
        if (_saved.Known is { } known && Offered(known)) Available = known;
        if (!Directory.Exists(folder)) return;
        foreach (var file in Directory.GetFiles(folder).Where(file => Path.GetExtension(file) is ".exe" or ".part")) Delete(file);
    }

    public UpdateState State { get; private set; }

    public UpdateRelease? Available { get; private set; }

    /// <summary>How much of the installer is here.</summary>
    public int Percent { get; private set; }

    /// <summary>The downloaded installer, its hash compared; null until State is Ready.</summary>
    public string? Installer { get; private set; }

    /// <summary>What the last check that someone asked for found, when it is not an update.</summary>
    public string? Message { get; private set; }

    /// <summary>Whether to ask by itself.</summary>
    public bool Auto => _saved.Auto;

    public void SetAuto(bool auto)
    {
        Save(_saved with { Auto = auto });
        Notify();
    }

    /// <summary>Someone asked: always look, and say what came out of it.</summary>
    public async Task CheckAsync()
    {
        if (!Begin(UpdateState.Checking)) return;
        await TryAsync(AskAsync).ConfigureAwait(false);
        if (Problem is null && Available is null) Message = Text.T("Update_None");
        End();
    }

    /// <summary>Look when the last answer is a day old. A failure is only logged; call it again later.</summary>
    public async Task CheckDailyAsync()
    {
        if (!Auto || _time.GetUtcNow() - _saved.Checked < TimeSpan.FromDays(1) || !Begin(UpdateState.Checking)) return;
        try { await AskAsync().ConfigureAwait(false); }
        catch (NaHookException error) { _log?.Write("update check: " + error.Message); }
        End();
    }

    public async Task DownloadAsync()
    {
        if (Available is not { } release || !Begin(UpdateState.Downloading)) return;
        using var cancel = _download = new CancellationTokenSource();
        await TryAsync(() => FetchAsync(release, cancel.Token)).ConfigureAwait(false);
        _download = null;
        End(Installer is null ? UpdateState.Idle : UpdateState.Ready);
    }

    public void Cancel()
    {
        try { _download?.Cancel(); } catch (ObjectDisposedException) { /* it just ended */ }
    }

    /// <summary>The installer could not be started: it may have been removed, so it is downloaded again.</summary>
    public void InstallFailed(string reason)
    {
        Problem = Problem.From(new NaHookException("UPDATE_START", reason));
        Installer = null;
        End();
    }

    private bool Begin(UpdateState state)
    {
        lock (_gate)
        {
            if (State != UpdateState.Idle) return false;
            State = state;
        }
        (Problem, Message, Percent) = (null, null, 0);
        Notify();
        return true;
    }

    private void End(UpdateState state = UpdateState.Idle)
    {
        lock (_gate) State = state;
        Notify();
    }

    private async Task AskAsync()
    {
        try
        {
            var release = JsonSerializer.Deserialize<Release>(await _http.GetStringAsync(Latest).ConfigureAwait(false));
            if (Parse(release?.Tag) is not { } version) throw new JsonException("no version: " + release?.Tag);
            UpdateRelease? found = null;
            if (_current is not null && version > _current)
            {
                var name = $"NaHookStudio-Setup-{version}.exe";
                var installer = release!.Assets?.FirstOrDefault(asset => asset.Name == name);
                var checksum = release.Assets?.FirstOrDefault(asset => asset.Name == name + ".sha256");
                // The installer is attached some minutes after the release appears: ask again soon.
                if (installer?.Address is null || checksum?.Address is null) { Available = null; return; }
                found = new(version.ToString(), installer.Address, checksum.Address, installer.Size);
                if (!Offered(found)) throw new JsonException("files from elsewhere: " + installer.Address);
            }
            Available = found;
            Save(_saved with { Checked = _time.GetUtcNow(), Known = found });
        }
        catch (Exception error) when (error is HttpRequestException or IOException or OperationCanceledException or JsonException)
        {
            throw new NaHookException("UPDATE_CHECK", error.Message);
        }
    }

    private async Task FetchAsync(UpdateRelease release, CancellationToken ct)
    {
        var file = Path.Combine(_folder, $"NaHookStudio-Setup-{release.Version}.exe");
        var part = file + ".part";
        try
        {
            Directory.CreateDirectory(_folder);
            var expected = (await _http.GetStringAsync(release.Checksum, ct).ConfigureAwait(false)).Split((char[]?)null, 2, StringSplitOptions.RemoveEmptyEntries).FirstOrDefault();
            var actual = await SaveAsync(release, part, ct).ConfigureAwait(false);
            if (!string.Equals(actual, expected, StringComparison.OrdinalIgnoreCase)) throw new NaHookException("UPDATE_HASH", $"SHA-256 {actual}, expected {expected}");
            File.Move(part, file, overwrite: true);
            (Percent, Installer) = (100, file);
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested) { /* as asked */ }
        catch (Exception error) when (error is HttpRequestException or IOException or UnauthorizedAccessException or OperationCanceledException)
        {
            throw new NaHookException("UPDATE_DOWNLOAD", error.Message);
        }
        finally { Delete(part); }
    }

    /// <summary>Returns the SHA-256 of what was written.</summary>
    private async Task<string> SaveAsync(UpdateRelease release, string part, CancellationToken ct)
    {
        using var response = await _http.GetAsync(release.Installer, HttpCompletionOption.ResponseHeadersRead, ct).ConfigureAwait(false);
        response.EnsureSuccessStatusCode();
        using var hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
        await using var from = await response.Content.ReadAsStreamAsync(ct).ConfigureAwait(false);
        await using var to = File.Create(part);
        var buffer = new byte[81920];
        long done = 0;
        for (int read; (read = await from.ReadAsync(buffer, ct).ConfigureAwait(false)) > 0;)
        {
            hash.AppendData(buffer, 0, read);
            await to.WriteAsync(buffer.AsMemory(0, read), ct).ConfigureAwait(false);
            done += read;
            var percent = release.Size > 0 ? (int)Math.Min(99, done * 100 / release.Size) : 0;
            if (percent == Percent) continue;
            Percent = percent;
            Notify();
        }
        return Convert.ToHexStringLower(hash.GetHashAndReset());
    }

    private bool Offered(UpdateRelease release) => Parse(release.Version) > _current
        && release.Installer?.StartsWith(Files, StringComparison.Ordinal) == true && release.Checksum?.StartsWith(Files, StringComparison.Ordinal) == true;

    private static Version? Parse(string? text) => Version.TryParse(text?.TrimStart('v').Split('+', '-')[0], out var version) ? version : null;

    private string SavedFile => Path.Combine(_folder, "state.json");

    private Saved Load()
    {
        try { return JsonSerializer.Deserialize<Saved>(File.ReadAllText(SavedFile)) ?? new(); }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or JsonException) { return new(); }
    }

    private void Save(Saved saved)
    {
        _saved = saved;
        try
        {
            Directory.CreateDirectory(_folder);
            File.WriteAllText(SavedFile, JsonSerializer.Serialize(saved));
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException) { _log?.Write("update settings: " + error.GetType().Name); }
    }

    private static void Delete(string file)
    {
        try { File.Delete(file); }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException) { /* the installer is just ending: next time */ }
    }

    private sealed record Saved(bool Auto = true, DateTimeOffset Checked = default, UpdateRelease? Known = null);

    private sealed record Release([property: JsonPropertyName("tag_name")] string? Tag, [property: JsonPropertyName("assets")] List<Asset>? Assets);

    private sealed record Asset([property: JsonPropertyName("name")] string? Name, [property: JsonPropertyName("size")] long Size, [property: JsonPropertyName("browser_download_url")] string? Address);
}
