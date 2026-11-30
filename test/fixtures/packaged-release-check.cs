using System;
using System.Drawing;
using System.IO;
using System.Reflection;
using NaHook.Installer;

internal static class PackagedReleaseCheck
{
    private static int Main(string[] args)
    {
        try
        {
            var assembly = Assembly.LoadFrom(args[1]);
            ReleaseManifest release;
            using (var stream = assembly.GetManifestResourceStream("manifest.json"))
            using (var reader = new StreamReader(stream))
                release = ReleaseManifest.Parse(reader.ReadToEnd());
            var transaction = new InstallTransaction(args[2], release, assembly.GetManifestResourceStream, args[3]);
            if (args[0] == "install")
            {
                var game = Path.Combine(args[2], release.fingerprint.executable.path);
                using (var expected = Icon.ExtractAssociatedIcon(game))
                using (var actual = Icon.ExtractAssociatedIcon(args[1]))
                using (var a = expected.ToBitmap())
                using (var b = actual.ToBitmap())
                {
                    if (a.Width != b.Width || a.Height != b.Height) throw new Exception("installer icon size differs from game icon");
                    for (int y = 0; y < a.Height; y++)
                        for (int x = 0; x < a.Width; x++)
                        {
                            var left = a.GetPixel(x,y);
                            var right = b.GetPixel(x,y);
                            if (left.A == 0 && right.A == 0) continue;
                            if (left.ToArgb() != right.ToArgb()) throw new Exception(String.Format("installer icon differs at {0},{1}: {2} vs {3}", x, y, left, right));
                        }
                }
                Console.WriteLine(transaction.Install());
            }
            else Console.WriteLine(transaction.Uninstall());
            return 0;
        }
        catch (Exception error) { Console.Error.WriteLine(error); return 1; }
    }
}
