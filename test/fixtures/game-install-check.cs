using System;
using System.IO;
using System.Reflection;

// Execute the transaction embedded in the actual installer without opening WinForms.
internal static class GameInstallCheck
{
    public static void Main(string[] args)
    {
        var assembly = Assembly.LoadFrom(args[1]);
        var manifest = assembly.GetType("NaHook.Installer.ReleaseManifest", true);
        var transaction = assembly.GetType("NaHook.Installer.InstallTransaction", true);
        using (var reader = new StreamReader(assembly.GetManifestResourceStream("manifest.json")))
        {
            var release = manifest.GetMethod("Parse").Invoke(null, new object[] { reader.ReadToEnd() });
            Func<string, Stream> open = assembly.GetManifestResourceStream;
            var instance = Activator.CreateInstance(transaction, args[2], release, open, args[3]);
            var method = args[0] == "install" ? "Install" : "Uninstall";
            try { Console.WriteLine(transaction.GetMethod(method).Invoke(instance, null)); }
            catch (TargetInvocationException error)
            {
                Console.Error.WriteLine(error.InnerException);
                Environment.ExitCode = 1;
            }
        }
    }
}
