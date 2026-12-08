#!/usr/bin/env node
// Status line command: saves the latest context and usage figures for the
// warning hook, then prints a short status line (or wraps your existing one).
'use strict';
const { execSync } = require('child_process');
const c = require('./common');

const raw = c.readStdin();
let data = {};
try { data = JSON.parse(raw); } catch { /* print something anyway */ }
const cfg = c.loadConfig();
const now = Math.floor(Date.now() / 1000);

// --- context figures (per session) ---
const cw = data.context_window || {};
const size = cw.context_window_size || null;
let tokens = null;
const cu = cw.current_usage;
if (cu && typeof cu === 'object') {
  tokens = (cu.input_tokens || 0) + (cu.cache_creation_input_tokens || 0) + (cu.cache_read_input_tokens || 0);
} else if (typeof cw.used_percentage === 'number' && size) {
  tokens = Math.round(cw.used_percentage * size / 100);
}
const modelId = data.model && data.model.id;
const cp = c.compactionPoint(cfg, modelId, size);

if (data.session_id) {
  try {
    const file = c.sessionFile(data.session_id);
    const prev = c.readJson(file, {});
    c.writeJsonAtomic(file, Object.assign(prev, {
      session_id: data.session_id,
      updated: now,
      model: modelId || prev.model || null,
      window: size || prev.window || null,
      // null right after /compact until the next API call: keep "unknown", not 0
      tokens,
      compactAt: cp.point,
      compactSource: cp.source,
    }));
  } catch { /* never break the status line */ }
}

// tidy: drop session files untouched for 7 days (cheap, runs rarely)
if (Math.random() < 0.02) {
  try {
    const fs = require('fs'), path = require('path');
    for (const f of fs.readdirSync(c.STATE_DIR)) {
      const full = path.join(c.STATE_DIR, f);
      const age = Date.now() - fs.statSync(full).mtimeMs;
      if ((f.startsWith('session-') && age > 7 * 86400e3) || (f.endsWith('.tmp') && age > 3600e3)) fs.unlinkSync(full);
    }
  } catch { /* ignore */ }
}

// --- usage limits (account-wide, shared across sessions) ---
const rl = data.rate_limits;
if (rl && typeof rl === 'object') {
  try {
    const out = { updated: now };
    for (const k of ['five_hour', 'seven_day']) {
      if (rl[k] && typeof rl[k].used_percentage === 'number') {
        out[k] = { used: rl[k].used_percentage, resets_at: rl[k].resets_at || null };
      }
    }
    c.writeJsonAtomic(c.RATE_FILE, out);
  } catch { /* ignore */ }
}

// --- what to show ---
const parts = [];
if (tokens !== null) {
  const pct = Math.round(100 * tokens / cp.point);
  // "~" marks a guessed compaction point (the fallback, before one has been observed)
  parts.push('ctx ' + c.fmtK(tokens) + '/' + (cp.source === 'fallback' ? '~' : '') + c.fmtK(cp.point) + ' (' + pct + '%)');
}
if (rl && rl.five_hour && typeof rl.five_hour.used_percentage === 'number') parts.push('5h ' + Math.round(rl.five_hour.used_percentage) + '%');
if (rl && rl.seven_day && typeof rl.seven_day.used_percentage === 'number') parts.push('wk ' + Math.round(rl.seven_day.used_percentage) + '%');
const segment = parts.join(' | ');

let line = '';
if (cfg.existingStatusLine) {
  try {
    line = execSync(cfg.existingStatusLine, { input: raw, timeout: 3000, encoding: 'utf8' }).replace(/\s+$/, '');
  } catch { line = ''; }
  if (cfg.showStatusSegment && segment) line = line ? line + ' | ' + segment : segment;
} else {
  const name = (data.model && data.model.display_name) || '';
  line = [name, cfg.showStatusSegment ? segment : ''].filter(Boolean).join(' | ');
}
process.stdout.write(line + '\n');
