'use strict';

/**
 * control-core.js — Action authority for the control panel.
 *
 * This is the single writer of actions and the only lock owner.
 * Panel (HTTP) and Telegram frontends call into this module; neither holds
 * business logic. Long-running campus work is delegated to child processes
 * (mirrors tick.js pattern) so the core never holds a browser open in-process.
 *
 * Exported actions:
 *   getStatus()                    — pure read, no lock
 *   toggleScheduler(on)            — flips paused in state file, no lock
 *   runTema({ module, topic, grade }) — acquires lock, spawns campus process
 *   scanPending()                  — acquires lock, spawns explore-pending
 *   hacerPendientes()              — stub (Phase 2, blocked on campus recon)
 */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const { decideTick, toLocalDateStr } = require('./scheduler-core');
const { loadConfig, deepMerge } = require('./config');
const { acquireLock, releaseLock, isLocked, readLock } = require('./lock');

const REPO_ROOT = path.join(__dirname, '..');

// ---------------------------------------------------------------------------
// Path resolution — env overrides allow unit tests to inject temp paths
// without touching real files
// ---------------------------------------------------------------------------

const STATE_PATH = process.env.STATE_PATH_OVERRIDE
  || path.join(REPO_ROOT, 'scheduler-state.json');

const PLAN_PATH = process.env.PLAN_PATH_OVERRIDE
  || path.join(REPO_ROOT, 'plan.json');

const CONFIG_PATH = process.env.CONFIG_PATH_OVERRIDE
  || path.join(REPO_ROOT, 'config.json');

// ---------------------------------------------------------------------------
// Local I/O helpers (do NOT reuse scheduler.js to avoid its process.exit)
// ---------------------------------------------------------------------------

function loadState() {
  if (!fs.existsSync(STATE_PATH)) {
    return { submitted: [], skipped: [], history: [] };
  }
  try {
    return JSON.parse(fs.readFileSync(STATE_PATH, 'utf8'));
  } catch {
    return { submitted: [], skipped: [], history: [] };
  }
}

function saveState(state) {
  fs.writeFileSync(STATE_PATH, JSON.stringify(state, null, 2), 'utf8');
}

function loadPlan() {
  if (!fs.existsSync(PLAN_PATH)) return null;
  try {
    return JSON.parse(fs.readFileSync(PLAN_PATH, 'utf8'));
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// getStatus — pure read, never acquires the lock
// ---------------------------------------------------------------------------

/**
 * Returns a snapshot of the scheduler's current state.
 * Safe to poll — no lock acquired, no side effects.
 *
 * Required fields per spec GET /status contract:
 *   { paused, nextRun, progress, lastResults, locked }
 * Additional fields are included as a superset for richer panel display.
 *
 * @returns {{ paused: boolean, nextRun: object|null,
 *             progress: { done: number, quota: number },
 *             lastResults: any[],
 *             locked: boolean, lockedBy: object|null,
 *             todayDone: number, todayQuota: number,
 *             lastHistory: any[] }}
 */
function getStatus() {
  const state = loadState();
  const plan  = loadPlan();
  const now   = new Date();

  const paused = Boolean(state.paused);

  // Derive scheduling decision (pure, cheap). Load config here and pass it
  // so decideTick stays pure (no file IO inside the pure function).
  const cfg = loadConfig();
  let nextRun = null;
  if (plan) {
    try {
      nextRun = decideTick({ plan, state, now, cfg });
    } catch {
      nextRun = { run: false, reason: 'error' };
    }
  }

  // Today's progress
  const todayStr = toLocalDateStr(now);
  const todayEntry = plan && plan.days ? plan.days.find(d => d.date === todayStr) : null;
  const todayQuota = todayEntry ? todayEntry.items.length : 0;
  const todayAttempts = (state.history || []).filter(
    h => h.at && toLocalDateStr(new Date(h.at)) === todayStr
  );
  const todayDone = new Set(
    todayAttempts
      .filter(h => h.result === 'ok' || h.result === 'submitted')
      .map(h => h.examCode)
  ).size;

  // Spec-required progress shape
  const progress = { done: todayDone, quota: todayQuota };

  // Lock snapshot — lockedBy uses startedAt per spec contract
  const locked   = isLocked();
  const lockedBy = locked ? readLock() : null;

  // Recent history tail (last 10) — also surfaced as lastResults (spec name)
  const lastHistory = (state.history || []).slice(-10);
  const lastResults = lastHistory;

  return { paused, nextRun, progress, lastResults, locked, lockedBy, todayDone, todayQuota, lastHistory, config: cfg };
}

// ---------------------------------------------------------------------------
// toggleScheduler — plain JSON write, no lock acquisition
// ---------------------------------------------------------------------------

/**
 * Pause or resume the scheduler by flipping state.paused.
 * On=true → paused:false (running). On=false → paused:true (paused).
 * No lock acquired — pausing must work even during a locked run.
 *
 * Atomic-ish: re-reads state immediately before saving and patches ONLY the
 * `paused` field to minimize clobbering tick.js history writes.
 *
 * @param {boolean} on - true = resume (paused:false), false = pause (paused:true)
 * @returns {{ paused: boolean }}
 */
function toggleScheduler(on) {
  // Re-read immediately before saving to get the freshest copy (minimises
  // clobber window against tick.js concurrent history writes).
  const state = loadState();
  state.paused = !on;
  saveState(state);
  return { paused: state.paused };
}

// ---------------------------------------------------------------------------
// runTema — acquires lock, spawns campus process
// ---------------------------------------------------------------------------

/**
 * Run the exam pipeline for a specific topic.
 * Acquires the lock, spawns the headless exam process, then releases the lock.
 *
 * @param {{ module: number, topic: number, grade: number }} opts
 * @returns {{ ok: boolean, reason?: string, output?: string }}
 * @throws {Error} code='LOCKED', err.lockedBy={pid,startedAt,action} when the lock
 *                 is held by a live process (lock contention)
 */
function runTema({ module: mod, topic, grade }) {
  // Validate args before acquiring the lock
  if (!Number.isInteger(mod) || mod < 1) {
    return { ok: false, reason: 'invalid-args', detail: 'module must be a positive integer' };
  }
  if (!Number.isInteger(topic) || topic < 1) {
    return { ok: false, reason: 'invalid-args', detail: 'topic must be a positive integer' };
  }
  if (![8, 9, 10].includes(grade)) {
    return { ok: false, reason: 'invalid-args', detail: 'grade must be 8, 9, or 10' };
  }

  acquireLock('run-tema');
  try {
    const cmd = `claude -p "/hacer-tema-headless ${mod} ${topic} ${grade}" --settings .claude/settings.json --permission-mode dontAsk`;
    const res = spawnSync(cmd, {
      cwd: REPO_ROOT,
      shell: true,
      encoding: 'utf8',
      timeout: 55 * 60 * 1000, // 55-minute ceiling (same as tick.js)
    });

    if (res.error) {
      return { ok: false, reason: 'spawn-error', detail: String(res.error) };
    }
    if (res.status !== 0) {
      return { ok: false, reason: 'non-zero-exit', code: res.status, stderr: res.stderr };
    }

    // Read result file if available
    const resultPath = path.join(REPO_ROOT, 'dumps', `do-result-M${mod}T${topic}.json`);
    let result = null;
    if (fs.existsSync(resultPath)) {
      try { result = JSON.parse(fs.readFileSync(resultPath, 'utf8')); } catch { /* ignore */ }
    }

    return { ok: true, result };
  } finally {
    releaseLock();
  }
}

// ---------------------------------------------------------------------------
// scanPending — acquires lock, spawns explore-pending
// ---------------------------------------------------------------------------

/**
 * Invoke the explore-pending flow and return a summary of the latest pending dump.
 * Acquires the lock to avoid concurrent campus access.
 *
 * @returns {{ ok: boolean, pendingCount?: number, reason?: string }}
 * @throws {Error} code='LOCKED', err.lockedBy={pid,startedAt,action} when the lock
 *                 is held by a live process (lock contention)
 */
function scanPending() {
  acquireLock('scan');
  try {
    const cmd = 'node src/navigator.js explore-pending no';
    const res = spawnSync(cmd, {
      cwd: REPO_ROOT,
      shell: true,
      encoding: 'utf8',
      timeout: 6 * 60 * 1000, // 6-minute ceiling (mirrors tick.js resolveUnlockedExam)
    });

    if (res.error) {
      return { ok: false, reason: 'spawn-error', detail: String(res.error) };
    }
    if (res.status !== 0) {
      return { ok: false, reason: 'non-zero-exit', code: res.status, stderr: res.stderr };
    }

    // Find the latest pending dump
    const dumpsDir = path.join(REPO_ROOT, 'dumps');
    let latestPending = null;
    if (fs.existsSync(dumpsDir)) {
      const files = fs.readdirSync(dumpsDir)
        .filter(f => f.startsWith('pending-') && f.endsWith('.json'))
        .sort()
        .reverse();
      if (files.length > 0) {
        try {
          latestPending = JSON.parse(fs.readFileSync(path.join(dumpsDir, files[0]), 'utf8'));
        } catch { /* ignore */ }
      }
    }

    return { ok: true, pendingCount: Array.isArray(latestPending) ? latestPending.length : null };
  } finally {
    releaseLock();
  }
}

// ---------------------------------------------------------------------------
// saveSettings — merge config.json and rebuild plan (spec RT-5/RT-6)
// ---------------------------------------------------------------------------

/**
 * Keys accepted by saveSettings. Only keys that ACTUALLY change runtime behavior
 * are accepted — no silent no-ops.
 *
 * Accepted:
 *   window    — startHour/endHour are read by decideTick via loadConfig()
 *   schedule  — schedule.to is passed as --to to build-plan on rebuild
 *
 * Intentionally excluded (reserved for a future phase when cfg is threaded into
 * the deterministic plan generator's dailyQuota() / pickGrade() functions):
 *   dailyQuota — currently hardcoded in scheduler-core.js dailyQuota()
 *   grade      — currently hardcoded in scheduler-core.js pickGrade()
 * Passing these keys would write them to config.json but nothing would read them,
 * creating a false impression that the setting took effect.
 */
const KNOWN_CONFIG_KEYS = new Set(['window', 'schedule']);

/**
 * Validate and persist a partial config update, then rebuild the study plan
 * preserving the original start date.
 *
 * Acquires the lock before writing (settings + rebuild must not collide with
 * a live exam run that is writing scheduler-state.json).
 *
 * @param {object} partialConfig - Only known config keys are accepted.
 * @returns {{ ok: boolean, config?: object, rebuilt: boolean, reason?: string }}
 * @throws {Error} code='LOCKED' when the lock is held by a live process
 */
function saveSettings(partialConfig) {
  // Validate args: must not be empty and must contain only known keys.
  const keys = Object.keys(partialConfig || {});
  if (keys.length === 0) {
    return { ok: false, reason: 'empty-args', rebuilt: false };
  }
  const unsupportedKeys = keys.filter(k => !KNOWN_CONFIG_KEYS.has(k));
  if (unsupportedKeys.length > 0) {
    // Return the first unsupported key in the spec-mandated shape.
    // dailyQuota/grade are intentionally unsupported until the deterministic
    // generator is threaded with cfg; any other unrecognised key is also rejected.
    return { ok: false, reason: 'unsupported-key', key: unsupportedKeys[0], rebuilt: false };
  }

  // Validate values before acquiring the lock or writing anything.
  if (partialConfig.window !== undefined) {
    const w = partialConfig.window;
    const sh = w && w.startHour;
    const eh = w && w.endHour;
    if (sh !== undefined && (!Number.isInteger(sh) || sh < 0 || sh > 23)) {
      return { ok: false, reason: 'invalid-value', detail: 'window.startHour must be an integer in [0,23]', rebuilt: false };
    }
    if (eh !== undefined && (!Number.isInteger(eh) || eh < 0 || eh > 23)) {
      return { ok: false, reason: 'invalid-value', detail: 'window.endHour must be an integer in [0,23]', rebuilt: false };
    }
    if (sh !== undefined && eh !== undefined && eh <= sh) {
      return { ok: false, reason: 'invalid-value', detail: 'window.endHour must be greater than window.startHour', rebuilt: false };
    }
  }
  if (partialConfig.schedule !== undefined) {
    const s = partialConfig.schedule;
    if (s && s.to !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(s.to)) {
      return { ok: false, reason: 'invalid-value', detail: 'schedule.to must match YYYY-MM-DD', rebuilt: false };
    }
  }

  acquireLock('settings');
  try {
    // Read existing config (full merge target)
    let existing = {};
    try {
      existing = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
      if (!existing || typeof existing !== 'object' || Array.isArray(existing)) {
        existing = {};
      }
    } catch { /* missing or invalid — start from empty */ }

    // Deep merge: partialConfig nested keys are merged into existing, not replaced.
    // e.g. {window:{startHour:16}} keeps existing window.endHour instead of dropping it.
    // Uses deepMerge from config.js (the same function that merges config over defaults).
    const merged = deepMerge(existing, partialConfig);
    fs.writeFileSync(CONFIG_PATH, JSON.stringify(merged, null, 2), 'utf8');

    // Rebuild plan with from-preservation.
    // Read the existing plan to extract its original `from` and `seed` so the
    // rebuild does not re-slot already-past days (design ADR-6).
    let rebuilt = false;
    const plan = loadPlan();
    if (plan && plan.from) {
      const fromArg = plan.from;
      const seedArg = plan.seed !== undefined ? String(plan.seed) : '20260528';
      // schedule.to comes from the just-written merged config; fall back to the
      // existing plan's `to` so a window-only update does not accidentally drop the end date.
      const toArg = (merged.schedule && merged.schedule.to) || plan.to || '2026-09-08';

      // Pass --plan-out so the child writes to the PLAN_PATH override (for test isolation)
      // instead of defaulting to REPO_ROOT/plan.json. This prevents test rebuilds from
      // corrupting the real plan.json.
      const cmd = `node "${path.join(REPO_ROOT, 'scripts', 'build-plan.js')}" --from "${fromArg}" --seed "${seedArg}" --to "${toArg}" --plan-out "${PLAN_PATH}"`;
      const buildEnv = Object.assign({}, process.env);
      const res = spawnSync(cmd, {
        cwd: REPO_ROOT,
        shell: true,
        encoding: 'utf8',
        timeout: 30 * 1000, // 30-second ceiling for a local build
        env: buildEnv,
      });
      rebuilt = !res.error && res.status === 0;
    }

    return { ok: true, config: merged, rebuilt };
  } finally {
    releaseLock();
  }
}

// ---------------------------------------------------------------------------
// hacerPendientes — Phase 2 real implementation
// ---------------------------------------------------------------------------

const PENDIENTES_RESULT_PATH = process.env.PENDIENTES_RESULT_PATH_OVERRIDE
  || path.join(REPO_ROOT, 'dumps', 'pendientes-result.json');

/**
 * Open pending (non-exam) campus resources to mark them as viewed.
 *
 * Recon confirmed (obs #245): a single page.goto to FALTemarioNavRequest.aspx
 * marks the resource as completed server-side. No SCORM playback needed.
 *
 * Safety guarantee: navigator.js do-pendientes NEVER opens exam hrefs
 * (Test/Examen/Confirmar/Entregar). Only FALTemarioNavRequest URLs are opened.
 *
 * Acquires the lock for the duration (single-session browser constraint —
 * the campus kicks a second concurrent session). Mirrors the runTema pattern.
 *
 * @param {{ maxN?: number }} [opts]
 * @returns {{ ok: boolean, opened: number, scannedPending: number, errors: any[], at: string }}
 * @throws {Error} code='LOCKED' when the lock is held by a live process
 */
function hacerPendientes({ maxN = 25 } = {}) {
  // Clamp maxN to a safe integer in [0, 500] — prevents shell injection
  // when the value comes from an untrusted HTTP request body.
  const safeMaxN = Math.max(0, Math.min(500, Number.isFinite(parseInt(maxN, 10)) ? parseInt(maxN, 10) : 25));

  acquireLock('hacer-pendientes');
  try {
    // Spawn WITHOUT shell:true so the argument is passed directly to the child
    // process, never interpreted by a shell. This eliminates the injection vector.
    const res = spawnSync(process.execPath, ['src/navigator.js', 'do-pendientes', String(safeMaxN)], {
      cwd: REPO_ROOT,
      shell: false,
      encoding: 'utf8',
      timeout: 30 * 60 * 1000, // 30-minute ceiling (833 resources * ~1.5s each)
    });

    if (res.error) {
      return { ok: false, reason: 'spawn-error', detail: String(res.error), opened: 0, scannedPending: 0, errors: [] };
    }
    if (res.status !== 0) {
      return { ok: false, reason: 'non-zero-exit', code: res.status, stderr: res.stderr, opened: 0, scannedPending: 0, errors: [] };
    }

    // Read the result file written by the navigator command
    let result = { ok: true, opened: 0, scannedPending: 0, errors: [], at: new Date().toISOString() };
    if (fs.existsSync(PENDIENTES_RESULT_PATH)) {
      try {
        result = JSON.parse(fs.readFileSync(PENDIENTES_RESULT_PATH, 'utf8'));
      } catch { /* ignore parse errors, return partial result */ }
    }

    return result;
  } finally {
    releaseLock();
  }
}

// ---------------------------------------------------------------------------
// Exports
// ---------------------------------------------------------------------------

module.exports = {
  getStatus,
  toggleScheduler,
  runTema,
  scanPending,
  saveSettings,
  hacerPendientes,
};
