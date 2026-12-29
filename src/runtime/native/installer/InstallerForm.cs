using System;
using System.ComponentModel;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Reflection;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace NaHook.Installer
{
    internal sealed class InstallerForm : Form
    {
        private readonly Assembly package;
        private readonly ReleaseManifest manifest;
        private readonly TextBox gameFolder = new TextBox();
        private readonly Button browse = new Button();
        private readonly Button install = new Button();
        private readonly Button uninstall = new Button();
        private readonly Label status = new Label();
        private bool busy;
        private string pendingAction;
        // Kept per user; an elevated relaunch (possibly as another admin account) receives the caller's folder.
        private string stateFolder = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "na-hook", "installs");

        [STAThread]
        private static void Main(string[] args)
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            var assembly = Assembly.GetExecutingAssembly();
            try
            {
                using (var stream = assembly.GetManifestResourceStream("manifest.json"))
                {
                    if (stream == null) throw new InvalidDataException("Gói cài thiếu danh sách tệp.");
                    using (var reader = new StreamReader(stream))
                {
                    var form = new InstallerForm(assembly, ReleaseManifest.Parse(reader.ReadToEnd()));
                    // Relaunched with administrator rights: --folder <dir> --state <dir> --action <install|uninstall>
                    for (var i = 0; i + 1 < args.Length; i += 2)
                    {
                        if (args[i] == "--folder") form.gameFolder.Text = args[i + 1];
                        else if (args[i] == "--state" && Path.IsPathRooted(args[i + 1])) form.stateFolder = args[i + 1];
                        else if (args[i] == "--action" && (args[i + 1] == "install" || args[i + 1] == "uninstall")) form.pendingAction = args[i + 1];
                    }
                    Application.Run(form);
                }
                }
            }
            catch (Exception error)
            {
                MessageBox.Show(error.Message, "Bộ cài Việt hóa", MessageBoxButtons.OK, MessageBoxIcon.Error);
            }
        }

        private InstallerForm(Assembly assembly, ReleaseManifest release)
        {
            package = assembly;
            manifest = release;
            Text = "Bộ cài Việt hóa";
            Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            MinimumSize = new Size(530, 310);
            ClientSize = new Size(600, 300);
            StartPosition = FormStartPosition.CenterScreen;
            BackColor = Color.FromArgb(247, 246, 240);
            ForeColor = Color.FromArgb(23, 40, 32);
            Font = new Font("Segoe UI", 10.5f);
            AutoScaleMode = AutoScaleMode.Dpi;

            var layout = new TableLayoutPanel { Dock = DockStyle.Fill, Padding = new Padding(24), ColumnCount = 2, RowCount = 5 };
            layout.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100f));
            layout.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
            for (var row = 0; row < 4; row++) layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            layout.RowStyles.Add(new RowStyle(SizeType.Percent, 100f));

            var heading = new Label { Text = manifest.test_installer ? "Việt hóa · Bản thử nghiệm" : "Bộ cài Việt hóa", AutoSize = true, Font = new Font("Segoe UI", 20f, FontStyle.Bold), Margin = new Padding(0, 0, 0, 16) };
            layout.Controls.Add(heading, 0, 0);
            layout.SetColumnSpan(heading, 2);
            var folderLabel = new Label { Text = manifest.game_mode == "nikke" ? "Chọn thư mục chứa cả NIKKE và Unity" : "Thư mục cài game", AutoSize = true, Margin = new Padding(0, 0, 0, 5) };
            layout.Controls.Add(folderLabel, 0, 1);
            gameFolder.AccessibleName = folderLabel.Text;
            gameFolder.Dock = DockStyle.Fill;
            gameFolder.Margin = new Padding(0, 3, 8, 0);
            layout.Controls.Add(gameFolder, 0, 2);
            Style(browse, "Chọn thư mục…", false);
            layout.Controls.Add(browse, 1, 2);
            var actions = new FlowLayoutPanel { AutoSize = true, Dock = DockStyle.Fill, Margin = new Padding(0, 16, 0, 10) };
            Style(install, "Cài đặt Việt hóa", true);
            Style(uninstall, "Gỡ cài đặt", false);
            actions.Controls.Add(install);
            actions.Controls.Add(uninstall);
            layout.Controls.Add(actions, 0, 3);
            layout.SetColumnSpan(actions, 2);

            status.Dock = DockStyle.Fill;
            status.AccessibleName = "Trạng thái cài đặt";
            status.Text = "Chọn thư mục cài game để bắt đầu.";
            layout.Controls.Add(status, 0, 4);
            layout.SetColumnSpan(status, 2);
            Controls.Add(layout);
            var nearby = AppDomain.CurrentDomain.BaseDirectory;
            if (File.Exists(Path.Combine(nearby, manifest.fingerprint.executable.path)))
                gameFolder.Text = nearby;
            browse.Click += SelectFolder;
            install.Click += async (sender, args) => await RunAction("install");
            uninstall.Click += async (sender, args) => await RunAction("uninstall");
            gameFolder.KeyDown += async (sender, args) => {
                if (args.KeyCode != Keys.Enter) return;
                args.SuppressKeyPress = true;
                await RunAction("status");
            };
            FormClosing += (sender, args) => { if (busy) args.Cancel = true; };
            Shown += async (sender, args) => {
                if (pendingAction != null) await RunAction(pendingAction);
                else if (gameFolder.Text.Length > 0) await RunAction("status");
            };
        }

        private static void Style(Button button, string label, bool primary)
        {
            button.Text = label;
            button.AutoSize = true;
            button.Padding = new Padding(10, 4, 10, 4);
            if (primary)
            {
                button.UseVisualStyleBackColor = false;
                button.BackColor = Color.FromArgb(23, 102, 74);
                button.ForeColor = Color.White;
                button.FlatStyle = FlatStyle.Flat;
                button.FlatAppearance.BorderSize = 0;
            }
        }

        private async void SelectFolder(object sender, EventArgs args)
        {
            using (var dialog = new FolderBrowserDialog { Description = "Chọn thư mục cài game", ShowNewFolderButton = false })
            {
                if (Directory.Exists(gameFolder.Text)) dialog.SelectedPath = gameFolder.Text;
                if (dialog.ShowDialog(this) != DialogResult.OK) return;
                gameFolder.Text = dialog.SelectedPath;
            }
            await RunAction("status");
        }

        private async Task RunAction(string action)
        {
            if (busy) return;
            var folder = gameFolder.Text.Trim();
            if (folder.Length == 0)
            {
                status.Text = "Hãy chọn thư mục cài game.";
                gameFolder.Focus();
                return;
            }
            if (action == "install" && manifest.game_mode == "nikke" && pendingAction != "install" &&
                MessageBox.Show(this, "Bản Việt hóa này thay tệp sqlite3.dll của NIKKE. Game có hệ thống chống gian lận (ACE): " +
                    "việc này có thể vi phạm điều khoản và khiến tài khoản bị khóa. Nên thử bằng tài khoản phụ trước.\n\nBạn vẫn muốn cài?",
                    "Rủi ro tài khoản", MessageBoxButtons.YesNo, MessageBoxIcon.Warning, MessageBoxDefaultButton.Button2) != DialogResult.Yes) return;
            busy = true;
            gameFolder.Enabled = browse.Enabled = install.Enabled = uninstall.Enabled = false;
            status.ForeColor = ForeColor;
            status.Text = "Đang kiểm tra…";
            try
            {
                var state = stateFolder;
                var result = await Task.Run(() => {
                    var transaction = new InstallTransaction(folder, manifest, package.GetManifestResourceStream, state);
                    if (action == "install") return transaction.Install();
                    if (action == "uninstall") return transaction.Uninstall();
                    return transaction.Status();
                });
                switch (result)
                {
                    case "installed": status.Text = "Đã cài đặt bản Việt hóa."; break;
                    case "updated": status.Text = "Đã gỡ bản Việt hóa cũ và cài bản này."; break;
                    case "other_installed": status.Text = "Đang cài một bản Việt hóa khác. Bấm Cài đặt để thay bằng bản này."; break;
                    case "already_installed": status.Text = "Bản Việt hóa đã được cài."; break;
                    case "removed": status.Text = "Đã gỡ bản Việt hóa."; break;
                    case "interrupted": status.Text = "Lần cài trước bị gián đoạn. Bấm Gỡ cài đặt để hoàn tác."; break;
                    default: status.Text = "Chưa có bản Việt hóa dành cho thư mục này."; break;
                }
            }
            catch (Exception error)
            {
                status.ForeColor = Color.FromArgb(157, 45, 57);
                status.Text = error.Message;
                if (action != "status" && AccessDenied(error) && !IsAdministrator() &&
                    MessageBox.Show(this, "Thư mục game cần quyền quản trị để ghi tệp. Chạy lại bộ cài với quyền Admin?",
                        "Bộ cài Việt hóa", MessageBoxButtons.YesNo, MessageBoxIcon.Question) == DialogResult.Yes)
                {
                    busy = false;
                    if (Relaunch(folder, action)) { Close(); return; }
                }
            }
            finally
            {
                busy = false;
                gameFolder.Enabled = browse.Enabled = install.Enabled = uninstall.Enabled = true;
            }
        }

        private static bool AccessDenied(Exception error)
        {
            for (var e = error; e != null; e = e.InnerException)
            {
                if (e is UnauthorizedAccessException) return true;
                var win32 = e as Win32Exception;
                if (win32 != null && win32.NativeErrorCode == 5) return true;
            }
            return false;
        }

        private static bool IsAdministrator()
        {
            using (var identity = System.Security.Principal.WindowsIdentity.GetCurrent())
                return new System.Security.Principal.WindowsPrincipal(identity).IsInRole(System.Security.Principal.WindowsBuiltInRole.Administrator);
        }

        private bool Relaunch(string folder, string action)
        {
            try
            {
                var start = new ProcessStartInfo(Application.ExecutablePath,
                    "--folder " + Quote(folder) + " --state " + Quote(stateFolder) + " --action " + action) { UseShellExecute = true, Verb = "runas" };
                Process.Start(start);
                return true;
            }
            catch (Win32Exception) { status.Text = "Đã hủy yêu cầu quyền quản trị."; return false; }
        }

        // Command-line quoting: a trailing backslash (e.g. "D:\") must be doubled or it escapes the closing quote.
        internal static string Quote(string value)
        {
            return "\"" + (value.EndsWith("\\") ? value + "\\" : value) + "\"";
        }
    }
}
