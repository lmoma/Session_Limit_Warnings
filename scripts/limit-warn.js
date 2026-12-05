#!/usr/bin/env node
// Hook for PostToolUse and UserPromptSubmit: tells Claude once when context
// nears auto-compaction, or a plan usage limit nears its cap. Silent otherwise.
//
// Also usable from other scripts:  node ~/.claude/limit-warnings/check.js 95
// (the launcher the SessionStart hook writes; same as limit-warn.js --check 95)
//   exits 1 if the 5-hour or weekly limit is at or over 95%, else 0.
'use strict';
const c = require('./common');
const cfg = c.loadConfig();
const now = Math.floor(Date.now() / 1000);

// ---- --check mode (for another script, e.g. a Stop hook, that should stand down) ----
const ci = process.argv.indexOf('--check');
if (ci !== -1) {
  const cutoff = parseFloat(process.argv[ci + 1]) || 95;
  const rate = c.readJson(c.RATE_FILE, {});
  let over = false;
  for (const k of ['five_hour', 'seven_day']) {
    const w = rate[k];
    if (w && w.used >= cutoff && !(w.resets_at && w.resets_at <= now)) over = true;
  }
  process.exit(over ? 1 : 0);
}

let input = {};
try { input = JSON.parse(c.readStdin() || '{}'); } catch { process.exit(0); }
if (input.agent_id) process.exit(0);           // subagents: leave the main session's warnings alone
if (!input.session_id) process.exit(0);
const event = input.hook_event_name || 'PostToolUse';

const sfile = c.sessionFile(input.session_id);
const s = c.readJson(sfile, {});
s.warned = s.warned || {};
const notes = [];

// ---- context vs. compaction point ----
if (typeof s.tokens === 'number' && s.compactAt) {
  const threshold = Math.round(s.compactAt * cfg.contextWarnPct / 100);
  if (s.tokens >= threshold) {
    if (!s.warned.context) {
      const left = Math.max(0, s.compactAt - s.tokens);
      notes.push('Context is at ' + c.fmtK(s.tokens) + ' tokens, ' +
        Math.round(100 * s.tokens / s.compactAt) + '% of the way to auto-compaction at about ' +
        c.fmtK(s.compactAt) + (left > 0 ? ' (roughly ' + c.fmtK(left) + ' left)' : '') + '. Compaction will summarize ' +
        'the conversation, so details that are only in the conversation may be lost.');
      s.warned.context = true;
    }
  } else if (s.tokens < threshold * 0.8) {
    s.warned.context = false;                    // compacted or cleared: re-arm
  }
}

// ---- plan usage limits ----
const rate = c.readJson(c.RATE_FILE, {});
const labels = { five_hour: '5-hour session', seven_day: 'weekly' };
for (const k of ['five_hour', 'seven_day']) {
  const w = rate[k];
  if (!w || typeof w.used !== 'number') continue;
  if (w.resets_at && w.resets_at <= now) continue;   // window already reset; figure is stale
  const key = 'rate_' + k;
  if (w.used >= cfg.usageWarnPct) {
    if (s.warned[key] !== (w.resets_at || true)) {
      let msg = 'The ' + labels[k] + ' usage limit is at ' + Math.round(w.used) + '%.';
      if (w.resets_at) msg += ' It resets at ' + c.fmtClock(w.resets_at) + ' local time (in ' +
        c.fmtDuration(w.resets_at - now) + ').';
      notes.push(msg);
      s.warned[key] = w.resets_at || true;
    }
  } else if (w.used < cfg.usageWarnPct - 10) {
    s.warned[key] = null;                         // new window or usage dropped: re-arm
  }
}

try { c.writeJsonAtomic(sfile, s); } catch { /* ignore */ }

if (notes.length) {
  const text = 'Limit warning (one-time, from the limit-warnings hook): ' + notes.join(' ') +
    ' This is a chance to save state, adjust timers, or hold off on starting long work.';
  process.stdout.write(JSON.stringify({
    hookSpecificOutput: { hookEventName: event, additionalContext: text },
  }));
}
process.exit(0);
