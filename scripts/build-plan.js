#!/usr/bin/env node
'use strict';

// CLI: build a study plan from the most recent pending-*.json dump.
// Usage: node scripts/build-plan.js [--seed N] [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--pending <path>]

const fs = require('fs');
const path = require('path');
const { buildPlan, toLocalDateStr } = require('../src/scheduler-core');

// ---------------------------------------------------------------------------
// Arg parsing
// ---------------------------------------------------------------------------

const args = process.argv.slice(2);
function getArg(flag) {
  const i = args.indexOf(flag);
  return i !== -1 ? args[i + 1] : undefined;
}

const seedArg = getArg('--seed');
const fromArg = getArg('--from');
const toArg = getArg('--to');
const pendingArg = getArg('--pending');
const planOutArg = getArg('--plan-out');

const seed = seedArg !== undefined ? parseInt(seedArg, 10) : 20260528;
// Default the start to TODAY — a stale hardcoded start silently wastes capacity
// (days already past get topics assigned to them, pushing real work into overflow).
const from = fromArg || toLocalDateStr(new Date());
const to = toArg || '2026-09-08';

// ---------------------------------------------------------------------------
// Find most recent pending-*.json
// ---------------------------------------------------------------------------

const DUMP_DIR = path.join(__dirname, '..', 'dumps');

function findLatestPending() {
  const files = fs.readdirSync(DUMP_DIR)
    .filter(f => f.startsWith('pending-') && f.endsWith('.json'))
    .map(f => ({ name: f, mt: fs.statSync(path.join(DUMP_DIR, f)).mtimeMs }))
    .sort((a, b) => b.mt - a.mt);
  if (files.length === 0) throw new Error('No pending-*.json found in dumps/');
  return path.join(DUMP_DIR, files[0].name);
}

const pendingPath = pendingArg
  ? path.resolve(pendingArg)
  : findLatestPending();

console.log(`📂 Leyendo: ${path.basename(pendingPath)}`);

// ---------------------------------------------------------------------------
// Flatten pending topics
// ---------------------------------------------------------------------------

const raw = JSON.parse(fs.readFileSync(pendingPath, 'utf8'));

const pending = raw.modules
  .slice()
  .sort((a, b) => a.num - b.num)
  .flatMap(m =>
    (m.topics || [])
      .slice()
      .sort((a, b) => (a.num || 0) - (b.num || 0))
      .filter(t => t.examCode && t.completed === false)
      .map(t => ({ examCode: t.examCode, title: t.title || '' }))
  );

console.log(`📋 Temas pendientes: ${pending.length}`);

if (pending.length === 0) {
  console.log('✅ No hay temas pendientes. Nada que planificar.');
  process.exit(0);
}

// ---------------------------------------------------------------------------
// Build plan
// ---------------------------------------------------------------------------

const plan = buildPlan({ pending, seed, from, to });

// ---------------------------------------------------------------------------
// Write plan.json
// ---------------------------------------------------------------------------

const planPath = planOutArg
  ? path.resolve(planOutArg)
  : path.join(__dirname, '..', 'plan.json');
fs.writeFileSync(planPath, JSON.stringify(plan, null, 2), 'utf8');

// ---------------------------------------------------------------------------
// Summary
// ---------------------------------------------------------------------------

const allDates = plan.days.map(d => d.date).sort();
const firstDate = allDates[0];
const lastDate = allDates[allDates.length - 1];

const allGrades = plan.days.flatMap(d => d.items.map(i => i.grade));
const gradeDist = { 8: 0, 9: 0, 10: 0 };
for (const g of allGrades) gradeDist[g] = (gradeDist[g] || 0) + 1;

console.log(`\n📅 Plan generado:`);
console.log(`   Seed:          ${seed}`);
console.log(`   Rango:         ${from} → ${to}`);
console.log(`   Días con temas: ${plan.days.length}`);
console.log(`   Primer día:    ${firstDate}`);
console.log(`   Último día:    ${lastDate}`);
console.log(`   Total items:   ${allGrades.length}`);
console.log(`   Distribución de notas: 8→${gradeDist[8]}  9→${gradeDist[9]}  10→${gradeDist[10]}`);

if (plan.unscheduled.length > 0) {
  console.log(`\n🛑 ATENCIÓN: ${plan.unscheduled.length} temas NO entran en el rango ${from} → ${to}:`);
  console.log(`   ${plan.unscheduled.join(', ')}`);
  console.log(`   → Subí el ritmo (--to más lejos o más cupo) o no llegás al deadline.`);
} else {
  console.log(`   No-asignados:  0 ✅ (todos los pendientes entran)`);
}

console.log(`\nplan written to ${planPath}`);
