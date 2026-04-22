---
description: Estudiar un tema específico — descarga contenido + genera resumen
argument-hint: <modulo> <tema>
---

Estudiar el tema $ARGUMENTS (formato: `<modulo> <tema>`, ej: `14 2`).

Pasos:
1. Parsear $ARGUMENTS en `<N>` (módulo) y `<M>` (tema).
2. Ejecutar `node src/navigator.js download-topic <N> <M>` y esperar a que termine.
3. Localizar la carpeta generada `dumps/m<N>-t<M>-*/` con Glob.
4. Invocar al subagent `summarizer` pasándole la ruta de esa carpeta, para que produzca `notes/summary/m<N>-t<M>-<slug>.md`.
5. Mostrar al usuario:
   - Ruta del resumen generado.
   - Primeras ~40 líneas como preview.
   - URLs de los videos Vimeo para ver después.

Si `download-topic` falla porque el tema no está en el scan reciente, corré primero `node src/navigator.js explore-pending no` para refrescar el inventario.
