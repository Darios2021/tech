---
description: Aplicar las respuestas sugeridas en el examen + entregar automáticamente
argument-hint: <modulo> <tema> [submit]
---

Aplicar las respuestas de `exams/respuestas-M<N>T<M>.json` al examen en el navegador.

Pasos:
1. Parsear $ARGUMENTS — puede ser `<N> <M>` (modo review) o `<N> <M> submit` (auto-entrega).
2. Verificar que exista `exams/respuestas-M<N>T<M>.json`. Si no, correr primero `/responder <N> <M>`.
3. Ejecutar:
   - Modo review (default): `node src/navigator.js fill-exam <N> <M>` → aplica respuestas, te deja revisar el navegador, ENTER en consola para entregar.
   - Modo submit: `node src/navigator.js fill-exam <N> <M> submit` → aplica y entrega sin review.
4. Reportar al usuario: cuántas respuestas se aplicaron, cuántas fallaron, paths de screenshots (`dumps/fill-*-applied.png` y `dumps/fill-*-submitted.png`).
