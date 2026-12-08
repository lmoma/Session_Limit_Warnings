# Session Limit Warnings

Tells Claude once, inside the session, when:

- context reaches 85% of the auto-compaction point (425k if compaction is at 500k), or
- the 5-hour or weekly plan usage limit reaches 85%.

It stays silent otherwise. Each warning fires once, and re-arms after compaction or after the usage window resets. Subagents don't get the warnings. The warning gives Claude a chance to save its state, adjust timers, or hold off on starting long work before compaction or a limit cuts in.

## How it works

Claude Code hands usage and context figures only to the status line, not to hooks. So the plugin has two parts:

- **The status line** (`scripts/limit-statusline.js`) saves the latest figures and shows a short line like `Opus 5.5 | ctx 312k/500k (62%) | 5h 41% | wk 58%`. If you already have a status line, it can wrap yours (see Settings).
- **The warning hook** (`scripts/limit-warn.js`) runs on PostToolUse and UserPromptSubmit. It reads the saved figures and adds a one-line note to Claude's context when a threshold is crossed.

A third script, `scripts/setup-launcher.js`, runs at session start. Plugins can't set the status line, and the plugin's own folder changes with each update, so it writes two small launcher files into a fixed folder, `~/.claude/limit-warnings/`: `statusline.js` (for your status line setting) and `check.js` (for other scripts, below). Each launcher only loads the current version of the plugin's script. It never overwrites a file it didn't write.

The compaction point is read, in this order, from: `compactAtTokens` in config.json, the `CLAUDE_CODE_AUTO_COMPACT_WINDOW` env var (shell or settings `env` block), `/autocompact` (saved under `modelSettings`), `autoCompactWindow` in user settings, then the point observed at the last automatic compaction, then the fallback of 500000. `CLAUDE_AUTOCOMPACT_PCT_OVERRIDE` is applied on top if set. The status line shows the number it is using (`ctx used/point`), so you can check it.

With `/autocompact` on `auto`, Claude Code does not say where it will compact, so the plugin learns it: a PreCompact hook (`scripts/limit-precompact.js`) records the session's tokens just before each automatic compaction, and that figure is used from then on (re-learned each time; manual `/compact` is ignored). Until the first one, the status line marks the guess with `~` (`ctx 120k/~500k`). If you know the number, set `compactAtTokens` in `~/.claude/limit-warnings/config.json`.

## Install

1. Add this repo as a plugin marketplace, then install the plugin from it:

   ```
   /plugin marketplace add lmoma/Session_Limit_Warnings
   /plugin install session-limit-warnings@session-limit-warnings
   ```

2. Start a new session, so the session-start hook writes `~/.claude/limit-warnings/statusline.js`.

3. Turn on the status line part. Plugins can't do this themselves, so add this to `~/.claude/settings.json` (or ask Claude to, with `/statusline`):

   ```json
   {
     "statusLine": {
       "type": "command",
       "command": "node \"$HOME/.claude/limit-warnings/statusline.js\""
     }
   }
   ```

   `$HOME` works in Git Bash, PowerShell and Linux or macOS shells. If it doesn't resolve on Windows, use the full path with forward slashes, like `node "C:/Users/<you>/.claude/limit-warnings/statusline.js"`.

   **Already have a status line?** Don't replace it blindly. Copy its current `command` into `existingStatusLine` in `~/.claude/limit-warnings/config.json` first (create the file if needed). Its output is then shown first, with the limit figures after it.

4. After the first reply, the status line should show `ctx …/500k`. Without step 3 the hook still loads but has no figures, so it stays silent.

The plugin's hooks are added alongside any hooks you already have in your settings; nothing in your settings is replaced.

## Settings

Put any of these in `~/.claude/limit-warnings/config.json`. Values there override the defaults shipped in the plugin's own `config.json`, and they survive plugin updates.

| Key | Default | Meaning |
|---|---|---|
| `usageWarnPct` | 85 | Warn when the 5-hour or weekly limit reaches this % |
| `contextWarnPct` | 85 | Warn at this % of the compaction point |
| `compactAtTokens` | null | Force a compaction point (e.g. 500000), overriding settings |
| `compactAtTokensFallback` | 500000 | Used when no compaction setting is found |
| `showStatusSegment` | true | Show the figures on the status line |
| `existingStatusLine` | null | Command for a status line you already use |

Changes apply at the next status line refresh or tool call; no restart needed. To keep the data somewhere else, set the `LIMIT_WARNINGS_DIR` environment variable, and point the status line command at that folder too.

## Checking usage from other scripts

A script, such as a Stop hook that keeps a session warm, can check usage with:

```
node "$HOME/.claude/limit-warnings/check.js" 95
```

It exits 1 when the 5-hour or weekly limit is at or over 95%, and 0 otherwise, so the script can stand down when usage is nearly spent.

## What it reads, writes and runs

- **Reads:** the JSON Claude Code passes to the status line and to hooks, and `~/.claude/settings.json` (only to find your compaction setting).
- **Writes:** only inside `~/.claude/limit-warnings/`: `state/` (the latest figures, plus one small file per session, deleted after 7 days unused) and the two launcher files.
- **Runs:** Node.js for its own scripts, and your own `existingStatusLine` command if you set one.
- **Network:** none. Nothing leaves your machine.

## Known limits

- Usage figures exist only on claude.ai Pro, Max and Ultra plans, not with an API key. Without them, only the context warning works.
- Figures refresh when the status line redraws, which is after each reply. A warning can therefore lag by one reply, and an idle session gets its warning at its next tool call or prompt.
- The 5-hour and weekly figures are account-wide, shared by every session on the account, so each open session gets its own one-time warning.
- Needs Node.js on the PATH.

## Uninstall

Uninstall the plugin, remove the `statusLine` entry you added (or restore your old one from `existingStatusLine`), and delete `~/.claude/limit-warnings/`.
