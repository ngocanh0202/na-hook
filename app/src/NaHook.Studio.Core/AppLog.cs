namespace NaHook.Studio.Core;

/// <summary>One text file per day; files older than seven days are removed. Never pass translations, keys or config content.</summary>
public sealed class AppLog
{
    private const int Days = 7;
    private readonly Lock _gate = new();

    public AppLog(string folder)
    {
        Folder = folder;
        Directory.CreateDirectory(folder);
        foreach (var file in Directory.GetFiles(folder, "studio-*.log"))
        {
            if (File.GetLastWriteTimeUtc(file) < DateTime.UtcNow.AddDays(-Days)) try { File.Delete(file); } catch (IOException) { }
        }
    }

    public string Folder { get; }

    public static string DefaultFolder => Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "na-hook-studio", "logs");

    public void Write(string line)
    {
        lock (_gate)
        {
            try { File.AppendAllText(Path.Combine(Folder, $"studio-{DateTime.Now:yyyyMMdd}.log"), $"{DateTime.Now:HH:mm:ss} {line}{Environment.NewLine}"); }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException) { /* the app works without a log */ }
        }
    }
}
