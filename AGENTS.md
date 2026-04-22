# Techtitute Agent System

Automatización del flujo de estudio en Techtitute (campus-in), orquestada por **Claude Code**.

## Arquitectura

- **Scraper Playwright** (`src/navigator.js`) expuesto como CLI con subcomandos. Cada comando escribe su resultado a `dumps/` para que Claude Code lo lea.
- **Subagents** en `.claude/agents/` — procesan los dumps (HTML/JSON) y producen resúmenes, flashcards, quizzes, etc. No tocan la web.
- **Slash commands** en `.claude/commands/` — encadenan scraper + subagents para flujos completos.
- **Memoria persistente** en `dumps/` (HTML/JSON crudos) + archivos `.md` generados por los subagents.

## CLI del scraper

```bash
node src/navigator.js login               # login manual, guarda storageState.json
node src/navigator.js extract-modules     # lista módulos → dumps/modules-<ts>.json
node src/navigator.js dump-page           # HTML completo del temario → dumps/temario-<ts>.html
node src/navigator.js open-module <n>     # abre módulo n y vuelca HTML → dumps/modulo-<n>-<ts>.html
```

Si la sesión expira (detecta `ITError=1`), limpia `storageState.json` y pide login manual.

## Subagents disponibles

| Subagent | Rol |
|---|---|
| `reader` | Lee HTML de un módulo y extrae contenido textual estructurado |
| `summarizer` | Resume contenido de un módulo en notas estudiables |
| `explorer` | Explora el temario e identifica qué estudiar próximo |
| `trainer` | Genera flashcards y preguntas de práctica |
| `exam-support` | Arma simulacros de examen y corrige respuestas |

## Slash commands

| Command | Flujo |
|---|---|
| `/estudiar <n>` | `open-module n` → `reader` → `summarizer` |
| `/repasar` | Lee resúmenes previos → `trainer` genera flashcards |
| `/simulacro` | `explorer` elige temas → `exam-support` genera examen |

## Flujo típico

1. `node src/navigator.js login` (primera vez).
2. En Claude Code: `/estudiar 3` → abre módulo 3, resume, guarda notas.
3. Más tarde: `/repasar` → genera flashcards sobre lo estudiado.
4. Antes del examen: `/simulacro`.
