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
  const done = new Set([...state.submitted, ...state.skipped]);
  const results = [];

  for (const day of plan.days) {
    for (const item of day.items) {
      if (!done.has(item.examCode)) {
        results.push({ date: day.date, examCode: item.examCode, grade: item.grade });
      }
      if (results.length >= n) break;
    }
    if (results.length >= n) break;
  }

  if (results.length === 0) {
    console.log('✅ No hay temas pendientes en el plan.');
    return;
  }

  console.log(`📋 Próximos ${results.length} tema(s) pendiente(s):`);
  for (const r of results) {
    console.log(`   ${r.date}  ${r.examCode}  nota→${r.grade}`);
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
  const totalPlanned = plan.days.reduce((s, d) => s + d.items.length, 0);
  const done = new Set([...state.submitted, ...state.skipped]);
  const remaining = totalPlanned - done.size;

  console.log(`📊 Estado del plan:`);
  console.log(`   Total planificado: ${totalPlanned}`);
  console.log(`   Entregados:        ${state.submitted.length}`);
  console.log(`   Saltados:          ${state.skipped.length}`);
  console.log(`   Restantes:         ${remaining}`);

  const todayStr = toLocalDateStr(new Date());
  const todayEntry = plan.days.find(d => d.date === todayStr);
  if (!todayEntry) {
    console.log(`\n📅 Hoy (${todayStr}): sin plan.`);
  } else {
    console.log(`\n📅 Hoy (${todayStr}):`);
    for (const item of todayEntry.items) {
      const status = state.submitted.includes(item.examCode)
        ? '✅'
        : state.skipped.includes(item.examCode)
        ? '⏭'
        : '⏳';
      console.log(`   ${status}  ${item.examCode}  nota→${item.grade}`);
    }
  }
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
