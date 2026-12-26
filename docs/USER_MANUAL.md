# 灵境智居学生演示手册

本手册用于 3–5 分钟课堂演示与现场排障。系统在本机 Docker Compose 中运行 PostgreSQL 17、Go API、独立 FastAPI 策略侧车和 Nginx/React 前端。

## 1. 启动与账号

需要先启动 Docker Desktop / Docker Engine，然后在本仓库根目录执行：

```sh
./start.sh
```

首次运行会把 `.env.example` 复制为 `.env`（不会覆盖已有 `.env`），在 JWT 密钥为空或仍为占位值时生成随机密钥，同时生成 `STRATEGY_SERVICE_TOKEN`，再构建并启动四个服务：

- 唯一入口：<http://127.0.0.1:8888>（Nginx 默认 8888 端口，可用 `WEB_PORT` 覆盖）
- 健康检查：<http://127.0.0.1:8888/healthz>（经 Nginx 代理到 API）
- API、PostgreSQL 与 FastAPI 策略侧车（`:8000`）：仅 Compose 内网通信，不对宿主机发布端口

默认演示账号：

| 角色 | 用户名 | 密码 | 说明 |
|---|---|---|---|
| 管理员 | `admin` | `admin123` | 全部功能 |
| 家庭成员 | `member` | `member123` | 可控制、场景、助手，不可管理系统 |
| 访客 | `guest` | `guest123` | 只读与客厅灯/窗帘控制 |

若后端种子账号不同，可用环境变量 `ADMIN_USER`、`PASSWORD`、`GUEST_USER`、`GUEST_PASSWORD` 覆盖演示和验收脚本输入。`.env` 不提交，数据库密码对外部署前必须替换。

## 2. 3–5 分钟演示脚本

### 0:00–0:30 启动与登录

1. 展示 `docker compose ps` 中 db/api/strategy/nginx 均为 healthy，且只有 nginx 发布宿主端口。
2. 打开 <http://127.0.0.1:8888>，用 `admin / admin123` 登录，默认进入“全屋总览”，展示平均温湿度、房间卡片、快捷场景、节能建议与最近活动。
3. 介绍左侧四个模式，全屋总览、3D 空间、设备中心、自动化与洞察。说明前端通过同源 Nginx 访问 REST 与 WebSocket。

### 0:30–1:20 户型与空间

1. 进入“3D 空间”，点击 2D 房间名或双击 3D 房间触发聚焦，展示选中房间的温湿度、有人状态与设备在线摘要。
2. 切换到“编辑平面图”，移动一件家具或绘制一段墙，展示房间名、总宽总深标尺和空间检查。保存并刷新页面，确认位置恢复。
3. 管理中心与空间编辑互不阻塞，编辑模式中设备控制、场景与助手入口会冻结。
4. 压力场景只在 `http://127.0.0.1:8888/?debug=1` 的账号菜单中出现，可开启“50 件家具压测”查看 FPS。

### 1:20–2:00 设备控制、实时同步与故障恢复

1. 进入“设备中心”，按房间、类别或在线状态筛选，点选客厅主灯或空调进行控制。
2. 打开第二个浏览器窗口并登录同一账号，切换设备后另一窗口立即同步。
3. 如需演示 504 恢复，使用 `?debug=1` 进入调试工具，点击“模拟下次 504 超时”，操作一次设备后点击重试。同一 `requestId` 重试成功且不重复执行，不同内容复用会被拒绝。
4. 指出历史曲线和 WebSocket 快照加增量恢复。

### 2:00–2:45 场景、环境模拟与洞察

1. 在管理中心“场景规则”点击“从当前状态生成”，展示动作勾选、删除、延时和保存前可读预览，也可从回家、离家、睡眠、观影、阅读模板创建。
2. 点击顶部“回家”或进入“自动化与洞察”执行场景，查看执行进度与策略解释。
3. 在管理中心“环境模拟”查看自主环境模拟状态，可开关并设置 5–300 秒间隔。开启后温湿度与光照按日周期平滑变化，并触发低照度补光、高湿除湿和无人关灯。
4. 在环境页依次选择夏季、冬季、春秋，观察动态温控目标温度、模式与中文解释，说明 1℃ 滞回与压缩机保护。

### 2:45–3:30 动态类型、导入导出与智能管家

1. 在管理界面注册一个 `humidifier` 类型，配置 `power` 开关和 `targetHumidity` 滑块；将其放入客厅并控制，展示无需修改前后端代码。
2. 展示库存栏的 JSON/CSV 导入导出；可导入一份 20 条家具文件，刷新后位置保持，再导出核对。
3. 在助手输入“开灯”，展示房间消歧；输入“把客厅空调调到 25.5 度”，展示实际控制。说明 Go 本地规则优先，复杂表达由内网 FastAPI 策略侧车解析，服务异常会自动降级。
4. 输入“解锁入户门锁”，说明危险操作需要二次确认且凭证约 60 秒失效、只能使用一次。
5. 打开管家建议，点击“挖掘/采纳”，展示建议生成自动化规则；如为演示手动创建了数据，结束后删除。

### 3:30–4:20 权限与持久化收尾

1. 退出后用 `guest / guest123` 登录：总览、户型和 3D 只显示客厅，可控制客厅灯与窗帘。主卧/书房历史、场景列表与策略详情在服务端返回 403。
2. 用 `admin` 创建一条名称带 `persist-check` 的家具或规则，刷新并说明数据保存在 PostgreSQL 卷中，必要时演示 `docker compose restart` 后仍存在。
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
| 页面提示“无法连接服务”或自然语言失败 | 先 `docker compose ps` 确认 api/nginx healthy；FastAPI 侧车异常时 Go 会自动回退本地规则。查看 `docker compose logs -f api strategy nginx`，确认 `STRATEGY_SERVICE_URL=http://strategy:8000` 与两服务注入相同 `STRATEGY_SERVICE_TOKEN` |
| 登录返回 401 | 确认当前是 demo 种子（非 blank 卷），默认密码为 `admin123` / `guest123`；若改过账号，使用 `ADMIN_USER`、`PASSWORD` 等环境变量 |
| 端到端脚本提示 demo 数据缺失 | e2e 需要 demo 数据；执行 `docker compose down -v && ./start.sh` 后重试 |
| 管家建议为空或无法演示采纳 | demo 需至少有 3 个过去日期且覆盖率 ≥70% 的习惯日志。若是旧版本数据卷，可先备份；确认无需保留后执行 `docker compose down -v && ./start.sh` 重建 demo，或通过连续多日真实操作积累日志 |
| 页面能开但 API 报错 | 查看 `docker compose logs -f api strategy nginx`；确认 `http://127.0.0.1:8888/healthz` 返回 200，且 Nginx 通过 `/api` 与 `/ws` 代理 API |
| WebSocket 显示重连中 | 检查 `frontend/nginx.conf` 的 Upgrade/Connection 代理；刷新页面，或在管理 Drawer 点击“模拟断线重连”验证快照+增量重放 |
| 模拟 504 后设备一直超时 | 在管理 Drawer 关闭“504 模拟已开启”，或 `docker compose restart api` 清除进程内故障计数 |
| 修改密码后服务无法连数据库 | `.env` 的 `POSTGRES_PASSWORD` 只对首次初始化卷生效；开发环境可 `docker compose down -v` 重建，生产环境需同步改数据库密码 |
| 数据想重置为初始 demo | `docker compose down -v && ./start.sh`（会删除全部本地持久化数据） |
| `perf-browser.mjs` 直接跳过 | 本机没有本地 Playwright/Chromium，按提示跳过；脚本不会自动安装依赖。可手工在 1366×768 下复核 |
| 页面滚动条或布局溢出 | 将浏览器开发者工具设为 1366×768；确认无横向滚动，查看控制台是否有 WebGL/接口错误 |

更多自动化说明见 `docs/TEST_PLAN.md`。演示前建议执行一次 `./scripts/check.sh`；若服务仍在运行，脚本会自动追加端到端验收。
