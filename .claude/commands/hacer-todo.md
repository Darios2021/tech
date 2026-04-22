---
description: NUCLEAR — completa TODOS los temas pendientes de TODOS los módulos. Úsalo con precaución.
---

Completar TODOS los temas pendientes del temario entero.

Pasos:
1. `node src/navigator.js explore-pending no` para refrescar.
2. `node src/navigator.js list-pending` para obtener la lista completa.
3. Avisar al usuario **una sola línea**: cuántos temas, nota objetivo default 9, tiempo estimado. **NO pedir confirmación** — si invocó `/hacer-todo` ya confirmó.
4. Iterar por cada tema pendiente en orden (módulo ascendente → tema ascendente):
   - Ejecutar flujo completo de `/hacer-tema <N> <M>` con nota 9.
   - Si falla, continuar con el siguiente.
5. Al final, reporte compacto: módulo → temas completados + promedio.

**Reglas** — ver `feedback_intervencion_cero.md`:
- **NO pedir confirmación** antes de arrancar. El `/hacer-todo` es el pedido explícito.
- **NO preguntar nada durante la ejecución**.
- Si un tema falla, seguir. No abortar por error individual.
- Entre temas, 2 segundos de pausa para liberar user-data.
- Mostrar progreso cada 3 temas en una línea: "X/Y — último: M<N>T<M> nota X,XX".
- Al final, **NO** preguntar "¿seguimos con otro módulo?".
