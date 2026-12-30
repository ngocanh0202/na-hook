using System.Globalization;
using System.Resources;

namespace NaHook.Studio.Core;

/// <summary>Text shown to people, from Strings.resx.</summary>
public static class Text
{
    private static readonly ResourceManager Strings = new("NaHook.Studio.Core.Strings", typeof(Text).Assembly);
    private static readonly CultureInfo Vietnamese = CultureInfo.GetCultureInfo("vi-VN");

    public static string T(string key, params object?[] args)
    {
        var text = Find(key) ?? key;
        return args.Length == 0 ? text : string.Format(Vietnamese, text, args);
    }

    /// <summary>The text for a key na-hook may add later; falls back to the bare name.</summary>
    public static string Named(string group, string name) => Find(group + "_" + name) ?? name;

    public static string Number(long value) => value.ToString("N0", Vietnamese);

    internal static string? Find(string key) => Strings.GetString(key, CultureInfo.InvariantCulture);
}

public static class ErrorText
{
    public static string For(string code) => Text.Find("Error_" + code) ?? Text.T("Error_Unknown");
}

public static class AgentPrompt
{
    /// <summary>What to paste into an AI so that it opens the right project.</summary>
    public static string For(string root) => Text.T("AgentPrompt", root);

    /// <summary>The same for a project of another computer; there are no files to read here.</summary>
    public static string ForRemote(string id) => Text.T("AgentPrompt_Remote", "remote:" + id);
}

/// <summary>An error ready to show: a Vietnamese sentence, and the original text for "Chi tiết".</summary>
public sealed record Problem(string Code, string Text, string Detail)
{
    public static Problem From(Exception error) => error is NaHookException known
        ? new(known.Code, ErrorText.For(known.Code), Join(known.Message, known.Details))
        : new("INTERNAL", ErrorText.For("INTERNAL"), error.Message);

    public static Problem From(JobError error) => new(error.Code, ErrorText.For(error.Code), Join(error.Message, error.Details?.GetRawText()));

    private static string Join(string message, string? details) => details is null ? message : message + Environment.NewLine + details;
}
