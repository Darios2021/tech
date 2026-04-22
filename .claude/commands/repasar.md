---
description: Generar flashcards de repaso a partir de los resúmenes existentes
argument-hint: [tema-opcional]
---

Generar flashcards de repaso.

Pasos:
1. Listar `notes/summary/*.md`. Si el usuario pasó $ARGUMENTS, filtrar los que matcheen ese tema/número. Si no, usar los 3 más recientes.
2. Invocar al subagent `trainer` con esos archivos como entrada.
3. Mostrar al usuario la ruta del archivo de flashcards generado y las primeras 3 tarjetas como preview.
