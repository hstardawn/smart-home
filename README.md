# 灵境智居 LuminaHome

面向单个家庭的可运行智能家居 Web 系统，完成“建图—布家具—控制—看状态—场景联动—环境自适应—习惯建议”闭环。

- 前端：React 18 + TypeScript + Ant Design 5 + Vite + Three.js / React Three Fiber + Zustand + Zod
- 后端：Go 1.26 + Gin + GORM + GORM Gen + PostgreSQL 17 + WebSocket
- 部署：Docker Compose（db / api / nginx），仅 Nginx 发布一个宿主机入口，统一代理前端、REST 与 WebSocket

## 一键启动

需要 Docker Desktop / Docker Engine（含 Compose v2）。

```sh
./start.sh
```

首次运行会从 `.env.example` 复制 `.env`，构建并等待三个服务健康后启动：

- 唯一入口：<http://127.0.0.1:8888>（默认 Nginx 8888 端口）
- 健康检查：<http://127.0.0.1:8888/healthz>（由 Nginx 反向代理到 API）
- API 与 PostgreSQL 只在 Compose 内网通信，不发布宿主机端口
- 如 8888 端口被占用，可执行 `WEB_PORT=9000 ./start.sh`，入口变为 `http://127.0.0.1:9000`

默认演示账号：

| 角色 | 账号 | 密码 | 权限 |
|---|---|---|---|
| 管理员 | `admin` | `admin123` | 全部功能 |
| 家庭成员 | `member` | `member123` | 设备控制、场景、自然语言、习惯建议 |
| 访客 | `guest` | `guest123` | 仅客厅状态与客厅灯/窗帘控制 |

演示环境口令与 `.env.example` 中的密钥仅用于本机课程演示；对外部署前必须替换，且不要提交 `.env`。

## 核心能力

- **F1 物品管理**：房间/家具 CRUD、房间/类别/关键字筛选、JSON 与 CSV 批量导入导出、坐标持久化。
- **F2 配置化设备类型**：数据库 `device_types` 定义名称、图标、模型键、默认尺寸与能力列表；例如注册 `humidifier` 后刷新即可添加和控制。
- **F3 2D/3D 空间**：同一米制坐标驱动 2D 投影与 3D 场景，支持墙体网格/端点/正交吸附、家具拖拽/旋转/碰撞检测、撤销重做、50 件家具压测与实时 FPS。
- **F4 统一控制**：绝对状态命令、能力值域校验、`requestId` 幂等、故障注入、504 提示与重试、24 小时历史曲线、WS 快照+增量+单调版本恢复。
- **F5 场景策略**：回家/离家/睡眠、持久化延时动作重启续跑、三季动态温控、1℃ 滞回与最小压缩机启停保护。
- **E1 环境自适应**：温湿度/光照/人体存在模拟，低照度补光、高湿除湿、无人关灯、手动接管能力级让位与 P0–P4 五级仲裁。
- **E3 自然语言**：中文指令四元组解析、房间消歧、会话指代、越界拒绝、门锁二次确认（单次有效、60 秒过期）、离线规则降级。
- **E4 智能管家**：按用户隔离、跨日期覆盖率 ≥70% 的习惯挖掘、理由/覆盖率展示、去重/拒绝抑制、采纳生成定时自动化规则。

完整需求与架构见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)、[docs/ACCEPTANCE_MATRIX.md](docs/ACCEPTANCE_MATRIX.md)、[docs/TEST_PLAN.md](docs/TEST_PLAN.md)。

## 3D 选型说明

采用 **Three.js（MIT，GitHub 约 12.2 万星）+ React Three Fiber（MIT，约 3.4 万星）** 独立实现空间引擎。课程材料提到的 Home_View 仅约 4 星且未声明许可证，因此不复制其源码，只保留“一份空间数据驱动 2D/3D 两个视图”的设计思想。

## 架构

参考 Argo Workflows / Argo CD 的入口组织方式：`cmd/server` 只负责依赖组装，`cmd/gen` 只生成 GORM Gen 查询；内部模块依赖单向向下：

```text
presentation → strategy → control → device → data → PostgreSQL
```

- `internal/auth`：bcrypt、HS256 JWT、admin/member/guest 角色矩阵。
- `internal/presentation`：REST/WS、DTO 校验、错误映射、访客事件与读数过滤。
- `internal/strategy`：动态温控、五级仲裁、自然语言、习惯挖掘与场景计划。
- `internal/control`：CommandService、SceneExecutor、定时自动化 worker、重试/幂等/接管。
- `internal/device`：能力校验与可注入超时/离线的模拟设备驱动。
- `internal/data`：GORM Gen、事务、户型 JSONB 唯一数据源及全部持久化查询。

## 测试与验收

```sh
./scripts/check.sh          # 语法 + go test -race + go vet + Vitest + 构建 + Compose 配置 + 运行中 e2e
BASE_URL=http://127.0.0.1:8888 node scripts/e2e.mjs
BASE_URL=http://127.0.0.1:8888 node scripts/perf-browser.mjs
```

- `scripts/e2e.mjs`：16 组真实 HTTP/WebSocket 验收（无额外依赖），自动清理临时数据。
- `scripts/perf-browser.mjs`：有本地 Playwright 时验证 1366×768、登录、50 件压测 FPS、控制、场景与管理中心；也可自动使用系统 Chrome。
- `frontend`：Vitest 共 22 项，`npm run typecheck` 与 `npm run build`。
- `backend`：`go test -race ./...`、`go vet ./...`、`CGO_ENABLED=0 go build ./cmd/server`。

## 双数据集与持久化

默认为 `SEED_MODE=demo`：3 房间、6 墙体、15 件家具、6 台设备、3 个场景、3 房间环境、策略配置、3 个账号和 10 个观察日习惯日志。

```sh
./start.sh --blank          # 新空卷上只创建 admin 与 6 个基础设备类型
docker compose down -v      # 仅在可丢弃本地数据时清空卷
docker compose down         # 保留 PostgreSQL pgdata 卷
```

`--blank` 不会自动删除已有卷；切换种子前需确认旧数据是否可丢弃。

## 开发

修改模型后重新生成 GORM Gen 查询：

```sh
(cd backend && go run ./cmd/gen)
```

纯前端离线预览：

```sh
(cd frontend && VITE_USE_MOCK=true npm run dev -- --port 5174)
```
