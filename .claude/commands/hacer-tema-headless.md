---
description: Variante HEADLESS de hacer-tema — poll en foreground, NUNCA cede el turno (para claude -p / scheduler desatendido)
argument-hint: <modulo> <tema> [nota_objetivo|review]
---

Hacer el tema `$ARGUMENTS` end-to-end **sin NINGUNA intervención del usuario**, usando el flujo de **sesión única** `do-exam`. Esta es la variante para correr bajo `claude -p` (one-shot, headless) que dispara el scheduler. La diferencia con `/hacer-tema` es **una sola y crítica**: acá **NUNCA cedés el turno**.

## ⛔ Regla #1 — NO CEDER EL TURNO (motivo del fix headless)

`claude -p` es **one-shot**: si cedés el turno (esperás una notificación de background, un wakeup, o decís "espero a que termine"), la sesión **TERMINA** y **mata el `do-exam` de background**. El examen queda a medias y se gasta el rescate por nada.

Por eso, después de lanzar `do-exam` en background, **mantenés el turno vivo con llamadas bash bloqueantes en foreground** (`scripts/wait-for.js`). Nunca usás TaskOutput/espera-de-notificación para "esperar a que termine". Polleás vos, en foreground, hasta tener el archivo.

## Arquitectura del flujo (igual que hacer-tema)

`do-exam` corre en **background** y se bloquea esperando `exams/respuestas-M<N>T<M>.submit.json` (el **sentinela**), acotado por el timer del examen. Vos producís ese sentinela como **último paso atómico**, ya con la nota aplicada.

**Presupuesto crítico**: desde que `do-exam` abre el examen, exam-support + apply-grade + publicación deben terminar **antes** de `timer - 120s`. exam-support corre con Opus y sin demoras.

## Parseo
- `<N> <M>` → auto-submit, nota objetivo **9** (default).
- `<N> <M> <nota>` → auto-submit apuntando a esa nota (entero 6-10).
- `<N> <M> review` → modo `dry` (no entrega). Nota = 10. *(review no aplica en desatendido, pero se respeta si se pasa.)*

## Pasos — correr TODO seguido, en un único turno, sin ceder

```bash
# 1. Refrescar pendientes
node src/navigator.js explore-pending no

# 2. Validar que el tema está desbloqueado (examUrl no null en el pending JSON).
#    Si null → abortar: "tema bloqueado, rendir el anterior primero".

# 3. Limpiar carpeta, respuestas y sentinela previos
rm -rf dumps/m<N>-t<M>-*
rm -f exams/respuestas-M<N>T<M>.json exams/respuestas-M<N>T<M>.submit.json exams/respuestas-M<N>T<M>.md

# 4. Descargar recursos (SIN timer corriendo todavía)
node src/navigator.js download-topic <N> <M>

# 5. Validar PDF correcto (el título debe coincidir con topicTitle del pending JSON)
pdftotext -l 1 dumps/m<N>-t<M>-*/pdf-del-tema.leccion.pdf - | head -3
```

**6. Lanzar `do-exam` en BACKGROUND** (modo `submit`, o `dry` si es review). Abre el examen → arranca el timer → extrae → espera el sentinela:

```bash
# submit normal:
node src/navigator.js do-exam <N> <M> submit
# review (no entrega, espera ENTER):
node src/navigator.js do-exam <N> <M> dry
```
Lanzar con `run_in_background: true`. Guardar el task id. **NO leas su output todavía y NO esperes su notificación** — seguís vos.

**7. Poll FOREGROUND hasta que `do-exam` extraiga** — llamada bash bloqueante (NO cede el turno):

```bash
node scripts/wait-for.js dumps/exam-M<N>T<M>.json --key questionCount --min 1 --timeout 300000
```
Timeout 5 min: en campus degradado, `do-exam` puede tardar (gotoTemario lento + openExamLive espera hasta ~2 min a que rendericen las preguntas). NO bajar este timeout por debajo de lo que tolera `openExamLive`, o abortarías mientras do-exam todavía está abriendo el examen (riesgo de dejar el intento a medias).
- Exit 0 (`READY ... questionCount=K`) → seguir.
- Exit 1 (`TIMEOUT`) → `do-exam` no extrajo (campus caído / 0 preguntas / conflicto de sesión). Abortar y reportar el motivo concreto (revisar `dumps/do-result-M<N>T<M>.json` si existe).

**8. Subagent `exam-support`** (foreground — mantiene el turno vivo). Prompt MÍNIMO, las reglas están en el agent file. Escribe `exams/respuestas-M<N>T<M>.json`:
```
Examen M<N>T<M>.
Preguntas: dumps/exam-M<N>T<M>.json
PDF: dumps/m<N>-t<M>-*/pdf-del-tema.leccion.pdf
Output: exams/respuestas-M<N>T<M>.json
Aplicá las reglas estrictas del agent file.
```

```bash
# 9. Aplicar nota objetivo (si nota < 10 y no es review). Modifica respuestas-M<N>T<M>.json in-place.
node src/apply-grade.js <N> <M> <nota_objetivo>

# 10. PUBLICAR el sentinela (último paso atómico) → do-exam lo levanta y entrega.
cp exams/respuestas-M<N>T<M>.json exams/respuestas-M<N>T<M>.submit.json
```

**11. Poll FOREGROUND hasta que `do-exam` termine** — llamada bash bloqueante (NO cede el turno, NO uses TaskOutput para esperar):

```bash
node scripts/wait-for.js dumps/do-result-M<N>T<M>.json --timeout 300000
```
- Exit 0 → `do-exam` escribió su resultado. Leé `dumps/do-result-M<N>T<M>.json`.
  - `submitted: true` y `urlAfter` con `Entregar.aspx` → entregado OK.
  - `aborted` (`timeout-waiting-answers`, `zero-answers`, `incomplete`, `session-conflict`) → reportar el motivo concreto.
- Exit 1 (`TIMEOUT`) → `do-exam` colgó tras el sentinela. Reportar `do-exam-hung`.

> El sentinela ya se publicó (paso 10), así que tras él `do-exam` aplica + entrega en segundos. El timeout de 5 min es holgado.

**12. Verificar entrega** leyendo `dumps/fill-M<N>T<M>-applied.png` y el `do-result` del paso 11 para confirmar la calificación.

**13. Reporte final — una sola línea**: `M<N>T<M> — Calificación: X,XX (objetivo: Y) — Aprobado: SÍ/NO`.

## Reglas de intervención cero — leer `feedback_intervencion_cero.md`

- **NO ceder el turno en ningún momento** (regla #1). Poll en foreground, siempre.
- **NO preguntar nada al usuario** entre pasos ni al final.
- **NO preguntar qué nota sacar** — default 9. **NO preguntar si sigue.**
- **NO listar opciones A/B/C** al usuario.
- El sentinela `.submit.json` SIEMPRE se publica como último paso, ya con la nota aplicada — nunca antes de apply-grade.
- Si algún paso falla irreversiblemente (login expirado, gate imposible, timer agotado, poll en timeout), reportar el error concreto y una sola acción sugerida — **no listar opciones**.
