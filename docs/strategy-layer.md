# 智能家居策略层使用与接口说明

## 1 职责边界

`strategy` 是五层架构中的策略层。它接收传感快照、场景上下文、用户请求和历史记录，
输出标准 `DeviceIntent`。它不访问 PostgreSQL、不调用设备驱动、不调度延时任务，也不
通过 WebSocket 广播。Go 控制层负责权限复核、幂等 requestId、持久化、延时执行、设备
调用和结果广播。

本仓库用 `strategy_service/` 把该策略包单独封装为 FastAPI 内网侧车：`/internal/v1/*`
接口提供 NL 解析、温控、环境、场景、仲裁、习惯和手动接管计算，`X-Internal-Token` 保护
内部接口；它不发布宿主机端口，不持有数据库、JWT 或设备执行权限。`strategy_service/agent.py`
进一步提供 19 个全屋工具和工具调用循环，先生成最多 6 个动作的自动化规则预览，再由 Go 控制层保存 5 分钟
单次预览令牌并在确认后调用 `CreateAutomation`。浏览器 STT 使用前端原生 SpeechRecognition，
不引入后端音频存储或额外密钥。

## 2 模块清单

| 模块 | 职责 | 主要入口 |
| --- | --- | --- |
| `models.py` | 跨层数据结构、P0-P4、设备能力元数据 | `DeviceIntent.to_dict()` |
| `config.py` | 可注入的全部策略阈值 | `StrategyConfig` |
| `temperature.py` | 多季节动态温控、滞回与时间保护 | `TemperatureController.evaluate()` |
| `scene.py` | 回家、离家、睡眠动作规划 | `ScenePlanner.plan()` |
| `environment.py` | 光照、湿度、人体存在、温度自适应 | `EnvironmentEvaluator.evaluate()` |
| `manual_override.py` | 设备级/能力级手动接管与到期恢复 | `ManualOverrideManager` |
| `arbitration.py` | P0-P4 冲突裁决 | `IntentArbiter.arbitrate()` |
| `dialogue.py` | 多轮指代、规则解析、权限与能力校验 | `DialogueManager.parse()` |
| `habit.py` | 跨日期覆盖率、建议去重与拒绝冷却 | `HabitAnalyzer`、`SuggestionRegistry` |
| `butler.py` | 对话、偏好、建议组合门面 | `SmartButler` |
| `engine.py` | 策略模块统一入口 | `StrategyEngine` |
| `adapters.py` | 与现有前端 camelCase DTO 双向转换 | `device_descriptor_from_dto()` 等 |

## 3 标准控制意图

控制层接收 `DeviceIntent.to_dict()` 的结果：

```json
{
  "deviceId": "dev-ac-living",
  "capabilityKey": "targetTemp",
  "value": 26.0,
  "priority": 3,
  "source": "environment",
  "reason": "当前室温 32.0℃……",
  "delaySeconds": 0,
  "createdAt": "2026-12-17T12:00:00",
  "metadata": {}
}
```

`priority` 数值为 0 到 4，数值越小优先级越高。相同设备、相同能力才互相冲突；因此手动
接管 `brightness` 不会阻止 `colorTemp` 的自动调节。P0 安全意图不受手动接管限制。

## 4 调用示例

### 4.1 环境自适应

```python
from datetime import datetime
from strategy import StrategyEngine
from strategy.environment import EnvironmentBindings, EnvironmentSnapshot

engine = StrategyEngine()
result = engine.evaluate_environment(
    EnvironmentSnapshot(
        room_id="room-living",
        captured_at=datetime.now(),
        occupied=True,
        unoccupied_since=None,
        illuminance_lux=80,
        humidity_percent=65,
    ),
    EnvironmentBindings(light_id="dev-light-living"),
)
payloads = [intent.to_dict() for intent in result.intents]
```

### 4.2 场景规划与仲裁

```python
from datetime import datetime
from strategy.scene import SceneBindings, SceneContext

plan = engine.plan_scene(
    "away",
    SceneContext(
        bindings=SceneBindings(
            living_light_id="dev-light-living",
            climate_id="dev-ac-living",
            front_lock_id="dev-lock-front",
        )
    ),
)
final = engine.arbitrate(plan.intents, now=datetime.now())
```

`ScenePlan.intents` 中的 `delay_seconds` 只是计划信息。控制层应一次性创建场景执行记录和
待执行子动作，不能在策略层用 `sleep` 等待。

### 4.3 手动接管

```python
engine.begin_manual_override(
    "dev-light-living",
    capability="brightness",
    user_id="user-1",
    now=datetime.now(),
)
```

默认接管 1800 秒。后端应把记录持久化到设备接管状态中，并在每次仲裁前恢复仍有效的
接管记录；当前仓库提供的是便于独立测试的内存实现。

### 4.4 多轮自然语言

```python
first = engine.butler.understand(
    "打开客厅空调", session_id="session-1", user=user, devices=devices, now=now
)
second = engine.butler.understand(
    "再调低一点", session_id="session-1", user=user, devices=devices, now=now
)
```

返回状态可能为 `intent_ready`、`ambiguous`、`confirmation_required` 或 `rejected`。
`intent_ready` 仍不是执行成功；成员 B 应将其中意图交给控制层，并把真实回执映射为前端
`NlCommandResponse` 的 `executed` 或 `rejected`。解锁等高风险请求不会输出可执行意图，
必须由后端签发绑定用户和指令摘要的短时确认令牌。

## 5 后端对接点

1. 配置仓储：把 `strategy_configs` 转换成 `StrategyConfig`，管理界面修改后重新注入。
2. 状态仓储：把设备状态、传感器在线状态和空调上次启停时间组装为策略输入。
3. 控制入口：对批准意图执行最终权限、能力、值域和 requestId 幂等检查。
4. 场景执行：持久化 `delay_seconds`、失败策略与执行进度，重启后继续扫描。
5. 手动接管：持久化 `(device_id, capability)` 及到期时间，并推送给前端
   `manualOverrides`。
6. 操作历史：仅把真实的用户手动操作记录传给 `HabitAnalyzer`；观察日集合由数据层确定。
7. 建议仓储：持久化指纹、用户、状态和拒绝冷却截止时间；接受建议后由控制层创建规则。
8. WebSocket：事务提交后广播真实设备状态与策略解释，策略层本身不发布事件。

当前前端契约的转换集中在 `strategy.adapters`：设备 DTO 可转为策略描述，控制意图可转为
`DeviceCommandRequest`，对话结果、能力级接管、习惯建议和场景结果可转为前端需要的
camelCase 结构。`intent_ready` 必须等待控制层真实回执后才允许转换成 `executed`；确认
令牌仍必须由后端签发。接受建议会产生默认未启用的自动化规则草案，待控制层复核并持久化。

## 6 已完成与边界

已完成 F5 动态温控和三种场景、E1 环境规则、P0-P4 仲裁、设备/能力接管、E4 基础多轮
理解、偏好隔离、跨日期习惯分析、建议生命周期及统一引擎。核心策略包保持纯 Python 标准
库；Web 封装只在 `strategy_service/` 增加 FastAPI/Uvicorn 运行依赖。

策略包不包含数据库持久化、JWT 权限来源、确认令牌签发、设备驱动、任务调度和 WebSocket
广播。这些由 Go 后端与控制层承担；FastAPI 返回的意图必须重新经过 Go 权限、值域、幂等、
审计和事务后广播。自然语言入口采用“本地规则优先、FastAPI 补充、异常自动回退”链路。

## 7 可选的大模型解析

后端可以继续通过 `engine.butler.understand(...)` 调用策略层。设置环境变量后，规则无法
解析的指令会尝试通过 HTTPS 调用兼容 Chat Completions 的模型，使用普通 JSON 响应。
规则已识别的指令和消歧结果沿用本地流程。模型出错或没有有效结果时保留本地结果。

将代码提交到 GitHub 后，运行后端的同学可在**启动后端的 PowerShell** 中输入：

```powershell
$env:SMART_HOME_LLM_API_KEY = Read-Host '输入模型服务的 API Key' -MaskInput
```

`-MaskInput` 需要 PowerShell 7。配置好后，在同一窗口启动后端，再创建 `StrategyEngine`。
默认使用 DeepSeek 的 `https://api.deepseek.com` 和 `deepseek-flash`。更换服务时，在同一
窗口设置 `SMART_HOME_LLM_BASE_URL`（基础地址，不含 `/chat/completions`）和
`SMART_HOME_LLM_MODEL`。部署平台可通过服务的环境变量或 Secrets 设置同样的值。
没有 Key 时仍可运行本地规则。API Key 仅配置在服务端，前端与 Git 仓库无需存放。

模型服务会收到当前指令及候选设备的名称、房间和允许操作的能力键。策略层会再校验模型
返回的设备和能力值。门锁走原有确认流程。`strategy_service` 把同步 `urllib` 调用放在
FastAPI 普通路由工作线程中执行，并保持同一用户的 `session_id` 稳定；Go 端使用 3 秒客户端
超时，Python 端默认 2.5 秒，模型失败或超时不会阻塞既有本地控制链路。
