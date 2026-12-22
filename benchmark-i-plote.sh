#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"
if [[ "${1:-}" == "--help" ]]; then
  echo "bash benchmark-i-plote.sh"
  echo "bash benchmark-i-plote.sh --quick"
  echo "bash benchmark-i-plote.sh --target al-delivery"
  exit 0
fi
if [[ "$(uname -s)" != "Linux" ]]; then
  echo "Hapni këtë skedar nga terminali Ubuntu 22.04 (ose WSL2) me Docker aktiv." >&2
  exit 1
fi
for tool in node npm python3 docker openssl; do
  command -v "$tool" >/dev/null || { echo "Mungon $tool. Instaloni parakushtet e README-së." >&2; exit 1; }
done
node -e 'const [major,minor]=process.versions.node.split(".").map(Number); if(major<20||(major===20&&minor<19)) { console.error("Nevojitet Node.js 20.19 ose më i ri."); process.exit(1) } if(major!==20) console.warn("Kapitulli V përdor Node.js 20. Versioni aktual do të dokumentohet në manifest.");'
docker info >/dev/null
docker compose version
echo "Instalimi i varësive të benchmark-ut dhe prototipeve"
npm ci --ignore-scripts --no-audit --no-fund
npm run setup:prototipet
npm ci --prefix reference/hardhat --ignore-scripts --no-audit --no-fund
if [[ ! -x .venv/bin/python ]]; then
  python3 -m venv .venv
fi
.venv/bin/python -m pip install -r figurat/requirements.txt
export PYTHON="$PWD/.venv/bin/python"
if [[ "${1:-}" == "--quick" ]]; then
  shift
  exec node runner/cli.js --environment reference --manage-reference --operations 20 --warmup 4 --concurrency 1,5 --repetitions 1 "$@"
fi
exec node runner/cli.js --environment reference --manage-reference "$@"
