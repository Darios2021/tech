---
description: Flujo completo automático — descarga + extrae preguntas + genera respuestas + aplica nota objetivo + entrega
argument-hint: <modulo> <tema> [nota_objetivo|review]
---

Hacer el tema `$ARGUMENTS` end-to-end **sin NINGUNA intervención del usuario**.

## Parseo
- `<N> <M>` → auto-submit, nota objetivo **9** (default pedido por el usuario).
- `<N> <M> <nota>` → auto-submit apuntando a esa nota (entero 6-10).
- `<N> <M> review` → aplica respuestas sin submit (ENTER manual). Nota = 10 (no errar).

## Pasos — correr TODO seguido, sin preguntar nada al usuario

```bash
# 1. Refrescar pendientes
node src/navigator.js explore-pending no

# 2. Validar que el tema está desbloqueado (examUrl no null). Si null → abortar con mensaje "tema bloqueado, rendir el anterior primero".

# 3. Limpiar carpeta y respuestas previas (por si hay PDF incorrecto o inputNames desactualizados)
rm -rf dumps/m<N>-t<M>-*
rm -f exams/respuestas-M<N>T<M>.json exams/respuestas-M<N>T<M>.md "exams/respuestas-M<N> T<M>.json"

# 4. Descargar recursos del tema
node src/navigator.js download-topic <N> <M>

# 5. Validar PDF correcto (el título debe coincidir con topicTitle del pending JSON)
pdftotext -l 1 dumps/m<N>-t<M>-*/pdf-de-tema.leccion.pdf - | head -3

# 6. Extraer preguntas del examen
node src/navigator.js assist-exam <N> <M>
# Validar: questionCount > 0. Si 0 → abortar.

# 7. Subagent exam-support (prompt MÍNIMO — el agent file ya tiene todas las reglas)
# Usar: "Examen M<N>T<M>. Inputs: <paths>. Reglas del agent file."
```

Invocar subagent `exam-support` con prompt **mínimo** (no repetir reglas — ya están en el agent file):
```
Examen M<N>T<M>.
Preguntas: dumps/exam-M<N>T<M>.json
PDF: dumps/m<N>-t<M>-*/pdf-de-tema.leccion.pdf
Output: exams/respuestas-M<N>T<M>.json
Aplicá las reglas estrictas del agent file.
```

```bash
# 8. Aplicar nota objetivo automáticamente (si nota < 10 y no es review)
node src/navigator.js apply-grade <N> <M> <nota_objetivo>
# El comando detecta el schema, calcula cuántas errar, rota selected/optionValue.

# 9. Aplicar y entregar
# Si nota es "review": fill-exam <N> <M>  (sin submit)
# Si no: fill-exam <N> <M> submit
node src/navigator.js fill-exam <N> <M> submit
```

10. **Verificar entrega** leyendo `dumps/fill-M<N>T<M>-submitted.png` para capturar la calificación real.

11. **Reporte final — una sola línea**: `M<N>T<M> — Calificación: X,XX (objetivo: Y) — Aprobado: SÍ/NO`.

## Reglas de intervención cero — leer `feedback_intervencion_cero.md`

- **NO preguntar nada al usuario** entre pasos ni al final.
- **NO preguntar qué nota sacar** — default 9.
- **NO preguntar si sigue con el siguiente** — si está corriendo `/hacer-modulo`, seguir; si es solo `/hacer-tema` único, reportar y cerrar SIN pregunta.
- **NO listar opciones A/B/C** al usuario.
- Si el subagent genera schema `{questionIndex, inputName, optionValue}` (viejo) o `{index, selected}` (nuevo), ambos funcionan — `apply-grade` y `fill-exam` los detectan.
- Si algún paso falla irreversiblemente (login expirado, gate imposible, tiempo agotado), reportar el error concreto y una sola acción sugerida — **no listar opciones**.
