---
description: Escanear el temario y reportar progreso — qué módulos completé, cuál es el próximo tema
---

Ejecutar `node src/navigator.js scan-progress` y esperar a que termine.

Después leer el `dumps/progress-*.json` más reciente y presentar al usuario:

1. **Resumen global**: cuántos módulos hay, cuántos completados al 100%, cuántos en progreso, cuántos sin empezar.
2. **Último módulo 100% completado** (`lastCompletedModule`).
3. **Próximo tema a estudiar** (`nextToStudy`): módulo + tema + título.
4. **Tabla de módulos con progreso parcial** (los que tienen `completedCount > 0 && completedCount < totalExams`): `Módulo N: X/Y temas`.

Formato breve, no volcar el JSON crudo.
