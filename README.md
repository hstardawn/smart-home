# 灵境智居 LuminaHome

面向单个家庭的可运行智能家居 Web 系统，完成“建图、布家具、设备控制、全屋总览、场景联动、环境自适应、习惯建议”的闭环。

- 前端：React 18 + TypeScript + Ant Design 5 + Vite + Three.js / React Three Fiber + Zustand + Zod
- 后端：Go 1.26 + Gin + GORM + GORM Gen + PostgreSQL 17 + WebSocket
- 策略与 Agent 侧车：独立 FastAPI（Python 3.11）封装 `c-strategy` 策略包与全屋工具 Agent，仅 Compose 内网运行，内部令牌保护，可选接入 DeepSeek/OpenAI-compatible LLM
- 部署：Docker Compose（db / api / strategy / nginx），宿主机仅发布 Nginx 的 8888 端口，统一代理前端、REST 与 WebSocket

## 一键启动

需要 Docker Desktop 或 Docker Engine，包含 Compose v2。

```sh
./start.sh
```

首次运行会从 `.env.example` 复制 `.env`，自动生成随机 `JWT_SECRET` 与 `STRATEGY_SERVICE_TOKEN`，构建并等待核心服务健康后启动：

- 唯一入口：<http://127.0.0.1:8888>
- 健康检查：<http://127.0.0.1:8888/healthz>
- API、PostgreSQL 与 FastAPI 策略侧车只在 Compose 内网通信，不发布宿主机端口
- 如 8888 端口被占用，可执行 `WEB_PORT=9000 ./start.sh`

登录页默认不预填账号密码，也不展示演示口令。需要现场快速填充时可访问 `http://127.0.0.1:8888/?demo=1`。默认演示账号：

| 角色 | 账号 | 密码 | 权限 |
|---|---|---|---|
| 管理员 | `admin` | `admin123` | 全部功能 |
| 家庭成员 | `member` | `member123` | 设备控制、场景、自然语言、习惯建议 |
| 访客 | `guest` | `guest123` | 仅客厅总览、客厅设备与客厅灯/窗帘控制 |

`.env` 不进入 Git。对外部署前仍需替换演示口令与数据库密码。

## 产品能力

### 四模式工作台

- **全屋总览**：默认首页展示平均温湿度、在线与活跃设备、房间卡片、快捷场景、节能舒适建议、设备分类和最近活动。
- **3D 空间**：同一份米制坐标驱动 2D/3D，支持房间聚焦、房间摘要、墙体压顶与踢脚线、外窗玻璃、状态化家具、碰撞与越界检查、撤销重做和空间检查定位。
- **设备中心**：按房间、类别、在线状态与关键字筛选，支持快捷控制和定位到 3D 场景。
- **自动化与洞察**：展示场景执行、策略解释、环境快照、习惯建议、模拟状态与自动化规则概览。

### 需求闭环

- **F1 物品管理**：房间与家具 CRUD、筛选、JSON/CSV 批量导入导出、米制坐标持久化。
- **F2 配置化设备类型**：`device_types` 定义名称、图标、模型键、尺寸与能力列表。权限判断优先使用类型类别，设备改名不会改变访问语义。
- **F3 空间编辑**：2D 标尺与房间名、3D 房间聚焦、网格与端点吸附、拖拽旋转、碰撞检测、服务端几何校验（越界、旋转后碰撞、墙体范围）、整图保存严格版本锁与前端 409 自动重载。
- **F4 统一控制**：能力值域和步进校验、`requestId` 幂等、504 故障注入与重试、24 小时历史曲线、WebSocket 快照与增量恢复。
- **F5 场景策略**：回家、离家、睡眠、观影、阅读模板，支持从当前状态生成、勾选删减、可读保存前预览、延时动作持久化续跑、三季动态温控与压缩机保护。
- **E1 环境自适应**：默认开启日周期自主环境模拟，平滑漂移温湿度与光照，周期广播 `env_updated` 并触发补光、除湿、无人关灯和五级仲裁。可通过 `GET/PUT /api/env/simulation` 或管理中心开关与调整 5–300 秒周期。
- **E3 自然语言**：Go 本地中文规则优先解析；未识别的表达转交内网 FastAPI 策略侧车，支持多轮上下文、房间消歧、越界与步进拒绝、门锁二次确认，服务异常自动回退本地规则。配置 `SMART_HOME_LLM_API_KEY` 后可选用 DeepSeek/OpenAI-compatible 模型增强理解。
- **E4 智能管家与 Agent**：按用户隔离、跨日期覆盖率 ≥70% 的习惯挖掘、理由与覆盖率展示、拒绝抑制、采纳后生成自动化规则。Agent 模式可调用 19 个全屋只读/评估工具，查询全屋状态、设备、历史、环境、场景、自动化、习惯和活动，保留多轮对话记录，并支持最多 6 个动作的自动化规则预览，用户确认后由 Go 控制层创建。
- **STT 语音转文字**：助手输入框提供麦克风按钮，通过浏览器原生 `SpeechRecognition` / `webkitSpeechRecognition` 将中文语音实时写入输入框，显示正在聆听、已识别和错误状态，用户可编辑后再发送。

### 体验与安全

- 管理员调试与 50 件家具压测只在 `?debug=1` 出现，默认产品界面不显示联调工具。
- 登录页无预填密码，演示口令仅在 `?demo=1` 出现。登录失败使用滑动窗口限流，显式 `JWT_SECRET` 少于 32 字节会拒绝启动，CORS 默认同源并支持环境变量白名单。
- 访客户型、房间、家具、设备历史、场景读取与敏感聚合均在服务端裁剪或拒绝。
- 检测到非原生 `window.fetch` 或 fetch 网络失败时，同源请求自动回退 XMLHttpRequest，兼容本地代理扩展环境。
- 1366×768 与 1024×768 无横向溢出，编辑模式冻结设备、场景与自然语言控制。

## 调研与架构

![灵境智居系统架构图](docs/architecture-v2.svg)

开源竞品调研见 [docs/RESEARCH_BENCHMARK.md](docs/RESEARCH_BENCHMARK.md)，架构见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)，验收集见 [docs/ACCEPTANCE_MATRIX.md](docs/ACCEPTANCE_MATRIX.md)，测试步骤见 [docs/TEST_PLAN.md](docs/TEST_PLAN.md)，演示脚本见 [docs/USER_MANUAL.md](docs/USER_MANUAL.md)。

3D 采用 **Three.js（MIT，约 12.2 万星）+ React Three Fiber（MIT，约 3.4 万星）** 独立实现空间引擎。没有复制第三方户型项目源码。

后端参考 Argo Workflows 与 Argo CD 的入口组织方式：`cmd/server` 只负责依赖组装，`cmd/gen` 只生成 GORM Gen 查询，内部模块依赖单向向下。Go 是设备控制、权限、幂等、审计与事务后广播的权威；FastAPI 负责策略计算、自然语言解析和 Agent 工具编排：

```text
React/AntD/R3F ──REST/WS──▶ Nginx :8888 ──▶ Go Gin :8080
                                               ├─▶ auth / control / device / data → PostgreSQL 17
                                               ├─▶ strategy（本地规则：首选与降级）
                                               └─▶ strategyclient ──内网 HTTP──▶ FastAPI strategy:8000
                                                                                    ├─▶ c-strategy（NL/温控/仲裁/环境/习惯/场景）
                                                                                    └─▶ 可选 HTTPS LLM（2.5s 超时）
```

## 测试与验收

```sh
./scripts/check.sh
BASE_URL=http://127.0.0.1:8888 node scripts/e2e.mjs
BASE_URL=http://127.0.0.1:8888 node scripts/perf-browser.mjs
```

- `scripts/e2e.mjs`：19 组真实 HTTP/WebSocket 验收，覆盖三角色权限、访客隐私、乐观锁 409、自主环境模拟和原有闭环，自动恢复数据。
- `scripts/perf-browser.mjs`：使用本地 Playwright 或系统 Chrome，验证 1366×768 与 1024×768、默认与调试隔离、50 件压测帧率、设备控制、场景模板、环境模拟与保存前预览。
- `frontend`：52 项 Vitest，覆盖聚合派生、场景模板、环境模拟模型、fetch/XHR 回退、409 恢复、空间算法与核心流程。
- `backend`：66 个测试函数，覆盖 Go 控制闭环、每日/多动作自动化、设备改名权限、本地规则与 FastAPI/Agent 客户端/降级，执行 `go test -race ./...`、`go vet ./...` 与静态构建。
- `strategy_service`：73 项 pytest，覆盖 FastAPI 内网接口、令牌鉴权、会话上下文、19 个全屋 Agent 工具、多动作规则预览、温控/环境/场景/仲裁/习惯/接管与确认目标。

## 数据与持久化

默认为 `SEED_MODE=demo`，包含 3 个房间、6 面墙、15 件家具、6 台设备、3 个场景、3 个房间环境、策略配置、3 个账号和 10 个观察日习惯日志。

```sh
./start.sh --blank          # 新空卷上只创建 admin 与基础设备类型
docker compose down -v      # 清空本地数据卷
docker compose down         # 保留 PostgreSQL pgdata 卷
```

`--blank` 不会自动删除已有卷。

## 开发

```sh
(cd backend && go run ./cmd/gen)
(cd frontend && VITE_USE_MOCK=true npm run dev -- --port 5174)

# 独立运行 Python 策略服务（需要 Python 3.10+ 与 uv）
uv run --with fastapi --with 'uvicorn[standard]' uvicorn strategy_service.app:app --host 127.0.0.1 --port 8000
uv run --with fastapi --with 'uvicorn[standard]' --with httpx --with pytest python -m pytest -q
```

FastAPI 内部接口位于 `/internal/v1/*`（`nl/parse`、`agent/run`、`temperature/evaluate`、`environment/evaluate`、`scene/plan`、`habits/analyze`、`intents/arbitrate`、`overrides`）。Compose 中 `STRATEGY_SERVICE_URL=http://strategy:8000`，`STRATEGY_SERVICE_TOKEN` 同时注入 FastAPI 与 Go API；未配置 LLM Key 时 Agent 使用确定性工具规划，不会发起任何外部请求。浏览器 STT 使用本机浏览器的 Web Speech API。
