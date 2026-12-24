# Smart Home

智能家居系统课程设计仓库。前端位于 `frontend/`，成员 C 的策略层位于 `strategy/`，
本地 FastAPI 联调服务位于 `strategy_demo/`。

## 策略层快速验证

环境要求：Python 3.11，pytest 9.x。Windows PowerShell 中运行：

```powershell
.\.venv\Scripts\python.exe -m pytest -q
```

仅验证某一模块：

```powershell
.\.venv\Scripts\python.exe -m pytest tests\test_temperature.py -q
.\.venv\Scripts\python.exe -m pytest tests\test_scene.py -q
.\.venv\Scripts\python.exe -m pytest tests\test_environment.py -q
.\.venv\Scripts\python.exe -m pytest tests\test_arbitration.py tests\test_manual_override.py -q
.\.venv\Scripts\python.exe -m pytest tests\test_butler.py -q
```

策略层的模块说明、调用示例和后端对接契约见
[`docs/strategy-layer.md`](docs/strategy-layer.md)。

## 启动 FastAPI 联调服务

在仓库根目录的 PowerShell 中运行：

```powershell
.\.venv\Scripts\python.exe -m pip install -r strategy_demo\requirements.txt
.\.venv\Scripts\python.exe -m uvicorn strategy_demo.app:app --host 127.0.0.1 --port 8080
```

如果要启用在线模型，在启动 Uvicorn **之前**用同一 PowerShell 7 窗口配置 Key：

```powershell
$env:SMART_HOME_LLM_API_KEY = Read-Host '输入模型 API Key' -MaskInput
```

接口文档在 http://localhost:8080/docs。用前端联调时另开终端，在仓库根目录运行：

```powershell
Set-Location frontend
npm ci
$env:VITE_USE_MOCK = 'false'
npm run dev
```

在前端的智能管家面板依次输入「打开客厅空调」「再调低一点」。Vite 会代理 HTTP 和
WebSocket，浏览器会用会话 Cookie 保留两轮对话的上下文。
如需测试模型解析，可改用本地规则无法直接识别的表达，如「能让客厅主灯亮起来吗」。

`strategy_demo/` 只用于本机联调。它以两台内存模拟设备提供户型读取、设备快照、
自然语言、建议列表读取和设备状态推送。数据库、登录、设备管理和场景执行等完整
项目后端功能仍应由正式服务提供。
