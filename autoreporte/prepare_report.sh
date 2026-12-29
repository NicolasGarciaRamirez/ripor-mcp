#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
STATE_DIR="${AUTOREPORTE_STATE:-$HOME/.local/state/ripor-autoreporte}"
if [ -n "${AUTOREPORTE_ENV:-}" ]; then
  CONFIG_ENV="$AUTOREPORTE_ENV"
elif [ -f "$ROOT_DIR/autoreporte.env" ]; then
  CONFIG_ENV="$ROOT_DIR/autoreporte.env"
else
  CONFIG_ENV="$HOME/.config/ripor-autoreporte/autoreporte.env"
fi
NODE_BIN="${NODE_BIN:-node}"
TZ_NAME="America/Bogota"
DATE=""
PASS=""
DRY_RUN=0
NO_MESSAGE=0
LOG=""

usage() {
  cat >&2 <<'EOF'
Uso: prepare_report.sh [--date YYYY-MM-DD] [--pass 19|23] [--dry-run] [--no-message]

  --date       Fecha objetivo (por defecto hoy en America/Bogota)
  --pass       Pase (por defecto se infiere: 23 si la hora es >= 22, si no 19)
  --dry-run    Solo recolecta y muestra el digest; no toca Azure ni RIPOR
  --no-message No envia mensajes a Slack/Discord
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --date) DATE="${2:-}"; shift 2 ;;
    --pass) PASS="${2:-}"; shift 2 ;;
    --dry-run) DRY_RUN=1; shift ;;
    --no-discord|--no-message) NO_MESSAGE=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Argumento no reconocido: $1" >&2; usage; exit 1 ;;
  esac
done

if [ -f "$CONFIG_ENV" ]; then
  # shellcheck disable=SC1090
  set -a
  source "$CONFIG_ENV"
  set +a
  export AUTOREPORTE_ENV="$CONFIG_ENV"
fi

if [ -z "${NODE_EXTRA_CA_CERTS:-}" ] && [ -f /etc/ssl/certs/ca-certificates.crt ]; then
  export NODE_EXTRA_CA_CERTS=/etc/ssl/certs/ca-certificates.crt
fi

TZ_NAME="${AUTOREPORTE_TIMEZONE:-$TZ_NAME}"
HOUR="$(TZ="$TZ_NAME" date +%H)"
if [ -z "$DATE" ]; then
  if [ "${AUTOREPORTE_CATCHUP:-0}" = "1" ] && [ "$HOUR" -lt 12 ]; then
    DATE="$(TZ="$TZ_NAME" date -d 'yesterday' +%F)"
  else
    DATE="$(TZ="$TZ_NAME" date +%F)"
  fi
  if [ "${AUTOREPORTE_CATCHUP:-0}" = "1" ]; then
    while [ "$(TZ="$TZ_NAME" date -d "$DATE" +%u)" -gt 5 ]; do
      DATE="$(TZ="$TZ_NAME" date -d "$DATE -1 day" +%F)"
    done
  fi
fi
if [ -z "$PASS" ]; then
  if [ "$HOUR" -ge 22 ]; then PASS=23; else PASS=19; fi
fi

mkdir -p "$STATE_DIR/logs" "$STATE_DIR/pending" "$STATE_DIR/digests"
LOG="$STATE_DIR/logs/$DATE.log"

log() {
  printf '%s %s\n' "$(TZ="$TZ_NAME" date '+%Y-%m-%d %H:%M:%S')" "$*" | tee -a "$LOG"
}

log "=== prepare date=$DATE pass=$PASS dry_run=$DRY_RUN ==="

if ! TZ="$TZ_NAME" date -d "$DATE" +%F >/dev/null 2>&1; then
  log "Fecha invalida: $DATE"
  exit 2
fi

if [ "$DRY_RUN" -eq 0 ] && [ "$(TZ="$TZ_NAME" date -d "$DATE" +%u)" -gt 5 ]; then
  log "Fin de semana ($DATE); no se reporta."
  exit 0
fi

COLLECT_JSON="$(python3 "$SCRIPT_DIR/collect_activity.py" --date "$DATE" --output-dir "$STATE_DIR/digests")"
printf '%s\n' "$COLLECT_JSON" | tee -a "$LOG"
DIGEST_PATH="$(printf '%s' "$COLLECT_JSON" | python3 -c 'import json,sys; print(json.load(sys.stdin)["markdown"])')"
DIGEST_HASH="$(printf '%s' "$COLLECT_JSON" | python3 -c 'import json,sys; print(json.load(sys.stdin)["hash"])')"
DIGEST_JSON="$(printf '%s' "$COLLECT_JSON" | python3 -c 'import json,sys; print(json.load(sys.stdin)["json"])')"

if [ "$DRY_RUN" -eq 1 ]; then
  log "DRY RUN: digest en $DIGEST_PATH"
  cat "$DIGEST_PATH"
  exit 0
fi

PENDING="$STATE_DIR/pending/$DATE.json"
AGENT_LOG="$STATE_DIR/pending/$DATE.agent.log"

if [ -f "$PENDING" ]; then
  read -r P_STATUS P_EDITED P_HASH P_SENT <<< "$(python3 - "$PENDING" <<'PY'
import json, sys
with open(sys.argv[1], encoding="utf-8") as fh:
    data = json.load(fh)
delivery = data.get("delivery") or {}
sent = bool(delivery.get("sent_at") or delivery.get("channel_message_id") or delivery.get("channel_ts") or delivery.get("dm_ts") or delivery.get("dm_message_id"))
print(
    str(data.get("status", "")),
    str(bool(data.get("edited", False))),
    str(data.get("digest_hash", "")),
    "yes" if sent else "no",
)
PY
)"
  log "Pendiente previo: status=$P_STATUS edited=$P_EDITED hash=$P_HASH"
  case "$P_STATUS" in
    registered|cancelled)
      log "El pendiente ya esta $P_STATUS; no se hace nada."
      if [ "$NO_MESSAGE" -eq 0 ]; then
        if [ "$P_STATUS" = "registered" ]; then
          node "$SCRIPT_DIR/notify.mjs" notice-pending "$PENDING" \
            "RIPOR: el reporte de $DATE ya esta registrado; no hay cambios." 2>&1 | tee -a "$LOG" || true
        else
          node "$SCRIPT_DIR/notify.mjs" notice-pending "$PENDING" \
            "RIPOR: el reporte de $DATE esta cancelado; no hay cambios." 2>&1 | tee -a "$LOG" || true
        fi
      fi
      exit 0
      ;;
    pending)
      if [ "$P_HASH" = "$DIGEST_HASH" ]; then
        if [ "$P_SENT" = "no" ] && [ "$NO_MESSAGE" -eq 0 ]; then
          log "Pendiente sin enviar; enviando resumen."
          node "$SCRIPT_DIR/notify.mjs" send-summary "$PENDING" || true
        else
          log "Sin actividad nueva; se conserva el pendiente."
          if [ "$NO_MESSAGE" -eq 0 ] && [ "$P_SENT" = "yes" ]; then
            node "$SCRIPT_DIR/notify.mjs" notice-pending "$PENDING" \
              "RIPOR: sin actividad nueva para $DATE; el resumen pendiente sigue igual." 2>&1 | tee -a "$LOG" || true
          fi
        fi
        exit 0
      fi
      if [ "$P_EDITED" = "True" ]; then
        log "Hay actividad nueva, pero la descripcion fue editada; no se sobrescribe."
        if [ "$NO_MESSAGE" -eq 0 ]; then
          node "$SCRIPT_DIR/notify.mjs" notice \
            "Hay actividad nueva para $DATE, pero tu descripcion fue editada. No la sobrescribi. Usa Editar en el mensaje pendiente si quieres agregar lo nuevo." || true
        fi
        exit 0
      fi
      ;;
    skip|error)
      if [ "$P_STATUS" = "error" ]; then
        log "Reintentando error previo."
      elif [ "$P_HASH" = "$DIGEST_HASH" ]; then
        log "Sin cambios desde el ultimo intento ($P_STATUS); no se reintenta."
        exit 0
      fi
      ;;
  esac
fi

PROMPT="Fecha: $DATE. Pase: $PASS. Digest: $DIGEST_PATH. Prepara el reporte diario de RIPOR con el procedimiento normal. No registres nada. Termina con una linea RESULT_JSON: seguida del JSON en una sola linea."
: > "$AGENT_LOG"
log "Ejecutando agente reporte-automatico..."
if ! "$NODE_BIN" "$SCRIPT_DIR/run_agent.mjs" \
  --agent reporte-automatico \
  --title "Reporte automatico $DATE pase $PASS" \
  "$PROMPT" 2>&1 | tee -a "$LOG" "$AGENT_LOG"; then
  log "El agente termino con error."
fi

python3 - "$AGENT_LOG" "$PENDING" "$DATE" "$DIGEST_PATH" "$DIGEST_HASH" "$PASS" "$DIGEST_JSON" <<'PY'
import datetime as dt
import hashlib
import json
import os
import re
import secrets
import sys
from pathlib import Path

agent_log, pending_path, date, digest_path, digest_hash, pass_name, digest_json = sys.argv[1:]
text = Path(agent_log).read_text(encoding="utf-8", errors="ignore")
text = re.sub(r"\x1b\[[0-9;]*m", "", text)
marker = "RESULT_JSON:"
index = text.rfind(marker)
result = None
parse_error = ""
if index >= 0:
    rest = text[index + len(marker):]
    start = rest.find("{")
    if start >= 0:
        try:
            result, _ = json.JSONDecoder().raw_decode(rest[start:])
        except Exception as exc:  # noqa: BLE001
            parse_error = str(exc)
    else:
        parse_error = "no se encontro el objeto JSON"
else:
    parse_error = "no se encontro RESULT_JSON"

now = dt.datetime.now().astimezone().isoformat(timespec="seconds")
pending_file = Path(pending_path)
previous = {}
if pending_file.exists():
    try:
        previous = json.loads(pending_file.read_text(encoding="utf-8"))
    except Exception:
        previous = {}

if not isinstance(result, dict):
    result = {
        "ok": False,
        "status": "error",
        "reason": f"No se pudo leer RESULT_JSON: {parse_error}",
        "summary": "No se pudo interpretar el resultado del agente.",
    }

status = result.get("status", "error")
if status != "pending":
    payload = {
        "version": 1,
        "date": date,
        "pass": pass_name,
        "status": status,
        "reason": result.get("reason", ""),
        "summary": result.get("summary", ""),
        "holiday": bool(result.get("holiday", False)),
        "digest_path": digest_path,
        "digest_json": digest_json,
        "digest_hash": digest_hash,
        "updated_at": now,
        "created_at": previous.get("created_at", now),
        "history": (previous.get("history") or [])[-10:]
        + [{"at": now, "event": f"agent_{status}", "reason": result.get("reason", "")}],
    }
    pending_file.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    print(status)
    raise SystemExit(0)

required = ["date", "hours", "description", "evidence", "azure_task_id"]
missing = [key for key in required if result.get(key) in (None, "")]
if missing:
    raise SystemExit(f"Resultado incompleto: faltan {missing}")

description = str(result["description"]).strip()
if not (50 <= len(description) <= 3500):
    raise SystemExit(f"Descripcion fuera de rango: {len(description)} caracteres")

preserve_delivery = {}
if (
    previous.get("status") == "pending"
    and isinstance(previous.get("delivery"), dict)
    and previous["delivery"].get("sent_at")
):
    preserve_delivery = previous["delivery"]
nonce = previous.get("nonce") if preserve_delivery and previous.get("nonce") else secrets.token_hex(4)
payload = {
    "version": 1,
    "date": date,
    "pass": pass_name,
    "status": "pending",
    "nonce": nonce,
    "hours": float(result["hours"]),
    "project_id": int(os.environ.get("RIPOR_PROJECT_ID", "193")),
    "task_id": int(os.environ.get("RIPOR_TASK_ID", "3036")),
    "description": description,
    "original_description": description,
    "edited": bool(result.get("edited", False)),
    "evidence": str(result["evidence"]),
    "azure_task_id": int(result["azure_task_id"]),
    "transport": str(result.get("transport", "")),
    "digest_path": digest_path,
    "digest_json": digest_json,
    "digest_hash": digest_hash,
    "summary": str(result.get("summary", "")),
    "holiday": bool(result.get("holiday", False)),
    "created_at": previous.get("created_at", now),
    "updated_at": now,
    "delivery": preserve_delivery,
    "history": (previous.get("history") or [])[-10:]
    + [{"at": now, "event": "prepared", "pass": pass_name, "description_hash": hashlib.sha256(description.encode()).hexdigest()[:12]}],
}
pending_file.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
print("pending")
PY

STATUS="$(python3 - "$PENDING" <<'PY'
import json, sys
with open(sys.argv[1], encoding="utf-8") as fh:
    print(json.load(fh).get("status", ""))
PY
)"
log "Resultado del agente: $STATUS"

HOLIDAY="$(python3 - "$PENDING" <<'PY'
import json, sys
with open(sys.argv[1], encoding="utf-8") as fh:
    data = json.load(fh)
reason = str(data.get("reason") or "").lower()
print("yes" if data.get("holiday") or "festivo" in reason else "no")
PY
)"

if [ "$STATUS" = "pending" ]; then
  if [ "$NO_MESSAGE" -eq 0 ]; then
    HAS_DELIVERY="$(python3 - "$PENDING" <<'PY'
import json, sys
with open(sys.argv[1], encoding="utf-8") as fh:
    data = json.load(fh)
print("yes" if (data.get("delivery") or {}).get("sent_at") else "no")
PY
)"
    if [ "$HAS_DELIVERY" = "yes" ]; then
      log "Actualizando resumen existente..."
      if node "$SCRIPT_DIR/notify.mjs" edit-summary "$PENDING" 2>&1 | tee -a "$LOG"; then
        if [ "$NO_MESSAGE" -eq 0 ]; then
          node "$SCRIPT_DIR/notify.mjs" notice-pending "$PENDING" \
            "RIPOR: resumen actualizado para $DATE. Revisa el mensaje con los botones." 2>&1 | tee -a "$LOG" || true
        fi
      else
        log "Fallo la actualizacion; intentando envio nuevo..."
        node "$SCRIPT_DIR/notify.mjs" send-summary "$PENDING" 2>&1 | tee -a "$LOG" || true
      fi
    else
      log "Enviando resumen al proveedor de mensajeria..."
      if ! node "$SCRIPT_DIR/notify.mjs" send-summary "$PENDING" 2>&1 | tee -a "$LOG"; then
        log "Fallo el envio del resumen."
      fi
    fi
  else
    log "Envio de mensajes desactivado; resumen pendiente en $PENDING"
    cat "$PENDING"
  fi
else
  SUMMARY="$(python3 - "$PENDING" <<'PY'
import json, sys
with open(sys.argv[1], encoding="utf-8") as fh:
    data = json.load(fh)
print(data.get("summary") or data.get("reason") or f"Sin reporte para {data.get('date')}")
PY
)"
  log "Sin reporte pendiente: $SUMMARY"
  if [ "$NO_MESSAGE" -eq 0 ] && [ "$HOLIDAY" != "yes" ]; then
    node "$SCRIPT_DIR/notify.mjs" notice "$SUMMARY" || true
  elif [ "$HOLIDAY" = "yes" ]; then
    log "Festivo: aviso omitido."
  fi
fi
