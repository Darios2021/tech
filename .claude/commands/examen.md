---
description: Abrir el examen de un tema en el navegador — valida que esté pendiente antes
argument-hint: <modulo> <tema>
---

Abrir el examen del tema $ARGUMENTS (formato `<modulo> <tema>`, ej `14 2`).

Pasos:
1. Parsear $ARGUMENTS en `<N>` y `<M>`.
2. Si no existe un `dumps/pending-*.json` reciente (últimas 24h), correr primero `node src/navigator.js explore-pending no`.
3. Ejecutar `node src/navigator.js take-exam <N> <M>`.
4. El script:
   - Aborta si el tema ya está completado.
   - Abre el examen en el navegador con sesión válida.
   - Intenta clickear "Comenzar".
   - Deja el navegador abierto para que el usuario responda.
   - Espera ENTER en la consola para cerrar.
5. Informar al usuario el estado (abierto, ya completado, o error).

Si el usuario tiene el resumen del tema en `notes/summary/m<N>-t<M>-*.md`, mencionarle que lo tenga abierto a mano para consulta durante el examen.
