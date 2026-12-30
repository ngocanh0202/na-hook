namespace NaHook.Studio.Core;

/// <summary>Kind: "" for plain text, "tag" for what must survive translation, "break" for a line break.</summary>
public readonly record struct TextPart(string Text, string Kind);

public static class RowText
{
    /// <summary>Cut text at the tags na-hook found in it and at line breaks. Joined, the parts are the text again.</summary>
    public static IReadOnlyList<TextPart> Parts(string text, IReadOnlyList<string> tags)
    {
        var parts = new List<TextPart>();
        string[] marks = [.. tags.Where(tag => tag.Length > 0).OrderByDescending(tag => tag.Length), "\r\n", "\n", "\r"];
        var plain = 0;
        for (var at = 0; at < text.Length;)
        {
            var mark = marks.FirstOrDefault(value => string.CompareOrdinal(text, at, value, 0, value.Length) == 0);
            if (mark is null) { at++; continue; }
            if (at > plain) parts.Add(new(text[plain..at], ""));
            parts.Add(new(mark, mark is "\r\n" or "\n" or "\r" ? "break" : "tag"));
            plain = at += mark.Length;
        }
        if (plain < text.Length) parts.Add(new(text[plain..], ""));
        return parts;
    }

    public static string Issue(RowIssue issue) => Text.Find("Issue_" + issue.Kind) is null ? string.Join(" ", issue.Args) : Text.T("Issue_" + issue.Kind, [.. issue.Args]);

    /// <summary>The name of a row's state, for Strings.resx: a decision of a reviewer says more than "translated".</summary>
    public static string State(TranslationRow row) => row.Status is "missing" or "needs_review" ? row.Status : row.Review ?? row.Status;
}
