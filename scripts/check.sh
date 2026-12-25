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

echo "==> npm test"
(cd frontend && npm test)

echo "==> npm run build"
(cd frontend && npm run build)

echo "==> docker compose config"
docker compose config >/dev/null

if curl -fsS --max-time 2 -o /dev/null http://127.0.0.1:18080/healthz 2>/dev/null \
  && curl -fsS --max-time 2 -o /dev/null http://127.0.0.1:5173/ 2>/dev/null; then
  echo "==> 服务已运行，执行端到端验收"
  BASE_URL="${BASE_URL:-http://127.0.0.1:5173}" node scripts/e2e.mjs
else
  echo "==> 本地服务未运行，跳过端到端验收（可运行 ./start.sh 后重试）"
fi

echo "全部检查完成。"
