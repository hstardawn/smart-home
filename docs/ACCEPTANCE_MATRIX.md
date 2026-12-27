# 验收矩阵

| 编号 | 验收点 | 自动验证 |
|---|---|---|
| AUTH | admin/member/guest 登录、未授权 401、guest 越权 403、登录失败限流 | Go integration + e2e |
| F1 | 物品/设备 CRUD、房间/类别/关键字筛选、JSON+CSV 导入 20 条、坐标持久化 | Go integration + smoke |
| F2 | 注册 `humidifier` 类型后无需改代码即可读取、落家具并控制 | Go integration + frontend type test |
| F3 | 户型保存、墙体/家具位置刷新恢复、50 件家具模式 | store test + browser |
| F4 | 绝对状态指令、幂等、范围校验、504 故障与重试、历史、WS 增量/快照 | Go integration + smoke |
| F5 | 夏/冬/春秋动态温控、1℃滞回、最小启停、延时动作重启续跑、进度事件 | Go unit/integration |
| E1 | 低照度开灯、高湿除湿、无人关灯、离家抑制、能力级接管、P0安全优先、自主环境周期漂移 | Go unit/integration + e2e |
| E3 | 自然语言、指代、歧义、危险操作确认单次且 60s 过期、FastAPI 侧车失败回退本地规则 | Go integration + Python pytest |
| E4 | 10 个观察日注入 7 天习惯得到 70% 建议、成员隔离、去重/拒绝抑制、采纳生成规则 | Go integration |
| ROLE | 权限矩阵全路径校验、设备改名不改变类型权限、访客历史/户型/场景隐私裁剪 | Go integration + e2e |
| CONC | 整图保存乐观锁、非法结构 400、冲突 409 且数据不被覆盖 | Go integration + e2e |
| DASH | 全屋总览、活动时间线、设备中心、自动化洞察、场景模板与保存前预览 | Go integration + Vitest + browser |
| UX | 默认隐藏调试工具、`?debug=1` 隔离、1366×768 与 1024×768 无横向溢出、fetch/XHR 回退 | Vitest + browser |
| WEB | 登录、3D/2D、房间聚焦、控制、场景、环境模拟、配置、导入导出、建议采纳在桌面端可用 | Playwright/browser |
| STRATEGY | 独立 FastAPI 策略侧车、`/internal/v1/*`、`X-Internal-Token`、不发布宿主端口、Go 内网调用、超时/不可达回退、可选 LLM 不阻断 | Python pytest 73 项 + Go strategyclient/control 测试 + Compose config |
| AGENT | 全屋 19 工具、无 LLM/LLM 工具循环、全屋诊断、规则预览单次确认、5 分钟过期、角色裁剪、自动解锁阻止 | Python pytest + Go agent/strategyclient 测试 + e2e 第 19 组 + browser |
| STT | 浏览器中文 SpeechRecognition、结果写入输入框、权限/无语音/网络/不支持提示 | Vitest speechRecognition 3 项 + browser 校验 |
| DEPLOY | Compose 一键启动（db/api/strategy/nginx）、随机 JWT 与策略令牌、仅 Nginx 8888 入口、健康检查、重启后 PostgreSQL 数据仍在、demo/blank 双种子 | shell smoke |

所有能力都必须由真实数据库/HTTP/WebSocket/前端状态驱动；禁止用静态假建议或前端本地伪造通过。
