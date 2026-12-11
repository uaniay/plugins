# 前端入口发现与源码反查指南（Entry Discovery）

当 QA 需要编写 Playwright 点击/截图脚本，但不确定“某个功能在页面哪里点进去、按钮在哪个 Tab 下、需要什么数据状态才渲染”时，**严禁靠猜或从首页盲目乱点菜单**。按本指南用“交接坐标 → 源码自底向上反查 → 15 秒入口探针 + 看图确认”三步确定精确入口。

---

## 1. 先查上游交接与入口地图（0 秒命中）

动手搜源码前，先检查两个现成来源：
1. **开发派单 / 任务交接说明**：检查其中是否已写明每个 UI 验收场景的 **页面路由/菜单路径、渲染前提（如目标 Tab / 数据状态）、触发控件位置**。
2. **项目级入口地图（如有）**：检查目标代码仓是否存在 `.devloop/knowledge/ui-entry-map.md` 或类似路由索引文档；若存在，优先按其路径核对源码。

---

## 2. 源码自底向上 4 步反查（Bottom-Up Source Reverse-Tracing）

你持有完整前端源码，按 **“改动组件 → 宿主页面 → 路由表 URL → 渲染前提与触发控件”** 逆向反查，通常 1–2 分钟就能拿到 100% 准确的入口坐标。

### Step 1：锁定改动组件 / API 调用点
从本轮 `git diff --name-only`、PR 变更列表或任务说明，找到被测功能的实际前端组件文件或 API 方法名（例如 `StageDeleteModal.vue`、`AccountDetailDrawer.tsx`、`deleteStageApi`）。

```bash
# 示例：看本次变更涉及哪些前端文件
git diff --name-only <base-sha>..HEAD -- 'src/' 'frontend/' 'ui/'
```

### Step 2：向上反查引用它的父组件 / 宿主页面
用 `rg` 搜索组件名、导入路径或 API 方法名，一层层找到最终挂载的页面级组件（通常位于 `views/`、`pages/`、`modules/`）。

```bash
# 示例：反查谁引用了 StageDeleteModal
rg -n "StageDeleteModal|stage-delete-modal" src/
```

### Step 3：反查路由表，拿到完整 URL 与参数
搜索宿主页面组件名在路由配置文件（`router/`、`routes.ts`、`routes.js`、`App.tsx`、菜单配置等）中的注册位置，记录：
- 完整路径模板（含父路由前缀、动态参数 `:id`、query 参数如 `?tab=activity`）
- 所属菜单层级名称与路由 `meta.permission` / `meta.roles`

```bash
# 示例：在路由与菜单配置中反查宿主页面
rg -n "PipelineDetail|pipeline-detail" src/router/ src/routes/ src/config/
```

> **动态路由提示**：若前端菜单/路由由后端权限接口动态下发（静态路由表里搜不到），继续搜索前端 `permission` / `menu` Store 或登录后的菜单接口响应，直接从真实响应中确认 `path` 和 `component` 映射。

### Step 4：核对渲染前提（最常见“找不到按钮”的根因）
打开宿主页面中渲染目标组件/按钮的源码行，逐项核实以下 4 点：
1. **条件渲染**：是否有 `v-if` / `v-show` / `{condition && <Button />}` / `activeTab === 'xxx'`？
2. **权限控制**：是否受 `v-permission` / `hasPermission(...)` / 角色判断限制？当前测试账号是否具备该权限？
3. **数据前置状态**：是否要求目标记录处于特定状态（如未归档、已关联联系人、至少有 1 条明细）才展示该按钮或操作列？
4. **真实触发形态**：是页面直接可见的按钮，还是需先 **hover 行容器**、先点 **`...` 更多菜单**、先切 **Tab**、或先点开 **抽屉/详情页** 才挂载？

---

## 3. 直达 URL 优先原则（避免无意义的脆弱菜单点击）

拿到精确路由模板后：
- **默认直达**：先在第一层 API 阶段查询或创建目标测试数据拿到实体 ID，然后直接 `await page.goto(`${BASE_URL}/deals/detail/${dealId}?tab=stages`)` 进入目标页。这样可以跳过折叠侧边栏、多级菜单悬停、列表分页查找等与被测功能无关的脆弱步骤。
- **何时必须走菜单导航**：仅当需求/AC 明确要求验证“从左侧菜单进入该页面”“列表点击跳转到详情”或“菜单权限显隐”本身时，才编写菜单导航步骤。

---

## 4. 15 秒入口探针 + 视觉看图确认（写正式脚本前必做）

定位到目标 URL 和前提条件后，**不要直接写 200 行完整交互脚本**。先跑一个 15 秒内的只读入口探针，确认真实页面与源码预期一致：

```js
// entry-probe.mjs —— 15 秒入口探针模板（只读定位 + 截图留证）
import { chromium } from 'playwright';

const TARGET_URL = process.env.TARGET_URL;
const STORAGE_STATE = process.env.STORAGE_STATE;

const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({
  storageState: STORAGE_STATE,
  viewport: { width: 1440, height: 900 },
});
const page = await context.newPage();

try {
  await page.goto(TARGET_URL, { waitUntil: 'domcontentloaded', timeout: 15_000 });
  // 等待核心内容区出现（按实际源码替换为业务容器或关键文本，禁止用 networkidle）
  await page.locator('main, .ant-layout-content, #app').first().waitFor({ state: 'visible', timeout: 10_000 });

  const summary = await page.evaluate(() => {
    const isVisible = (el) => {
      const s = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      return s.display !== 'none' && s.visibility !== 'hidden' && r.width > 0 && r.height > 0;
    };
    const pick = (sel) =>
      Array.from(document.querySelectorAll(sel))
        .filter(isVisible)
        .map((el) => ({
          tag: el.tagName.toLowerCase(),
          role: el.getAttribute('role') || '',
          text: (el.innerText || el.getAttribute('aria-label') || '').trim().slice(0, 80),
          testId: el.getAttribute('data-testid') || '',
        }))
        .filter((x) => x.text || x.testId)
        .slice(0, 40);

    return {
      url: location.href,
      title: document.title,
      tabs: pick('[role="tab"], .ant-tabs-tab, .el-tabs__item'),
      buttons: pick('button, [role="button"]'),
      links: pick('a[href]'),
    };
  });

  console.log(JSON.stringify(summary, null, 2));
  // 回归证据截图无需打马赛克，保留真实界面文本供人工与 Agent 核对
  await page.screenshot({ path: 'entry-probe.png', fullPage: true });
} finally {
  await context.close();
  await browser.close();
}
```

**探针后必做动作**：
1. 核对 `summary.url` 是否被重定向到登录页或 403/404 页。
2. **查看 `entry-probe.png` 截图**：确认目标 Tab、操作按钮、表格行或触发入口肉眼可见且未被遮罩/折叠；若按钮被收进 `...` 更多菜单或需要 hover，才按源码结构补充 hover/展开动作。
3. 若页面中有多个同名按钮（如列表中每行都有“删除”或弹窗与页面都有“保存”），记下其父容器作用域（`dialog`、`tr`、`tabpanel`），正式脚本中严禁无约束 `.nth(0)`。

---

## 5. 可选沉淀：维护项目入口地图

当同一业务项目反复进行 UI 回归时，可将已核实的高频模块入口沉淀到目标仓库的 `.devloop/knowledge/ui-entry-map.md`（纯结构化文档，**严禁写入账号密码、Token 或 Cookie**），格式示例：

```markdown
| 模块 / 功能 | 菜单路径 | 直达 URL 模板 | 关键渲染前提 | 关键源码文件 |
| --- | --- | --- | --- | --- |
| 商机阶段管理 | CRM -> 商机详情 -> 阶段 Tab | `/crm/deals/:id?tab=stage` | 需已创建商机且非已关闭状态 | `src/views/deal/StagePanel.vue` |
```
