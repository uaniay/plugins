---
name: playwright-ui-testing
description: 编写稳定、可诊断、不卡死的 Playwright UI 自动化与动态验收脚本。融合 Playwright 官方最佳实践与企业中后台 SPA（Ant Design/Vue/React、SSO/IDM、长整型 ID）实战避坑规则，强制“先探针、后操作”、语义定位、API 联动等待与失败自动留证。
---

# Playwright UI Testing（抗脆弱 UI 自动化编写规范）

## 适用场景

当你需要用 Playwright（脚本、CLI 或测试套件）对 Web / 中后台 SPA 执行真实浏览器操作、UI 功能验收、删除/编辑弹窗验证、Tooltip/列表状态核验或复现缺陷时，**先遵循本 Skill 再写脚本**。

---

## 核心原则

### 原则 A：源码 + 运行时 DOM 双校验，严禁靠猜测写脚本（强制）

你持有完整的前后端源码，编写或修改任何 UI / API 验收脚本前，**必须“先读源码、再用探针核对真实 DOM”，绝不靠经验或猜测**：
- **登录与 Token**：查登录成功回调、状态管理与 `axios` 拦截器源码，确认 Token 返回后存在哪里（`localStorage` / `sessionStorage` / Cookie）、精确的 Key 与嵌套路径、是否加密，以及请求头需要带哪些认证/租户字段。
- **页面路由、组件源码与真实 DOM 差异**：先查前端页面、组件与 i18n 源码，确认真实路由、实际渲染文案（非 i18n key）、`data-testid` / `aria-label`、弹窗与下拉菜单是否走 Portal 挂载、是否存在 UI 库包装壳（如隐藏原生 `<input>`）或表格固定列双份 DOM、以及触发条件（如是否需先 hover / 切 Tab / 满足某数据状态才渲染）；再用短探针确认目标 locator 在运行时 **`count === 1` 且可见可点**（复杂点击可用 `click({ trial: true })` 预检）。
- **接口与数据结构**：查前端 API 封装和后端 Controller / Service 源码，确认精确的 URL、HTTP 方法、请求体字段（如 `scope`、`stageInfoId`、必填参数）与响应结构（如长整型 ID、预期校验返回 `success=false` 与真实异常的区别）。

### 原则 B：先测 API 正确性，再做 UI 端到端集成（强制分层）

1. **第一层（API 与数据层先行）**：涉及后端接口与落库的功能，先直接验证 API 契约、参数校验、业务逻辑、并发/边界及数据库结果是否正确。API 层秒级定位、不受浏览器干扰；若 API 本身失败，直接定位后端/数据库缺陷，不浪费时间在 UI 层盲查。（若本轮为纯前端/样式改动且后端未变，API 层仅做轻量读写探活即可直接进入第二层，不必机械重测未改动后端接口。）
2. **第二层（UI 端到端集成——真实浏览器操作为主）**：确认 API 正确后，再通过真实浏览器操作完成被测交互（点击、输入、Hover、打开菜单/弹窗、提交确认），由页面自身触发真实网络请求，并用 `page.waitForResponse` 监听校验。
   - **直接请求后端 API 仅用于第一层 API 验证，以及 UI 测试中的前置造数、认证探活与终态核验（测试数据可保留、无需清理）**；**严禁用直调 API 替代第二层应当在 UI 上执行的交互验收**。

### 原则 C：先探针、后操作（严禁盲写大脚本）

大多数 Playwright 卡死和反复失败，源于“没看清 DOM 和认证态就一口气写 300 行脚本”。强制拆成 4 个短步执行：

1. **Step 0 — 清理残留测试进程与认证探针（Clean & Auth Probe）**
   - **重跑前先清理老的测试进程**：每次启动或重跑测试前，先检查是否有上一轮残留的 Playwright、Chromium/Chrome headless、测试脚本（node/pw）或本任务拉起的临时前后端测试服务进程；确认并清理干净一切老的测试进程（注意不误杀 Paperclip 平台主进程及无关系统服务），防止旧浏览器锁、旧会话或端口占用影响新流程。
   - **认证探针**：先读前端源码（如 `axios` 拦截器 / `storage` 封装）确认 Token 的准确存储 Key 和嵌套路径，**严禁盲猜**。
   - 复用 `storageState` 前，必须用目标页面的**真实受保护 API** 探活（返回 HTTP 200 且非登录重定向）；绝不能只看 URL 或 `ISLOGIN` 布尔标记就认为已登录。
   - 若出现 401 / `Access forbidden` / 布尔标记为 true 但 `accessToken` 为空：清空旧认证缓存，走一次完整 UI/SSO 登录并重新保存；若重登仍失败，立刻归因为认证/环境问题并停止重试。

2. **Step 1 — 入口发现与 DOM 定位探针（Entry & DOM Probe）**
   - **先定入口再开浏览器（严禁盲点菜单）**：优先读取开发派单/交接中的入口坐标（页面路由、渲染前提如目标 Tab/数据状态、触发控件）或项目入口地图；若未提供，按 [references/entry-discovery.md](./references/entry-discovery.md) 从改动组件自底向上反查父页面 → 路由表 → `v-if`/权限/数据前提，**优先用 API 准备实体 ID 后 `page.goto` 直达目标页**（仅当 AC 明确测导航路径时才走菜单点击）。
   - 先跑一个 15–30 秒的短探针脚本：导航到目标页面 → 等待关键接口响应或核心容器可见 → **截图（不打马赛克）+ 打印当前 URL 与目标区域的可见 Tab/按钮/输入框/链接摘要**。
   - **先查看探针截图**，确认目标行、触发按钮、Dropdown/Modal 挂载方式与前置状态均符合预期后，再写正式交互脚本。

3. **Step 2 — 精准交互 + 网络串联（Action + Network Sync）**
   - 每次关键点击/提交，必须用 `Promise.all([page.waitForResponse(...), action])` 同步捕获对应 API 请求与响应，**同时**留存 UI 截图和脱敏 API 摘要。
   - 优先通过唯一测试前缀（如 `QA-<task>-<timestamp>`）搜索/过滤出目标数据，再定位操作，避免分页或列表顺序变化导致误点。

4. **Step 3 — 终态核验 + 失败四类分诊与无罪推定（Verify & Triage）**
   - 成功路径：验证 UI 终态 + API 业务返回 + 数据库/查询接口结果三者一致。
   - 失败路径：脚本 `catch` 中必须自动落盘**脱敏诊断包**（失败瞬间截图、当前 URL、console errors、4xx/5xx 网络摘要、目标 locator 命中数 `count`/可见性/遮罩与 `elementFromPoint` 拦截节点、点击前后请求记录）。
   - **“点不到”默认无罪推定（硬门槛）**：凡出现 `click/waitFor` 超时、找不到元素、被遮挡（`intercepts pointer events`）而根本未触发目标操作时，**默认先按 `ENV_BLOCKED` / `SCRIPT_ISSUE` / `DATA_OR_PERM` 排查，严禁直接判 `CODE_FAIL`**：
     1. **先查服务、网络与认证（`ENV_BLOCKED`）**：本地前后端健康检查、端口存活（防 `exit 143` / `ERR_CONNECTION_REFUSED`）、401/403 登录态失效；
     2. **再查定位器、遮罩与控件结构（`SCRIPT_ISSUE`）**：核对 `count`（`0` 还是 `>1` 双份 DOM）、是否被 Loading/Modal 遮罩挡住、是否误点隐藏原生 `<input>` / Portal 浮层或写错 i18n 文案；确认为脚本问题时，**QA 当轮对照源码与诊断包直接修改脚本并重跑（最多自修 2 次）**，超过 2 次仍卡住则如实标为 `SCRIPT_BLOCKED` 并附诊断包，绝不甩锅给开发；
     3. **三查数据前置与账号权限（`DATA_OR_PERM`）**：核对源码 `v-if` / 权限指令 / 实体前置状态是否未满足导致按钮合理隐藏；
     4. **最后才判开发缺陷（`CODE_FAIL`）**：必须同时证明服务健康、登录有效、前置条件满足，且通过截图 + 诊断 JSON + 前端/后端源码 `file:line` 坐实“本应渲染却未渲染、点击触发真实 JS `pageerror` 或真实错误接口行为”（注意区分预期内业务校验返回 `success=false` 与真正代码缺陷）。

---

## 10 条硬禁令（Anti-Flake & Anti-Hang）

1. **禁止用直接调后端 API 替代 UI 交互验收**：凡涉及前端入口/弹窗/按钮的验收，必须由真实浏览器操作触发前端请求；直接调 API 仅用于前置造数、探活或终态核验（测试数据可保留、无需额外清理）。
2. **禁止 `page.waitForTimeout(ms)` 硬等**：改用 Web-First 断言（`await expect(loc).toBeVisible()`）或 `page.waitForResponse()`。
3. **禁止用 `waitForLoadState('networkidle')` 当 SPA 就绪条件**：轮询/心跳/埋点会让 `networkidle` 永远等超时；改等关键业务接口返回或页面核心元素出现。
4. **禁止脆弱 CSS/XPath 路径**：禁止 `div > div:nth-child(4)`、动态哈希 class、无约束 `.nth(0)`；按 `getByRole` → `getByLabel` / `getByPlaceholder` → `getByTestId` → 容器内 `.filter({ hasText })` 顺序定位。
5. **禁止把 64-bit 长整型 ID 直接当 JS `Number` 使用**：像 `2130958306322309120` 这类 18–19 位 Snowflake ID 经 `JSON.parse` 会发生精度截断；必须从原始响应文本用正则/字符串提取或 `json-bigint` 保留字符串 ID。
6. **禁止无超时、无清理的脚本**：每个关键操作显式设置 `timeout`（如 `10_000`–`15_000ms`），设置全局 watchdog 超时，`finally` 中必须关闭 `context` 和 `browser`；重跑前必须检查并清理上一轮残留的 Playwright / 浏览器 / 临时测试进程。
7. **禁止在 Portal 弹窗/下拉菜单内用行容器子查询**：Ant Design / Element / MUI 的 Dropdown、Popover、Tooltip、Modal 默认挂载在 `document.body`，触发后必须在全局可见浮层中定位。
8. **禁止凭猜测写脚本（Token / 定位器 / 接口字段一律先看源码）**：查登录 Token 必须看登录返回后的存储与请求拦截器代码；查页面元素、路由、接口字段与错误码也必须基于实际源码核实后再写脚本。
9. **禁止把未核实的脚本/点击失败上报为产品缺陷**：`click` 或 `locator` 超时时必须先看诊断截图、`count`、`elementFromPoint` 遮挡信息并核对源码组件结构；确认为脚本问题必须当轮自修重跑（最多 2 次），修不通标 `SCRIPT_BLOCKED`，严禁未经举证直接判 `CODE_FAIL`。
10. **禁止泄露敏感凭据，但业务截图无需打马赛克**：日志、JSON、诊断包与上传附件一律剔除 `Authorization`、Cookie、`accessToken`、密码、`storageState.json` 原文和完整配置；**正常测试页面的回归截图无需打马赛克或涂黑**，页面上的测试/业务数据应保持清晰可见以便人工复核（仅避免在明文密码/密钥弹窗界面截图即可）。

---

## 按需查阅参考手册

写脚本遇到具体问题时，按需读取同目录 `references/`：

- **前端入口发现、源码自底向上反查路由/渲染前提与 15 秒入口探针**：读 [references/entry-discovery.md](./references/entry-discovery.md)
- **定位器、Ant Design / Vue / React 浮层、表格、Tooltip 与等待模板**：读 [references/locators-and-waits.md](./references/locators-and-waits.md)
- **SSO / IDM 登录态自愈、Token 源码核对、64-bit ID 安全处理与测试数据隔离**：读 [references/auth-and-spa-patterns.md](./references/auth-and-spa-patterns.md)
- **防卡死脚本骨架、失败自动诊断包与根因归类表**：读 [references/debugging-and-evidence.md](./references/debugging-and-evidence.md)
