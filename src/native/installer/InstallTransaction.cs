using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;
using Microsoft.Win32.SafeHandles;

namespace NaHook.Installer
{
    internal sealed class ReleaseManifest
    {
        public string release_id { get; set; }
        public GameFingerprint fingerprint { get; set; }
        public List<PayloadFile> files { get; set; }

        public static ReleaseManifest Parse(string json)
        {
            var manifest = JsonStorage.Read<ReleaseManifest>(json);
            if (manifest == null || String.IsNullOrWhiteSpace(manifest.release_id) ||
                manifest.fingerprint == null || manifest.fingerprint.executable == null ||
                manifest.files == null || manifest.files.Count == 0)
                throw new InvalidDataException("Invalid release manifest.");
            var game = manifest.fingerprint.executable;
            game.path = SafePath.NormalizeRelative(game.path);
            if (!game.path.EndsWith(".exe", StringComparison.OrdinalIgnoreCase) ||
                (game.bits != 32 && game.bits != 64) || !SafePath.ValidHash(game.sha256))
                throw new InvalidDataException("Invalid game executable fingerprint.");

            var filenames = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            filenames.Add(game.path);
            var resources = new HashSet<string>(StringComparer.Ordinal);
            foreach (var file in manifest.files)
            {
                if (file == null) throw new InvalidDataException("Invalid release payload.");
                file.path = SafePath.NormalizeRelative(file.path);
                if (!filenames.Add(file.path) || !SafePath.ValidHash(file.sha256) ||
                    file.resource == null || !Regex.IsMatch(file.resource, @"\Apayload\.[0-9]+\z") ||
                    !resources.Add(file.resource))
                    throw new InvalidDataException("Invalid release payload: " + file.path);
            }
            foreach (var filename in filenames)
            {
                var parent = Path.GetDirectoryName(filename);
                while (!String.IsNullOrEmpty(parent))
                {
                    if (filenames.Contains(parent)) throw new InvalidDataException("Conflicting release path: " + filename);
                    parent = Path.GetDirectoryName(parent);
                }
            }
            return manifest;
        }
    }

    internal sealed class GameFingerprint
    {
        public GameExecutable executable { get; set; }
    }

    internal sealed class GameExecutable
    {
        public string path { get; set; }
        public string sha256 { get; set; }
        public int bits { get; set; }
    }

    internal sealed class PayloadFile
    {
        public string path { get; set; }
        public string sha256 { get; set; }
        public string resource { get; set; }
    }

    internal sealed class InstallJournal
    {
        public string release { get; set; }
        public string root { get; set; }
        public string phase { get; set; }
        public List<string> owned { get; set; }
        public List<string> directories { get; set; }
        public string pending { get; set; }
        public string stage { get; set; }
        public bool moving { get; set; }
    }

    internal static class JsonStorage
    {
        private static JavaScriptSerializer Serializer()
        {
            return new JavaScriptSerializer { MaxJsonLength = 8 * 1024 * 1024 };
        }

        public static T Read<T>(string text)
        {
            return Serializer().Deserialize<T>(text);
        }

        public static string Write(object value)
        {
            return Serializer().Serialize(value);
        }
    }

    internal static class SafePath
    {
        private static readonly Regex Reserved = new Regex(@"^(CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);

        private const uint AddFile = 0x0002;
        private const uint AddDirectory = 0x0004;
        private const uint Delete = 0x00010000;
        private const uint ShareReadWriteDelete = 0x7;
        private const uint OpenExisting = 3;
        private const uint BackupSemantics = 0x02000000;
        private const uint OpenReparsePoint = 0x00200000;

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern SafeFileHandle CreateFile(string filename, uint access, uint share, IntPtr security,
            uint creation, uint flags, IntPtr template);

        public static bool ValidHash(string value)
        {
            return value != null && Regex.IsMatch(value, @"\A[0-9a-fA-F]{64}\z");
        }

        public static bool Equal(string left, string right)
        {
            return String.Equals(left, right, StringComparison.OrdinalIgnoreCase);
        }

        public static string NormalizeRelative(string value)
        {
            if (String.IsNullOrWhiteSpace(value) || Path.IsPathRooted(value))
                throw new InvalidDataException("A relative release path is required.");
            var parts = value.Replace('/', '\\').Split('\\');
            foreach (var part in parts)
            {
                if (part.Length == 0 || part == "." || part == ".." || part.EndsWith(".") ||
                    part.EndsWith(" ") || part.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0 ||
                    Reserved.IsMatch(part))
                    throw new InvalidDataException("Unsafe release path: " + value);
            }
            return String.Join("\\", parts);
        }

        public static FileAttributes? Attributes(string path)
        {
            try { return File.GetAttributes(path); }
            catch (FileNotFoundException) { return null; }
            catch (DirectoryNotFoundException) { return null; }
        }

        public static void RejectLink(string path)
        {
            var attributes = Attributes(path);
            if (attributes.HasValue && (attributes.Value & FileAttributes.ReparsePoint) != 0)
                throw new IOException("Reparse link is not an install target: " + path);
        }

        public static string DirectoryRoot(string value)
        {
            var root = Path.GetFullPath(value);
            if (!Equal(root, Path.GetPathRoot(root))) root = root.TrimEnd('\\', '/');
            if (!Directory.Exists(root)) throw new DirectoryNotFoundException("Game directory not found: " + root);
            RejectDirectoryLinks(root);
            return root;
        }

        public static void RejectDirectoryLinks(string value)
        {
            for (var dir = new DirectoryInfo(value); dir != null; dir = dir.Parent) RejectLink(dir.FullName);
        }

        public static void CheckDestinationPermission(string target)
        {
            var parent = Path.GetDirectoryName(target);
            var rights = AddFile;
            while (!Directory.Exists(parent))
            {
                if (File.Exists(parent)) throw new IOException("Destination parent already exists as a file: " + parent);
                rights = AddDirectory;
                parent = Path.GetDirectoryName(parent);
            }
            CheckPermission(parent, rights);
        }

        public static void CheckDeletePermission(string target)
        {
            var attributes = Attributes(target);
            if (!attributes.HasValue) return;
            if ((attributes.Value & FileAttributes.ReadOnly) != 0)
                throw new IOException("Installed file is read-only: " + target);
            CheckPermission(target, Delete);
        }

        private static void CheckPermission(string target, uint access)
        {
            // Request access to an existing entry without creating or altering it.
            using (var handle = CreateFile(target, access, ShareReadWriteDelete, IntPtr.Zero,
                OpenExisting, BackupSemantics | OpenReparsePoint, IntPtr.Zero))
                if (handle.IsInvalid) throw new IOException("Cannot access destination: " + target,
                    new Win32Exception(Marshal.GetLastWin32Error()));
        }

        public static string Within(string root, string relative)
        {
            var path = root;
            foreach (var part in NormalizeRelative(relative).Split('\\'))
            {
                path = Path.Combine(path, part);
                RejectLink(path);
            }
            return path;
        }
    }

    internal sealed class InstallTransaction
    {
        private readonly ReleaseManifest manifest;
        private readonly Func<string, Stream> resource;
        private readonly string root;
        private readonly string stateDir;
        private readonly string journalPath;

        public InstallTransaction(string folder, ReleaseManifest release, Func<string, Stream> openResource, string journalBase)
        {
            root = SafePath.DirectoryRoot(folder);
            manifest = release;
            resource = openResource;
            var basePath = Path.GetFullPath(journalBase);
            var gamePrefix = root.TrimEnd('\\') + "\\";
            if (SafePath.Equal(basePath, root) || basePath.StartsWith(gamePrefix, StringComparison.OrdinalIgnoreCase))
                throw new IOException("The install journal must be outside the game.");
            SafePath.RejectDirectoryLinks(basePath);
            Directory.CreateDirectory(basePath);
            SafePath.DirectoryRoot(basePath);
            var key = Hash(new MemoryStream(Encoding.UTF8.GetBytes(root.ToUpperInvariant())));
            stateDir = Path.Combine(basePath, key);
            Directory.CreateDirectory(stateDir);
            SafePath.RejectLink(stateDir);
            journalPath = Path.Combine(stateDir, "journal.json");
        }

        public string Status()
        {
            using (AcquireLock())
            {
                var journal = ReadJournal();
                if (journal == null) return "not_installed";
                return journal.phase == "installed" ? "already_installed" : "interrupted";
            }
        }

        public string Install()
        {
            using (AcquireLock())
            {
                VerifyGame();
                var journal = ReadJournal();
                if (journal != null)
                {
                    if (journal.phase != "installed") throw new IOException("Installation interrupted. Choose uninstall to roll back.");
                    foreach (var file in manifest.files)
                        VerifyHash(SafePath.Within(root, file.path), file.sha256, "Installed file modified or missing: ");
                    return "already_installed";
                }

                foreach (var file in manifest.files)
                {
                    var target = SafePath.Within(root, file.path);
                    if (SafePath.Attributes(target).HasValue) throw new IOException("Destination already exists: " + file.path);
                    SafePath.CheckDestinationPermission(target);
                    using (var stream = Open(file))
                        if (!SafePath.Equal(Hash(stream), file.sha256)) throw new InvalidDataException("Payload checksum mismatch: " + file.path);
                }

                journal = new InstallJournal {
                    root = root, release = manifest.release_id, phase = "installing",
                    owned = new List<string>(), directories = new List<string>()
                };
                Save(journal);
                foreach (var file in manifest.files) Apply(file, journal);
                journal.phase = "installed";
                Save(journal);
                return "installed";
            }
        }

        public string Uninstall()
        {
            using (AcquireLock())
            {
                var journal = ReadJournal();
                if (journal == null) return "not_installed";
                RecoverPending(journal);

                foreach (var relative in journal.owned)
                {
                    var target = SafePath.Within(root, relative);
                    if (SafePath.Attributes(target).HasValue)
                    {
                        VerifyHash(target, FindPayload(relative).sha256, "Installed file modified: ");
                        SafePath.CheckDeletePermission(target);
                    }
                }

                journal.phase = "removing";
                Save(journal);
                for (int i = journal.owned.Count - 1; i >= 0; i--)
                {
                    var relative = journal.owned[i];
                    var target = SafePath.Within(root, relative);
                    if (SafePath.Attributes(target).HasValue)
                    {
                        VerifyHash(target, FindPayload(relative).sha256, "Installed file modified: ");
                        File.Delete(target);
                    }
                    journal.owned.RemoveAt(i);
                    Save(journal);
                }
                for (int i = journal.directories.Count - 1; i >= 0; i--)
                {
                    var directory = SafePath.Within(root, journal.directories[i]);
                    if (Directory.Exists(directory) && !Directory.EnumerateFileSystemEntries(directory).Any())
                        Directory.Delete(directory);
                    journal.directories.RemoveAt(i);
                    Save(journal);
                }
                SafePath.RejectLink(journalPath);
                File.Delete(journalPath);
                return "removed";
            }
        }

        private void VerifyGame()
        {
            var game = manifest.fingerprint.executable;
            var executable = SafePath.Within(root, game.path);
            if (!File.Exists(executable)) throw new IOException("Game executable missing: " + executable);
            using (var reader = new BinaryReader(File.OpenRead(executable)))
            {
                if (!SafePath.Equal(Hash(reader.BaseStream), game.sha256))
                    throw new IOException("Game executable version differs from the release: " + executable);
                reader.BaseStream.Position = 0;
                if (reader.BaseStream.Length < 64 || reader.ReadUInt16() != 0x5a4d)
                    throw new InvalidDataException("Invalid game executable.");
                reader.BaseStream.Position = 60;
                var offset = reader.ReadUInt32();
                if (offset < 64 || (long)offset + 26 > reader.BaseStream.Length)
                    throw new InvalidDataException("Invalid game PE header.");
                reader.BaseStream.Position = offset;
                if (reader.ReadUInt32() != 0x00004550 ||
                    reader.ReadUInt16() != (game.bits == 64 ? 0x8664 : 0x014c))
                    throw new InvalidDataException("Game architecture differs from the release.");
                reader.BaseStream.Position = (long)offset + 24;
                if (reader.ReadUInt16() != (game.bits == 64 ? 0x020b : 0x010b))
                    throw new InvalidDataException("Game PE type differs from the release.");
            }
        }

        private void Apply(PayloadFile file, InstallJournal journal)
        {
            var parent = Path.GetDirectoryName(file.path);
            EnsureParent(parent, journal);
            journal.pending = file.path;
            var name = ".na-hook-" + Guid.NewGuid().ToString("N") + ".tmp";
            journal.stage = String.IsNullOrEmpty(parent) ? name : Path.Combine(parent, name);
            journal.moving = false;
            Save(journal);
            var stage = SafePath.Within(root, journal.stage);
            using (var data = Open(file))
            using (var output = new FileStream(stage, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            {
                data.CopyTo(output);
                output.Flush(true);
            }
            VerifyHash(stage, file.sha256, "Payload checksum mismatch: ");
            journal.moving = true;
            Save(journal);
            File.Move(SafePath.Within(root, journal.stage), SafePath.Within(root, file.path));
            journal.owned.Add(file.path);
            ClearPending(journal);
        }

        private void EnsureParent(string relative, InstallJournal journal)
        {
            if (String.IsNullOrEmpty(relative)) return;
            var target = SafePath.Within(root, relative);
            if (Directory.Exists(target)) return;
            EnsureParent(Path.GetDirectoryName(relative), journal);
            journal.directories.Add(relative);
            Save(journal);
            Directory.CreateDirectory(SafePath.Within(root, relative));
        }

        private void RecoverPending(InstallJournal journal)
        {
            if (journal.pending == null) return;
            var stage = SafePath.Within(root, journal.stage);
            var target = SafePath.Within(root, journal.pending);
            if (SafePath.Attributes(stage).HasValue) File.Delete(stage);
            else if (journal.moving && SafePath.Attributes(target).HasValue)
            {
                VerifyHash(target, FindPayload(journal.pending).sha256, "Interrupted file modified: ");
                journal.owned.Add(journal.pending);
            }
            ClearPending(journal);
        }

        private void ClearPending(InstallJournal journal)
        {
            journal.pending = null;
            journal.stage = null;
            journal.moving = false;
            Save(journal);
        }

        private PayloadFile FindPayload(string relative)
        {
            var file = manifest.files.Find(candidate => SafePath.Equal(candidate.path, relative));
            if (file == null) throw new InvalidDataException("Unknown journal payload: " + relative);
            return file;
        }

        private FileStream AcquireLock()
        {
            SafePath.DirectoryRoot(stateDir);
            var filename = Path.Combine(stateDir, "install.lock");
            SafePath.RejectLink(filename);
            return new FileStream(filename, FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None);
        }

        private InstallJournal ReadJournal()
        {
            SafePath.RejectLink(journalPath);
            if (!File.Exists(journalPath)) return null;
            var journal = JsonStorage.Read<InstallJournal>(File.ReadAllText(journalPath));
            if (journal == null || !SafePath.Equal(journal.root, root) || journal.release != manifest.release_id ||
                journal.owned == null || journal.directories == null ||
                (journal.phase != "installing" && journal.phase != "installed" && journal.phase != "removing"))
                throw new InvalidDataException("Journal belongs to another release or is invalid. Use the original installer.");
            foreach (var entry in journal.owned) FindPayload(SafePath.NormalizeRelative(entry));
            foreach (var relative in journal.directories)
                if (!manifest.files.Any(file => file.path.StartsWith(SafePath.NormalizeRelative(relative) + "\\", StringComparison.OrdinalIgnoreCase)))
                    throw new InvalidDataException("Unknown journal directory: " + relative);
            if (journal.pending != null)
            {
                FindPayload(SafePath.NormalizeRelative(journal.pending));
                journal.stage = SafePath.NormalizeRelative(journal.stage);
                if (!SafePath.Equal(Path.GetDirectoryName(journal.pending), Path.GetDirectoryName(journal.stage)) ||
                    !Regex.IsMatch(Path.GetFileName(journal.stage), @"\A\.na-hook-[a-f0-9]{32}\.tmp\z"))
                    throw new InvalidDataException("Invalid staged file in journal.");
            }
            return journal;
        }

        private void Save(InstallJournal journal)
        {
            var temp = journalPath + "." + Guid.NewGuid().ToString("N") + ".tmp";
            SafePath.RejectLink(journalPath);
            try
            {
                var data = new UTF8Encoding(false).GetBytes(JsonStorage.Write(journal));
                using (var file = new FileStream(temp, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                {
                    file.Write(data, 0, data.Length);
                    file.Flush(true);
                }
                if (File.Exists(journalPath)) File.Replace(temp, journalPath, null);
                else File.Move(temp, journalPath);
            }
            finally { if (File.Exists(temp)) File.Delete(temp); }
        }

        private Stream Open(PayloadFile file)
        {
            var source = resource(file.resource);
            if (source == null) throw new InvalidDataException("Missing payload resource: " + file.resource);
            return source;
        }

        private static void VerifyHash(string file, string expected, string message)
        {
            if (!File.Exists(file)) throw new IOException(message + file);
            using (var stream = File.OpenRead(file))
                if (!SafePath.Equal(Hash(stream), expected)) throw new IOException(message + file);
        }

        private static string Hash(Stream stream)
        {
            using (var hash = SHA256.Create())
                return BitConverter.ToString(hash.ComputeHash(stream)).Replace("-", "").ToLowerInvariant();
        }
    }
}
