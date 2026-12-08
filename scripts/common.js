// Shared helpers for the session-limit-warnings plugin. No dependencies beyond Node.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

// The plugin's own folder changes with each installed version, so state and the
// user's settings live in a fixed data folder that the status line can also find.
const PLUGIN_ROOT = path.resolve(__dirname, '..');
const DATA_DIR = process.env.LIMIT_WARNINGS_DIR || path.join(os.homedir(), '.claude', 'limit-warnings');
const STATE_DIR = path.join(DATA_DIR, 'state');

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

function writeJsonAtomic(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.' + process.pid + '.tmp';
  const text = JSON.stringify(obj);
  fs.writeFileSync(tmp, text);
  // On Windows a rename can fail while another hook holds the file: try twice, then write in place and
  // remove the temporary file, so none is left behind.
  for (let i = 0; i < 2; i++) {
    try { fs.renameSync(tmp, file); return; } catch { /* held: try again */ }
  }
  try { fs.unlinkSync(tmp); } catch { /* gone already */ }
  try { fs.writeFileSync(file, text); } catch { /* skip this update */ }
}

function loadConfig() {
  const defaults = {
    usageWarnPct: 85,
    contextWarnPct: 85,
    compactAtTokens: null,
    compactAtTokensFallback: 500000,
    showStatusSegment: true,
    existingStatusLine: null,
  };
  // Bundled defaults first, then the user's own config.json in the data folder.
  return Object.assign(defaults,
    readJson(path.join(PLUGIN_ROOT, 'config.json'), {}),
    readJson(path.join(DATA_DIR, 'config.json'), {}));
}

function safeId(id) {
  return String(id || 'unknown').replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 80);
}

function sessionFile(sessionId) { return path.join(STATE_DIR, 'session-' + safeId(sessionId) + '.json'); }
const RATE_FILE = path.join(STATE_DIR, 'rate-limits.json');
const OBSERVED_FILE = path.join(STATE_DIR, 'compact-observed.json');

function readStdin() {
  try { return fs.readFileSync(0, 'utf8'); } catch { return ''; }
}

// "500000", 500000, "500k", "1M", "1m"
function parseTokens(v, plainIntOnly) {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number') return v > 0 ? Math.round(v) : null;
  const s = String(v).trim();
  if (plainIntOnly) {
    // Docs: the env var takes a plain integer only ("500k" reads as 500, clamped to 100k).
    const n = parseInt(s, 10);
    if (!isFinite(n) || n <= 0) return null;
    return Math.max(n, 100000);
  }
  const m = s.match(/^(\d+(?:\.\d+)?)\s*([kKmM]?)$/);
  if (!m) return null;
  let n = parseFloat(m[1]);
  if (m[2] === 'k' || m[2] === 'K') n *= 1e3;
  else if (m[2] === 'm' || m[2] === 'M') n *= 1e6;
  else if (n >= 100 && n <= 1000) n *= 1e3; // bare 100-1000 means thousands
  return Math.round(n);
}

function baseModel(id) { return String(id || '').replace(/\[.*\]$/, '').toLowerCase(); }

// Where Claude Code will auto-compact, in tokens, plus where that figure came from.
function compactionPoint(cfg, modelId, windowSize) {
  let point = null, source = null;
  if (cfg.compactAtTokens) { point = parseTokens(cfg.compactAtTokens); source = 'config.json'; }

  const settings = readJson(path.join(os.homedir(), '.claude', 'settings.json'), {});
  if (!point) {
    const envVal = process.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW ||
      (settings.env && settings.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW);
    const p = parseTokens(envVal, true);
    if (p) { point = p; source = 'CLAUDE_CODE_AUTO_COMPACT_WINDOW'; }
  }
  if (!point && settings.modelSettings && typeof settings.modelSettings === 'object') {
    const want = baseModel(modelId);
    for (const [key, val] of Object.entries(settings.modelSettings)) {
      if (!val || val.autoCompactWindow === undefined || val.autoCompactWindow === 'auto') continue;
      const k = baseModel(key);
      if (want && (k === want || k.startsWith(want) || want.startsWith(k))) {
        const p = parseTokens(val.autoCompactWindow);
        if (p) { point = p; source = '/autocompact (modelSettings)'; break; }
      }
    }
  }
  if (!point && settings.autoCompactWindow !== undefined && settings.autoCompactWindow !== 'auto') {
    const p = parseTokens(settings.autoCompactWindow);
    if (p) { point = p; source = 'autoCompactWindow'; }
  }
  if (!point) {                      // learned: where Claude Code last auto-compacted for this model
    const obs = readJson(OBSERVED_FILE, {});
    const o = obs.byModel && obs.byModel[baseModel(modelId)];
    if (o && o.tokens > 0) { point = o.tokens; source = 'observed'; }
  }
  if (!point) { point = parseTokens(cfg.compactAtTokensFallback) || 500000; source = 'fallback'; }

  if (windowSize && point > windowSize) point = windowSize;

  const pctOverride = parseInt(process.env.CLAUDE_AUTOCOMPACT_PCT_OVERRIDE ||
    (settings.env && settings.env.CLAUDE_AUTOCOMPACT_PCT_OVERRIDE) || '', 10);
  if (pctOverride >= 1 && pctOverride < 100) {
    point = Math.round(point * pctOverride / 100);
    source += ' x ' + pctOverride + '%';
  }
  return { point, source };
}

function fmtK(n) {
  if (n >= 1e6) return (n / 1e6).toFixed(n % 1e6 ? 2 : 0).replace(/\.?0+$/, '') + 'M';
  return Math.round(n / 1000) + 'k';
}

function fmtClock(epochSec) {
  const d = new Date(epochSec * 1000);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  const day = sameDay ? '' : d.toLocaleDateString('en-US', { weekday: 'short' }) + ' ';
  return day + hh + mm;
}

function fmtDuration(sec) {
  if (sec <= 0) return 'now';
  const h = Math.floor(sec / 3600), m = Math.round((sec % 3600) / 60);
  if (h >= 24) return Math.floor(h / 24) + ' d ' + (h % 24) + ' h';
  return h ? h + ' h ' + m + ' min' : m + ' min';
}

module.exports = {
  PLUGIN_ROOT, DATA_DIR, STATE_DIR, RATE_FILE, OBSERVED_FILE, baseModel, readJson, writeJsonAtomic, loadConfig, sessionFile, readStdin,
  parseTokens, compactionPoint, fmtK, fmtClock, fmtDuration,
};
