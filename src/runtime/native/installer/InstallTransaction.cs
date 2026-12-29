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
    internal static class Text
    {
        public const string DestinationExists = "Tệp đã tồn tại trong thư mục game (exists), không ghi đè: ";
        public const string GameFileMissing = "Thiếu tệp gốc của game cần thay: ";
        public const string GameFileDiffers = "Tệp gốc của game khác với bản Việt hóa này (game đã cập nhật hoặc đã bị mod?): ";
        public const string PayloadMismatch = "Dữ liệu trong gói cài bị hỏng (checksum): ";
        public const string InstalledModified = "Tệp đã cài bị sửa (modified) hoặc mất, không tự gỡ để tránh mất dữ liệu: ";
        public const string InterruptedModified = "Tệp của lần cài bị gián đoạn đã bị sửa (modified): ";
        public const string BackupDamaged = "Bản sao lưu tệp gốc bị hỏng hoặc mất: ";
        public const string JournalInvalid = "Thư mục này đang cài một bản Việt hóa khác. Hãy dùng đúng bộ cài cũ để gỡ trước.";
    }

    internal sealed class ReleaseManifest
    {
        public string game_mode { get; set; }
        public bool test_installer { get; set; }
        public string release_id { get; set; }
        public GameFingerprint fingerprint { get; set; }
        public List<PayloadFile> prerequisites { get; set; }
        public List<PayloadFile> files { get; set; }
        // Files the game itself creates from payload files (e.g. Ren'Py .rpyc); removed on uninstall.
        public List<string> generated { get; set; }

        public static ReleaseManifest Parse(string json)
        {
            var manifest = JsonStorage.Read<ReleaseManifest>(json);
            if (manifest == null || String.IsNullOrWhiteSpace(manifest.release_id) ||
                manifest.fingerprint == null || manifest.fingerprint.executable == null ||
                manifest.files == null || manifest.files.Count == 0)
                throw new InvalidDataException("Gói cài bị hỏng: danh sách tệp không hợp lệ.");
            var game = manifest.fingerprint.executable;
            game.path = SafePath.NormalizeRelative(game.path);
            if (!game.path.EndsWith(".exe", StringComparison.OrdinalIgnoreCase) ||
                (game.bits != 32 && game.bits != 64) || !SafePath.ValidHash(game.sha256))
                throw new InvalidDataException("Gói cài bị hỏng: thông tin tệp chạy game không hợp lệ.");

            var filenames = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            filenames.Add(game.path);
            var resources = new HashSet<string>(StringComparer.Ordinal);
            foreach (var file in manifest.files)
            {
                if (file == null) throw new InvalidDataException("Gói cài bị hỏng: dữ liệu tệp không hợp lệ.");
                file.path = SafePath.NormalizeRelative(file.path);
                if (!filenames.Add(file.path) || !SafePath.ValidHash(file.sha256) ||
                    file.resource == null || !Regex.IsMatch(file.resource, @"\Apayload\.[0-9]+\z") ||
                    !resources.Add(file.resource) ||
                    (file.replace_sha256 != null && !SafePath.ValidHash(file.replace_sha256)))
                    throw new InvalidDataException("Gói cài bị hỏng, tệp không hợp lệ: " + file.path);
            }
            if (manifest.generated == null) manifest.generated = new List<string>();
            for (var i = 0; i < manifest.generated.Count; i++)
            {
                manifest.generated[i] = SafePath.NormalizeRelative(manifest.generated[i]);
                if (!filenames.Add(manifest.generated[i]))
                    throw new InvalidDataException("Gói cài bị hỏng, đường dẫn trùng nhau: " + manifest.generated[i]);
            }
            foreach (var filename in filenames)
            {
                var parent = Path.GetDirectoryName(filename);
                while (!String.IsNullOrEmpty(parent))
                {
                    if (filenames.Contains(parent)) throw new InvalidDataException("Gói cài bị hỏng, đường dẫn trùng nhau: " + filename);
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
        // Set when the payload replaces an existing game file: SHA-256 of the original,
        // which is backed up outside the game and restored on uninstall.
        public string replace_sha256 { get; set; }
    }

    internal sealed class InstallJournal
    {
        public string release { get; set; }
        public string root { get; set; }
        public string phase { get; set; }
        public List<string> owned { get; set; }
        public List<string> directories { get; set; }
        public List<string> backups { get; set; }
        public string pending { get; set; }
        public string stage { get; set; }
        public bool moving { get; set; }
    }

    // What the installed release put in the game, kept beside the journal so that the installer
    // of another release can remove it.
    internal sealed class InstalledRelease
    {
        public string release { get; set; }
        public List<PayloadFile> files { get; set; }
        public List<string> generated { get; set; }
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
                throw new InvalidDataException("Gói cài bị hỏng: thiếu đường dẫn tương đối.");
            var parts = value.Replace('/', '\\').Split('\\');
            foreach (var part in parts)
            {
                if (part.Length == 0 || part == "." || part == ".." || part.EndsWith(".") ||
                    part.EndsWith(" ") || part.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0 ||
                    Reserved.IsMatch(part))
                    throw new InvalidDataException("Gói cài bị hỏng, đường dẫn không an toàn: " + value);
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
                throw new IOException("Không cài vào liên kết thư mục (junction/link): " + path);
        }

        public static string DirectoryRoot(string value)
        {
            var root = Path.GetFullPath(value);
            if (!Equal(root, Path.GetPathRoot(root))) root = root.TrimEnd('\\', '/');
            if (!Directory.Exists(root)) throw new DirectoryNotFoundException("Không tìm thấy thư mục game: " + root);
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
                if (File.Exists(parent)) throw new IOException("Đã có một tệp trùng tên với thư mục cần tạo: " + parent);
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
                throw new IOException("Tệp đã cài đang ở chế độ chỉ đọc (read-only): " + target);
            CheckPermission(target, Delete);
        }

        private static void CheckPermission(string target, uint access)
        {
            // Request access to an existing entry without creating or altering it.
            using (var handle = CreateFile(target, access, ShareReadWriteDelete, IntPtr.Zero,
                OpenExisting, BackupSemantics | OpenReparsePoint, IntPtr.Zero))
                if (handle.IsInvalid) throw new IOException("Không có quyền ghi (access denied), hãy chạy bộ cài với quyền quản trị: " + target,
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
        private readonly string recordPath;
        // The release the journal belongs to; this installer's own unless ReadJournal found another.
        private InstalledRelease installed;

        public InstallTransaction(string folder, ReleaseManifest release, Func<string, Stream> openResource, string journalBase)
        {
            root = SafePath.DirectoryRoot(folder);
            manifest = release;
            resource = openResource;
            var basePath = Path.GetFullPath(journalBase);
            var gamePrefix = root.TrimEnd('\\') + "\\";
            if (SafePath.Equal(basePath, root) || basePath.StartsWith(gamePrefix, StringComparison.OrdinalIgnoreCase))
                throw new IOException("Nhật ký cài đặt phải nằm ngoài thư mục game.");
            SafePath.RejectDirectoryLinks(basePath);
            Directory.CreateDirectory(basePath);
            SafePath.DirectoryRoot(basePath);
            var key = Hash(new MemoryStream(Encoding.UTF8.GetBytes(root.ToUpperInvariant())));
            stateDir = Path.Combine(basePath, key);
            Directory.CreateDirectory(stateDir);
            SafePath.RejectLink(stateDir);
            journalPath = Path.Combine(stateDir, "journal.json");
            recordPath = Path.Combine(stateDir, "installed.json");
            installed = OwnRelease();
        }

        public string Status()
        {
            using (AcquireLock())
            {
                var journal = ReadJournal();
                if (journal == null)
                {
                    VerifyGame();
                    return "not_installed";
                }
                if (journal.phase != "installed") return "interrupted";
                return journal.release == manifest.release_id ? "already_installed" : "other_installed";
            }
        }

        private void CheckOriginals()
        {
            if (manifest.game_mode != "nikke") return;
            if (manifest.prerequisites == null || manifest.prerequisites.Count < 1)
                throw new InvalidDataException("Thiếu thông tin tài nguyên gốc NIKKE.");
            foreach (var file in manifest.prerequisites)
                VerifyHash(SafePath.Within(root, SafePath.NormalizeRelative(file.path)), file.sha256, Text.GameFileDiffers);
        }

        private void RequireClosed()
        {
            if (manifest.game_mode != "nikke") return;
            foreach (var name in new[] { "nikke", "nikke_launcher" })
                if (System.Diagnostics.Process.GetProcessesByName(name).Length != 0)
                    throw new IOException("Hãy đóng NIKKE và launcher trước khi cài hoặc gỡ.");
        }

        public string Install()
        {
            using (AcquireLock())
            {
                RequireClosed();
                VerifyGame();
                var journal = ReadJournal();
                if (journal != null)
                {
                    if (journal.phase != "installed") throw new IOException("Lần cài trước bị gián đoạn. Bấm Gỡ cài đặt để hoàn tác.");
                    if (journal.release == manifest.release_id)
                    {
                        foreach (var file in manifest.files)
                            VerifyHash(SafePath.Within(root, file.path), file.sha256, Text.InstalledModified);
                        return "already_installed";
                    }
                }

                // Everything is checked before the old translation is touched: a refused update leaves it installed.
                CheckOriginals();
                var updating = journal != null;
                var gameUpdated = new List<string>();
                var reused = CheckInstall(journal, gameUpdated);
                if (updating)
                {
                    // These files are the originals of the current game version: the old backups are obsolete.
                    journal.owned.RemoveAll(entry => Contains(gameUpdated, entry));
                    journal.backups.RemoveAll(entry => Contains(gameUpdated, entry));
                    CheckRemoval(journal);
                    Remove(journal);
                    foreach (var relative in gameUpdated)
                        if (File.Exists(BackupPath(relative))) File.Delete(BackupPath(relative));
                }

                installed = OwnRelease();
                Write(recordPath, installed);
                journal = new InstallJournal {
                    root = root, release = manifest.release_id, phase = "installing",
                    owned = new List<string>(), directories = new List<string>(), backups = new List<string>()
                };
                Save(journal);
                foreach (var file in manifest.files)
                {
                    if (reused.Contains(file.path)) continue;
                    if (file.replace_sha256 != null) RequireClosed();
                    Apply(file, journal);
                }
                journal.phase = "installed";
                Save(journal);
                return updating ? "updated" : "installed";
            }
        }

        // Check that every file can be installed, as if the release in the journal (null: none) were already removed.
        // Returns the files that are in place already; gameUpdated receives those the game itself has replaced since.
        private HashSet<string> CheckInstall(InstallJournal journal, List<string> gameUpdated)
        {
            var reused = new HashSet<string>();
            foreach (var file in manifest.files)
            {
                var target = SafePath.Within(root, file.path);
                var old = journal != null && Contains(journal.owned, file.path) ? FindPayload(file.path) : null;
                if (old != null || (journal != null && Contains(installed.generated, file.path)))
                {
                    if (file.replace_sha256 != null && File.Exists(target))
                    {
                        var actual = HashOf(target);
                        if (old != null && SafePath.Equal(actual, file.replace_sha256) && !SafePath.Equal(actual, old.sha256))
                            gameUpdated.Add(file.path);
                    }
                    if (!Contains(gameUpdated, file.path))
                    {
                        // Removing the old release brings this original back, or leaves no file at all.
                        var original = old == null ? null : old.replace_sha256;
                        if (file.replace_sha256 == null && original != null) throw new IOException(Text.DestinationExists + file.path);
                        if (file.replace_sha256 != null && original == null) throw new IOException(Text.GameFileMissing + file.path);
                        if (!SafePath.Equal(file.replace_sha256, original)) throw new IOException(Text.GameFileDiffers + target);
                    }
                    SafePath.CheckDeletePermission(target);
                    SafePath.CheckDestinationPermission(target);
                }
                else if (file.replace_sha256 != null)
                {
                    if (!File.Exists(target)) throw new IOException(Text.GameFileMissing + file.path);
                    VerifyHash(target, file.replace_sha256, Text.GameFileDiffers);
                    SafePath.CheckDeletePermission(target);
                    SafePath.CheckDestinationPermission(target);
                }
                else if (manifest.game_mode == "nikke" && File.Exists(target))
                {
                    VerifyHash(target, file.sha256, Text.GameFileDiffers);
                    reused.Add(file.path);
                }
                else if (SafePath.Attributes(target).HasValue) throw new IOException(Text.DestinationExists + file.path);
                else SafePath.CheckDestinationPermission(target);
                using (var stream = Open(file))
                    if (!SafePath.Equal(Hash(stream), file.sha256)) throw new InvalidDataException(Text.PayloadMismatch + file.path);
            }

            foreach (var relative in manifest.generated)
            {
                var old = journal != null && Contains(journal.owned, relative) ? FindPayload(relative) : null;
                var removed = (old != null && old.replace_sha256 == null) || (journal != null && Contains(installed.generated, relative));
                if (!removed && SafePath.Attributes(SafePath.Within(root, relative)).HasValue) throw new IOException(Text.DestinationExists + relative);
            }
            return reused;
        }

        public string Uninstall()
        {
            using (AcquireLock())
            {
                var journal = ReadJournal();
                RequireClosed();
                if (journal == null) return "not_installed";
                RecoverPending(journal);
                CheckRemoval(journal);
                Remove(journal);
                return "removed";
            }
        }

        // Preflight: nothing changes unless every step can complete.
        private void CheckRemoval(InstallJournal journal)
        {
            foreach (var relative in journal.owned)
            {
                var target = SafePath.Within(root, relative);
                if (!SafePath.Attributes(target).HasValue) continue;
                var payload = FindPayload(relative);
                var actual = HashOf(target);
                if (!SafePath.Equal(actual, payload.sha256) && !(payload.replace_sha256 != null && SafePath.Equal(actual, payload.replace_sha256)))
                    throw new IOException(Text.InstalledModified + target);
                SafePath.CheckDeletePermission(target);
            }
            foreach (var relative in journal.backups)
            {
                var payload = FindPayload(relative);
                var target = SafePath.Within(root, relative);
                var restored = !journal.owned.Contains(relative) && SafePath.Attributes(target).HasValue;
                if (restored && !SafePath.Equal(HashOf(target), payload.replace_sha256))
                    throw new IOException(Text.InstalledModified + target);
                // A crash after the entry was restored may already have removed the backup.
                if (!(restored && !File.Exists(BackupPath(relative))))
                    VerifyHash(BackupPath(relative), payload.replace_sha256, Text.BackupDamaged);
            }

            foreach (var relative in installed.generated)
                SafePath.CheckDeletePermission(SafePath.Within(root, relative));
        }

        private void Remove(InstallJournal journal)
        {
            journal.phase = "removing";
            Save(journal);
            foreach (var relative in installed.generated)
            {
                var target = SafePath.Within(root, relative);
                if (File.Exists(target)) File.Delete(target);
            }
            for (int i = journal.owned.Count - 1; i >= 0; i--)
            {
                var relative = journal.owned[i];
                var payload = FindPayload(relative);
                var target = SafePath.Within(root, relative);
                if (SafePath.Attributes(target).HasValue)
                {
                    var actual = HashOf(target);
                    var original = payload.replace_sha256 != null && SafePath.Equal(actual, payload.replace_sha256);
                    if (!original)
                    {
                        if (!SafePath.Equal(actual, payload.sha256)) throw new IOException(Text.InstalledModified + target);
                        if (payload.replace_sha256 != null) Restore(journal, payload);
                        else File.Delete(target);
                    }
                }
                journal.owned.RemoveAt(i);
                Save(journal);
            }
            for (int i = journal.backups.Count - 1; i >= 0; i--)
            {
                var payload = FindPayload(journal.backups[i]);
                var target = SafePath.Within(root, payload.path);
                if (!SafePath.Attributes(target).HasValue) Restore(journal, payload);
                VerifyHash(target, payload.replace_sha256, Text.InstalledModified);
                // Forget the entry first: a crash then leaves only a harmless .bak behind.
                journal.backups.RemoveAt(i);
                Save(journal);
                var backup = BackupPath(payload.path);
                if (File.Exists(backup)) File.Delete(backup);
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
            if (File.Exists(recordPath)) File.Delete(recordPath);
        }

        private string BackupPath(string relative)
        {
            var directory = Path.Combine(stateDir, "backup");
            Directory.CreateDirectory(directory);
            SafePath.RejectLink(directory);
            var key = Hash(new MemoryStream(Encoding.UTF8.GetBytes(SafePath.NormalizeRelative(relative).ToUpperInvariant())));
            var filename = Path.Combine(directory, key + ".bak");
            SafePath.RejectLink(filename);
            return filename;
        }

        // Copy the original game file outside the game before it is replaced.
        private void Backup(PayloadFile file, InstallJournal journal)
        {
            if (journal.backups.Contains(file.path)) return;
            var backup = BackupPath(file.path);
            var temp = backup + "." + Guid.NewGuid().ToString("N") + ".tmp";
            try
            {
                using (var input = File.OpenRead(SafePath.Within(root, file.path)))
                using (var output = new FileStream(temp, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                {
                    input.CopyTo(output);
                    output.Flush(true);
                }
                VerifyHash(temp, file.replace_sha256, Text.GameFileDiffers);
                if (File.Exists(backup)) File.Delete(backup);
                File.Move(temp, backup);
            }
            finally { if (File.Exists(temp)) File.Delete(temp); }
            journal.backups.Add(file.path);
            Save(journal);
        }

        // Put the backed-up original back in place through a staged file in the same folder.
        private void Restore(InstallJournal journal, PayloadFile file)
        {
            var parent = Path.GetDirectoryName(file.path);
            var name = ".na-hook-" + Guid.NewGuid().ToString("N") + ".tmp";
            journal.pending = file.path;
            journal.stage = String.IsNullOrEmpty(parent) ? name : Path.Combine(parent, name);
            journal.moving = false;
            Save(journal);
            var stage = SafePath.Within(root, journal.stage);
            using (var input = File.OpenRead(BackupPath(file.path)))
            using (var output = new FileStream(stage, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            {
                input.CopyTo(output);
                output.Flush(true);
            }
            VerifyHash(stage, file.replace_sha256, Text.BackupDamaged);
            var target = SafePath.Within(root, file.path);
            if (File.Exists(target)) File.Replace(stage, target, null, true);
            else File.Move(stage, target);
            ClearPending(journal);
        }

        private void VerifyGame()
        {
            var game = manifest.fingerprint.executable;
            var executable = SafePath.Within(root, game.path);
            if (!File.Exists(executable)) throw new IOException("Thư mục này không có tệp chạy của game: " + executable);
            using (var reader = new BinaryReader(File.OpenRead(executable)))
            {
                if (!SafePath.Equal(Hash(reader.BaseStream), game.sha256))
                    throw new IOException("Phiên bản game khác với bản Việt hóa này (game đã cập nhật?): " + executable);
                reader.BaseStream.Position = 0;
                if (reader.BaseStream.Length < 64 || reader.ReadUInt16() != 0x5a4d)
                    throw new InvalidDataException("Tệp chạy game không hợp lệ.");
                reader.BaseStream.Position = 60;
                var offset = reader.ReadUInt32();
                if (offset < 64 || (long)offset + 26 > reader.BaseStream.Length)
                    throw new InvalidDataException("Tệp chạy game không hợp lệ (PE header).");
                reader.BaseStream.Position = offset;
                if (reader.ReadUInt32() != 0x00004550 ||
                    reader.ReadUInt16() != (game.bits == 64 ? 0x8664 : 0x014c))
                    throw new InvalidDataException("Kiến trúc game (32/64-bit) khác với bản Việt hóa.");
                reader.BaseStream.Position = (long)offset + 24;
                if (reader.ReadUInt16() != (game.bits == 64 ? 0x020b : 0x010b))
                    throw new InvalidDataException("Kiểu tệp chạy game khác với bản Việt hóa.");
            }
        }

        private void Apply(PayloadFile file, InstallJournal journal)
        {
            var parent = Path.GetDirectoryName(file.path);
            EnsureParent(parent, journal);
            if (file.replace_sha256 != null) Backup(file, journal);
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
            VerifyHash(stage, file.sha256, Text.PayloadMismatch);
            journal.moving = true;
            Save(journal);
            var target = SafePath.Within(root, file.path);
            if (file.replace_sha256 != null) File.Replace(stage, target, null, true);
            else File.Move(stage, target);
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
            else if (journal.moving && SafePath.Attributes(target).HasValue && !journal.owned.Contains(journal.pending))
            {
                var payload = FindPayload(journal.pending);
                var actual = HashOf(target);
                if (SafePath.Equal(actual, payload.sha256)) journal.owned.Add(journal.pending);
                else if (payload.replace_sha256 == null || !SafePath.Equal(actual, payload.replace_sha256))
                    throw new IOException(Text.InterruptedModified + target);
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
            var file = installed.files.Find(candidate => SafePath.Equal(candidate.path, relative));
            if (file == null) throw new InvalidDataException("Nhật ký cài đặt chứa tệp lạ: " + relative);
            return file;
        }

        private InstalledRelease OwnRelease()
        {
            return new InstalledRelease { release = manifest.release_id, files = manifest.files, generated = manifest.generated };
        }

        // The record of another release, or null when it was installed before records existed.
        private InstalledRelease ReadRecord(string release)
        {
            SafePath.RejectLink(recordPath);
            if (!File.Exists(recordPath)) return null;
            var record = JsonStorage.Read<InstalledRelease>(File.ReadAllText(recordPath));
            if (record == null || record.release != release || record.files == null || record.generated == null) return null;
            foreach (var file in record.files)
            {
                if (file == null || !SafePath.ValidHash(file.sha256) || (file.replace_sha256 != null && !SafePath.ValidHash(file.replace_sha256)))
                    throw new InvalidDataException(Text.JournalInvalid);
                file.path = SafePath.NormalizeRelative(file.path);
            }
            for (var i = 0; i < record.generated.Count; i++) record.generated[i] = SafePath.NormalizeRelative(record.generated[i]);
            return record;
        }

        private static bool Contains(List<string> paths, string relative)
        {
            return paths.Exists(entry => SafePath.Equal(entry, relative));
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
            if (journal == null || !SafePath.Equal(journal.root, root) ||
                journal.owned == null || journal.directories == null ||
                (journal.phase != "installing" && journal.phase != "installed" && journal.phase != "removing"))
                throw new InvalidDataException(Text.JournalInvalid);
            installed = journal.release == manifest.release_id ? OwnRelease() : ReadRecord(journal.release);
            if (installed == null) throw new InvalidDataException(Text.JournalInvalid);
            if (journal.backups == null) journal.backups = new List<string>();
            foreach (var entry in journal.owned) FindPayload(SafePath.NormalizeRelative(entry));
            foreach (var entry in journal.backups)
                if (FindPayload(SafePath.NormalizeRelative(entry)).replace_sha256 == null)
                    throw new InvalidDataException(Text.JournalInvalid);
            foreach (var relative in journal.directories)
                if (!installed.files.Any(file => file.path.StartsWith(SafePath.NormalizeRelative(relative) + "\\", StringComparison.OrdinalIgnoreCase)))
                    throw new InvalidDataException("Nhật ký cài đặt chứa thư mục lạ: " + relative);
            if (journal.pending != null)
            {
                FindPayload(SafePath.NormalizeRelative(journal.pending));
                journal.stage = SafePath.NormalizeRelative(journal.stage);
                if (!SafePath.Equal(Path.GetDirectoryName(journal.pending), Path.GetDirectoryName(journal.stage)) ||
                    !Regex.IsMatch(Path.GetFileName(journal.stage), @"\A\.na-hook-[a-f0-9]{32}\.tmp\z"))
                    throw new InvalidDataException("Nhật ký cài đặt có tệp tạm không hợp lệ.");
            }
            return journal;
        }

        private void Save(InstallJournal journal)
        {
            Write(journalPath, journal);
        }

        private static void Write(string target, object value)
        {
            var temp = target + "." + Guid.NewGuid().ToString("N") + ".tmp";
            SafePath.RejectLink(target);
            try
            {
                var data = new UTF8Encoding(false).GetBytes(JsonStorage.Write(value));
                using (var file = new FileStream(temp, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                {
                    file.Write(data, 0, data.Length);
                    file.Flush(true);
                }
                if (File.Exists(target)) File.Replace(temp, target, null);
                else File.Move(temp, target);
            }
            finally { if (File.Exists(temp)) File.Delete(temp); }
        }

        private Stream Open(PayloadFile file)
        {
            var source = resource(file.resource);
            if (source == null) throw new InvalidDataException("Gói cài bị thiếu dữ liệu: " + file.resource);
            return source;
        }

        private static void VerifyHash(string file, string expected, string message)
        {
            if (!File.Exists(file)) throw new IOException(message + file);
            using (var stream = File.OpenRead(file))
                if (!SafePath.Equal(Hash(stream), expected)) throw new IOException(message + file);
        }

        private static string HashOf(string file)
        {
            using (var stream = File.OpenRead(file)) return Hash(stream);
        }

        private static string Hash(Stream stream)
        {
            using (var hash = SHA256.Create())
                return BitConverter.ToString(hash.ComputeHash(stream)).Replace("-", "").ToLowerInvariant();
        }
    }
}
