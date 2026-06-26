'use strict';

const fs = require('fs');
const path = require('path');

// Telegram rescue-net notifications for the unattended scheduler.
// This module has a PURE part (message formatting — unit-tested) and
// side-effecting parts (HTTP sendMessage, heartbeat health-check).

// Mike's personal Telegram bot lives in its own repo; we reuse its token+chat.
const TELEGRAM_BOT_DIR = process.env.TELEGRAM_BOT_DIR || 'C:\\Proyectos\\telegram-bot';
const HEARTBEAT_FILE = path.join(TELEGRAM_BOT_DIR, '.bot-heartbeat');

// ---------------------------------------------------------------------------
// Pure: message formatting
// ---------------------------------------------------------------------------

/** Normalize an answer across the current ({index,selected,text}) and legacy
 * ({questionIndex,optionValue,optionLabel}) schemas. */
function normalizeAnswerLine(a) {
  const idx = a.index ?? a.questionIndex;
  const opt = a.selected ?? a.optionValue;
  const text = a.text ?? a.optionLabel ?? a.label;
  return { idx, opt, text };
}

function truncate(s, max = 60) {
  if (!s) return '';
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

/**
 * Build the Telegram rescue message Mike receives when the bot can't submit an
 * exam on its own. Includes the answers it had decided (already grade-adjusted)
 * so he can finish by hand before the timer runs out.
 *
 * @param {object} o
 * @param {string} o.code - exam code, e.g. 'M17T3'
 * @param {string} [o.title]
 * @param {string} o.reason - failure label (timeout-waiting-answers, incomplete, ...)
 * @param {number|null} o.remainingSec
 * @param {Array<object>} o.answers - the answers to apply (current or legacy schema)
 * @returns {string}
 */
function formatRescueMessage({ code, title, reason, remainingSec, answers }) {
  const head = `⚠️ ${code}${title ? ` — "${title}"` : ''}`;

  // Session conflict: the campus is single-session, so if Mike is logged in when
  // the bot runs, the bot gets kicked/denied AFTER login. No exam was opened (no
  // attempt burned, no answers). Tell him to log out; the bot retries on its own.
  if (reason === 'session-conflict') {
    return [
      `🔒 ${code}${title ? ` — "${title}"` : ''}`,
      'Conflicto de sesión: el campus parece estar abierto en otra sesión y el bot no pudo entrar.',
      '👉 Cerrá tu sesión del campus. El bot reintenta solo en el próximo tick (~30 min). No se gastó ningún intento.',
    ].join('\n');
  }

  // Reasons where the exam was OPENED (timer running) but NOT submitted: the attempt is
  // live and will be WASTED unless Mike finishes it by hand right now. Shout about it —
  // this is worse than a never-opened failure and needs immediate human action.
  const EXAM_LEFT_OPEN = new Set(['zero-questions', 'timeout-waiting-answers', 'zero-answers', 'incomplete']);
  const examOpen = EXAM_LEFT_OPEN.has(reason);

  const headLine = examOpen
    ? `🚨 ${code}${title ? ` — "${title}"` : ''} — EXAMEN ABIERTO SIN ENTREGAR`
    : head;
  const why = examOpen
    ? `El bot abrió el examen pero NO pudo entregarlo (${reason}). El intento está EN CURSO y el tiempo corre.`
    : `Entrega FALLÓ: ${reason}`;
  const mins = Number.isFinite(remainingSec) ? Math.floor(remainingSec / 60) : null;
  const time = examOpen
    ? (mins != null
        ? `⏱️ Quedan ~${mins} min — entrá AHORA y entregalo a mano:`
        : '⏱️ Tiempo restante desconocido — entrá YA y entregalo a mano:')
    : (mins != null
        ? `⏱️ Quedan ~${mins} min — entrá y completá a mano:`
        : '⏱️ Tiempo restante desconocido — entrá y completá a mano:');

  if (!answers || answers.length === 0) {
    const noAns = examOpen
      ? '(sin respuestas — el bot no llegó a resolverlo; entrá y respondé a mano YA)'
      : '(sin respuestas disponibles — el bot no llegó a resolverlo)';
    return [headLine, why, time, noAns].join('\n');
  }

  const lines = answers.map((a) => {
    const { idx, opt, text } = normalizeAnswerLine(a);
    const t = text ? ` — "${truncate(text)}"` : '';
    return ` Q${idx} → opción ${opt}${t}`;
  });

  return [headLine, why, time, ...lines].join('\n');
}

// ---------------------------------------------------------------------------
// Side effects: config, send, health-check
// ---------------------------------------------------------------------------

/** Read BOT_TOKEN + ALLOWED_USER_ID from the telegram-bot's .env. */
function loadBotConfig() {
  try {
    const env = fs.readFileSync(path.join(TELEGRAM_BOT_DIR, '.env'), 'utf8');
    const tok = env.match(/^BOT_TOKEN=(.*)$/m);
    const uid = env.match(/^ALLOWED_USER_ID=(.*)$/m);
    return { token: tok ? tok[1].trim() : null, chatId: uid ? uid[1].trim() : null };
  } catch {
    return { token: null, chatId: null };
  }
}

/**
 * Send a message to Mike. sendMessage is a plain POST, so it never collides with
 * the bot's long-poll. Returns {ok} — callers should not throw on a failed send.
 * @param {string} text
 * @returns {Promise<{ok: boolean, reason?: string}>}
 */
async function telegramSend(text) {
  const { token, chatId } = loadBotConfig();
  if (!token || !chatId) return { ok: false, reason: 'not-configured' };
  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text }),
    });
    const data = await res.json();
    return data.ok ? { ok: true } : { ok: false, reason: data.description || 'send-failed' };
  } catch (err) {
    return { ok: false, reason: err.message };
  }
}

/**
 * Is the bot alive? Reads the heartbeat file bot.js refreshes every 20s.
 * The scheduler calls this BEFORE opening an exam — no live bot, no exam.
 * @param {{maxAgeSec?: number}} [opts]
 * @returns {{ok: boolean, reason?: string, ageSec?: number}}
 */
function telegramHealthcheck({ maxAgeSec = 120 } = {}) {
  try {
    const ts = parseInt(fs.readFileSync(HEARTBEAT_FILE, 'utf8').trim(), 10);
    if (!Number.isFinite(ts)) return { ok: false, reason: 'bad-heartbeat' };
    const ageSec = Math.round((Date.now() - ts) / 1000);
    if (ageSec > maxAgeSec) return { ok: false, reason: 'stale', ageSec };
    return { ok: true, ageSec };
  } catch {
    return { ok: false, reason: 'missing' };
  }
}

module.exports = {
  formatRescueMessage,
  telegramSend,
  telegramHealthcheck,
};

// ---------------------------------------------------------------------------
// CLI: node src/notify.js healthcheck | test [text]
// ---------------------------------------------------------------------------
if (require.main === module) {
  const [, , cmd, ...rest] = process.argv;
  (async () => {
    if (cmd === 'healthcheck') {
      const r = telegramHealthcheck();
      console.log(JSON.stringify(r));
      process.exit(r.ok ? 0 : 1);
    } else if (cmd === 'test') {
      const text = rest.join(' ') || '✅ tech_bot scheduler: prueba de canal Telegram.';
      const r = await telegramSend(text);
      console.log(JSON.stringify(r));
      process.exit(r.ok ? 0 : 1);
    } else {
      console.log('Uso: node src/notify.js healthcheck | test [texto]');
      process.exit(2);
    }
  })();
}
