---
description: Flujo completo — extraer preguntas + generar respuestas desde el PDF. Después usá /entregar para aplicar y enviar.
argument-hint: <modulo> <tema>
---

Modo asistido end-to-end para responder el examen del tema $ARGUMENTS.

Pasos:
1. Parsear $ARGUMENTS en `<N>` y `<M>`.
2. Si `dumps/pending-*.json` tiene más de 1 hora, correr `node src/navigator.js explore-pending no`.
3. Si no existe `dumps/m<N>-t<M>-*/pdf-del-tema.leccion.pdf`, correr `node src/navigator.js download-topic <N> <M>`.
4. Ejecutar `node src/navigator.js assist-exam <N> <M>` en background:
   - Abre el examen en el navegador.
   - Clickea "Sí, deseo hacerlo ahora".
   - Extrae preguntas a `dumps/exam-M<N>T<M>.json`.
   - Queda esperando ENTER (no lo toques aún).
5. Invocar al subagent `exam-support` con:
   - `dumps/exam-M<N>T<M>.json`
   - `dumps/m<N>-t<M>-*/pdf-del-tema.leccion.pdf`
   - Debe generar **ambos archivos**: `exams/respuestas-M<N>T<M>.md` (humano) y `exams/respuestas-M<N>T<M>.json` (estructurado).
6. Avisar al usuario:
   - Preview de la tabla de respuestas sugeridas.
   - **Ahora presioná ENTER en la consola de assist-exam** para cerrar el navegador limpio.
   - Cuando esté cerrado, correr `/entregar <N> <M>` para aplicar y entregar.

Si `exam-support` tira `questionCount: 0`, mostrar screenshot `dumps/exam-M<N>T<M>.png` y pedir inspección manual.
