#!/usr/bin/env node
'use strict';

// Scheduler CLI — reads plan.json + scheduler-state.json and drives tick decisions.
// Usage:
//   node src/scheduler.js next [n]
//   node src/scheduler.js skip <examCode>
//   node src/scheduler.js status
//   node src/scheduler.js should-run

const fs = require('fs');
const path = require('path');
const { decideTick, toLocalDateStr } = require('./scheduler-core');

const PLAN_PATH = path.join(__dirname, '..', 'plan.json');
const STATE_PATH = path.join(__dirname, '..', 'scheduler-state.json');

// ---------------------------------------------------------------------------
// I/O helpers
// ---------------------------------------------------------------------------

function loadPlan() {
  if (!fs.existsSync(PLAN_PATH)) {
    console.error(`❌ plan.json no encontrado. Corré primero: node scripts/build-plan.js`);
    process.exit(1);
  }
  return JSON.parse(fs.readFileSync(PLAN_PATH, 'utf8'));
}

function loadState() {
  if (!fs.existsSync(STATE_PATH)) {
    return { submitted: [], skipped: [], history: [] };
  }
  try {
    return JSON.parse(fs.readFileSync(STATE_PATH, 'utf8'));
  } catch (e) {
    console.error('⚠️ scheduler-state.json inválido, usando estado vacío.');
    return { submitted: [], skipped: [], history: [] };
  }
}

function saveState(state) {
  fs.writeFileSync(STATE_PATH, JSON.stringify(state, null, 2), 'utf8');
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

/**
 * Print the next N pending items (not yet submitted or skipped).
 * @param {object} plan
 * @param {object} state
 * @param {number} n
 */
function cmdNext(plan, state, n) {
  // Capacity model: the plan no longer names specific exams (resolved live by the
  // driver). Show upcoming SLOTS by day — date + slot grade — from today onward.
  const todayStr = toLocalDateStr(new Date());
  const results = [];

  for (const day of plan.days) {
    if (day.date < todayStr) continue;
    for (let i = 0; i < day.items.length; i++) {
      results.push({ date: day.date, slot: i + 1, grade: day.items[i].grade });
      if (results.length >= n) break;
    }
    if (results.length >= n) break;
  }

  if (results.length === 0) {
    console.log('✅ No hay slots próximos en el plan.');
    return;
  }

  console.log(`📋 Próximos ${results.length} slot(s):`);
  for (const r of results) {
    console.log(`   ${r.date}  slot ${r.slot}  nota→${r.grade}`);
  }
}

/**
 * Add examCode to skipped and persist.
 * @param {object} state
 * @param {string} examCode
 */
function cmdSkip(state, examCode) {
  if (!examCode) {
    console.error('❌ Uso: node src/scheduler.js skip <examCode>');
    process.exit(1);
  }
  if (state.skipped.includes(examCode)) {
    console.log(`⚠️  ${examCode} ya estaba en skipped.`);
    return;
  }
  state.skipped.push(examCode);
  saveState(state);
  console.log(`⏭  ${examCode} agregado a skipped.`);
}

/**
 * Print overall status.
 * @param {object} plan
 * @param {object} state
 */
function cmdStatus(plan, state) {
  // Capacity model: progress is measured by SUCCESSFUL submissions (history /
  // submitted), not by matching plan forecast codes against live exam codes.
  const totalCapacity = plan.days.reduce((s, d) => s + d.items.length, 0);
  const submittedCount = (state.submitted || []).length;

  console.log(`📊 Estado del plan (modelo de capacidad):`);
  console.log(`   Capacidad total: ${totalCapacity}`);
  console.log(`   Entregados:      ${submittedCount}`);
  console.log(`   Restantes:       ${Math.max(0, totalCapacity - submittedCount)}`);

  const todayStr = toLocalDateStr(new Date());
  const todayEntry = plan.days.find(d => d.date === todayStr);
  if (!todayEntry) {
    console.log(`\n📅 Hoy (${todayStr}): sin plan.`);
    return;
  }
  const quota = todayEntry.items.length;
  const doneToday = new Set(
    (state.history || [])
      .filter(h => h.at && toLocalDateStr(new Date(h.at)) === todayStr && (h.result === 'ok' || h.result === 'submitted'))
      .map(h => h.examCode)
  ).size;
  console.log(`\n📅 Hoy (${todayStr}): ${doneToday}/${quota} entregado(s).`);
  todayEntry.items.forEach((item, i) => {
    console.log(`   ${i < doneToday ? '✅' : '⏳'}  slot ${i + 1}  nota→${item.grade}`);
  });
}

/**
 * Evaluate whether to run a topic right now and print the JSON decision.
 * @param {object} plan
 * @param {object} state
 */
function cmdShouldRun(plan, state) {
  const result = decideTick({ plan, state, now: new Date() });
  console.log(JSON.stringify(result, null, 2));
}

// ---------------------------------------------------------------------------
// Exports (for programmatic use)
// ---------------------------------------------------------------------------

module.exports = {
  loadPlan,
  loadState,
  saveState,
  cmdNext,
  cmdSkip,
  cmdStatus,
  cmdShouldRun,
};

// ---------------------------------------------------------------------------
// CLI dispatcher
// ---------------------------------------------------------------------------

if (require.main === module) {
  const [,, command, ...rest] = process.argv;

  const plan = loadPlan();
  const state = loadState();

  switch (command) {
    case 'next': {
      const n = rest[0] ? parseInt(rest[0], 10) : 5;
      cmdNext(plan, state, n);
      break;
    }
    case 'skip': {
      cmdSkip(state, rest[0]);
      break;
    }
    case 'status': {
      cmdStatus(plan, state);
      break;
    }
    case 'should-run': {
      cmdShouldRun(plan, state);
      break;
    }
    default: {
      console.error(`❌ Comando desconocido: "${command}"`);
      console.error('   Opciones: next [n] | skip <examCode> | status | should-run');
      process.exit(1);
    }
  }
}
