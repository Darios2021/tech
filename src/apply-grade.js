#!/usr/bin/env node
// Modifica exams/respuestas-M<N>T<M>.json para apuntar a una nota objetivo.
// Uso: node src/apply-grade.js <modulo> <tema> <nota_objetivo>
//   nota_objetivo: int 1-10 (10 = no cambia nada, 9 = 12/13 correctas, etc.)

const fs = require('fs');
const path = require('path');

const [,, modArg, topArg, gradeArg] = process.argv;
if (!modArg || !topArg || !gradeArg) {
  console.error('Uso: node src/apply-grade.js <modulo> <tema> <nota_objetivo>');
  process.exit(1);
}
const moduleNum = parseInt(modArg, 10);
const topicNum = parseInt(topArg, 10);
const targetGrade = parseInt(gradeArg, 10);
const code = `M${moduleNum}T${topicNum}`;

const ansPath = path.join(__dirname, '..', 'exams', `respuestas-${code}.json`);
const examPath = path.join(__dirname, '..', 'dumps', `exam-${code}.json`);

if (!fs.existsSync(ansPath)) {
  console.error(`No existe ${ansPath}`);
  process.exit(1);
}
if (!fs.existsSync(examPath)) {
  console.error(`No existe ${examPath}`);
  process.exit(1);
}

const ans = JSON.parse(fs.readFileSync(ansPath, 'utf8'));
const exam = JSON.parse(fs.readFileSync(examPath, 'utf8'));

const answers = ans.answers || ans.respuestas || [];
const total = answers.length;
if (!total) {
  console.error('Sin respuestas en el archivo');
  process.exit(1);
}

if (targetGrade >= 10) {
  console.log(`🎯 Nota objetivo ${targetGrade}/10 = todas correctas, sin cambios.`);
  process.exit(0);
}

// Fórmula: correctas_requeridas = ceil(targetGrade * total / 10). Nota real = correctas * 10 / total.
const correctasRequeridas = Math.ceil((targetGrade * total) / 10);
const erradas = Math.max(0, total - correctasRequeridas);
const notaReal = ((correctasRequeridas) * 10 / total).toFixed(2);

console.log(`🎯 Nota objetivo: ${targetGrade}`);
console.log(`   Total preguntas: ${total}`);
console.log(`   Correctas requeridas: ${correctasRequeridas}`);
console.log(`   A errar: ${erradas}`);
console.log(`   Nota real esperada: ${notaReal}`);

if (erradas === 0) {
  console.log(`   Sin cambios necesarios.`);
  process.exit(0);
}

// Elegir qué preguntas errar. Estrategia: índices distribuidos uniformemente, ordenados.
const indices = [];
const step = total / erradas;
for (let i = 0; i < erradas; i++) {
  indices.push(Math.floor(i * step) + Math.floor(step / 2) + 1); // 1-based
}

// Ajustar para que no se salgan del rango.
const toMiss = indices.map(i => Math.min(total, Math.max(1, i)));

console.log(`   Preguntas a errar: [${toMiss.join(', ')}]`);

function rotateValue(current, numOpts) {
  // Rotar a la opción siguiente (1-based)
  return ((current % numOpts) + 1).toString();
}

for (const qIdx of toMiss) {
  const a = answers.find(x => (x.index ?? x.questionIndex) === qIdx);
  if (!a) {
    console.warn(`   ⚠️ No encontré respuesta con index=${qIdx}`);
    continue;
  }
  const q = exam.questions.find(qq => qq.index === qIdx);
  if (!q) {
    console.warn(`   ⚠️ No encontré pregunta exam con index=${qIdx}`);
    continue;
  }
  const numOpts = q.options.length;

  // Schema nuevo: {index, selected}
  if (a.selected != null) {
    const oldSel = parseInt(a.selected, 10);
    const newSel = parseInt(rotateValue(oldSel, numOpts), 10);
    a.selected = newSel;
    a.text = `[CAMBIO INTENCIONAL → opción ${newSel}]`;
    a.confidence = 'baja';
    a.reason = `CAMBIO INTENCIONAL para nota ~${targetGrade}`;
  }
  // Schema viejo: {questionIndex, inputName, optionValue}
  else if (a.optionValue != null) {
    const oldVal = parseInt(a.optionValue, 10);
    const newVal = rotateValue(oldVal, numOpts);
    a.optionValue = newVal;
    a.optionLabel = `[CAMBIO INTENCIONAL → opción ${newVal}]`;
    a.confidence = 'baja';
    a.justification = `CAMBIO INTENCIONAL para nota ~${targetGrade}`;
  } else {
    console.warn(`   ⚠️ Q${qIdx}: schema no reconocido, no modifico.`);
    continue;
  }
  console.log(`   ✏️  Q${qIdx} cambiado.`);
}

fs.writeFileSync(ansPath, JSON.stringify(ans, null, 2));
console.log(`💾 ${ansPath}`);
console.log(`✅ ${erradas} respuestas modificadas. Nota esperada: ~${notaReal}`);
