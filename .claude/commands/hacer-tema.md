---
description: Flujo completo automático (sesión única do-exam) — descarga + extrae + responde + aplica nota + entrega
argument-hint: <modulo> <tema> [nota_objetivo|review]
---

Hacer el tema `$ARGUMENTS` end-to-end **sin NINGUNA intervención del usuario**, usando el flujo de **sesión única** `do-exam` (un solo proceso de browser abre el examen, arranca el timer, extrae, espera el sentinela y entrega — NO reabre).

## Parseo
- `<N> <M>` → auto-submit, nota objetivo **9** (default).
- `<N> <M> <nota>` → auto-submit apuntando a esa nota (entero 6-10).
- `<N> <M> review` → aplica respuestas sin entregar (modo `dry`, espera ENTER manual). Nota = 10.

## Arquitectura del flujo (leer antes de operar)

`do-exam` corre en **background** y se bloquea esperando `exams/respuestas-M<N>T<M>.submit.json` (el **sentinela**), acotado por el timer del examen. El orquestador (vos) produce ese sentinela como **último paso atómico**, ya con la nota aplicada. Secuencia:

1. `download-topic` ocurre **antes** de abrir el examen → el PDF no consume timer.
2. `do-exam` abre el examen (arranca el timer), extrae preguntas, escribe `dumps/exam-M<N>T<M>.json` y **espera** el sentinela.
3. Mientras el timer corre: exam-support responde → apply-grade baja la nota → publicás el sentinela.
4. `do-exam` levanta el sentinela, aplica y entrega.

**Presupuesto crítico**: desde que `do-exam` abre el examen, exam-support + apply-grade + publicación deben terminar **antes** de `timer - 120s`. Si se agota, `do-exam` aborta SIN entregar (`timeout-waiting-answers`). Por eso exam-support corre con Opus y sin demoras.

## Pasos — correr TODO seguido, sin preguntar nada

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
Lanzar con `run_in_background: true`. Guardar el task id.

**7. Esperar a que `do-exam` extraiga** — pollear hasta que exista `dumps/exam-M<N>T<M>.json` con `questionCount > 0` (timeout ~60s). Si llega 0 o no aparece, abortar y reportar.

**8. Subagent `exam-support`** (prompt MÍNIMO — las reglas ya están en el agent file). Escribe `exams/respuestas-M<N>T<M>.json`:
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

**11. Esperar a que el background `do-exam` termine** (leer su output). Resultado esperado: `submitted: true` y `urlAfter` con `Entregar.aspx`. Si reporta `aborted` (`timeout-waiting-answers`, `zero-answers`, `incomplete`), reportar el motivo concreto.

**12. Verificar entrega** leyendo `dumps/fill-M<N>T<M>-applied.png` (y el resultado del paso 11) para confirmar la calificación.

**13. Reporte final — una sola línea**: `M<N>T<M> — Calificación: X,XX (objetivo: Y) — Aprobado: SÍ/NO`.

## Reglas de intervención cero — leer `feedback_intervencion_cero.md`

- **NO preguntar nada al usuario** entre pasos ni al final.
- **NO preguntar qué nota sacar** — default 9.
- **NO preguntar si sigue** — si corre `/hacer-modulo`, seguir; si es `/hacer-tema` único, reportar y cerrar SIN pregunta.
- **NO listar opciones A/B/C** al usuario.
- El sentinela `.submit.json` SIEMPRE se publica como último paso, ya con la nota aplicada — nunca antes de apply-grade.
- Si algún paso falla irreversiblemente (login expirado, gate imposible, timer agotado), reportar el error concreto y una sola acción sugerida — **no listar opciones**.
