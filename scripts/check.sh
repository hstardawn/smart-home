#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

echo "==> 静态语法检查"
node --check scripts/e2e.mjs
node --check scripts/perf-browser.mjs
bash -n start.sh scripts/check.sh

echo "==> go test -race"
(cd backend && go test -race ./...)

echo "==> go vet"
(cd backend && go vet ./...)

echo "==> Python strategy service tests"
if command -v uv >/dev/null 2>&1; then
  uv run --with fastapi --with 'uvicorn[standard]' --with httpx --with pytest python -m pytest -q
elif python3 -c "import fastapi, httpx, pytest" >/dev/null 2>&1; then
  python3 -m pytest -q
else
  echo "未找到 uv 或 Python FastAPI/pytest 依赖，跳过策略服务测试" >&2
fi

echo "==> npm test"
(cd frontend && npm test)

echo "==> npm run build"
(cd frontend && npm run build)

echo "==> docker compose config"
docker compose config >/dev/null

if [[ -z "${WEB_PORT:-}" && -f .env ]]; then
  WEB_PORT="$(sed -n 's/^[[:space:]]*WEB_PORT=//p' .env | tail -n 1 | tr -d '\r"'"'"' ')"
fi
WEB_PORT="${WEB_PORT:-8888}"
ENTRY_URL="${BASE_URL:-http://127.0.0.1:${WEB_PORT}}"

if curl -fsS --max-time 2 -o /dev/null "${ENTRY_URL}/healthz" 2>/dev/null \
  && curl -fsS --max-time 2 -o /dev/null "${ENTRY_URL}/" 2>/dev/null; then
  echo "==> 服务已运行，执行端到端验收"
  BASE_URL="${ENTRY_URL}" node scripts/e2e.mjs
else
  echo "==> 本地服务未运行，跳过端到端验收（可运行 ./start.sh 后重试）"
fi

echo "全部检查完成。"
