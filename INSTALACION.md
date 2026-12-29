# Instalación de Autoreporte RIPOR para cada compañero

Esta guía permite implementar el proyecto en otra máquina para registrar horas en RIPOR de forma automática o manual, eligiendo el agente que cada persona prefiera (`opencode`, Claude Code, Codex, Cursor o un agente custom).

> GitHub solo aloja el código. La conexión real es: **agente local + MCP de RIPOR + Azure DevOps + bot de Discord (principal) o Slack (alternativa)**. No existe una conexión directa entre Discord y GitHub.

## 1. Cómo funciona

1. `prepare_report.sh` se ejecuta por systemd (17:30 y 23:00, lunes a viernes) o manualmente.
2. `collect_activity.py` recopila actividad: sesiones de opencode (si existen), commits locales de tus repositorios y PRs creados por ti en Azure DevOps.
3. El agente configurado en `AUTOREPORTE_AGENT` prepara el reporte: valida RIPOR, redacta la descripción, crea o reutiliza la task de Azure y llama a `ripor_preparar_reporte`.
4. El bot envía el resumen a Discord (o Slack) con los botones **Confirmar**, **Editar** y **Cancelar**.
5. Solo cuando confirmas se registra en RIPOR y se cierra la task de Azure.
6. El botón **Editar** abre un modal para ajustar la descripción antes de guardar.

Una vez registrado en RIPOR no se puede editar ni borrar desde aquí: las correcciones se hacen en [ripor.co](https://ripor.co).

## 2. Requisitos previos

- Linux con bash (recomendado; systemd para el modo automático). También funciona el flujo manual en macOS/WSL.
- Git, Node.js 20+, npm y Python 3.
- Acceso al repositorio privado de GitHub (el dueño te agrega como colaborador) o un fork.
- Cuenta y acceso al proyecto de Azure DevOps `Linktic / 384 - CORE FIDUPREVISORA`.
- Cuenta de RIPOR activa con asignaciones para reportar horas.
- Un agente CLI instalado y autenticado: `opencode`, `claude`, `codex`, `cursor-agent` o uno propio.
- Bot propio de Discord (recomendado) o app propia de Slack (alternativa). **Cada persona debe usar sus propios tokens.**

## 3. GitHub: clonar el proyecto

1. Solicita al dueño del repositorio `NicolasGarciaRamirez/ripor-mcp` que te invite como colaborador, o crea un fork.
2. Clona el repo. La ruta recomendada es `~/www/fiduprevisora/ripor` porque las unidades systemd y la configuración por defecto la usan:

```bash
mkdir -p ~/www/fiduprevisora
cd ~/www/fiduprevisora
git clone git@github.com:NicolasGarciaRamirez/ripor-mcp.git ripor
# Si usas HTTPS:
# git clone https://github.com/NicolasGarciaRamirez/ripor-mcp.git ripor
cd ripor
```

3. Instala dependencias:

```bash
npm --prefix autoreporte install
```

4. Verifica que los scripts tengan permisos de ejecución:

```bash
chmod +x autoreporte/prepare_report.sh autoreporte/install_opencode_agents.sh autoreporte/run_agent.mjs azure-task.sh
```

Si clonas en otra ruta, ajusta `PROJECTS_ROOT` y `WorkingDirectory`/rutas de las unidades systemd; los agentes usan automáticamente la raíz real del repo.

## 4. Instalar y autenticar el MCP de RIPOR

1. Descarga `ripor-mcp.mjs` desde la guía oficial: https://ripor.co/u/asistente-ia
2. Déjalo en `~/ripor-mcp.mjs` y ejecuta el login con tu cuenta RIPOR:

```bash
node ~/ripor-mcp.mjs login
```

3. Verifica que exista la sesión:

```bash
ls -l ~/.config/ripor-mcp/session.json
```

La sesión vence con el tiempo. Si vence: `node ~/ripor-mcp.mjs login`.

### Configurar el MCP en tu agente

#### opencode

Agrega/mergea en tu configuración activa (`~/.config/opencode/opencode.json` u `opencode.jsonc`). Reemplaza `/home/TU_USUARIO` por tu ruta real:

```json
{
  "mcp": {
    "ripor": {
      "type": "local",
      "command": ["node", "/home/TU_USUARIO/ripor-mcp.mjs"],
      "enabled": true
    }
  },
  "permission": {
    "ripor_*registrar*": "ask",
    "ripor_*radicar*": "ask"
  }
}
```

#### Claude Code

```bash
claude mcp add --scope user ripor -- node /home/TU_USUARIO/ripor-mcp.mjs
claude mcp list
```

Si Claude Code pide permisos para herramientas, permite como mínimo las herramientas MCP `ripor_*` y, para el flujo automático, ejecutar `./azure-task.sh`. Úsalo en modo headless (`claude -p`).

#### Codex

Agrega en `~/.codex/config.toml` (o usa `codex mcp add` si tu versión lo soporta):

```toml
[mcp_servers.ripor]
command = "node"
args = ["/home/TU_USUARIO/ripor-mcp.mjs"]
```

El flujo automático usa `codex exec`; asegúrate de permitirle ejecutar herramientas y `./azure-task.sh` según tu configuración de sandbox/aprobaciones.

#### Cursor

Crea `~/.cursor/mcp.json` o `.cursor/mcp.json` en el repo:

```json
{
  "mcpServers": {
    "ripor": {
      "command": "node",
      "args": ["/home/TU_USUARIO/ripor-mcp.mjs"]
    }
  }
}
```

Para el flujo automático usa Cursor CLI (`cursor-agent -p`) si lo tienes instalado; si tu comando tiene otro nombre, configúralo con `AUTOREPORTE_AGENT_CMD`.

#### Otro agente (custom)

Cualquier agente CLI que acepte MCP de RIPOR y devuelva texto sirve. Configura:

```env
AUTOREPORTE_AGENT=custom
AUTOREPORTE_AGENT_CMD=/ruta/a/tu-agente
AUTOREPORTE_AGENT_ARGS=["--headless","{prompt}"]
```

- `{prompt}` se reemplaza por el prompt completo (instrucciones del rol + contexto).
- Si no incluyes `{prompt}` en los argumentos, el prompt se envía por **stdin**.
- Placeholders disponibles: `{prompt}`, `{role}`, `{title}`, `{session}`, `{root}`, `{home}`.
- El agente debe poder llamar al MCP `ripor` y, para preparar/confirmar, ejecutar `./azure-task.sh`.
- Debe terminar su salida con una línea `RESULT_JSON:{...}` como indican las plantillas de `autoreporte/agents/`.

Prueba que el MCP responde pidiéndole al agente `ripor_quien_soy`.

## 5. Configuración personal (`autoreporte.env`)

```bash
cp autoreporte.env.example autoreporte.env
chmod 600 autoreporte.env
```

Completa el archivo (nunca lo subas a Git ni compartas sus tokens):

```env
# Agente elegido
AUTOREPORTE_AGENT=opencode        # opencode | claude | codex | cursor | custom

# Azure DevOps (PAT propio)
AZURE_DEVOPS_PAT=tu_pat
AZURE_ORG=Linktic
AZURE_PROJECT="384 - CORE FIDUPREVISORA"
AZURE_ASSIGNEE=tu.correo@linktic.com

# Autor para detectar tus commits (puedes omitirlo y usar git config --global)
AUTHOR_EMAIL=tu.correo@linktic.com
AUTHOR_NAME="Tu Nombre"
# PROJECTS_ROOT=/home/tu-usuario/www/fiduprevisora

# RIPOR (valida estos valores con ripor_mis_asignaciones / ripor_estado_de_fecha)
RIPOR_PROJECT_ID=193
RIPOR_TASK_ID=3036
RIPOR_TRANSPORT=moto_particular
```

### PAT de Azure DevOps

1. Entra a https://dev.azure.com/Linktic
2. Configuración de usuario > Personal access tokens > New Token.
3. Organización: `Linktic`.
4. Scopes: `Work Items (Read & Write)` y `Code (Read)`.
5. Copia el token en `AZURE_DEVOPS_PAT`.

### Valores de RIPOR

- `RIPOR_PROJECT_ID` y `RIPOR_TASK_ID`: deben ser los de tus asignaciones. Consúltalos con el agente usando `ripor_mis_asignaciones` y `ripor_tareas_del_proyecto`.
- `RIPOR_TRANSPORT`: medio de transporte propio (`moto_particular`, `transporte_publico`, `trabajo_remoto`, etc.). Se usa cuando `ripor_estado_de_fecha` indica que el transporte es obligatorio ese día.
- `AUTOREPORTE_MODEL`: solo aplica a opencode; debe ser un modelo disponible en tu instalación de opencode.

### Instalar agentes de opencode

Solo si usas `AUTOREPORTE_AGENT=opencode`:

```bash
./autoreporte/install_opencode_agents.sh
```

El script renderiza las plantillas de `autoreporte/agents/` en `~/.config/opencode/agent/` con tu `HOME`, tu nombre y tus valores de RIPOR. Si ya existen agentes distintos, no los sobrescribe: pide `--force` (haz respaldo antes).

Si usas `claude`, `codex`, `cursor` o `custom`, no necesitas instalar agentes de opencode; `run_agent.mjs` ya inyecta las instrucciones del rol.

## 6. Discord (principal)

Cada persona debe crear su propio bot. No reutilices el token de otra persona.

1. Ve a https://discord.com/developers/applications → **New Application** (por ejemplo `RIPOR Reportes`).
2. En **Bot** → **Add Bot** (si aplica) y copia el token en `DISCORD_BOT_TOKEN`. No necesitas activar Message Content Intent: el bot usa botones y modales.
3. En **OAuth2 > URL Generator**:
   - Scopes: `bot`.
   - Permisos: `Send Messages`, `Embed Links`, `Read Message History`, `View Channels`.
   - Abre la URL generada e invita el bot a un servidor privado (crea uno o usa uno propio).
4. Crea el canal `#ripor-reportes` (o el nombre que quieras) y asegúrate de que el bot esté en ese servidor/canal.
5. Activa el **Modo desarrollador**: Ajustes de usuario > Avanzado > Modo desarrollador.
6. Clic derecho en el canal → **Copiar ID del canal** → `DISCORD_CHANNEL_ID`.
7. Clic derecho en tu usuario → **Copiar ID de usuario** → `DISCORD_USER_ID`.
8. Clic derecho en el servidor → **Copiar ID del servidor** → `DISCORD_GUILD_ID` (opcional).
9. En `autoreporte.env`:

```env
MESSAGING_PROVIDER=auto
MESSAGING_PRIMARY=discord
MESSAGING_FALLBACK=slack
DISCORD_BOT_TOKEN=...
DISCORD_CHANNEL_ID=...
DISCORD_USER_ID=...
DISCORD_GUILD_ID=...
DISCORD_DM_COPY=1
```

Notas:

- El bot envía el resumen al canal y también crea un DM contigo; solo tu `DISCORD_USER_ID` puede pulsar los botones.
- Si el bot responde `Unknown Channel`, el `DISCORD_CHANNEL_ID` es incorrecto o el bot no está en ese canal.
- Si tu red inspecciona SSL (Sophos), instala/confía en la CA de Sophos en el sistema y asegúrate de tener `NODE_EXTRA_CA_CERTS=/etc/ssl/certs/ca-certificates.crt`. Verifica con `node autoreporte/check_setup.mjs` que `Discord gateway` diga `TLS OK`. Luego reinicia el bot.
- Si el gateway de Discord falla en un momento, el resumen puede salir por Slack (fallback) y se envía copia al DM de Discord. Para recibir botones por Discord el gateway debe estar sano.

## 7. Slack (alternativa o fallback)

1. Entra a https://api.slack.com/apps → **Create New App** → **From scratch**.
2. Nombre `RIPOR Reportes`, selecciona tu workspace y crea la app.
3. Activa **Socket Mode** (Settings > Socket Mode, o en Features > App Manifest agrega `socket_mode_enabled: true` e `interactivity.is_enabled: true`).
4. Genera un **App-Level Token** con scope `connections:write` → `xapp-...` → `SLACK_APP_TOKEN`.
5. En **OAuth & Permissions > Bot Token Scopes** agrega:
   - `chat:write`
   - `im:write`
   - `users:read`
   - `im:history`
   - `app_mentions:read`
6. En **Event Subscriptions** activa **Enable Events** y agrega los eventos `message.im` y `app_mention`.
7. En **Interactivity & Shortcuts** activa **Interactivity** (con Socket Mode no necesitas Request URL).
8. Instala la app en el workspace y copia el **Bot User OAuth Token** `xoxb-...` → `SLACK_BOT_TOKEN`.
9. Crea el canal `#ripor-reportes`, invita el bot con `/invite @ripor_reportes`.
10. Copia el **Channel ID** (canal → About → Channel ID) → `SLACK_CHANNEL_ID`.
11. Copia tu **User ID** (perfil → More → Copy member ID) → `SLACK_USER_ID`.
12. Si cambias scopes/eventos, pulsa **Reinstall to Workspace** y reinicia el bot.

En `autoreporte.env`:

```env
SLACK_BOT_TOKEN=xoxb-...
SLACK_APP_TOKEN=xapp-...
SLACK_CHANNEL_ID=C...
SLACK_USER_ID=U...
```

Para usar solo Slack: `MESSAGING_PROVIDER=slack`. Para Discord principal con Slack de respaldo: `MESSAGING_PROVIDER=auto`, `MESSAGING_PRIMARY=discord`, `MESSAGING_FALLBACK=slack`.

El bot de Slack también responde consultas de solo lectura por DM o mencionándolo con `@ripor_reportes` (por ejemplo “¿qué días no he reportado este mes?”). No registra ni radica nada en el chat.

## 8. Verificar la instalación

```bash
node autoreporte/check_setup.mjs
```

Debe mostrar `OK` en:

- Agente configurado (`opencode`, `claude`, `codex`, `cursor` o `custom`).
- Sesión RIPOR.
- Azure token y Azure Code (Read).
- Proveedor de mensajería y sus IDs/tokens (y `Discord gateway: TLS OK` si aplica).

Si la sesión RIPOR aparece en `NO`:

```bash
node ~/ripor-mcp.mjs login
```

Prueba de mensajería:

```bash
node autoreporte/notify.mjs notice "Prueba de RIPOR"
```

Debe llegar el aviso a Discord (canal y DM) o a Slack.

Prueba de recolección sin tocar Azure ni RIPOR:

```bash
./autoreporte/prepare_report.sh --date 2026-10-30 --dry-run
```

Muestra el digest con sesiones de opencode (si existen), commits y PRs de ese día.

Prueba del flujo completo (sin registrar): usa una fecha hábil y luego pulsa **Cancelar** en el mensaje del bot. Esto crea/reutiliza la task en Azure y envía el resumen; no registra nada hasta que pulses **Confirmar**.

```bash
./autoreporte/prepare_report.sh --date 2026-10-30
```

## 9. Usar el agente que prefieras en modo manual

Además del flujo automático, puedes reportar conversando con tu agente favorito si tienes configurado el MCP de RIPOR (ver sección 4). Ejemplo de prompt (ajusta fecha, evidencia y valores de RIPOR):

```text
Genera reporte del día 2026-10-30: hice [bullets de lo que hiciste], evidencia https://dev.azure.com/.../edit/<ID>/
```

El agente debe:

1. Consultar `ripor_estado_de_fecha` y `ripor_mis_asignaciones`.
2. Redactar la descripción con lo que le indiques (mínimo 50 caracteres).
3. Llamar `ripor_preparar_reporte` y mostrarte el resumen.
4. Esperar tu confirmación explícita antes de llamar `ripor_registrar_reporte`.

Se recomienda usar la plantilla `autoreporte/agents/reporte-automatico.md` como contexto adicional si el agente no tiene un rol predefinido.

## 10. Instalar como servicio con systemd (Linux)

Las unidades del repo usan `%h` (home del usuario) y `/usr/bin/env node`. Si Node está instalado con nvm, expón el binario en `~/.local/bin`:

```bash
mkdir -p ~/.local/bin
ln -sf "$(command -v node)" ~/.local/bin/node
```

Si tu repo no está en `~/www/fiduprevisora/ripor`, ajusta las rutas de las unidades antes de copiarlas. Si `opencode` no está en `~/.opencode/bin/opencode`, define `OPENCODE_BIN` en `autoreporte.env` o edita `PATH` en las unidades.

```bash
mkdir -p ~/.config/systemd/user
cp autoreporte/systemd/ripor-bot.service ~/.config/systemd/user/
cp autoreporte/systemd/ripor-reporte.service ~/.config/systemd/user/
cp autoreporte/systemd/ripor-reporte.timer ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now ripor-bot.service
systemctl --user enable --now ripor-reporte.timer
```

Ver estado y logs:

```bash
systemctl --user status ripor-bot.service
systemctl --user list-timers | grep ripor
journalctl --user -u ripor-bot.service -n 100 --no-pager
journalctl --user -u ripor-reporte.service -n 100 --no-pager
```

El timer corre lunes a viernes a las 17:30 y 23:00. Si el PC estaba apagado, `Persistent=true` ejecuta el catch-up al iniciar sesión. El bot debe estar encendido para que funcionen los botones; si el PC está apagado no se reciben confirmaciones.

Prueba manual del timer:

```bash
systemctl --user start ripor-reporte.service
journalctl --user -u ripor-reporte.service -n 100 --no-pager
```

Al cambiar `autoreporte.env` o los tokens:

```bash
systemctl --user restart ripor-bot.service
```

## 11. Cambiar de agente o migrar después

No necesitas tocar código para cambiar de agente:

1. Instala y autentica el nuevo agente (por ejemplo Claude Code) y configura el MCP de RIPOR en él (sección 4).
2. Cambia en `autoreporte.env`:
   ```env
   AUTOREPORTE_AGENT=claude
   ```
3. Si usas opencode y cambiaste `AUTOREPORTE_MODEL` o los datos de RIPOR, vuelve a ejecutar:
   ```bash
   ./autoreporte/install_opencode_agents.sh --force
   ```
4. Ejecuta `node autoreporte/check_setup.mjs` y prueba con `prepare_report.sh --date YYYY-MM-DD --dry-run`.
5. Reinicia el bot si está como servicio: `systemctl --user restart ripor-bot.service`.

Para volver a opencode, deja `AUTOREPORTE_AGENT=opencode` o elimina la variable. El valor por defecto del repo es `opencode`, así que la instalación existente que ya funciona no se altera al actualizar el repo.

## 12. Problemas comunes

| Síntoma | Causa probable | Solución |
| --- | --- | --- |
| `Sesión RIPOR: NO` o error de autenticación en RIPOR | Sesión vencida o falta `~/ripor-mcp.mjs` | `node ~/ripor-mcp.mjs login` y verifica `~/.config/ripor-mcp/session.json` |
| `AUTOREPORTE_AGENT no válido` | Valor mal escrito | Usa `opencode`, `claude`, `codex`, `cursor` o `custom` |
| `AUTOREPORTE_AGENT=custom requiere...` | Falta `AUTOREPORTE_AGENT_CMD` | Define el comando en `autoreporte.env` |
| `No se encontró RESULT_JSON` | El agente no terminó con el contrato esperado | Revisa el prompt del rol en `autoreporte/agents/` y que el agente pueda usar herramientas |
| Azure responde 401/403 | PAT vencido o sin scopes | Crea un PAT con Work Items (Read & Write) y Code (Read) |
| `El PAT no tiene permiso Code (Read)` | Falta scope en el PAT | Crea un PAT nuevo con ese scope |
| `Unknown Channel` en Discord | `DISCORD_CHANNEL_ID` incorrecto o bot fuera del canal | Copia de nuevo el ID y revisa la invitación del bot |
| Discord gateway falla / SSL | Inspección SSL (Sophos) sin CA confiable | Instala la CA de Sophos y usa `NODE_EXTRA_CA_CERTS=/etc/ssl/certs/ca-certificates.crt` |
| Bot de Slack no responde | Faltan scopes/eventos o no se reinstaló | Revisa scopes, Event Subscriptions, reinstala y reinicia |
| No hay actividad en el digest | No hubo commits/PRs ni sesiones de opencode ese día | Normal; el agente omite el reporte. Si usas otro agente, la actividad se toma de commits y PRs |
| El agente no registra al confirmar | El bot no está encendido o la sesión RIPOR venció | Mantén `ripor-bot.service` activo y renueva la sesión |
| El resumen no se registra solo | Es el comportamiento esperado | Confirma explícitamente con el botón **Confirmar** |
| Quiero corregir/borrar un reporte registrado | El bot solo crea reportes | Hazlo directamente en ripor.co |

Logs útiles: `~/.local/state/ripor-autoreporte/logs/` y `journalctl --user -u ripor-bot.service`.

## 13. Seguridad

- `autoreporte.env` y `.env` están en `.gitignore`; nunca los subas ni pegues sus tokens en chats.
- Cada compañero usa su propio bot de Discord/Slack, su propio PAT de Azure y su propia sesión RIPOR.
- Verifica permisos: `chmod 600 autoreporte.env` y `chmod 600 .env` si existe.
- Los digests en `~/.local/state/ripor-autoreporte/` contienen extractos de tus sesiones; no los compartas.
- Si un token se filtra o se comparte por error, revócalo y genera uno nuevo.
- El bot solo crea reportes: no edita ni borra en RIPOR. Esa corrección se hace en ripor.co.

## Checklist rápido para un compañero

- [ ] Me invitaron al repo de GitHub y lo cloné en `~/www/fiduprevisora/ripor`.
- [ ] `npm --prefix autoreporte install` terminó sin errores.
- [ ] Descargué `~/ripor-mcp.mjs` y ejecuté `node ~/ripor-mcp.mjs login`.
- [ ] Configuré el MCP `ripor` en mi agente elegido.
- [ ] Creé `autoreporte.env` con `chmod 600` y completé PAT, datos de autor y valores de RIPOR.
- [ ] Si uso opencode, ejecuté `./autoreporte/install_opencode_agents.sh`.
- [ ] Creé mi bot de Discord (o app de Slack) con mis propios tokens y copié los IDs.
- [ ] `node autoreporte/check_setup.mjs` muestra todo `OK`.
- [ ] `node autoreporte/notify.mjs notice "Prueba"` llega a mi Discord/Slack.
- [ ] `./autoreporte/prepare_report.sh --date YYYY-MM-DD --dry-run` genera el digest.
- [ ] Probé el flujo completo y pulsé el botón del bot.
- [ ] (Linux) Activé `ripor-bot.service` y `ripor-reporte.timer`.
