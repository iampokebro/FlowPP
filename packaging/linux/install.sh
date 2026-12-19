#!/usr/bin/env bash
set -euo pipefail

SRC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PREFIX="${1:-}"

if [[ -z "$PREFIX" ]]; then
  if [[ "$(id -u)" -eq 0 ]]; then
    PREFIX="/opt/flowpp"
  else
    PREFIX="$HOME/.local/share/flowpp"
  fi
fi

mkdir -p "$PREFIX"
cp -a "$SRC_DIR/." "$PREFIX/"
chmod +x "$PREFIX/Flow++" "$PREFIX/flow"

if [[ "$(id -u)" -eq 0 ]]; then
  ln -sf "$PREFIX/flow" /usr/local/bin/flow
  ln -sf "$PREFIX/Flow++" /usr/local/bin/Flow++
  cat >/etc/profile.d/flowpp.sh <<EOF
export FLOWPP_HOME="$PREFIX"
case ":\$PATH:" in
  *":$PREFIX:"*) ;;
  *) export PATH="$PREFIX:\$PATH" ;;
esac
EOF
  chmod 644 /etc/profile.d/flowpp.sh
  echo "[Flow++] Installed system-wide to $PREFIX"
  echo "[Flow++] Registered /etc/profile.d/flowpp.sh (FLOWPP_HOME + PATH) and /usr/local/bin/flow"
else
  mkdir -p "$HOME/.local/bin"
  ln -sf "$PREFIX/flow" "$HOME/.local/bin/flow"
  ln -sf "$PREFIX/Flow++" "$HOME/.local/bin/Flow++"
  if ! grep -q 'FLOWPP_HOME=' "$HOME/.bashrc" 2>/dev/null; then
    {
      echo ""
      echo "# Flow++ environment"
      echo "export FLOWPP_HOME=\"$PREFIX\""
      echo "export PATH=\"$HOME/.local/bin:\$PATH\""
    } >> "$HOME/.bashrc"
  fi
  echo "[Flow++] Installed for current user to $PREFIX"
  echo "[Flow++] Run: source ~/.bashrc && flow h"
fi
