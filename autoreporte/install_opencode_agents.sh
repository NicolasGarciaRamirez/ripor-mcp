#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
FORCE=0

for arg in "$@"; do
  case "$arg" in
    --force) FORCE=1 ;;
    -h|--help)
      echo "Uso: ./autoreporte/install_opencode_agents.sh [--force]" >&2
      exit 0
      ;;
    *)
      echo "Argumento no reconocido: $arg" >&2
      exit 1
      ;;
  esac
done

if [ -n "${AUTOREPORTE_ENV:-}" ]; then
  CONFIG_ENV="$AUTOREPORTE_ENV"
elif [ -f "$ROOT_DIR/autoreporte.env" ]; then
  CONFIG_ENV="$ROOT_DIR/autoreporte.env"
else
  CONFIG_ENV="$HOME/.config/ripor-autoreporte/autoreporte.env"
fi

if [ -f "$CONFIG_ENV" ]; then
  # shellcheck disable=SC1090
  set -a
  source "$CONFIG_ENV"
  set +a
fi

MODEL="${AUTOREPORTE_MODEL:-opencode-go/deepseek-v4.1-flash}"
PROJECT_ID="${RIPOR_PROJECT_ID:-193}"
TASK_ID="${RIPOR_TASK_ID:-3036}"
TRANSPORT="${RIPOR_TRANSPORT:-moto_particular}"
USER_NAME="${AUTHOR_NAME:-$(git config --global user.name 2>/dev/null || true)}"
USER_NAME="${USER_NAME:-usuario}"
DEST="${OPENCODE_AGENT_DIR:-$HOME/.config/opencode/agent}"

mkdir -p "$DEST"

install_one() {
  local role="$1"
  local src="$SCRIPT_DIR/agents/$role.md"
  local dest="$DEST/$role.md"
  local tmp
  tmp="$(mktemp)"
  python3 - "$src" "$tmp" "$HOME" "$ROOT_DIR" "$USER_NAME" "$PROJECT_ID" "$TASK_ID" "$TRANSPORT" "$MODEL" <<'PY'
import sys
from pathlib import Path
src, dst, home, root, user_name, project_id, task_id, transport, model = sys.argv[1:]
text = Path(src).read_text(encoding="utf-8")
values = {
    "{{HOME}}": home,
    "{{ROOT}}": root,
    "{{USER_NAME}}": user_name,
    "{{PROJECT_ID}}": project_id,
    "{{TASK_ID}}": task_id,
    "{{TRANSPORT}}": transport,
    "{{MODEL}}": model,
}
for key, value in values.items():
    text = text.replace(key, value)
Path(dst).write_text(text, encoding="utf-8")
PY
  if [ -f "$dest" ] && ! cmp -s "$tmp" "$dest"; then
    if [ "$FORCE" -ne 1 ]; then
      rm -f "$tmp"
      echo "Ya existe $dest y es distinto. Usa --force para sobrescribirlo." >&2
      exit 1
    fi
  fi
  mv "$tmp" "$dest"
  chmod 644 "$dest"
  echo "Instalado: $dest"
}

install_one reporte-automatico
install_one reporte-confirmar
install_one ripor-chat

echo "Agentes de opencode instalados en $DEST"
