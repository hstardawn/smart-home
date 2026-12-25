# 验收矩阵

| 编号 | 验收点 | 自动验证 |
|---|---|---|
| AUTH | admin/member/guest 登录、未授权 401、guest 越权 403 | Go integration |
| F1 | 物品/设备 CRUD、房间/类别/关键字筛选、JSON+CSV 导入 20 条、坐标持久化 | Go integration + smoke |
| F2 | 注册 `humidifier` 类型后无需改代码即可读取、落家具并控制 | Go integration + frontend type test |
| F3 | 户型保存、墙体/家具位置刷新恢复、50 件家具模式 | store test + browser |
| F4 | 绝对状态指令、幂等、范围校验、504 故障与重试、历史、WS 增量/快照 | Go integration + smoke |
| F5 | 夏/冬/春秋动态温控、1℃滞回、最小启停、延时动作重启续跑、进度事件 | Go unit/integration |
| E1 | 低照度开灯、高湿除湿、无人关灯、离家抑制、能力级接管、P0安全优先 | Go unit/integration |
| E3 | 自然语言、指代、歧义、危险操作确认单次且 60s 过期、离线降级 | Go integration |
| E4 | 10 个观察日注入 7 天习惯得到 70% 建议、成员隔离、去重/拒绝抑制、采纳生成规则 | Go integration |
| ROLE | 权限矩阵全路径校验 | Go integration |
| WEB | 登录、3D/2D、控制、场景、环境、配置、导入导出、建议采纳在桌面端可用 | Playwright/browser |
| DEPLOY | Compose 一键启动、健康检查、重启后 PostgreSQL 数据仍在、demo/blank 双种子 | shell smoke |

所有能力都必须由真实数据库/HTTP/WebSocket/前端状态驱动；禁止用静态假建议或前端本地伪造通过。
