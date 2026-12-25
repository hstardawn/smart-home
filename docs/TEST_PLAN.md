# 灵境智居验收测试计划

本计划面向本地 Compose 部署，覆盖 `docs/ACCEPTANCE_MATRIX.md` 中的 F1–F5、E1、E3、E4、权限矩阵、NFR、双数据集与重启持久化。自动脚本不新增依赖，端到端脚本默认要求 `SEED_MODE=demo`。

## 1. 环境与入口

前置条件：Docker Compose v2、Node.js 22+、Go 1.26+、npm。首次启动会构建镜像并下载依赖。

```sh
./start.sh                       # SEED_MODE=demo，复制缺失的 .env
docker compose ps                # db/api/nginx 应为 healthy，且仅 nginx 有宿主端口映射
./scripts/check.sh               # 语法、Go、前端构建、Compose 配置，服务运行时自动跑 e2e
```

单独执行端到端验收：

```sh
BASE_URL=http://127.0.0.1:8888 \
ADMIN_USER=admin PASSWORD=admin123 \
GUEST_USER=guest GUEST_PASSWORD=guest123 \
node scripts/e2e.mjs
```

默认演示账号为 `admin / admin123`、`member / member123`、`guest / guest123`。若后端种子账号不同，用 `ADMIN_USER`、`PASSWORD`、`GUEST_USER`、`GUEST_PASSWORD` 覆盖；`start.sh` 也支持同名环境变量输出提示。端到端脚本使用唯一后缀创建数据，并在成功或失败后恢复设备状态、配置与环境读数，删除自建家具、动态设备/类型和规则。 管家 `mine/accept` 组要求 demo 卷包含足够的历史习惯日志（至少 3 个过去日期且覆盖率达到阈值）；旧数据卷或日志时间落在未来时，脚本会以明确断言失败提示。

如本机存在 Playwright 或 `playwright-core`，可运行可选的浏览器验收；没有浏览器包时会直接打印跳过，不安装新依赖：

```sh
node scripts/perf-browser.mjs
```

## 2. 自动化与手工矩阵

| 编号 | 验收点 | 自动验证 | 手工复核与判定标准 |
|---|---|---|---|
| DEPLOY | 三服务、健康检查、启动依赖、端口、卷、密钥注入 | `docker compose config`；`./start.sh`；`./scripts/check.sh` | `docker compose ps` 中 db/api/nginx 均 healthy；仅 nginx 发布一个宿主端口（默认 8888，可由 `WEB_PORT` 覆盖）；db/api 无 `ports` 映射；`.env` 未提交且 `JWT_SECRET` 可替换 |
| SEED | `demo` / `blank` 双数据集 | `./start.sh` 与 `./start.sh --blank`（空卷步骤见第 3 节） | demo 有三室户型、设备、场景、环境与建议；blank 无 demo 家具/设备，但管理员可登录并建图 |
| AUTH | 登录、`/auth/me`、未授权 401 | `node scripts/e2e.mjs`：首页 200、未授权 `/api/floorplan` 401、admin/guest 登录 | 无 token 访问 `/api/*` 返回 401；伪造/损坏 token 同样 401；WebSocket 缺少 token 拒绝连接 |
| ROLE | admin/member/guest 权限矩阵 | `node scripts/e2e.mjs`：guest 读户型/快照、客厅灯/窗帘控制成功；非客厅灯、户型、故障、配置、离家场景、类型注册 403 | 用 member 登录复核可控制与触发场景，但编辑户型/类型/规则/故障注入返回 403；guest 仅客厅灯和窗帘可写 |
| F1 | 户型、家具 CRUD、筛选、20 条 JSON/CSV 导入导出、坐标持久化 | `node scripts/e2e.mjs`：户型保存回读、20 条 JSON + 20 条 CSV 导入、坐标核对、JSON/CSV 导出核对 | 在库存栏按房间/类别/关键字筛选；导入后刷新页面位置不变；删除自建物品后 demo 数量恢复 |
| F2 | 动态 `humidifier` 类型注册、落家具、控制，无需改代码 | `node scripts/e2e.mjs`：注册 `humidifier-*`、读取类型能力、落家具/设备、写 `power` 与 `targetHumidity` | 在管理界面新建类型并添加家具，刷新后仍可见；动态能力渲染为开关/滑块且可控制 |
| F3 | 户型保存、墙体/家具位置刷新恢复、50 件家具模式、1366×768 | `node scripts/e2e.mjs` 验证户型存取；`node scripts/perf-browser.mjs`（有 Playwright 时） | 1366×768 无横向溢出；编辑平面图移动家具/绘墙后保存并刷新，坐标保持；管理 Drawer 开启“50 件家具压测”后显示 FPS，退出恢复原家具，控制仍可用 |
| F4 | 绝对状态命令、幂等、范围校验、故障注入 504、同 `requestId` 重试、历史、WS 增量 | `node scripts/e2e.mjs`：首包/重复包同 `stateVersion`、不同 payload 409、越界 400、timeout 504 后同 `requestId` 成功、24h 历史、`device_state_delta` | 双窗口观察命令后另一窗口立即同步；管理 Drawer“断线重连”后状态不重复、不倒退；刷新页面 WS 重新连上并拉取快照 |
| F5 | 夏/冬/春秋动态温控、1℃ 滞回、最小启停、场景温控、延时动作重启续跑 | `(cd backend && go test -race ./...)`（温控单测与竞态）；`node scripts/e2e.mjs` 三季评估/回家场景 | 手工切换三季观察目标温度、模式与中文解释；快速反复触发时保护期阻止压缩机抖动；带 `delayMs` 的场景在延迟内 `docker compose restart` 后，执行记录续跑并完成 |
| E1 | 环境评估、低照度补光、高湿除湿、无人关灯、手动接管、离家抑制、P0 安全 | `(cd backend && go test -race ./...)`；`node scripts/e2e.mjs` 校验环境 PUT/GET、评估、`manualOverrides(expiresAt)`、能力级不改写、离家低照度不亮灯 | 关闭/清空自动阈值时无重复命令；手动调亮度后自动策略不改该能力；设置安全温度/湿度上限时 P0 覆盖手动接管；离家模式低照度不补光 |
| E3 | 自然语言、歧义、指代、危险确认单次且约 60 秒过期、越界拒绝、离线降级 | `(cd backend && go test -race ./...)` 中含确认过期测试；`node scripts/e2e.mjs` 执行空调 NL、`开灯` 歧义、100℃ 拒绝、门锁确认/重放拒绝 | 在助手依次输入“开灯”选择候选项、“把客厅空调调到 25.5 度”、“解锁入户门锁”并确认；等待超过 60 秒后旧确认应拒绝；不配置 LLM 仍可执行确定性规则 |
| E4 | 习惯挖掘、覆盖依据、成员隔离、去重、拒绝冷却、采纳生成规则 | `go test -race ./...`；`node scripts/e2e.mjs` 调 `butler/mine`、`accept` 并核对新增规则 | 切换 admin/member 分别挖掘，建议互不可见；相同 pattern 不重复；拒绝后冷却期不再出现；采纳后出现自动化规则，测试脚本会删除自建规则 |
| HOT | 策略配置热更新、自动化规则 CRUD 与启停 | `node scripts/e2e.mjs` 修改/核对 `manualOverrideMinutes`（或 `lowIlluminance`）并恢复；创建规则、改名/启用、回读 | 修改阈值后无需重启服务即可生效；规则启用状态刷新后保留；删除自建规则后列表恢复 |
| NFR | 命令 ≤1s、50 家具帧率、1366×768、敏感配置 | `node scripts/e2e.mjs` 校验命令结果与 WS；`node scripts/perf-browser.mjs`（如可用） | DevTools 1366×768 连续操作 10 次，命令到 WS/UI 刷新中位耗时 ≤1s；50 件压测 FPS ≥30；源码、镜像、日志中无真实密钥 |
| CLEAN | 验收不破坏 demo 初始数据 | `node scripts/e2e.mjs` 自动清理并输出清理提示 | 测试后户型家具、设备、类型、规则数量与 demo 基线一致；临时名称/后缀不存在 |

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
