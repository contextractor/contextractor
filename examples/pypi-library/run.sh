#!/usr/bin/env bash
# Build the contextractor Python wrapper from source and run the examples.
#
# Builds a local universal wheel (which bundles the Node CLI), installs it into
# a throwaway .venv, provisions Chromium, and runs both example scripts —
# useful for testing unreleased changes. Released users only need:
#   pip install contextractor && python -m contextractor install
#
# Build requirements: Node 22.12+, pnpm 10, uv, and Python 3.12+.
# Installed wheel users receive Node through nodejs-wheel-binaries.
set -euo pipefail

EXAMPLE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${EXAMPLE_DIR}/../.." && pwd)"
PY_PKG="${REPO_ROOT}/packages/standalone-python"

cd "${REPO_ROOT}"

echo ">>> [1/6] install workspace deps"
pnpm install

echo ">>> [2/6] build the standalone CLI (dist/cli.js)"
pnpm exec turbo run build --filter=contextractor

echo ">>> [3/6] flatten the CLI tree (hoisted node-linker — npm-style real files,"
echo "          hoists transitive deps like Playwright to the top-level node_modules)"
rm -rf _cli_deploy
pnpm --filter contextractor deploy --legacy --prod --config.node-linker=hoisted _cli_deploy

echo ">>> [4/6] stage the bundled CLI assets into the wheel source tree"
python3 packages/standalone-python/scripts/stage_vendor.py \
  --deploy-dir _cli_deploy

echo ">>> [5/6] build the universal wheel"
rm -rf "${PY_PKG}/dist"
( cd "${PY_PKG}" && uv build --wheel )
WHEEL="$(ls -t "${PY_PKG}"/dist/contextractor-*.whl | head -1)"
echo "    built ${WHEEL}"

echo ">>> [6/6] create .venv, install the wheel, provision Chromium"
cd "${EXAMPLE_DIR}"
rm -rf .venv
uv venv .venv
uv pip install --python .venv/bin/python "${WHEEL}"
.venv/bin/python -m contextractor install chromium

echo ">>> run main.py (sync extract)"
.venv/bin/python main.py

echo ">>> run async_example.py (async aextract)"
.venv/bin/python async_example.py

echo ">>> done"
