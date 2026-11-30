using System.IO;

public static class OfflineLocalizationAdapter
{
    public static string Translate(string folder)
    {
        string table = Path.Combine(folder, "na-hook-translations.tsv");
        if (!File.Exists(table)) table = Path.Combine(folder, "translations.tsv");
        if (!File.Exists(table)) return "Hello";
        foreach (string line in File.ReadLines(table))
        {
            string[] columns = line.Split(new[] { '\t' }, 2);
            if (columns.Length == 2 && columns[0] == "Hello") return columns[1];
        }
        return "Hello";
    }
}
