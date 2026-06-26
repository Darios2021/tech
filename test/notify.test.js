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

  // --- session-conflict: distinct message (the campus is single-session) ---
  describe('session-conflict reason', () => {
    test('renders a dedicated "log out of the campus" message, not the generic one', () => {
      const msg = formatRescueMessage({ code: 'M18T2', title: 'Concepto de SO', reason: 'session-conflict', remainingSec: null, answers: [] });
      assert.match(msg, /M18T2/);
      assert.match(msg, /conflicto de sesi[oó]n/i);
      assert.match(msg, /cerr/i); // "cerrá tu sesión del campus"
      assert.match(msg, /reintenta/i); // tells Mike the bot will retry on its own
    });

    test('does NOT ask Mike to complete the exam by hand (no attempt was opened)', () => {
      const msg = formatRescueMessage({ code: 'M18T2', reason: 'session-conflict', remainingSec: null, answers: [] });
      assert.doesNotMatch(msg, /a mano/i);
      assert.doesNotMatch(msg, /Entrega FALLÓ/i);
    });

    test('ignores any answers passed (none are meaningful on a session conflict)', () => {
      const msg = formatRescueMessage({ code: 'M18T2', reason: 'session-conflict', remainingSec: 300, answers: [{ index: 1, selected: 2, text: 'x' }] });
      assert.doesNotMatch(msg, /opci[oó]n\s*2/i);
    });
  });

  // --- exam-left-open reasons: the attempt was OPENED but not submitted ---
  describe('exam-left-open reasons', () => {
    const openReasons = ['zero-questions', 'timeout-waiting-answers', 'zero-answers', 'incomplete'];

    for (const reason of openReasons) {
      test(`reason "${reason}" shouts that the exam is OPEN and must be finished by hand NOW`, () => {
        const msg = formatRescueMessage({ code: 'M17T3', title: 'X', reason, remainingSec: 600, answers: [] });
        assert.match(msg, /ABIERTO/i);            // loud: the exam is open
        assert.match(msg, /a mano/i);             // finish by hand
        assert.match(msg, /\bYA\b|AHORA/);        // urgency
        assert.match(msg, /M17T3/);
      });
    }

    test('still lists the answers when the bot had resolved them (e.g. timeout after answering)', () => {
      const msg = formatRescueMessage({
        code: 'M17T3', reason: 'timeout-waiting-answers', remainingSec: 600,
        answers: [{ index: 1, selected: 2, text: 'opción correcta' }],
      });
      assert.match(msg, /ABIERTO/i);
      assert.match(msg, /Q1.*opci[oó]n\s*2/i);
      assert.match(msg, /opción correcta/);
    });

    test('still mentions "sin respuestas" when the bot never resolved them (zero-questions)', () => {
      const msg = formatRescueMessage({ code: 'M17T3', reason: 'zero-questions', remainingSec: null, answers: [] });
      assert.match(msg, /sin respuestas/i);
      assert.match(msg, /ABIERTO/i);
    });

    test('a non-open failure (no-result) does NOT shout EXAMEN ABIERTO', () => {
      const msg = formatRescueMessage({ code: 'M17T3', reason: 'no-result', remainingSec: null, answers: [] });
      assert.doesNotMatch(msg, /EXAMEN ABIERTO/i);
    });
  });
});
