# `na-hook ui`: project list in the terminal

**Why:** progress could only be read one project at a time, and na-hook kept no list of projects.

**Goal:** a full-screen terminal UI (in the style of Codex / Claude Code) that lists translation projects, shows how far each one is, and opens its folder or the existing translation editor.

**Non-goals:** translating inside the terminal, changing game files, changing what `na-hook` does without arguments.

## Behaviour

- List: projects in `~/.na-hook/projects`, plus those created or opened with na-hook, plus folders added with `A`. The paths live in `~/.na-hook/projects.json`.
- `A` accepts a project folder, or a folder whose direct children are projects.
- `D` only takes a project off the list; nothing on disk is deleted. It stays off until it is added again.
- `Enter` opens the folder in the file manager; `E` starts the browser editor; `/` filters; `Q` quits and stops any editor it started.
- Progress counts rows still present in the source: translated = has a value. Files are checked every 2 seconds and read again only when changed; slow files are checked less often.
- A project that cannot be opened stays listed with the reason.
- Projects under the system temp folder are not remembered automatically, so test runs do not fill the list.

## Look and mouse (added after the first version)

- Look follows opencode: dark panels with a coloured left edge, a prompt-style search box, a centred command list (`Ctrl+P`).
- Every action has a click target; keys keep working. Click selects, double click opens, right click lists commands, the wheel moves the selection.
- Mouse needs VT input on the Windows console. Node 22 and later turn it on (checked on 22.24, 24.24, 26.1); 16 and 20 do not, so below 24 a short PowerShell helper sets it. If that fails, the keyboard still works.

## Approaches

1. **Plain Node (`readline` + ANSI), chosen:** no new dependency, works on Node 16.
2. Ink (React for terminals): richer components, but a heavier install, and current versions need a newer Node.
