---
description: Hace el próximo tema pendiente (global) end-to-end
---

Completar el primer tema pendiente del plan de estudio.

Pasos:
1. Si `dumps/pending-*.json` tiene más de 1 hora: `node src/navigator.js explore-pending no`.
2. Leer el pending JSON y encontrar el PRIMER tema con `completed: false` y `examCode` válido (en orden de módulo → tema).
3. Extraer `<N>` y `<M>` del examCode.
4. Avisar al usuario: "Próximo pendiente: M<N>T<M> — <título>".
5. Ejecutar el flujo completo de `/hacer-tema <N> <M>`:
   - download-topic (si falta PDF)
   - assist-exam
   - exam-support
   - fill-exam submit
6. Reporte al usuario con aplicadas/falladas.

Si no hay pendientes, decírselo y terminar.
