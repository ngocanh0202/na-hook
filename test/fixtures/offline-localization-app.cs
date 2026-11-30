using System;
using System.IO;
using System.Reflection;

internal static class OfflineLocalizationApp
{
    private static void Main()
    {
        string folder = AppDomain.CurrentDomain.BaseDirectory;
        string pluginPath = Path.Combine(folder, "OfflineLocalizationAdapter.dll");
        if (!File.Exists(pluginPath)) { Console.WriteLine("Hello"); return; }
        Assembly plugin = Assembly.LoadFrom(pluginPath);
        Type adapter = plugin.GetType("OfflineLocalizationAdapter", true);
        Console.WriteLine(adapter.GetMethod("Translate").Invoke(null, new object[] { folder }));
    }
}
