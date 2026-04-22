---
description: Armar un simulacro de examen sobre lo estudiado
---

Generar un simulacro de examen.

Pasos:
1. Invocar al subagent `explorer` para saber qué temas hay resumidos.
2. Pasar la lista de archivos `notes/summary/*.md` al subagent `exam-support` en modo "generar simulacro".
3. Mostrar al usuario la ruta del examen generado y avisarle que cuando termine de responderlo (en `exams/<fecha>-respuestas.md`) puede pedir `/simulacro corregir` para la revisión.
