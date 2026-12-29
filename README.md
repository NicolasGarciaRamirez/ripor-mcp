# Autoreporte RIPOR

Automatiza el reporte diario de horas en RIPOR a partir de la actividad de trabajo (sesiones de agente, commits y PRs de Azure DevOps), con confirmación explícita mediante botones en Discord (principal) o Slack (alternativa).

## Guía de instalación

La guía completa paso a paso para cada compañero está en **[INSTALACION.md](INSTALACION.md)**. Incluye:

- Acceso al repo de GitHub y clonado.
- Instalación y login del MCP de RIPOR.
- Configuración del agente que prefieras: `opencode`, Claude Code, Codex, Cursor o custom.
- Configuración de Azure DevOps y valores personales de RIPOR.
- Creación de tu propio bot de Discord (principal) y Slack (alternativa).
- Verificación, pruebas y uso diario.
- Instalación con systemd, migración entre agentes y solución de problemas.

## Documentación adicional

- [`autoreporte/README.md`](autoreporte/README.md): detalle técnico del flujo, proveedores de mensajería y notas de operación.
- [`reporte-diario.md`](reporte-diario.md): plantilla para pedir el reporte diario de forma manual.
- [`INSTALACION.md`](INSTALACION.md): instalación desde cero en otra máquina.
