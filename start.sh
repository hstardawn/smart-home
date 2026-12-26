#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT_DIR"

usage() {
  cat <<'USAGE'
用法: ./start.sh [--blank]
  --blank   本次启动使用 SEED_MODE=blank；已有数据卷不会被自动删除
  -h, --help  显示帮助
USAGE
}

read_env_value() {
  local key="$1"
  [[ -f .env ]] || return 0
  local line
  line="$(grep -E "^[[:space:]]*${key}=" .env | tail -n 1 || true)"
  [[ -n "$line" ]] || return 0
  line="${line#*=}"
  line="${line%$'\r'}"
  line="${line#"${line%%[![:space:]]*}"}"
  line="${line%"${line##*[![:space:]]}"}"
  line="${line#\"}"
  line="${line%\"}"
  line="${line#\'}"
  line="${line%\'}"
  printf '%s' "$line"
}

env_or_file() {
  local key="$1" fallback="$2"
  if [[ -n "${!key:-}" ]]; then
    printf '%s' "${!key}"
    return
  fi
  local from_file
  from_file="$(read_env_value "$key")"
  printf '%s' "${from_file:-$fallback}"
}

force_blank=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --blank) force_blank=1 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "未知参数: $1" >&2; usage >&2; exit 2 ;;
  esac
  shift
done

command -v docker >/dev/null 2>&1 || { echo "未找到 docker，请先安装 Docker Desktop / Docker Engine。" >&2; exit 1; }
docker compose version >/dev/null 2>&1 || { echo "未找到 docker compose 插件。" >&2; exit 1; }
command -v curl >/dev/null 2>&1 || { echo "未找到 curl，无法等待服务健康检查。" >&2; exit 1; }

if [[ ! -f .env ]]; then
  if [[ ! -f .env.example ]]; then
    echo "缺少 .env.example，无法生成本地 .env。" >&2
    exit 1
  fi
  cp .env.example .env
  echo "已从 .env.example 创建 .env（不会覆盖已有文件）。"
fi

if [[ -z "${JWT_SECRET:-}" ]]; then
  current_jwt="$(read_env_value JWT_SECRET)"
  if [[ -z "$current_jwt" || "$current_jwt" == "local-smart-home-jwt-change-me-at-least-32-chars" ]]; then
    if command -v openssl >/dev/null 2>&1; then
      generated_jwt="$(openssl rand -hex 32)"
    else
      generated_jwt="$(dd if=/dev/urandom bs=32 count=1 2>/dev/null | base64 | tr -d '\n')"
    fi
    tmp_env="$(mktemp "${TMPDIR:-/tmp}/smart-home-env.XXXXXX")"
    awk -v secret="$generated_jwt" '
      BEGIN { replaced = 0 }
      /^[[:space:]]*JWT_SECRET=/ { print "JWT_SECRET=" secret; replaced = 1; next }
      { print }
      END { if (!replaced) print "JWT_SECRET=" secret }
    ' .env >"$tmp_env"
    mv "$tmp_env" .env
    unset generated_jwt
    echo "已在 .env 中生成随机 JWT_SECRET。"
  fi
fi

if [[ -z "${STRATEGY_SERVICE_TOKEN:-}" ]]; then
  current_strategy_token="$(read_env_value STRATEGY_SERVICE_TOKEN)"
  if [[ -z "$current_strategy_token" ]]; then
    if command -v openssl >/dev/null 2>&1; then
      generated_strategy_token="$(openssl rand -hex 32)"
    else
      generated_strategy_token="$(dd if=/dev/urandom bs=32 count=1 2>/dev/null | base64 | tr -d '\n')"
    fi
    tmp_env="$(mktemp "${TMPDIR:-/tmp}/smart-home-env.XXXXXX")"
    awk -v secret="$generated_strategy_token" '
      BEGIN { replaced = 0 }
      /^[[:space:]]*STRATEGY_SERVICE_TOKEN=/ { print "STRATEGY_SERVICE_TOKEN=" secret; replaced = 1; next }
      { print }
      END { if (!replaced) print "STRATEGY_SERVICE_TOKEN=" secret }
    ' .env >"$tmp_env"
    mv "$tmp_env" .env
    unset generated_strategy_token
    echo "已在 .env 中生成随机 STRATEGY_SERVICE_TOKEN。"
  fi
fi

if [[ "$force_blank" -eq 1 ]]; then
  seed_mode="blank"
else
  seed_mode="$(env_or_file SEED_MODE demo)"
fi
case "$seed_mode" in
  demo|blank) ;;
  *) echo "SEED_MODE 只能是 demo 或 blank，当前值: $seed_mode" >&2; exit 2 ;;
esac
export SEED_MODE="$seed_mode"

web_port="$(env_or_file WEB_PORT 8888)"
if [[ ! "$web_port" =~ ^[0-9]+$ ]] || (( web_port < 1 || web_port > 65535 )); then
  echo "WEB_PORT 必须是 1-65535 的端口号，当前值: $web_port" >&2
  exit 2
fi
export WEB_PORT="$web_port"

ENTRY_URL="http://127.0.0.1:${web_port}"
HEALTH_URL="${ENTRY_URL}/healthz"

echo "启动服务 (SEED_MODE=$SEED_MODE, Nginx 端口=$WEB_PORT)..."
if ! docker compose up -d --build --remove-orphans; then
  echo "服务启动失败，输出最近日志：" >&2
  docker compose ps >&2 || true
  docker compose logs --tail=80 strategy db api nginx >&2 || true
  exit 1
fi

# Nginx resolves upstream names at startup; recreate it when the API container is replaced.
docker compose up -d --no-deps --force-recreate nginx >/dev/null

wait_for_url() {
  local label="$1" url="$2" timeout_seconds="${3:-180}"
  local deadline=$((SECONDS + timeout_seconds))
  while (( SECONDS < deadline )); do
    if curl -fsS --max-time 3 -o /dev/null "$url" 2>/dev/null; then
      echo "  ✓ $label 已就绪: $url"
      return 0
    fi
    sleep 2
  done
  echo "等待 $label 超时: $url" >&2
  docker compose ps >&2 || true
  docker compose logs --tail=80 strategy api nginx >&2 || true
  return 1
}

wait_for_url "Nginx 健康检查" "$HEALTH_URL" 180
wait_for_url "前端入口" "$ENTRY_URL/" 120

admin_user="$(env_or_file ADMIN_USER admin)"
admin_password="$(env_or_file PASSWORD admin123)"
member_user="$(env_or_file MEMBER_USER member)"
member_password="$(env_or_file MEMBER_PASSWORD member123)"
guest_user="$(env_or_file GUEST_USER guest)"
guest_password="$(env_or_file GUEST_PASSWORD guest123)"

cat <<EOF

部署完成（SEED_MODE=${seed_mode}）
  唯一入口: ${ENTRY_URL}
  健康检查: ${HEALTH_URL}
  API / PostgreSQL / FastAPI 策略服务: 仅在 Compose 内网，不对宿主机暴露端口

默认演示账号（若后端种子不同，请用环境变量覆盖）
  管理员: $admin_user / $admin_password
  成员  : $member_user / $member_password
  访客  : $guest_user / $guest_password

提示: .env.example 中的数据库密码与 JWT 密钥仅限本机演示；对外部署前必须替换。

EOF
