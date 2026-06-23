#!/usr/bin/env node
'use strict';

// Scheduler tick — the unattended driver's single step. Windows Task Scheduler
// fires this every ~30 min during the study window. It is cheap when there's
// nothing to do (no Claude, no browser) and only escalates to a real exam run
// when decideTick says so AND the Telegram rescue net is alive.
//
// Usage: node scripts/tick.js [--dry] [--now <ISO>]
//   --dry : run all the decision/notify logic but DO NOT invoke Claude / open an exam.

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { decideTick, recordResult } = require('../src/scheduler-core');
const { loadConfig } = require('../src/config');
const { telegramHealthcheck, telegramSend, formatRescueMessage } = require('../src/notify');
const { isLocked, acquireLock, releaseLock } = require('../src/lock');

const REPO_ROOT = path.join(__dirname, '..');
const PLAN_PATH = path.join(REPO_ROOT, 'plan.json');
const STATE_PATH = path.join(REPO_ROOT, 'scheduler-state.json');

// ---------------------------------------------------------------------------
// Arg parsing
// ---------------------------------------------------------------------------
const argv = process.argv.slice(2);
const DRY = argv.includes('--dry');
const nowArg = (() => {
  const i = argv.indexOf('--now');
  return i !== -1 ? argv[i + 1] : null;
})();
const NOW = nowArg ? new Date(nowArg) : new Date();

function log(msg) {
  console.log(`[tick ${NOW.toISOString()}] ${msg}`);
}

// ---------------------------------------------------------------------------
// State + plan IO
// ---------------------------------------------------------------------------
function loadPlan() {
  return JSON.parse(fs.readFileSync(PLAN_PATH, 'utf8'));
}
function loadState() {
  try {
    return JSON.parse(fs.readFileSync(STATE_PATH, 'utf8'));
  } catch {
    return { submitted: [], skipped: [], history: [], backoffUntil: null };
  }
}
function saveState(s) {
  fs.writeFileSync(STATE_PATH, JSON.stringify(s, null, 2), 'utf8');
}

function loadDoResult(code) {
  try {
    return JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'dumps', `do-result-${code}.json`), 'utf8'));
  } catch {
    return null;
  }
}

// Capacity model: decideTick says HOW MANY + WHAT grade, never which exam. The
// campus unlocks one exam at a time and re-injected failures reorder the chain,
// so we resolve the actual exam LIVE from a fresh pending scan. Returns the
// examCode of the currently-unlocked exam, or null (campus down / nothing left).
function resolveUnlockedExam() {
  const scan = spawnSync('node src/navigator.js explore-pending no', {
    cwd: REPO_ROOT,
    shell: true,
    encoding: 'utf8',
    timeout: 6 * 60 * 1000, // generous: login + full temario scan on a slow campus
  });
  // spawnSync sets `error` only for OS-level failures (ENOENT/timeout); a campus/login
  // failure surfaces as a non-zero exit. Check both, or we'd silently fall back to a
  // stale pending dump and target a locked exam.
  if (scan.error || scan.status !== 0) {
    log(`⚠️ scan de pending falló: ${scan.error ? scan.error.message : `exit ${scan.status}`}`);
    return null;
  }
  const dumps = path.join(REPO_ROOT, 'dumps');
  let latest;
  try {
    // Sort by the epoch in the filename (deterministic; an mtime touch on an old
    // dump must not make it look newest).
    const files = fs.readdirSync(dumps)
      .filter(f => f.startsWith('pending-') && f.endsWith('.json'))
      .sort((a, b) => b.localeCompare(a));
    if (!files.length) return null;
    latest = JSON.parse(fs.readFileSync(path.join(dumps, files[0]), 'utf8'));
  } catch (e) {
    log(`⚠️ no pude leer el pending: ${e.message}`);
    return null;
  }
  const unlocked = (latest.pending || []).find(x => x.examUrl);
  if (!unlocked) return null;
  if (unlocked.examCode) return unlocked.examCode;
  if (unlocked.module != null && unlocked.topic != null) return `M${unlocked.module}T${unlocked.topic}`;
  return null;
}

// Answers for the rescue message: prefer the grade-adjusted sentinel, fall back
// to the raw (grade-10) answers, so Mike always gets something to type.
function loadRescueAnswers(code) {
  const dir = path.join(REPO_ROOT, 'exams');
  for (const name of [`respuestas-${code}.submit.json`, `respuestas-${code}.json`]) {
    try {
      const doc = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
      const arr = doc.answers || doc.respuestas || [];
      if (Array.isArray(arr) && arr.length) return arr;
    } catch { /* try next */ }
  }
  return [];
}

function loadTitle(code) {
  try {
    const doc = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'dumps', `exam-${code}.json`), 'utf8'));
    return doc.topicTitle || '';
  } catch {
    return '';
  }
}

// ---------------------------------------------------------------------------
// Claude headless invocation (the only step that opens a real exam)
// ---------------------------------------------------------------------------
function runExamHeadless(code, grade) {
  const m = code.match(/^M(\d+)T(\d+)$/);
  if (!m) return { ok: false, reason: `bad-code:${code}` };
  const [, mod, top] = m;

  // Permissions: a dedicated allowlist settings file + PreToolUse hook (Phase 2b-iii)
  // keeps this constrained. If a command falls outside it, the hook denies and the
  // run aborts (no hanging) — the failure surfaces as a missing/aborted do-result.
  const settings = path.join(REPO_ROOT, '.claude', 'scheduler-settings.json');
  // mod/top/grade are validated integers — safe to interpolate. Pass the whole
  // command as a single string (not an args array) so shell:true doesn't trip
  // DEP0190, and so cmd.exe — not Git Bash — runs it (no /slash path-mangling).
  // HEADLESS variant: /hacer-tema-headless never yields the turn (foreground poll
  // instead of background+notification). Plain /hacer-tema yields under `claude -p`
  // one-shot and the session dies, killing the concurrent do-exam (the headless
  // blocker found 18-jun). Do NOT switch this back to /hacer-tema.
  let cmd = `claude -p "/hacer-tema-headless ${mod} ${top} ${grade}"`;
  // The candado: a dedicated allowlist + dontAsk mode auto-denies anything outside
  // the allowlist (no hang) and overrides the global bypassPermissions default. We
  // do NOT use --bare: it would skip the slash-command/agent discovery that
  // /hacer-tema and the exam-support subagent rely on.
  if (fs.existsSync(settings)) cmd += ` --settings "${settings}" --permission-mode dontAsk`;

  log(`→ ${cmd}`);
  const res = spawnSync(cmd, {
    cwd: REPO_ROOT,
    shell: true,
    encoding: 'utf8',
    timeout: 55 * 60 * 1000, // generous: exam timer + answering
  });
  if (res.error) return { ok: false, reason: res.error.message };
  return { ok: res.status === 0, status: res.status, stdout: res.stdout, stderr: res.stderr };
}

// ---------------------------------------------------------------------------
// Rescue notification
// ---------------------------------------------------------------------------
async function notifyRescue(code, reason, remainingSec) {
  const answers = loadRescueAnswers(code);
  const title = loadTitle(code);
  const text = formatRescueMessage({ code, title, reason, remainingSec, answers });
  const r = await telegramSend(text);
  log(`rescate Telegram: ${r.ok ? 'enviado' : `FALLÓ (${r.reason})`}`);
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------
(async () => {
  const plan = loadPlan();
  let state = loadState();
  const cfg = loadConfig();

  const decision = decideTick({ plan, state, now: NOW, cfg });
  if (!decision.run) {
    log(`sin acción: ${decision.reason}${decision.nextEligibleAt ? ` (próximo: ${decision.nextEligibleAt})` : ''}`);
    return;
  }

  const { grade } = decision;
  log(`listo para correr (nota objetivo ${grade}); el examen se resuelve del pending desbloqueado`);

  // Pre-exam health-check: no live bot → no exam (we'd lose the rescue net).
  const hc = telegramHealthcheck();
  if (!hc.ok) {
    log(`🛑 bot de Telegram no disponible (${hc.reason}). NO abro examen; reintento en el próximo tick.`);
    return;
  }
  log(`bot Telegram OK (heartbeat ${hc.ageSec}s)`);

  if (DRY) {
    log(`DRY: resolvería el examen desbloqueado y correría /hacer-tema con nota ${grade}. No escaneo ni abro examen.`);
    return;
  }

  // Concurrency guard: if a manual panel action (run-tema / scan) is holding the lock,
  // skip this tick rather than open a second campus session (the campus boots the second
  // session). The lock is released by the action in its finally block; the next tick will
  // retry normally.
  if (isLocked()) {
    log('ocupado por acción manual, salteo este tick');
    return;
  }

  // Acquire the lock inside the try/finally so a TOCTOU throw from acquireLock
  // (the write-then-reread race path) is caught by the finally and releaseLock()
  // is skipped when no lock was actually taken (lockAcquired flag guards this).
  let lockAcquired = false;
  try {
    acquireLock('tick');
    lockAcquired = true;

    // Resolve the live unlocked exam (one scan, only now that we've decided to run).
    const examCode = resolveUnlockedExam();
    if (!examCode) {
      log('🛑 No hay examen desbloqueado (campus caído o todo al día). Reintento en el próximo tick.');
      return;
    }
    log(`examen desbloqueado: ${examCode} (nota objetivo ${grade})`);

    // Real run. Stamp the attempt time BEFORE the (up-to-55-min) run so a run that
    // crosses midnight is still attributed to the day it started on.
    const at = new Date().toISOString();
    const run = runExamHeadless(examCode, grade);
    const result = loadDoResult(examCode);

    if (result && result.submitted === true) {
      state = recordResult(state, { examCode, grade, result: 'ok', at });
      saveState(state);
      log(`✅ ${examCode} ENTREGADO. Estado actualizado.`);
      return;
    }

    // Anything else is a failure → keep it out of submitted (retryable), backoff, rescue.
    const reason = (result && result.aborted) || (run.ok ? 'no-result' : `claude-failed:${run.reason || run.status}`);
    const remaining = result && result.remaining != null ? result.remaining : null;
    state = recordResult(state, { examCode, grade, result: reason, at });
    saveState(state);
    log(`⚠️ ${examCode} NO entregado (${reason}). Backoff agendado. Mando rescate por Telegram.`);
    await notifyRescue(examCode, reason, remaining);
  } catch (err) {
    if (err.code === 'LOCKED') {
      // TOCTOU race: acquireLock detected a foreign PID after writing — skip this tick.
      log(`ocupado por acción manual (carrera de candado), salteo este tick`);
      return;
    }
    throw err; // re-throw unexpected errors so Task Scheduler logs them
  } finally {
    if (lockAcquired) releaseLock();
  }
})();
