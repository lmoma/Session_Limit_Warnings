#!/usr/bin/env node
// SessionStart hook. Plugins can't set the status line, and the plugin's folder
// changes with every update, so this writes two small launchers into the fixed
// data folder (~/.claude/limit-warnings/ by default):
//   statusline.js  - what the user's statusLine setting runs
//   check.js       - for other scripts: node check.js 95  (exit 1 when a limit is at or over 95%)
// Each launcher just loads the current version of the plugin's script.
// It prints nothing, so it adds nothing to Claude's context, and it never
// overwrites a file it didn't write itself.
'use strict';
const fs = require('fs');
const path = require('path');
const c = require('./common');

const MARK = '// Written by the session-limit-warnings plugin at session start.';

function launcher(target, extraArgs) {
  return [
    '#!/usr/bin/env node',
    MARK,
    '// It points at the installed version of the plugin. Safe to delete; it is rewritten next session.',
    "'use strict';",
    'const target = ' + JSON.stringify(target) + ';',
    "if (!require('fs').existsSync(target)) {",
    '  // Plugin removed or moved: stay quiet rather than break the status line.',
    "  process.stdout.write('\\n');",
    '} else {',
    extraArgs ? '  process.argv.splice(2, 0, ' + extraArgs.map(a => JSON.stringify(a)).join(', ') + ');' : '',
    '  require(target);',
    '}',
    '',
  ].filter(l => l !== '').join('\n') + '\n';
}

function writeIfOurs(file, content) {
  try {
    if (fs.existsSync(file)) {
      const cur = fs.readFileSync(file, 'utf8');
      if (cur === content) return;               // already up to date
      if (!cur.includes(MARK)) return;           // someone else's file: leave it alone
    }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = file + '.' + process.pid + '.tmp';
    fs.writeFileSync(tmp, content);
    fs.renameSync(tmp, file);
  } catch { /* never block session start */ }
}

// Drain stdin so the hook exits cleanly; the input isn't needed.
c.readStdin();

const scripts = path.join(c.PLUGIN_ROOT, 'scripts');
writeIfOurs(path.join(c.DATA_DIR, 'statusline.js'), launcher(path.join(scripts, 'limit-statusline.js')));
writeIfOurs(path.join(c.DATA_DIR, 'check.js'), launcher(path.join(scripts, 'limit-warn.js'), ['--check']));
process.exit(0);
