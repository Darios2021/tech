'use strict';

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');

const { formatRescueMessage } = require('../src/notify');

describe('formatRescueMessage', () => {
  const answers = [
    { index: 1, selected: 2, text: 'La cohesión funcional es la más deseable' },
    { index: 2, selected: 4, text: 'Acoplamiento de contenido' },
    { index: 3, selected: 1 }, // no text
  ];

  test('includes the exam code, title and reason', () => {
    const msg = formatRescueMessage({ code: 'M17T3', title: 'Diseño de componentes', reason: 'timeout-waiting-answers', remainingSec: 420, answers });
    assert.match(msg, /M17T3/);
    assert.match(msg, /Diseño de componentes/);
    assert.match(msg, /timeout-waiting-answers/);
  });

  test('formats remaining time in minutes', () => {
    const msg = formatRescueMessage({ code: 'M17T3', reason: 'incomplete', remainingSec: 420, answers });
    assert.match(msg, /7\s*min/); // 420s = 7 min
  });

  test('shows remaining as unknown when not provided', () => {
    const msg = formatRescueMessage({ code: 'M17T3', reason: 'incomplete', remainingSec: null, answers });
    assert.match(msg, /desconocido/i);
  });

  test('renders one line per answer with index and selected option', () => {
    const msg = formatRescueMessage({ code: 'M17T3', reason: 'incomplete', remainingSec: 420, answers });
    assert.match(msg, /Q1.*opci[oó]n\s*2/i);
    assert.match(msg, /Q2.*opci[oó]n\s*4/i);
    assert.match(msg, /Q3.*opci[oó]n\s*1/i);
  });

  test('includes option text when present', () => {
    const msg = formatRescueMessage({ code: 'M17T3', reason: 'incomplete', remainingSec: 420, answers });
    assert.match(msg, /cohesión funcional/);
  });

  test('truncates very long option text', () => {
    const long = 'x'.repeat(200);
    const msg = formatRescueMessage({ code: 'M17T3', reason: 'incomplete', remainingSec: 420, answers: [{ index: 1, selected: 1, text: long }] });
    assert.ok(!msg.includes('x'.repeat(200)), 'long text should be truncated');
    assert.match(msg, /…|\.\.\./); // ellipsis marker
  });

  test('falls back gracefully when there are no answers', () => {
    const msg = formatRescueMessage({ code: 'M17T3', reason: 'timeout-waiting-answers', remainingSec: 420, answers: [] });
    assert.match(msg, /sin respuestas/i);
    assert.match(msg, /M17T3/);
  });

  test('accepts answers under the respuestas/optionValue legacy shape too', () => {
    // older schema: { questionIndex, optionValue }
    const legacy = [{ questionIndex: 1, optionValue: '3' }];
    const msg = formatRescueMessage({ code: 'M17T3', reason: 'incomplete', remainingSec: 600, answers: legacy });
    assert.match(msg, /Q1.*opci[oó]n\s*3/i);
  });
});
