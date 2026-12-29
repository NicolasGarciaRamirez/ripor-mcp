#!/usr/bin/env bash
set -euo pipefail

# Crea/valida Tasks en Azure DevOps para usar como evidencia RIPOR.
# Uso:
#   ./azure-task.sh crear 2026-10-20 [estimate]
#   ./azure-task.sh validar 542618
#   ./azure-task.sh asignar 542762
#
# estimate = OriginalEstimate, por defecto 8. El asistente pasa los
# disponibles de estado_de_fecha de RIPOR (8 / 8.5).
# Requiere .env en esta misma carpeta con AZURE_DEVOPS_PAT.

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ENV_FILE="$SCRIPT_DIR/.env"
if [ -n "${AUTOREPORTE_ENV:-}" ]; then
  CONFIG_ENV="$AUTOREPORTE_ENV"
elif [ -f "$SCRIPT_DIR/autoreporte.env" ]; then
  CONFIG_ENV="$SCRIPT_DIR/autoreporte.env"
else
  CONFIG_ENV="$HOME/.config/ripor-autoreporte/autoreporte.env"
fi

if [ -f "$ENV_FILE" ]; then
  # shellcheck disable=SC1090
  set -a
  source "$ENV_FILE"
  set +a
fi

# La configuracion de autoreporte tiene prioridad si define un PAT.
if [ -f "$CONFIG_ENV" ] && grep -Eq '^[[:space:]]*AZURE_DEVOPS_PAT=.+' "$CONFIG_ENV"; then
  # shellcheck disable=SC1090
  set -a
  source "$CONFIG_ENV"
  set +a
fi

if [ -z "${AZURE_DEVOPS_PAT:-}" ]; then
  echo "Falta AZURE_DEVOPS_PAT. Configura $CONFIG_ENV o $ENV_FILE." >&2
  exit 1
fi
AZURE_ORG="${AZURE_ORG:-Linktic}"
AZURE_PROJECT="${AZURE_PROJECT:-384 - CORE FIDUPREVISORA}"
AZURE_ASSIGNEE="${AZURE_ASSIGNEE:-$(git config --global user.email 2>/dev/null || true)}"

# Proyecto URL-encoded para la API y para links
PROJECT_ENC="384%20-%20CORE%20FIDUPREVISORA"
API_BASE="https://dev.azure.com/${AZURE_ORG}/${PROJECT_ENC}/_apis/wit/workitems"
AUTH="$(printf ':%s' "$AZURE_DEVOPS_PAT" | base64 | tr -d '\n')"

# Valores válidos copiados de tasks existentes (542618/542620)
ACTIVITY="4. Desarrollo"
SUBACTIVIDAD="N/A"
STATE_EN_CURSO="2. En Curso"

mes_es() {
  case "$1" in
    01) echo "Enero" ;; 02) echo "Febrero" ;; 03) echo "Marzo" ;;
    04) echo "Abril" ;; 05) echo "Mayo" ;; 06) echo "Junio" ;;
    07) echo "Julio" ;; 08) echo "Agosto" ;; 09) echo "Septiembre" ;;
    10) echo "Octubre" ;; 11) echo "Noviembre" ;; 12) echo "Diciembre" ;;
    *) echo "" ;;
  esac
}

titulo_desde_fecha() {
  # 2026-10-20 -> Octubre 20 2026 (día sin cero inicial)
  local fecha="$1"
  local y m d
  y="$(echo "$fecha" | cut -d- -f1)"
  m="$(echo "$fecha" | cut -d- -f2)"
  d="$(echo "$fecha" | cut -d- -f3)"
  d="$(echo "$d" | sed 's/^0*//')"
  [ -z "$d" ] && d="0"
  echo "$(mes_es "$m") $d $y"
}

api() {
  local method="$1"; shift
  local url="$1"; shift
  curl -sS -X "$method" "$url" \
    -H "Authorization: Basic $AUTH" \
    -H "Content-Type: application/json-patch+json" \
    "$@"
}

validar() {
  local id="$1"
  local url="${API_BASE}/${id}?api-version=7.0"
  local resp
  resp="$(curl -sS "$url" -H "Authorization: Basic $AUTH" -H "Accept: application/json")"
  echo "$resp" | python3 -c "
import json,sys
try:
  d=json.load(sys.stdin)
except Exception:
  print('Respuesta no JSON de Azure')
  sys.exit(1)
if 'id' not in d:
  print(json.dumps(d, indent=2, ensure_ascii=False)[:3000])
  sys.exit(1)
f=d.get('fields',{})
print(f\"ID: {d.get('id')}\")
print(f\"Title: {f.get('System.Title')}\")
print(f\"State: {f.get('System.State')}\")
print(f\"Type: {f.get('System.WorkItemType')}\")
print(f\"Activity: {f.get('Microsoft.VSTS.Common.Activity')}\")
print(f\"SubActividad: {f.get('Custom.SubActividad')}\")
print(f\"OE: {f.get('Microsoft.VSTS.Scheduling.OriginalEstimate')}\")
print(f\"Assigned: {(f.get('System.AssignedTo') or {}).get('displayName','-') if isinstance(f.get('System.AssignedTo'),dict) else f.get('System.AssignedTo','-')}\")
print(f\"URL: https://dev.azure.com/${AZURE_ORG}/${PROJECT_ENC}/_workitems/edit/{d.get('id')}/\")
"
}

crear() {
  local fecha="$1"
  local estimate="${2:-8}"
  local descripcion="${3:-}"
  if ! echo "$fecha" | grep -Eq '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'; then
    echo "Fecha inválida, usa YYYY-MM-DD. Ej: 2026-10-20" >&2
    exit 1
  fi
  local titulo
  titulo="$(titulo_desde_fecha "$fecha")"
  if [ -z "$titulo" ] || [ "$titulo" = "  " ]; then
    echo "No pude generar título desde $fecha" >&2
    exit 1
  fi
  if [ -z "$descripcion" ]; then
    descripcion="Reporte diario $titulo - Fiduprevisora"
  fi
  local desc_html
  desc_html="$(DESC="$descripcion" python3 -c 'import html,os; print("<div>"+html.escape(os.environ["DESC"], quote=False).replace("\n","<br>")+"</div>")')"

  echo "Creando Task '$titulo' (OE=$estimate)..." >&2
  local body
  body="$(TITLE="$titulo" DESC="$desc_html" EST="$estimate" ACT="$ACTIVITY" SUB="$SUBACTIVIDAD" ASSIGNEE="$AZURE_ASSIGNEE" python3 -c "
import json,os
ops=[
  {'op':'add','path':'/fields/System.Title','value':os.environ['TITLE']},
  {'op':'add','path':'/fields/System.Description','value':os.environ['DESC']},
  {'op':'add','path':'/fields/Microsoft.VSTS.Scheduling.OriginalEstimate','value':os.environ['EST']},
  {'op':'add','path':'/fields/Microsoft.VSTS.Common.Activity','value':os.environ['ACT']},
  {'op':'add','path':'/fields/Custom.SubActividad','value':os.environ['SUB']},
]
if os.environ.get('ASSIGNEE'):
  ops.append({'op':'add','path':'/fields/System.AssignedTo','value':os.environ['ASSIGNEE']})
print(json.dumps(ops, ensure_ascii=False))")"

  local resp
  resp="$(api POST "${API_BASE}/\$Task?api-version=7.0" -d "$body")"
  local new_id
  new_id="$(echo "$resp" | python3 -c "import json,sys; d=json.load(sys.stdin); print(d.get('id',''))" 2>/dev/null || echo "")"

  if [ -z "$new_id" ]; then
    echo "Falló creación. Respuesta Azure:" >&2
    echo "$resp" | head -c 3000 >&2
    exit 1
  fi

  echo "Creada ID $new_id, pasando a '$STATE_EN_CURSO'..." >&2
  local body_state
  body_state="$(STATE="$STATE_EN_CURSO" python3 -c "import json,os; print(json.dumps([{'op':'add','path':'/fields/System.State','value':os.environ['STATE']}]))")"
  local resp2
  resp2="$(api PATCH "${API_BASE}/${new_id}?api-version=7.0" -d "$body_state" || true)"
  echo "$resp2" | python3 -c "
import json,sys
try:
  d=json.load(sys.stdin)
  f=d.get('fields',{})
  print(f\"State actual: {f.get('System.State')}\", file=sys.stderr)
except Exception:
  print('No se pudo leer state, ver validar', file=sys.stderr)
" || true

  validar "$new_id"
}

asignar() {
  local id="$1"
  if [ -z "$AZURE_ASSIGNEE" ]; then
    echo "Falta AZURE_ASSIGNEE en .env" >&2
    exit 1
  fi
  local body
  body="$(ASSIGNEE="$AZURE_ASSIGNEE" python3 -c "import json,os; print(json.dumps([{'op':'add','path':'/fields/System.AssignedTo','value':os.environ['ASSIGNEE']}]))")"
  api PATCH "${API_BASE}/${id}?api-version=7.0" -d "$body" > /dev/null
  validar "$id"
}

crear_texto() {
  local fecha="$1"
  local estimate="${2:-8}"
  local descripcion
  descripcion="$(cat)"
  if [ -z "$descripcion" ]; then
    echo "Falta la descripción por stdin. Uso: $0 crear-texto YYYY-MM-DD [estimate] <<'EOF' ... EOF" >&2
    exit 1
  fi
  crear "$fecha" "$estimate" "$descripcion"
}

actualizar_texto() {
  local id="$1"
  local estimate="${2:-}"
  local descripcion
  descripcion="$(cat)"
  if [ -z "$descripcion" ]; then
    echo "Falta la descripción por stdin. Uso: $0 actualizar-texto <ID> [estimate] <<'EOF' ... EOF" >&2
    exit 1
  fi
  actualizar "$id" "$descripcion" "$estimate"
}

buscar() {
  local fecha="$1"
  if ! echo "$fecha" | grep -Eq '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'; then
    echo "Fecha inválida, usa YYYY-MM-DD. Ej: 2026-10-20" >&2
    exit 1
  fi
  local titulo
  titulo="$(titulo_desde_fecha "$fecha")"
  local body
  body="$(TITLE="$titulo" python3 -c "
import json,os
t=os.environ['TITLE'].replace(\"'\",\"''\")
print(json.dumps({'query': \"SELECT [System.Id], [System.Title], [System.State] FROM WorkItems WHERE [System.Title] = '\"+t+\"'\"}))")"
  local resp
  resp="$(curl -sS -X POST "https://dev.azure.com/${AZURE_ORG}/${PROJECT_ENC}/_apis/wit/wiql?api-version=7.0" \
    -H "Authorization: Basic $AUTH" \
    -H "Content-Type: application/json" \
    -d "$body")"
  local ids
  ids="$(echo "$resp" | python3 -c "
import json,sys
try:
  d=json.load(sys.stdin)
  print(' '.join(str(x.get('id')) for x in d.get('workItems',[])))
except Exception:
  print('', end='')
")"
  if [ -z "$ids" ]; then
    echo "No se encontro task para $titulo"
    return 0
  fi
  for id in $ids; do
    validar "$id"
  done
}

actualizar() {
  local id="$1"
  local descripcion="$2"
  local estimate="${3:-}"
  if [ -z "$id" ] || [ -z "$descripcion" ]; then
    echo "Uso: $0 actualizar <ID> <descripcion> [estimate]" >&2
    exit 1
  fi
  local desc_html
  desc_html="$(DESC="$descripcion" python3 -c 'import html,os; print("<div>"+html.escape(os.environ["DESC"], quote=False).replace("\n","<br>")+"</div>")')"
  local body
  body="$(DESC="$desc_html" EST="$estimate" python3 -c "
import json,os
ops=[{'op':'add','path':'/fields/System.Description','value':os.environ['DESC']}]
if os.environ.get('EST'):
  ops.append({'op':'add','path':'/fields/Microsoft.VSTS.Scheduling.OriginalEstimate','value':os.environ['EST']})
print(json.dumps(ops, ensure_ascii=False))")"
  local resp
  resp="$(api PATCH "${API_BASE}/${id}?api-version=7.0" -d "$body")"
  echo "$resp" | python3 -c "
import json,sys
d=json.load(sys.stdin)
if 'id' not in d:
  print(json.dumps(d, ensure_ascii=False)[:3000])
  sys.exit(1)
f=d.get('fields',{})
print(f\"ID: {d.get('id')}\")
print(f\"State: {f.get('System.State')}\")
print(f\"Desc: {f.get('System.Description')}\")
print(f\"URL: https://dev.azure.com/${AZURE_ORG}/${PROJECT_ENC}/_workitems/edit/{d.get('id')}/\")
"
}

cerrar() {
  local id="$1"
  local completed="${2:-}"
  if [ -z "$id" ] || [ -z "$completed" ]; then
    echo "Uso: $0 cerrar <ID> <completed>" >&2
    exit 1
  fi
  local body
  body="$(COMPLETED="$completed" python3 -c "
import json,os
ops=[
  {'op':'add','path':'/fields/System.State','value':'4. Cerrado'},
  {'op':'add','path':'/fields/Microsoft.VSTS.Scheduling.CompletedWork','value':os.environ['COMPLETED']},
]
print(json.dumps(ops))")"
  local resp
  resp="$(api PATCH "${API_BASE}/${id}?api-version=7.0" -d "$body")"
  echo "$resp" | python3 -c "
import json,sys
d=json.load(sys.stdin)
if 'id' not in d:
  print(json.dumps(d, ensure_ascii=False)[:3000])
  sys.exit(1)
f=d.get('fields',{})
print(f\"ID: {d.get('id')} | State: {f.get('System.State')} | Completed: {f.get('Microsoft.VSTS.Scheduling.CompletedWork')}\")
"
  validar "$id"
}

reabrir() {
  local id="$1"
  if [ -z "$id" ]; then
    echo "Uso: $0 reabrir <ID>" >&2
    exit 1
  fi
  local body='[{"op":"add","path":"/fields/System.State","value":"2. En Curso"}]'
  local resp
  resp="$(api PATCH "${API_BASE}/${id}?api-version=7.0" -d "$body")"
  echo "$resp" | python3 -c "
import json,sys
d=json.load(sys.stdin)
if 'id' not in d:
  print(json.dumps(d, ensure_ascii=False)[:3000])
  sys.exit(1)
f=d.get('fields',{})
print(f\"ID: {d.get('id')} | State: {f.get('System.State')}\")
"
  validar "$id"
}

cmd="${1:-}"
case "$cmd" in
  crear) crear "${2:-}" "${3:-8}" "${4:-}" ;;
  crear-texto) crear_texto "${2:-}" "${3:-8}" ;;
  buscar) buscar "${2:-}" ;;
  actualizar) actualizar "${2:-}" "${3:-}" "${4:-}" ;;
  actualizar-texto) actualizar_texto "${2:-}" "${3:-}" ;;
  cerrar) cerrar "${2:-}" "${3:-}" ;;
  reabrir) reabrir "${2:-}" ;;
  validar) validar "${2:-}" ;;
  asignar) asignar "${2:-}" ;;
  *) echo "Uso: $0 crear YYYY-MM-DD [estimate] [descripcion] | crear-texto YYYY-MM-DD [estimate] | buscar YYYY-MM-DD | actualizar <ID> <descripcion> [estimate] | actualizar-texto <ID> [estimate] | cerrar <ID> <completed> | reabrir <ID> | validar <ID> | asignar <ID>" >&2; exit 1 ;;
esac
