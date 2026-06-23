'use strict';

/**
 * panel.js — Local HTTP control panel for the scheduler.
 *
 * Binds to 127.0.0.1:3456 ONLY (not 0.0.0.0 — no LAN exposure; the panel has
 * no auth layer, so localhost-only is the security boundary).
 *
 * Routes:
 *   GET  /        → minimal inline HTML+JS dashboard (polls /status every 4s)
 *   GET  /status  → JSON snapshot from controlCore.getStatus()
 *   POST /action  → dispatch to controlCore; body: { action, args }
 *                    409 on LOCKED, 400 on unknown action / bad JSON
 *
 * No new npm dependencies — uses Node built-in `http` only.
 *
 * Usage:
 *   node src/panel.js          — starts on port 3456 with the real control-core
 *
 * For testing, import createServer(core) or handleRequest(req, res, core)
 * directly; both accept a controlCore instance so they can be injected.
 */

const http = require('http');
const controlCoreDefault = require('./control-core');

const DEFAULT_PORT = 3456;
const DEFAULT_HOST = '127.0.0.1';

// ---------------------------------------------------------------------------
// Dashboard HTML
// ---------------------------------------------------------------------------

const DASHBOARD_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Scheduler Control Panel</title>
<style>
  body { font-family: monospace; max-width: 800px; margin: 2rem auto; padding: 0 1rem; background: #1a1a2e; color: #e0e0e0; }
  h1 { color: #4fc3f7; margin-bottom: 0.5rem; }
  .status-bar { background: #16213e; border-radius: 6px; padding: 1rem; margin: 1rem 0; }
  .badge { display: inline-block; padding: 2px 8px; border-radius: 4px; font-size: 0.85em; font-weight: bold; }
  .badge-running { background: #1b5e20; color: #a5d6a7; }
  .badge-paused  { background: #4a4a4a; color: #bdbdbd; }
  .badge-locked  { background: #b71c1c; color: #ffcdd2; }
  .section { background: #16213e; border-radius: 6px; padding: 1rem; margin: 1rem 0; }
  .section h2 { margin: 0 0 0.75rem; font-size: 1rem; color: #90caf9; }
  button { background: #0d47a1; color: #e3f2fd; border: none; border-radius: 4px; padding: 6px 14px; cursor: pointer; margin: 2px; font-family: monospace; }
  button:hover { background: #1565c0; }
  button:disabled { background: #333; color: #777; cursor: default; }
  input, select { background: #0f3460; color: #e0e0e0; border: 1px solid #4fc3f7; border-radius: 4px; padding: 4px 8px; font-family: monospace; }
  .log-entry { font-size: 0.82em; border-bottom: 1px solid #2a2a4a; padding: 3px 0; }
  .log-ok  { color: #a5d6a7; }
  .log-err { color: #ef9a9a; }
  #error-bar { color: #ef9a9a; min-height: 1.2em; font-size: 0.85em; }
</style>
</head>
<body>
<h1>Scheduler Control Panel</h1>
<div id="error-bar"></div>

<div class="status-bar">
  <span id="scheduler-badge" class="badge">...</span>
  &nbsp;
  <span id="locked-badge"></span>
  &nbsp;&nbsp;
  Progress: <span id="progress">–</span>
  &nbsp;&nbsp;
  Next run: <span id="next-run">–</span>
  &nbsp;&nbsp;
  Decision: <span id="decision">–</span>
</div>

<div class="section">
  <h2>Scheduler</h2>
  <button id="btn-toggle">Toggle pause/resume</button>
</div>

<div class="section">
  <h2>Run topic</h2>
  Module: <input id="inp-mod" type="number" min="1" max="40" value="1" style="width:4em">
  Topic: <input id="inp-top" type="number" min="1" max="99" value="1" style="width:4em">
  Grade: <select id="inp-grade"><option>8</option><option selected>9</option><option>10</option></select>
  <button id="btn-run">Run</button>
</div>

<div class="section">
  <h2>Actions</h2>
  <button id="btn-scan">Scan pending</button>
  <button id="btn-hacer" disabled title="Phase 2 — blocked on campus recon">Hacer pendientes (Phase 2)</button>
</div>

<div class="section">
  <h2>Last results</h2>
  <div id="log-tail">–</div>
</div>

<script>
const errBar = document.getElementById('error-bar');

async function post(action, args) {
  errBar.textContent = '';
  try {
    const r = await fetch('/action', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, args }),
    });
    const data = await r.json();
    if (!r.ok) { errBar.textContent = JSON.stringify(data); }
    return data;
  } catch (e) {
    errBar.textContent = e.message;
    return null;
  }
}

async function refresh() {
  try {
    const s = await fetch('/status').then(r => r.json());

    const badge = document.getElementById('scheduler-badge');
    badge.textContent = s.paused ? 'PAUSED' : 'RUNNING';
    badge.className = 'badge ' + (s.paused ? 'badge-paused' : 'badge-running');

    const lb = document.getElementById('locked-badge');
    if (s.locked) {
      lb.textContent = 'LOCKED';
      lb.className = 'badge badge-locked';
    } else {
      lb.textContent = '';
      lb.className = '';
    }

    document.getElementById('progress').textContent =
      s.progress ? s.progress.done + ' / ' + s.progress.total : '–';
    document.getElementById('next-run').textContent = s.nextRun || '–';
    document.getElementById('decision').textContent =
      s.decision ? s.decision.reason || '' : '–';

    const logEl = document.getElementById('log-tail');
    const entries = (s.lastResults || []).slice(-10).reverse();
    // Escape HTML to prevent DOM XSS from state file values (examCode/result/grade).
    function esc(v) {
      return String(v).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
    }
    logEl.innerHTML = entries.length
      ? entries.map(e => {
          const cls = (e.result === 'ok' || e.result === 'submitted') ? 'log-ok' : 'log-err';
          const ts = esc((e.at || '').replace('T', ' ').slice(0, 19));
          return '<div class="log-entry ' + cls + '">'
            + ts + ' ' + esc(e.examCode || '') + ' → ' + esc(e.result || '') + ' (grade ' + esc(e.grade || '') + ')'
            + '</div>';
        }).join('')
      : '<div>–</div>';
  } catch (e) {
    errBar.textContent = 'Status fetch failed: ' + e.message;
  }
}

document.getElementById('btn-toggle').addEventListener('click', async () => {
  const s = await fetch('/status').then(r => r.json());
  await post('toggle-scheduler', { on: s.paused }); // on:true → resume (paused=false)
  await refresh();
});

document.getElementById('btn-run').addEventListener('click', async () => {
  const mod = parseInt(document.getElementById('inp-mod').value, 10);
  const top = parseInt(document.getElementById('inp-top').value, 10);
  const grade = parseInt(document.getElementById('inp-grade').value, 10);
  await post('run-tema', { module: mod, topic: top, grade });
  await refresh();
});

document.getElementById('btn-scan').addEventListener('click', async () => {
  await post('scan-pending', {});
  await refresh();
});

refresh();
setInterval(refresh, 4000);
</script>
</body>
</html>`;

// ---------------------------------------------------------------------------
// Request handler (exported for unit testing — no socket dependency)
// ---------------------------------------------------------------------------

/**
 * Handle a single HTTP request. Accepts an optional controlCore override for
 * dependency injection in tests.
 * @param {http.IncomingMessage} req
 * @param {http.ServerResponse} res
 * @param {object} core - controlCore instance
 * @returns {Promise<void>}
 */
async function handleRequest(req, res, core) {
  const { method, url } = req;

  // -------------------------------------------------------------------------
  // GET /
  // -------------------------------------------------------------------------
  if (method === 'GET' && url === '/') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(DASHBOARD_HTML);
    return;
  }

  // -------------------------------------------------------------------------
  // GET /status
  // -------------------------------------------------------------------------
  if (method === 'GET' && url === '/status') {
    try {
      const status = core.getStatus();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(status));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'internal', message: err.message }));
    }
    return;
  }

  // -------------------------------------------------------------------------
  // POST /action
  // -------------------------------------------------------------------------
  if (method === 'POST' && url === '/action') {
    // Collect body with a 64 KB size cap and an error handler so the Promise
    // always settles (no hang if the client disconnects before sending 'end').
    const MAX_BODY = 64 * 1024; // 64 KB — more than enough for any action payload
    let raw = '';
    let bodyErr = null;
    await new Promise((resolve) => {
      req.on('data', chunk => {
        raw += chunk;
        if (raw.length > MAX_BODY) {
          bodyErr = new Error('request body too large');
          req.destroy();
          resolve();
        }
      });
      req.on('end', resolve);
      req.on('error', (e) => { bodyErr = e; resolve(); });
    });

    if (bodyErr) {
      if (!res.headersSent) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'bad_request', message: bodyErr.message }));
      }
      return;
    }

    // Parse JSON
    let body;
    try {
      body = JSON.parse(raw);
    } catch {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'bad_request', message: 'invalid JSON body' }));
      return;
    }

    const { action, args = {} } = body;

    // Dispatch
    let result;
    try {
      switch (action) {
        case 'toggle-scheduler':
          // `on` must be an explicit boolean. Missing or non-boolean `args.on`
          // returns 400 rather than silently defaulting to pause.
          if (typeof args.on !== 'boolean') {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'bad_request', message: 'args.on must be a boolean' }));
            return;
          }
          result = core.toggleScheduler(args.on);
          break;
        case 'run-tema':
          result = await Promise.resolve(core.runTema(args));
          break;
        case 'scan-pending':
          result = await Promise.resolve(core.scanPending());
          break;
        case 'settings':
          result = await Promise.resolve(core.saveSettings(args));
          break;
        case 'hacer-pendientes':
          result = core.hacerPendientes();
          break;
        default:
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'unknown_action', action }));
          return;
      }
    } catch (err) {
      if (err.code === 'LOCKED') {
        res.writeHead(409, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'locked', lockedBy: err.lockedBy || null }));
        return;
      }
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'internal', message: err.message }));
      return;
    }

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(result));
    return;
  }

  // -------------------------------------------------------------------------
  // 404 for everything else
  // -------------------------------------------------------------------------
  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: 'not_found' }));
}

// ---------------------------------------------------------------------------
// Server factory (exported for testing with ephemeral port)
// ---------------------------------------------------------------------------

/**
 * Create an http.Server that handles requests using the given controlCore.
 * Caller is responsible for calling server.listen(...) and server.close().
 * @param {object} [core] - controlCore instance (defaults to real control-core.js)
 * @returns {http.Server}
 */
function createServer(core) {
  const resolvedCore = core || controlCoreDefault;
  return http.createServer((req, res) => {
    handleRequest(req, res, resolvedCore).catch(err => {
      try {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'uncaught', message: err.message }));
      } catch { /* res may already be destroyed */ }
    });
  });
}

// ---------------------------------------------------------------------------
// Main entry-point (node src/panel.js)
// ---------------------------------------------------------------------------

if (require.main === module) {
  const server = createServer();
  server.listen(DEFAULT_PORT, DEFAULT_HOST, () => {
    console.log(`[panel] Listening on http://${DEFAULT_HOST}:${DEFAULT_PORT}`);
    console.log('[panel] Press Ctrl+C to stop.');
  });
  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      console.error(`[panel] Port ${DEFAULT_PORT} is already in use. Is panel.js already running?`);
    } else {
      console.error(`[panel] Server error: ${err.message}`);
    }
    process.exit(1);
  });
}

module.exports = { handleRequest, createServer };
