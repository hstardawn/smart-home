# 灵境智居 Smart Home 架构设计

![灵境智居系统架构图](./architecture-v2.svg)

> 矢量源文件：[architecture-v2.svg](./architecture-v2.svg)，高清位图：[architecture-v2.png](./architecture-v2.png)。

## 1. 目标与边界

面向单个家庭的可运行 Web 系统，完整闭环为：登录 → 建图/布家具 → 设备控制 → 场景联动 → 环境自适应/智能管家 → 实时反馈与恢复。真实硬件、移动端、多租户不在本期范围。

### 3D 选型

选用 **Three.js 0.170（MIT，GitHub 约 12.2 万星）+ React Three Fiber（MIT，约 3.4 万星）+ Drei + Zustand**。2D 画布共享同一份米制坐标模型，通过投影切换 2D/3D，房间聚焦、房间摘要、状态化家具与空间检查共用空间 store。界面使用 React 18 + Ant Design 5 + Vite，产品壳划分为全屋总览、3D 空间、设备中心、自动化与洞察四个模式。

### 后端技术栈

Go 1.26 + Gin + GORM + GORM Gen + PostgreSQL 17 + WebSocket。参考 Argo 项目：`cmd/server` 仅作为 composition root，`cmd/gen` 只生成查询代码，内部按 `auth/model/data/device/control/strategy/presentation` 分层，依赖只向下流动。

独立策略侧车使用 Python 3.11 + FastAPI，承载 `c-strategy` 的纯策略包 `strategy/` 与 Agent 编排 `strategy_service/agent.py`。它只进行策略计算、自然语言解析和全屋工具编排，不持有数据库、JWT、设备驱动、命令幂等或 WebSocket；所有最终设备写入仍回到 Go 控制层。

```text
React/AntD/R3F
      │ REST / WebSocket（同源）
      ▼
Nginx 唯一宿主机入口 :8888
      │ proxy_pass api:8080
      ▼
Go Gin presentation（auth / REST / WS Hub）
      ├─▶ control（CommandService / SceneExecutor / NLCommand 编排）
      │      └─▶ device（能力校验 / 模拟器 / 故障注入）
      ├─▶ strategy（Go 本地规则：首选与快速降级）
      ├─▶ strategyclient ──内网 HTTP / X-Internal-Token──▶ FastAPI strategy:8000
      │                                                     ├─▶ c-strategy（NL / 温控 / 仲裁 / 环境 / 习惯 / 场景）
      │                                                     ├─▶ Agent 工具编排（19 个全屋工具 + 规则预览）
      │                                                     └─▶ 可选 HTTPS LLM（工具调用 / 2.5–6s 超时）
      └─▶ data（GORM Gen 查询 / 事务） ──▶ PostgreSQL 17
```

### FastAPI 策略侧车

- 仅 Compose 内网 `expose: 8000`，不发布宿主机端口；宿主机仍只有 Nginx 的 `8888`。
- 内部接口：`GET /healthz`、`POST /internal/v1/nl/parse`、`/temperature/evaluate`、`/environment/evaluate`、`/scene/plan`、`/habits/analyze`、`/intents/arbitrate`、`/overrides/begin`、`GET /internal/v1/overrides`。
- 内部鉴权：`STRATEGY_SERVICE_TOKEN` 非空时，`/internal/*` 必须携带 `X-Internal-Token`（常量时间比较），`/healthz` 保持公开供 Compose 健康检查。
- 多轮对话：Go 的 `nl_sessions` 是权威上下文；调用 FastAPI 时同步 `device_id/capability/value`，返回的确认请求带 `targetDeviceId/targetCapability/targetValue`，由 Go 签发 60 秒单次确认令牌。
- 降级策略：Go 本地规则先解析；明确的参数越界/步进错误直接由 Go 返回精确中文提示；本地未识别的表达才调用 FastAPI。仅 `intent_ready`、`ambiguous`、`confirmation_required` 会被控制层接收，再走 Go 权限、能力、值域、幂等、审计与事务后广播。FastAPI 超时、不可达、非 2xx、格式错误或返回 rejected 时回退 Go 本地拒绝结果。
- 可选外部模型：只有 FastAPI 通过 HTTPS 调用 Chat Completions（默认 DeepSeek `https://api.deepseek.com` / `deepseek-flash`，2.5 秒自然语言解析超时、6 秒 Agent 单步模型超时），不跟随 HTTPS 重定向；未设置 `SMART_HOME_LLM_API_KEY` 时不发起外部请求。

### Agent 全屋工具编排与 STT

- 入口：`POST /api/agent/command` 调用 FastAPI `POST /internal/v1/agent/run`。Go 每次请求构造按角色裁剪的 `HomeContext`，包含可见房间、家具、设备状态与手动接管、24 小时历史、环境读数、策略配置、场景、自动化规则、习惯建议、最近活动、操作日志和仪表盘摘要。
- 工具面：`get_home_summary`、`list_rooms`、`list_furniture`、`list_devices`、`get_device_state`、`get_device_history`、`get_environment`、`get_strategy_config`、`list_scenes`、`list_automations`、`list_habit_suggestions`、`get_recent_activity`、`analyze_habits`、`get_manual_overrides`、`evaluate_temperature`、`evaluate_environment`、`plan_scene`、`arbitrate_intents`、`build_automation_preview`。
- 调度：确定性规则规划优先识别“每天/工作日/周末 + 时间 + 设备动作”，无外部模型时也能调用工具生成规则预览；其余开放式问题在配置 `SMART_HOME_LLM_API_KEY` 后进入最多 4 步的 OpenAI-compatible 工具调用循环，失败时回退无模型的整屋查询规划。
- 写操作边界：Python 只生成单动作或多动作（最多 6 项）规则预览，Go 校验后写入 `agent_previews` 表并签发 5 分钟单次 `previewToken`。`POST /api/agent/previews/:token/confirm` 绑定当前管理员，重新验证设备能力、步进和值域后调用 `CreateAutomation`。重复确认、过期、越权或自动解锁门锁规则都会被拒绝。
- 权限裁剪：访客只收到授权客厅的房间、设备和环境数据，不接收场景/自动化列表，门锁历史被跳过；非管理员无法生成或确认规则预览。
- STT：前端助手输入框使用浏览器原生 `SpeechRecognition` / `webkitSpeechRecognition`（`zh-CN`、interim results），把语音转写写入输入框并显示正在聆听、已识别和错误状态，用户可编辑后再发送。不新增后端 API Key 或音频上传依赖。前端 Agent 模式保留最近 8 轮问答记录，规则预览可在各自对话项中确认或取消。
- 自动化触发：`dayAllowed` 同时兼容空值、`daily`、`每天` 和 1–7 星期数字，避免旧版默认规则不触发。

策略层只输出 `DeviceIntent`/`CommandPlan`，不能直接写数据库或调用驱动；设备层不感知用户、房间和策略；状态变更在事务提交后由控制层发布事件。WebSocket 协议为“快照 + 增量 + 单调 stateVersion”，重连时先缓冲增量再拉取快照，丢弃旧版本并重放新版本。

## 2. 数据模型

- `users`：用户名、bcrypt 密码、admin/member/guest、允许房间。
- `device_types`：类型编码、名称、类别、图标、`model_key`、默认尺寸、JSONB `capabilities`；新增普通类型只写配置。
- `floorplans`：整份 `layout_data`（rooms/walls/furniture）与版本。房间/家具 CRUD 和批量导入通过数据层事务读取-修改-写回，保持唯一数据源。
- `devices`：设备状态、能力、`state_version`、`manual_overrides`、在线状态。
- `device_histories`：24 小时指标曲线。
- `device_commands`：全局唯一 `request_id`、能力、目标值、来源、状态、重试次数、错误。
- `scenes`：条件与 JSONB 动作集（含 `delayMs`）。
- `scene_executions` / `scene_action_executions`：场景与每个动作的持久化状态，服务重启后 overdue 动作继续执行。
- `environment_readings`：房间温度、湿度、光照、人体存在、传感器状态。
- `strategy_configs`：可热更新的温控/阈值/锁定/无人关闭参数。
- `automation_rules`：习惯采纳或手工规则。
- `habit_suggestions`：跨日期覆盖率挖掘结果、拒绝抑制。
- `operation_logs`：成员隔离的手动操作历史。
- `nl_sessions`：多轮会话上下文（房间/设备/上次动作）。

## 3. 权限矩阵

| 能力 | admin | member | guest |
|---|---:|---:|---:|
| 查看户型、设备、环境、总览 | ✓ | ✓ | 仅授权客厅 |
| 普通设备控制、自然语言 | ✓ | ✓ | 仅客厅灯/窗帘 |
| 场景列表与触发、执行记录 | ✓ | ✓ | ✗ |
| 敏感场景（离家/睡眠） | ✓ | ✓ | ✗ |
| 编辑户型、家具增删改/导入 | ✓ | ✗ | ✗ |
| 设备类型、阈值配置、规则、故障注入 | ✓ | ✗ | ✗ |

认证使用 HS256 JWT，`/api/auth/login` 与 `/healthz` 公开。其余 REST 需 `Authorization: Bearer`，WebSocket 使用 `?token=`。`start.sh` 在 `.env` 缺失或仍为占位值时生成随机 `JWT_SECRET`，显式配置少于 32 字节会拒绝启动。访客的设备历史、状态日志、户型、房间、家具、场景与聚合响应均在服务端裁剪或返回 403。登录失败按 IP 滑动窗口限流，响应包含 `X-Request-ID` 与基础安全头。同源 Nginx 部署不需要 CORS，默认不发送通配头，可选 `CORS_ALLOWED_ORIGINS` 配置精确白名单。

## 4. REST / WS 契约

- `POST /api/auth/login`，`GET /api/auth/me`
- `GET|PUT /api/floorplan`，`PUT` 必须与当前 `floorplanVersion` 一致，零版本或省略版本同样返回 409，服务端校验房间/墙体/家具结构、家具越界与旋转后重叠
- `GET /api/dashboard/summary`、`GET /api/activity?limit=20`
- `GET|POST /api/rooms`，`PUT|DELETE /api/rooms/:id`
- `GET|POST /api/furniture`，`PUT|DELETE /api/furniture/:id`
- `POST /api/furniture/import`（JSON/CSV），`GET /api/furniture/export?format=json|csv`
- `GET|POST|PUT|DELETE /api/furniture-types[/:code]`
- `GET /api/devices`（别名 `/snapshot`），`PUT|DELETE /api/devices/:id`
- `POST /api/devices/:id/commands`（兼容 `/command`）：`{requestId, capabilityKey, value, source?}`；支持幂等、失败重试、504 超时回执
- `GET /api/devices/:id/state-logs`（兼容 `/history?range=24h`）
- `POST /api/devices/:id/fault`：`{mode:"timeout"|"offline"|"none", failCount}`，admin
- `GET|POST /api/scenes`，`PUT|DELETE /api/scenes/:id`，`POST /api/scenes/:id/trigger`（兼容 `/activate`）
- `GET /api/scene-executions/:id`
- `GET /api/env/latest`，`PUT /api/env/:roomId`，`POST /api/env/evaluate`
- `GET /api/env/simulation`，`PUT /api/env/simulation`，请求体 `{enabled, intervalSeconds?}`，间隔 5–300 秒
- `GET|PUT /api/configs`
- `GET|POST|PUT|DELETE /api/automations[/:id]`
- `POST /api/nl/command`，`POST /api/confirmations/:token`
- `GET /api/butler/suggestions`，`POST /api/butler/mine`，`POST /api/butler/suggestions/:id/action`
- `WS /ws/state?token=...`：`device_state_delta`、`env_updated`、`scene_progress`

## 5. 关键算法

### F5 动态温控
保持 `strategy.EvaluateThermal` 的 1℃ 滞回、季节区间、湿度/室外修正、传感器离线与最小启停保护；返回目标温度、模式、是否启停及中文解释。场景触发必须经此函数。

### E1 五级仲裁与自主模拟
服务启动时读取 `SIMULATE_ENV` 与 `ENV_SIM_INTERVAL_SECONDS`。每个周期按 UTC 日周期相位与房间小偏移平滑漂移温度、湿度、光照并保留 1 位小数或整数精度，写入环境读数后广播 `env_updated`，再执行策略评估。离线传感器不写入也不广播。模拟开关和周期为进程内状态，重启后恢复环境变量配置。

仲裁顺序为 `P0 安全保护 > P1 用户/手动接管 > P2 家庭模式 > P3 环境舒适 > P4 节能/习惯`。手动控制成功后在设备 `manualOverrides` 写入 `(capability, expiresAt)`，默认 30 分钟；仲裁只让位该能力，例如调亮度不阻止色温自动策略。离家模式抑制低照度补光；无人超时关灯；高湿优先除湿；无变化时不重复下发。

### E3 自然语言
解析 `{room, device, action, parameter}`；支持“客厅空调调到 26 度”、房间歧义选项、会话指代（“关掉它”“再高一点”）；门锁解锁等危险操作必须单次有效、60 秒过期的二次确认；所有值经能力白名单和值域校验；可选 OpenAI-compatible LLM 不可用时自动走确定性规则降级。

### E4 习惯挖掘
以用户隔离，按最近有效观察日统计：同一设备+能力+相近时间窗（±30 分钟）+目标值，每个日期最多计一次。覆盖率 = 命中日期 / 有效观察日期；≥70% 且命中≥3 天生成建议，提供“为什么”的覆盖率依据；相同 pattern 去重，拒绝后在冷却期抑制。

## 6. 部署与非功能

- `docker compose up -d --build`：PostgreSQL + Go API + FastAPI 策略侧车 + Nginx/React；宿主机只发布 Nginx 单入口（默认 8888，可用 `WEB_PORT` 覆盖），API、数据库与 FastAPI 仅在 Compose 内网。
- `SEED_MODE=demo|blank` 双数据集，`SIMULATE_ENV=true` 与 `ENV_SIM_INTERVAL_SECONDS=15` 为默认模拟配置。
- Nginx 开启 gzip、静态资源缓存、安全头与单一代理入口，`/ws/` 关闭访问日志以避免查询串令牌落盘。
- 50 件家具压力开关只在管理员 `?debug=1` 出现，用于前端 FPS 观测，命令校验和状态更新目标 ≤1s。
- 所有敏感值走环境变量，`.env.example` 只放占位值。Nginx 同源代理 `/healthz`、`/api` 和 `/ws`。
- 测试层次：Go 66 个单元/集成测试（含竞态）、Python 73 项 FastAPI/策略/Agent 测试、Vitest 52 项、19 组 Node 端到端 API/WS、Docker Compose 重建后持久化验证、浏览器截图与 1366×768 / 1024×768 检查。

## 7. 数据库 ER 图

```mermaid
erDiagram
  USERS ||--o{ OPERATION_LOGS : writes
  USERS ||--o{ HABIT_SUGGESTIONS : owns
  USERS ||--o{ NL_SESSIONS : has
  DEVICE_TYPES ||--o{ DEVICES : instantiates
  FLOORPLANS ||--o{ DEVICES : located_in
  DEVICES ||--o{ DEVICE_HISTORIES : records
  DEVICES ||--o{ DEVICE_COMMANDS : receives
  SCENES ||--o{ SCENE_EXECUTIONS : runs
  SCENE_EXECUTIONS ||--o{ SCENE_ACTION_EXECUTIONS : contains
  SCENES ||--o{ SCENE_ACTION_EXECUTIONS : defines
  HABIT_SUGGESTIONS ||--o| AUTOMATION_RULES : accepted_as
  ROOMS ||--|| ENVIRONMENT_READINGS : reports
  STRATEGY_CONFIGS }o--|| AUTOMATION_RULES : parameterizes
```

`floorplans.layout_data` 保存房间、墙体、家具的规范化 JSON，家具的 `deviceId` 仅作逻辑关联；设备实时状态保存在 `devices`，空间编辑与设备状态分属两个事务域，通过 ID 和 `state_version` 保持一致。

## 8. 场景执行时序

```mermaid
sequenceDiagram
  participant UI as React 展示层
  participant API as Gin API
  participant Strat as StrategyEngine
  participant Ctrl as SceneExecutor / CommandService
  participant Dev as DeviceDriver
  participant DB as PostgreSQL
  participant WS as WebSocket
  UI->>API: POST /api/scenes/home/trigger + env
  API->>Strat: planScene(scene, env, snapshot, configs)
  Strat-->>API: 标准动作集 + 动态温控依据
  API->>Ctrl: triggerScene(plan, actor)
  Ctrl->>DB: 创建 execution + action_executions
  loop due actions
    Ctrl->>Dev: execute(device, capability, value, requestId)
    Dev-->>Ctrl: accepted / timeout
    Ctrl->>DB: 更新 action/execution + device state/version
    Ctrl->>WS: scene_progress / device_state_delta
  end
  API-->>UI: executionId + status + reason
```

## 9. 状态同步时序

```mermaid
sequenceDiagram
  participant WS as WebSocket
  participant Store as Zustand DeviceStore
  participant REST as REST Snapshot
  WS-->>Store: delta(v=10) while reconnecting
  Store->>Store: 进入 snapshot buffering
  Store->>REST: GET /api/devices/snapshot
  REST-->>Store: snapshot(v=9)
  Store->>Store: 应用快照，丢弃 <=9，重放 >9 的增量
  WS-->>Store: 后续 delta(v=11)
  Store->>Store: 单调版本校验后合并并通知 3D/列表/面板
```

## 10. 故障恢复

- 单条命令：`request_id` 唯一；失败记录保留，可用相同载荷重试；不同载荷复用 ID 返回 409。
- 场景：执行记录与每个动作同时入库；服务启动扫描 `pending` 且 `scheduled_at <= now` 的动作继续执行。
- WebSocket：指数退避重连；断线快照补齐，不会用旧快照覆盖较新设备状态。
- 配置与设备类型：数据库为唯一来源，新增类型和阈值不要求重新编译前端或后端。
