#!/usr/bin/env node
'use strict';

// Blocking file poller for the HEADLESS exam flow.
//
// In headless `claude -p` (one-shot) the agent must NEVER yield the turn: doing so
// ends the session and kills the concurrent background `do-exam`. So instead of
// waiting on a background task-notification, the headless orchestrator calls this
// helper as a FOREGROUND, blocking step. It spins on setTimeout (no shell `sleep`)
// until the target file exists — and optionally until a numeric JSON key crosses a
// threshold — or the timeout elapses.
//
// Usage:
//   node scripts/wait-for.js <path> [--key <jsonKey>] [--min <n>]
//                                   [--timeout <ms>] [--interval <ms>]
//
// Exit 0 → condition met (prints "READY ..."). Exit 1 → timeout (prints "TIMEOUT ...").

const fs = require('fs');

function parseArgs(argv) {
  const out = { path: null, key: null, min: 1, timeout: 120000, interval: 2000 };
  out.path = argv[0];
  for (let i = 1; i < argv.length; i++) {
    const v = argv[i + 1];
    switch (argv[i]) {
      case '--key': out.key = v; i++; break;
      case '--min': out.min = Number(v); i++; break;
      case '--timeout': out.timeout = Number(v); i++; break;
      case '--interval': out.interval = Number(v); i++; break;
    }
  }
  return out;
}

const opts = parseArgs(process.argv.slice(2));
if (!opts.path) {
  console.error('Uso: node scripts/wait-for.js <path> [--key k --min n] [--timeout ms] [--interval ms]');
  process.exit(2);
}

const deadline = Date.now() + opts.timeout;

// Returns true when the file (and optional JSON key>=min) condition holds. A
// half-written JSON file is treated as "not ready yet" — we retry on next tick.
function ready() {
  if (!fs.existsSync(opts.path)) return false;
  if (!opts.key) return true;
  try {
    const doc = JSON.parse(fs.readFileSync(opts.path, 'utf8'));
    const val = Number(doc[opts.key]);
    if (Number.isFinite(val) && val >= opts.min) {
      console.log(`READY ${opts.path} (${opts.key}=${val})`);
      return true;
    }
    return false;
  } catch (_) {
    return false; // partial write — retry
  }
}

(function poll() {
  if (ready()) {
    if (!opts.key) console.log(`READY ${opts.path}`);
    process.exit(0);
  }
  if (Date.now() >= deadline) {
    console.log(`TIMEOUT ${opts.path} (tras ${opts.timeout}ms)`);
    process.exit(1);
  }
  setTimeout(poll, opts.interval);
})();
