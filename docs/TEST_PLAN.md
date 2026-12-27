# 灵境智居验收测试计划

本计划面向本地 Compose 部署，覆盖 `docs/ACCEPTANCE_MATRIX.md` 中的 F1–F5、E1、E3、E4、权限矩阵、NFR、双数据集与重启持久化。自动脚本不新增依赖，端到端脚本默认要求 `SEED_MODE=demo`。

## 1. 环境与入口

前置条件：Docker Compose v2、Node.js 22+、Go 1.26+、npm；本地跑 Python 测试需要 Python 3.10+ 与 `uv`（无 `uv` 时 `check.sh` 在已安装 fastapi/httpx/pytest 的环境下回退 `python3 -m pytest`）。首次启动会构建镜像并下载依赖。

```sh
./start.sh                       # SEED_MODE=demo，复制缺失的 .env
docker compose ps                # db/api/strategy/nginx 应为 healthy，且仅 nginx 有宿主端口映射
./scripts/check.sh               # 语法、Go、前端构建、Compose 配置，服务运行时自动跑 e2e
```

单独执行端到端验收：

```sh
BASE_URL=http://127.0.0.1:8888 \
ADMIN_USER=admin PASSWORD=admin123 \
GUEST_USER=guest GUEST_PASSWORD=guest123 \
node scripts/e2e.mjs
```

默认演示账号为 `admin / admin123`、`member / member123`、`guest / guest123`。若后端种子账号不同，用 `ADMIN_USER`、`PASSWORD`、`GUEST_USER`、`GUEST_PASSWORD` 覆盖；`start.sh` 也支持同名环境变量输出提示。端到端脚本使用唯一后缀创建数据，并在成功或失败后恢复设备状态、配置、环境读数与自主环境模拟开关，删除自建家具、动态设备/类型和规则。 管家 `mine/accept` 组要求 demo 卷包含足够的历史习惯日志（至少 3 个过去日期且覆盖率达到阈值）；旧数据卷或日志时间落在未来时，脚本会以明确断言失败提示。

如本机存在 Playwright 或 `playwright-core`，可运行可选的浏览器验收；没有浏览器包时会直接打印跳过，不安装新依赖：

```sh
node scripts/perf-browser.mjs
```

## 2. 自动化与手工矩阵

| 编号 | 验收点 | 自动验证 | 手工复核与判定标准 |
|---|---|---|---|
| DEPLOY | 四服务、健康检查、启动依赖、端口、卷、密钥注入 | `docker compose config`；`./start.sh`；`./scripts/check.sh` | `docker compose ps` 中 db/api/strategy/nginx 均 healthy；仅 nginx 发布一个宿主端口（默认 8888，可由 `WEB_PORT` 覆盖）；db/api/strategy 无 `ports` 映射；`.env` 未提交且 `JWT_SECRET` 与 `STRATEGY_SERVICE_TOKEN` 可替换 |
| STRATEGY | FastAPI 独立封装、内网令牌、健康检查、Go 调用与降级 | `python -m pytest -q`（73 项）；`go test -race ./...` 的 strategyclient/control 测试；`docker compose config` | `strategy` 仅 expose 8000 且无 host ports；设置令牌后无令牌请求 `/internal/*` 返回 401；不配置 LLM Key 仍可启动；停止 strategy 后普通 NL 仍由 Go 本地规则执行 |
| AGENT | 19 个全屋工具、无 LLM 规则规划、可选 LLM 工具循环、规则预览、5 分钟单次确认、角色裁剪、自动解锁阻止 | Python pytest 73 项；`go test -race ./...` 的 agent/strategyclient 测试；`node scripts/e2e.mjs` 第 19 组；`node scripts/perf-browser.mjs` | 打开 3D 空间右侧「Agent」页签；输入“每天 22:30 关闭客厅主灯并拉开客厅纱帘”出现多动作预览与工具调用，取消不建规则，确认后规则出现且重复确认被拒绝；输入“家里现在怎么样”“客厅为什么这么热”“有哪些场景”返回 answered；guest 不能看自动化规则或生成预览 |
| STT | 浏览器语音转文字、中文识别、错误提示、与 Agent/设备模式输入框复用 | Vitest：`speechRecognition.test.ts` 3 项；`node scripts/perf-browser.mjs` 校验麦克风按钮可见 | `perf-browser.mjs` 注入模拟 SpeechRecognition 验证点击麦克风后文本写入输入框和“语音已识别”提示；真实 Chrome/Edge 允许麦克风后说话同样应写入输入框，拒绝权限时出现中文错误提示 |
| SEED | `demo` / `blank` 双数据集 | `./start.sh` 与 `./start.sh --blank`（空卷步骤见第 3 节） | demo 有三室户型、设备、场景、环境与建议；blank 无 demo 家具/设备，但管理员可登录并建图 |
| AUTH | 登录、`/auth/me`、未授权 401 | `node scripts/e2e.mjs`：首页 200、未授权 `/api/floorplan` 401、admin/guest 登录 | 无 token 访问 `/api/*` 返回 401；伪造/损坏 token 同样 401；WebSocket 缺少 token 拒绝连接 |
| ROLE | admin/member/guest 权限矩阵与隐私裁剪 | `go test -race ./...` 覆盖设备改名不改变类型权限；`node scripts/e2e.mjs` 校验 guest 仅见客厅户型/总览，非客厅历史、状态日志与场景列表 403 | 用 member 登录可控制与触发场景但不可编辑户型/类型/规则/故障注入；guest 仅客厅灯和窗帘可写，3D 与总览不出现主卧/书房 |
| F1 | 户型、家具 CRUD、筛选、20 条 JSON/CSV 导入导出、坐标持久化 | `node scripts/e2e.mjs`：户型保存回读、20 条 JSON + 20 条 CSV 导入、坐标核对、JSON/CSV 导出核对 | 在库存栏按房间/类别/关键字筛选；导入后刷新页面位置不变；删除自建物品后 demo 数量恢复 |
| F2 | 动态 `humidifier` 类型注册、落家具、控制，无需改代码 | `node scripts/e2e.mjs`：注册 `humidifier-*`、读取类型能力、落家具/设备、写 `power` 与 `targetHumidity` | 在管理界面新建类型并添加家具，刷新后仍可见；动态能力渲染为开关/滑块且可控制 |
| F3 | 户型保存、乐观锁 409、结构校验、房间聚焦、2D 标注、50 件压测、1366/1024 响应式 | `go test -race ./...` 结构校验与并发保护；`node scripts/e2e.mjs` 校验过期版本 409；`node scripts/perf-browser.mjs` | 编辑工具栏单行，1366×768 与 1024×768 无横向溢出；2D 有房间名与总尺寸；管理 Drawer 仅在 `?debug=1` 显示 50 件压测 |
| F4 | 绝对状态命令、幂等、范围校验、故障注入 504、同 `requestId` 重试、历史、WS 增量 | `node scripts/e2e.mjs`：首包/重复包同 `stateVersion`、不同 payload 409、越界 400、timeout 504 后同 `requestId` 成功、24h 历史、`device_state_delta` | 双窗口观察命令后另一窗口立即同步；管理 Drawer“断线重连”后状态不重复、不倒退；刷新页面 WS 重新连上并拉取快照 |
| F5 | 夏/冬/春秋动态温控、1℃ 滞回、最小启停、场景温控、延时动作重启续跑 | `(cd backend && go test -race ./...)`（温控单测与竞态）；`node scripts/e2e.mjs` 三季评估/回家场景 | 手工切换三季观察目标温度、模式与中文解释；快速反复触发时保护期阻止压缩机抖动；带 `delayMs` 的场景在延迟内 `docker compose restart` 后，执行记录续跑并完成 |
| E1 | 环境评估、低照度补光、高湿除湿、无人关灯、手动接管、离家抑制、P0 安全、自主周期漂移 | `go test -race ./...` 验证模拟漂移、离线保护、广播与 worker 生命周期；`node scripts/e2e.mjs` 校验 `/api/env/simulation` 权限、5–300 秒校验、5 秒漂移与 `lastUpdatedAt` | 管理中心可开关模拟并调整间隔；开启后房间温度/湿度/光照平滑变化，访客不可修改；关闭后读数保持当前值 |
| E3 | 自然语言、歧义、指代、危险确认单次且约 60 秒过期、越界拒绝、离线降级 | `(cd backend && go test -race ./...)` 中含确认过期测试；`node scripts/e2e.mjs` 执行空调 NL、`开灯` 歧义、100℃ 拒绝、门锁确认/重放拒绝 | 在助手依次输入“开灯”选择候选项、“把客厅空调调到 25.5 度”、“解锁入户门锁”并确认；等待超过 60 秒后旧确认应拒绝；不配置 LLM 仍可执行确定性规则 |
| E4 | 习惯挖掘、覆盖依据、成员隔离、去重、拒绝冷却、采纳生成规则 | `go test -race ./...`；`node scripts/e2e.mjs` 调 `butler/mine`、`accept` 并核对新增规则 | 切换 admin/member 分别挖掘，建议互不可见；相同 pattern 不重复；拒绝后冷却期不再出现；采纳后出现自动化规则，测试脚本会删除自建规则 |
| HOT | 策略配置热更新、自动化规则 CRUD 与启停 | `node scripts/e2e.mjs` 修改/核对 `manualOverrideMinutes`（或 `lowIlluminance`）并恢复；创建规则、改名/启用、回读 | 修改阈值后无需重启服务即可生效；规则启用状态刷新后保留；删除自建规则后列表恢复 |
| UX | 四模式工作台、场景模板、保存前预览、默认隐藏调试、fetch/XHR 回退、安全头 | `npm test` 52 项；`node scripts/perf-browser.mjs`；`curl -I` | 默认首页无联调按钮，`?debug=1` 才出现压测；管理中心提供环境模拟与场景模板；坏 `window.fetch` 下登录仍成功 |
| DASH | 全屋总览、最近活动、设备分类、设备中心、自动化洞察 | `node scripts/e2e.mjs` 校验 summary/activity；`node scripts/perf-browser.mjs` | 总览数据来自真实房间/设备/环境，活动无 `http_*` 原文；设备中心筛选与定位可用 |
| NFR | 命令 ≤1s、50 家具帧率、1366×768、1024×768、安全头、敏感配置 | `node scripts/e2e.mjs` 校验命令与 WS；`node scripts/perf-browser.mjs`；`go test -race ./...` | DevTools 1366×768 连续操作 10 次，命令到 UI 刷新中位耗时 ≤1s；50 件压测 FPS ≥30；`.env` 未提交且 JWT 密钥随机生成 |
| CLEAN | 验收不破坏 demo 初始数据 | `node scripts/e2e.mjs` 自动清理并输出清理提示 | 测试后户型家具、设备、类型、规则、环境读数与模拟开关恢复到基线；临时名称/后缀不存在 |

## 3. 双数据集与重启持久化步骤

以下 `down -v` 会删除本地 PostgreSQL 卷，只用于可丢弃的演示环境。

### 3.1 Demo 数据集与重启持久化

```sh
./start.sh
docker compose ps
# 打开 http://127.0.0.1:8888（或 WEB_PORT 指定端口），用 admin/admin123 登录
# 在界面创建名称含“persist-check”的家具或规则后执行：
docker compose restart
curl -fsS http://127.0.0.1:8888/healthz
```

重新登录后确认 `persist-check` 仍存在；随后删除该临时对象。再执行一次 `docker compose down && ./start.sh`（不带 `-v`），确认数据仍在卷中。

延时场景恢复验证：创建一个带 `delayMs` 的动作场景并触发，在动作到期前执行 `docker compose restart`。重启后登录查询该场景执行记录，状态应从 RUNNING 继续到 SUCCEEDED，且动作只执行一次。

### 3.2 Blank 数据集

```sh
docker compose down -v
./start.sh --blank
```

登录后确认无 demo 家具/设备；创建一件家具并刷新，确认可保存。`--blank` 只改变本次 `SEED_MODE`，不会自动删除已有卷；切换数据集必须显式执行 `docker compose down -v`。

恢复 demo：

```sh
docker compose down -v
./start.sh
```

## 4. 可重复验收命令汇总

```sh
# 静态与单元/集成检查（服务未启动时自动跳过 e2e）
./scripts/check.sh

# 仅运行 Python 策略/FastAPI 测试
uv run --with fastapi --with 'uvicorn[standard]' --with httpx --with pytest python -m pytest -q

# 已启动 demo 服务后的单独端到端
BASE_URL=http://127.0.0.1:8888 node scripts/e2e.mjs

# 浏览器可选检查（无 Playwright 时打印跳过）
BASE_URL=http://127.0.0.1:8888 node scripts/perf-browser.mjs

# 仅检查部署配置
docker compose config >/dev/null && echo compose-ok
```

## 5. 结果判定与清理

- 自动命令退出码必须为 0；e2e 任一组失败会打印明确的“断言失败”并仍执行 `finally` 清理。
- 清理失败会打印 `清理警告`，需在演示前检查并手工删除带测试后缀的对象。
- 重启持久化与双数据集验证会操作本地卷，执行前确认当前卷没有需要保留的数据。
- 服务异常时保存 `docker compose ps` 与 `docker compose logs --tail=100` 作为排障证据。
