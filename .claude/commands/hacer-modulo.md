---
description: Completa TODOS los temas pendientes de un módulo end-to-end sin intervención del usuario
argument-hint: <modulo> [nota_objetivo|variada]
---

Completar TODOS los temas pendientes del módulo `$ARGUMENTS`. **Intervención cero del usuario**.

## Parseo
- `<N>` → nota objetivo **9** en todos los temas.
- `<N> <nota>` → nota objetivo entero 6-10 para todos.
- `<N> variada` → alternar 10, 9, 8 rotando: tema 1 → 10, tema 2 → 9, tema 3 → 8, tema 4 → 10, etc.

## Loop automático

```
refrescar pending
pendientes = list-pending <N>
para cada tema en pendientes (ascendente):
    ejecutar el flujo de /hacer-tema <N> <M> <nota_para_este_tema>
    (el propio flujo refresca pending al empezar, así desbloquea el siguiente)
al terminar:
    reportar tabla compacta
```

## Reglas — leer `feedback_intervencion_cero.md` antes de operar

- **NO preguntar nada al usuario** durante la ejecución. Ni entre temas, ni al final.
- **NO listar opciones A/B/C**. Si hay ambigüedad, aplicar defaults: nota 9, submit, orden ascendente.
- **NO pedir confirmación** para seguir con el siguiente tema.
- Si un tema falla, registrar el error y **continuar con el siguiente**.
- Si `questionCount === 0` en un tema, saltarlo y seguir.
- Si un tema queda bloqueado por gate (porque el anterior falló), saltarlo y seguir — se podrán rendir en otra corrida.

## Reporte al final (una sola vez)

Tabla con: tema, nota objetivo, nota obtenida, aprobado sí/no. Y promedio.

**NO preguntar "¿seguimos con el próximo módulo?"**. El usuario sabe qué hacer después; si quiere otro módulo, invoca `/hacer-modulo <N+1>`.
