# Autoreporte RIPOR

Automatiza la preparacion del reporte diario de RIPOR a partir de las sesiones de opencode, los commits y los PRs de Azure DevOps. El guardado final en RIPOR siempre requiere una confirmacion explicita en Discord (principal) o Slack (alternativa/fallback).

La guia paso a paso para instalar el proyecto en otra maquina, configurar GitHub, Discord/Slack, MCP de RIPOR y elegir entre opencode, Claude Code, Codex, Cursor o un agente custom esta en [`../INSTALACION.md`](../INSTALACION.md).

## Flujo

1. `prepare_report.sh` corre a las 17:30 y 23:00 (systemd) o manualmente.
2. `collect_activity.py` lee en solo lectura la base de opencode (si existe), los commits del dia y los PRs creados por ti.
3. El agente configurado en `AUTOREPORTE_AGENT` (`opencode` por defecto, o `claude`, `codex`, `cursor`, `custom`) ejecuta el rol `reporte-automatico`: valida RIPOR, redacta la descripcion, crea o reutiliza la task de Azure y llama a `preparar_reporte`.
4. El bot envia el resumen al canal y al DM con tres botones: Confirmar, Editar, Cancelar.
5. Al confirmar, el agente `reporte-confirmar` revalida y registra en RIPOR; luego cierra la task de Azure.
6. El boton Editar abre un modal con la descripcion propuesta para que la ajustes antes de guardar.

El reporte no se registra solo: RIPOR exige ver el resumen y confirmar.

## Requisitos

- Un agente CLI configurado en `AUTOREPORTE_AGENT`: `opencode` (por defecto, en `~/.opencode/bin/opencode`), `claude`, `codex`, `cursor` o `custom`.
- `ripor-mcp.mjs` en `~/ripor-mcp.mjs` con sesion iniciada (`node ~/ripor-mcp.mjs login`).
- Python 3 (solo libreria estandar).
- Node.js 20+ y `npm`.
- PAT de Azure DevOps con `Work Items (Read & Write)` y `Code (Read)`.
- Bot de Discord (principal recomendado) o app de Slack con Socket Mode (alternativa/fallback).
- El PC debe poder alcanzar `discord.com` o `slack.com`; Discord requiere ademas confiar en la CA de Sophos si hay inspeccion SSL.

## Configuracion

1. Copia la plantilla dentro de la carpeta del proyecto:

```bash
cd ~/www/fiduprevisora/ripor
cp autoreporte.env.example autoreporte.env
chmod 600 autoreporte.env
```

2. Completa `autoreporte.env` (no compartas el token por chat). Incluye `AUTOREPORTE_AGENT`, `AUTHOR_EMAIL`, `AUTHOR_NAME` y, si aplica, `PROJECTS_ROOT`/`OPENCODE_DB`.

`autoreporte.env` esta en `.gitignore`; no lo subas ni lo compartas. El archivo `ripor/.env` anterior sigue existiendo solo para el flujo manual de Azure.

### Agentes (opencode, Claude Code, Codex, Cursor o custom)

- Para `opencode`, instala las plantillas de agentes con:

```bash
./autoreporte/install_opencode_agents.sh
```

- Para `claude`, `codex`, `cursor` o `custom`, el runner `autoreporte/run_agent.mjs` toma las instrucciones del rol desde `autoreporte/agents/` y las agrega al prompt; no necesitas instalar agentes de opencode.
- Configura el MCP de RIPOR en el agente que elijas (ver `../INSTALACION.md`).
- `AUTOREPORTE_AGENT` se puede cambiar sin tocar codigo; para volver a opencode basta dejarlo en `opencode` o quitar la variable.

### Selector de mensajeria

```env
MESSAGING_PROVIDER=auto         # slack | discord | auto
MESSAGING_PRIMARY=discord
MESSAGING_FALLBACK=slack
```

- `slack`: solo Slack.
- `discord`: solo Discord.
- `auto`: arranca los bots de todos los proveedores configurados. El de Discord se inicia siempre y reintenta indefinidamente si el gateway falla en ese momento. El envio del resumen usa el primario y cae al fallback si el gateway no responde. El pendiente recuerda que proveedor se uso.

`DISCORD_DM_COPY=1` envia una copia informativa al DM de Discord cuando el resumen sale por Slack (por ejemplo, si el gateway de Discord no responde). No se usa cuando Discord es el proveedor principal.

### PAT de Azure DevOps

1. Entra a `https://dev.azure.com/Linktic`.
2. Configuracion de usuario > Personal access tokens > New Token.
3. Organizacion: Linktic.
4. Scopes: `Work Items (Read & Write)` y `Code (Read)`.
5. Copia el token y pegalo en `AZURE_DEVOPS_PAT` del archivo de configuracion.

### App de Slack

1. Crea un workspace en `https://slack.com/create` o usa uno existente.
2. Entra a `https://api.slack.com/apps` → **Create New App** → **From scratch**.
3. Nombre `RIPOR Reportes`, selecciona el workspace y crea la app.
4. Activa **Socket Mode**:
   - En algunas versiones esta en **Settings > Socket Mode**.
   - Si no aparece, en **Features > App Manifest** agrega:
     ```yaml
     settings:
       socket_mode_enabled: true
       interactivity:
         is_enabled: true
     ```
   - Genera un **App-Level Token** con scope `connections:write` → `xapp-...`.
5. En **OAuth & Permissions > Bot Token Scopes** agrega:
   - `chat:write`
   - `im:write`
   - `users:read`
6. Instala la app en el workspace y copia el **Bot User OAuth Token** `xoxb-...`.
7. En **Interactivity & Shortcuts** activa **Interactivity** (con Socket Mode no necesitas Request URL).
8. Crea el canal `#ripor-reportes` e invita el bot: `/invite @ripor_reportes`.
9. Copia el **Channel ID** desde el canal → **About** → **Channel ID**.
10. Copia tu **User ID** desde tu perfil → **More** → **Copy member ID**.

Guarda los valores en `autoreporte.env`:

```env
SLACK_BOT_TOKEN=xoxb-...
SLACK_APP_TOKEN=xapp-...
SLACK_CHANNEL_ID=C...
SLACK_USER_ID=U...
```

### Chat conversacional en Slack

El bot tambien responde preguntas por DM o mencionandolo en el canal.

1. En **OAuth & Permissions > Bot Token Scopes**, agrega:
   - `im:history`
   - `app_mentions:read`
2. En **Event Subscriptions**, activa **Enable Events**. Con Socket Mode no necesitas Request URL.
3. En **Subscribe to bot events**, agrega:
   - `message.im`
   - `app_mention`
4. Guarda y pulsa **Reinstall to Workspace** para aplicar los scopes.
5. Reinicia el bot:

```bash
systemctl --user restart ripor-bot.service
```

Ejemplos:

```text
DM: ¿Qué días no he reportado este mes?
DM: ¿Cuántas horas me faltan hoy?
Canal: @ripor_reportes ¿qué días de octubre están pendientes?
```

El chat es solo de consulta: no registra ni radica reportes. Solo responde a tu usuario de Slack configurado.

### Bot de Discord (fallback)

1. Crea una aplicacion en `https://discord.com/developers/applications`.
2. En **Bot**, agrega un bot y copia el token en `DISCORD_BOT_TOKEN`.
3. No necesitas activar Message Content Intent: se usan botones y modales.
4. En **OAuth2 > URL Generator**, marca el scope `bot` y los permisos:
   - Send Messages
   - Embed Links
   - Read Message History
5. Invita el bot a un servidor privado con la URL generada.
6. Activa el modo desarrollador en Discord (Ajustes > Avanzado > Modo desarrollador).
7. Clic derecho al canal privado > Copiar ID del canal. Guardalo en `DISCORD_CHANNEL_ID`.
8. Clic derecho a tu usuario > Copiar ID de usuario. Guardalo en `DISCORD_USER_ID`.
9. Opcional: guarda el ID del servidor en `DISCORD_GUILD_ID`.

El bot envia el resumen al canal y tambien crea un DM contigo.

### Verificar la configuracion

```bash
cd ~/www/fiduprevisora/ripor
node autoreporte/check_setup.mjs
```

Debe mostrar `OK` en el proveedor configurado (Discord o Slack), PAT de Azure con `Code (Read)`, el agente configurado y la sesion de RIPOR. Si la sesion de RIPOR aparece en `NO`, ejecuta:

```bash
node ~/ripor-mcp.mjs login
```

Prueba de envio al proveedor configurado:

```bash
node autoreporte/notify.mjs notice "Prueba de RIPOR"
```

## Uso manual

```bash
cd ~/www/fiduprevisora/ripor

# Solo recolectar y mostrar el digest, sin tocar Azure ni RIPOR
./autoreporte/prepare_report.sh --date 2026-10-30 --dry-run

# Preparar de verdad (crea task Azure y llama preparar_reporte, no registra)
./autoreporte/prepare_report.sh --date 2026-10-30
```

El resumen queda en `~/.local/state/ripor-autoreporte/pending/YYYY-MM-DD.json` y en `.../digests/YYYY-MM-DD.md`.

## systemd

Las unidades ya estan copiadas en `~/.config/systemd/user/`, pero quedan **desactivadas** hasta que `check_setup.mjs` este OK. Despues:

```bash
systemctl --user daemon-reload
systemctl --user enable --now ripor-bot.service
systemctl --user enable --now ripor-reporte.timer
```

Si necesitas reinstalarlas:

```bash
mkdir -p ~/.config/systemd/user
cp autoreporte/systemd/ripor-bot.service ~/.config/systemd/user/
cp autoreporte/systemd/ripor-reporte.service ~/.config/systemd/user/
cp autoreporte/systemd/ripor-reporte.timer ~/.config/systemd/user/
systemctl --user daemon-reload
```

Para probar el timer sin esperar:

```bash
systemctl --user start ripor-reporte.service
journalctl --user -u ripor-reporte.service -n 100 --no-pager
```

## Notas

- Si la sesion de RIPOR vence: `node ~/ripor-mcp.mjs login`.
- El bot debe estar encendido para recibir los botones. Si el PC esta apagado, el timer corre al iniciar sesion.
- Los dias festivos, bloqueados o ya reportados se omiten y se avisan por Slack o Discord.
- Si no hay actividad, se envia un aviso y a las 23:00 se vuelve a revisar.
- Una descripcion editada por ti no se sobrescribe automaticamente en el pase de las 23:00.
- Cancelar no borra la task de Azure; queda abierta por si se reintenta.
- Los digests quedan en `~/.local/state/ripor-autoreporte/` y contienen extractos de tus sesiones. Al proveedor de mensajeria solo se envia la descripcion propuesta y el resumen, no el digest completo.
- Con `MESSAGING_PROVIDER=auto`, el pendiente guarda el proveedor que realmente entrego el mensaje y ese mismo proveedor procesa los botones.
- Discord REST (`discord.com`) puede funcionar aunque el WebSocket (`gateway.discord.gg`) falle por inspeccion SSL de Sophos. Para recibir botones hay que confiar en la CA de Sophos en el sistema (raiz y, si aplica, la intermedia `Sophos SSL CA_...`) y reiniciar el bot.
- Con `MESSAGING_PROVIDER=auto` el bot de Discord arranca aunque el gateway falle en ese momento y reintenta solo. Si el gateway sigue caido, el resumen sale por Slack y se envia copia al DM de Discord.
- Solo se reporta de lunes a viernes. Sabados, domingos y festivos se omiten; en fin de semana y festivos no se envia aviso, solo queda el log.
- El timer corre de lunes a viernes a las 17:30 y 23:00. Si el PC arranca en fin de semana, el catch-up retrocede al viernes anterior.
- Despues de instalar la CA de Sophos, reinicia `ripor-bot.service`; el bot de Discord se reconecta solo.
- Verifica el `DISCORD_CHANNEL_ID`: si el bot responde `Unknown Channel`, el ID es incorrecto o el bot no esta en ese canal.
- WhatsApp queda pendiente para una segunda fase.
