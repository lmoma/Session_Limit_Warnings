#!/usr/bin/env node
// PreCompact hook: when Claude Code compacts on its own (trigger "auto"), note how many tokens the
// session held just before, as last saved by the status line. That figure is where auto-compaction
// really happens for this model; the status line and warning use it when no setting gives a number
// (for example, /autocompact left on "auto"). It is re-learned at every automatic compaction.
'use strict';
const c = require('./common');

let data = {};
try { data = JSON.parse(c.readStdin()); } catch { process.exit(0); }
if (data.trigger !== 'auto' || !data.session_id) process.exit(0);

try {
  const s = c.readJson(c.sessionFile(data.session_id), {});
  if (s.tokens && s.tokens > 0) {
    const obs = c.readJson(c.OBSERVED_FILE, {});
    obs.byModel = obs.byModel || {};
    obs.byModel[c.baseModel(s.model) || 'unknown'] = {
      tokens: s.tokens, at: Math.floor(Date.now() / 1000), window: s.window || null,
    };
    c.writeJsonAtomic(c.OBSERVED_FILE, obs);
  }
} catch { /* never block a compaction */ }
process.exit(0);
