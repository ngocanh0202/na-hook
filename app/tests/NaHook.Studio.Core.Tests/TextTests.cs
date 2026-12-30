using System.Text.RegularExpressions;
using NaHook.Studio.Core;

namespace NaHook.Studio.Core.Tests;

public partial class TextTests
{
    private static DirectoryInfo Repo()
    {
        var dir = new DirectoryInfo(AppContext.BaseDirectory);
        while (!File.Exists(Path.Combine(dir!.FullName, "bin", "na-hook.js"))) dir = dir.Parent;
        return dir;
    }

    [Fact]
    public void Every_error_code_has_Vietnamese_text()
    {
        const string codes = """
            BAD_REQUEST UNKNOWN_METHOD WORKER_FAILED CANCELLED INTERNAL PROJECT_LOCKED PROJECT_IN_GAME PROJECT_EXISTS PROJECT_MISSING GAME_MISSING
            GAME_MISMATCH CONFIRM_GAME NIKKE_NOT_FOUND NIKKE_LAYOUT NIKKE_CATALOG_MISSING NIKKE_CATALOG_DENIED NIKKE_NO_TEXT NIKKE_PATCHED JOB_RUNNING
            ENGINE_UNSUPPORTED TOOLS_MISSING AGENT_CONFIG NOT_CONNECTED NOT_FOUND TIMEOUT EXITED BAD_REPLY RISK_NOT_ACCEPTED PACKAGE_BLOCKED
            GAME_FILES_PATCHED GAME_CHANGED EXE_REQUIRED NOTHING_TO_PACKAGE SERVER_STOPPED PROTOCOL_MISMATCH RUNTIME_MISSING
            REMOTE_CODE_INVALID REMOTE_CODE REMOTE_OFFLINE REMOTE_UNSURE REMOTE_UPDATE_HERE REMOTE_UPDATE_THERE REMOTE_TOO_LARGE REMOTE_BAD_REQUEST
            REMOTE_REFUSED REMOTE_UNKNOWN SHARE_PORT SHARE_NO_NETWORK SHARE_ADDRESS TUNNEL_MISSING TUNNEL_CONFIG TUNNEL_FAILED TUNNEL_NOT_PUBLISHED TUNNEL_INSTALL
            """;
        // Also whatever the server's own source names, so that a new code cannot be forgotten here.
        var source = string.Join("\n", Directory.GetFiles(Path.Combine(Repo().FullName, "src", "app"), "*.js").Select(File.ReadAllText));
        var used = CodeInSource().Matches(source).Select(match => match.Groups[1].Value);
        foreach (var code in codes.Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries).Concat(used).Distinct())
            Assert.True(ErrorText.For(code) != "Có lỗi xảy ra.", code + " has no text");
        Assert.Equal("Có lỗi xảy ra.", ErrorText.For("SOMETHING_NEW"));
    }

    [GeneratedRegex("""AppError\(\s*["']([A-Z_]+)["']""")]
    private static partial Regex CodeInSource();

    [Fact]
    public void Agent_prompt_quotes_the_path() => Assert.Equal(
        """Dùng na-hook để dịch project tại "D:\Trò chơi & bạn". Trước tiên gọi project_init với project_dir là đường dẫn đó, rồi đọc AGENTS.md và translation-guide.md trong project trước khi dịch.""",
        AgentPrompt.For(@"D:\Trò chơi & bạn"));

    [Fact]
    public void Numbers_use_Vietnamese_separators() => Assert.Equal("603.602", Text.Number(603602));
}
