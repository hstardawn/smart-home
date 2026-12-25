# 灵境智居学生演示手册

本手册用于 3–5 分钟课堂演示与现场排障。系统在本机 Docker Compose 中运行 PostgreSQL 17、Go API 和 Nginx/React 前端。

## 1. 启动与账号

需要先启动 Docker Desktop / Docker Engine，然后在本仓库根目录执行：

```sh
./start.sh
```

首次运行会把 `.env.example` 复制为 `.env`（不会覆盖已有 `.env`），构建并启动三个服务，等待 API 与前端就绪后输出地址：

- 唯一入口：<http://127.0.0.1:8888>（Nginx 默认 8888 端口，可用 `WEB_PORT` 覆盖）
- 健康检查：<http://127.0.0.1:8888/healthz>（经 Nginx 代理到 API）
- API 与 PostgreSQL：仅 Compose 内网通信，不对宿主机发布端口

默认演示账号：

| 角色 | 用户名 | 密码 | 说明 |
|---|---|---|---|
| 管理员 | `admin` | `admin123` | 全部功能 |
| 家庭成员 | `member` | `member123` | 可控制、场景、助手，不可管理系统 |
| 访客 | `guest` | `guest123` | 只读与客厅灯/窗帘控制 |

若后端种子账号不同，可用环境变量 `ADMIN_USER`、`PASSWORD`、`GUEST_USER`、`GUEST_PASSWORD` 覆盖演示和验收脚本输入。`.env` 中的数据库密码和 JWT 密钥只是本机占位示例，对外部署前必须替换。

## 2. 3–5 分钟演示脚本

### 0:00–0:30 启动与登录

1. 展示 `docker compose ps` 中 db/api/nginx 均为 healthy，且只有 nginx 发布宿主端口。
2. 打开 <http://127.0.0.1:8888>，用 `admin / admin123` 登录。
3. 指出顶部“已同步”状态与 3D 空间视图，说明前端通过同源 Nginx 访问 REST 与 WebSocket。

### 0:30–1:20 户型与家具

1. 切换到“编辑平面图”，移动一件家具或绘制一段墙，保存并刷新页面，确认位置恢复。
2. 在左侧库存栏按房间/类别筛选，点选客厅主灯或空调，展示右侧设备面板。
3. 如需说明压力场景，打开右上角头像的“账号与联调工具”，点击“50 件家具压测”，展示 FPS 与流畅控制；演示结束前点击“退出 50 件压测”。

### 1:20–2:00 设备控制、实时同步与故障恢复

1. 打开第二个浏览器窗口并登录同一账号，在一个窗口切换客厅主灯或调节空调，另一个窗口应立即同步。
2. 打开右上角头像的“账号与联调工具”，点击“模拟下次 504 超时”，再操作一次设备，面板显示超时重试提示；点击重试，使用同一 `requestId` 成功且不会重复执行。
3. 指出历史曲线和幂等请求：重复请求返回同一状态版本，不同内容复用 `requestId` 会被拒绝。

### 2:00–2:45 场景与三季温控

1. 点击顶部“回家”，展示灯光、空调和窗帘联动，并看到场景执行进度。
2. 打开“温控环境”，依次切换：
   - 夏季：室内 31°C、室外 35°C、湿度 72%，应进入制冷并给出目标温度与原因。
   - 冬季：室内 16°C、室外 2°C、湿度 45%，应进入制热并给出原因。
   - 春秋：室内 24°C、室外 22°C、湿度 55%，应优先通风或停机。
3. 说明 1℃ 滞回和最小启停保护防止空调频繁切换；再点击“离家”，证明低照度不会误开补光灯。

### 2:45–3:30 动态类型、导入导出与智能管家

1. 在管理界面注册一个 `humidifier` 类型，配置 `power` 开关和 `targetHumidity` 滑块；将其放入客厅并控制，展示无需修改前后端代码。
2. 展示库存栏的 JSON/CSV 导入导出；可导入一份 20 条家具文件，刷新后位置保持，再导出核对。
3. 在助手输入“开灯”，展示房间消歧；输入“把客厅空调调到 25.5 度”，展示实际控制。
4. 输入“解锁入户门锁”，说明危险操作需要二次确认且凭证约 60 秒失效、只能使用一次。
5. 打开管家建议，点击“挖掘/采纳”，展示建议生成自动化规则；如为演示手动创建了数据，结束后删除。

### 3:30–4:20 权限与持久化收尾

1. 退出后用 `guest / guest123` 登录：可查看户型、控制客厅灯/窗帘；尝试编辑户型或控制卧室灯应被拒绝。
2. 用 `admin` 创建一条名称带 `persist-check` 的家具或规则，刷新并说明数据保存在 PostgreSQL 卷中；必要时演示 `docker compose restart` 后仍存在。
3. 删除 `persist-check` 临时对象，确认 demo 演示环境保持整洁。

## 3. 双数据集演示

默认 `./start.sh` 使用 `SEED_MODE=demo`。要演示空白环境：

```sh
docker compose down -v   # 会删除本地数据库卷，请确认无需保留数据
./start.sh --blank
```

`--blank` 只改变本次启动的种子模式，不会自动清空已有卷；要回到 demo，同样先 `docker compose down -v` 再运行 `./start.sh`。

## 4. 常见故障处理

| 现象 | 排查与处理 |
|---|---|
| `docker` 或 `docker compose` 找不到 | 安装并启动 Docker Desktop / Docker Engine，确认 `docker compose version` 可用 |
| 8888 端口被占用 | 用 `lsof -iTCP:8888 -sTCP:LISTEN` 查找占用进程，或改用 `WEB_PORT=9000 ./start.sh` |
| 服务一直 `starting` 或 unhealthy | 执行 `docker compose ps`、`docker compose logs --tail=100 db api nginx`；重点检查数据库密码是否一致、构建是否因网络失败 |
| 登录返回 401 | 确认当前是 demo 种子（非 blank 卷），默认密码为 `admin123` / `guest123`；若改过账号，使用 `ADMIN_USER`、`PASSWORD` 等环境变量 |
| 端到端脚本提示 demo 数据缺失 | e2e 需要 demo 数据；执行 `docker compose down -v && ./start.sh` 后重试 |
| 管家建议为空或无法演示采纳 | demo 需至少有 3 个过去日期且覆盖率 ≥70% 的习惯日志。若是旧版本数据卷，可先备份；确认无需保留后执行 `docker compose down -v && ./start.sh` 重建 demo，或通过连续多日真实操作积累日志 |
| 页面能开但 API 报错 | 查看 `docker compose logs -f api nginx`；确认 `http://127.0.0.1:8888/healthz` 返回 200，且 Nginx 通过 `/api` 与 `/ws` 代理 API |
| WebSocket 显示重连中 | 检查 `frontend/nginx.conf` 的 Upgrade/Connection 代理；刷新页面，或在管理 Drawer 点击“模拟断线重连”验证快照+增量重放 |
| 模拟 504 后设备一直超时 | 在管理 Drawer 关闭“504 模拟已开启”，或 `docker compose restart api` 清除进程内故障计数 |
| 修改密码后服务无法连数据库 | `.env` 的 `POSTGRES_PASSWORD` 只对首次初始化卷生效；开发环境可 `docker compose down -v` 重建，生产环境需同步改数据库密码 |
| 数据想重置为初始 demo | `docker compose down -v && ./start.sh`（会删除全部本地持久化数据） |
| `perf-browser.mjs` 直接跳过 | 本机没有本地 Playwright/Chromium，按提示跳过；脚本不会自动安装依赖。可手工在 1366×768 下复核 |
| 页面滚动条或布局溢出 | 将浏览器开发者工具设为 1366×768；确认无横向滚动，查看控制台是否有 WebGL/接口错误 |

更多自动化说明见 `docs/TEST_PLAN.md`。演示前建议执行一次 `./scripts/check.sh`；若服务仍在运行，脚本会自动追加端到端验收。
