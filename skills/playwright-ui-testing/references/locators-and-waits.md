# 定位器、中后台组件与异步等待模式

## 1. 定位器优先级（从最稳到兜底）

1. **语义角色（首选）**：`page.getByRole('button', { name: 'Delete' })`、`getByRole('dialog')`、`getByRole('menuitem', { name: /Delete/i })`
2. **表单语义**：`page.getByLabel('Due Date')`、`page.getByPlaceholder('Search...')`
3. **测试专用属性**：`page.getByTestId('task-delete-btn')`
4. **行/卡片范围限定（防误点关键）**：
   ```js
   const row = page.locator('tr, [role="row"]').filter({ hasText: uniqueTitle }).first();
   await row.waitFor({ state: 'visible', timeout: 15000 });
   ```
5. **兜底属性**：`[aria-label="..."]`、图标组件稳定类名（必须先从前端源码确认，不靠肉眼猜）。

> **Strict Mode 原则**：定位器命中多个元素时，不要随便 `.first()` 掩盖问题，先用唯一测试标题或父容器缩窄范围。

---

## 2. 中后台 SPA 高频组件实战模板（Ant Design / Ant Design Vue / Element / MUI）

### A. 表格行 / 卡片内的 Hover 按钮与 Portal 下拉菜单
Ant Design / Element 的 Dropdown 默认渲染在 `<body>` 底部，**不是 `<tr>` 的子节点**！

```js
// 1. 先定位唯一业务行并 hover（有些操作按钮仅 hover 显现）
const row = page.locator('tr').filter({ hasText: uniqueTitle }).first();
await row.scrollIntoViewIfNeeded();
await row.hover();

// 2. 点击行内“更多 / 删除”触发器
const trigger = row.locator('button[aria-label="more"], .anticon-ellipsis, [data-testid="row-actions"]').first();
await trigger.click({ timeout: 10000 });

// 3. 在全局可见的 Portal 浮层里找菜单项（绝不在 row 内找！）
const visibleMenu = page.locator('.ant-dropdown:not(.ant-dropdown-hidden), [role="menu"]:visible').last();
await visibleMenu.waitFor({ state: 'visible', timeout: 10000 });
await visibleMenu.getByText(/Delete|删除/i).click();
```

### B. Tooltip 内容验证
Tooltip 同样挂载在 `<body>` 的 Portal 中，且有进入延迟：

```js
const icon = row.locator('[aria-label*="recurring" i], .anticon-retweet, svg').first();
await icon.hover();
const tooltip = page.locator('[role="tooltip"], .ant-tooltip:not(.ant-tooltip-hidden)').last();
await tooltip.waitFor({ state: 'visible', timeout: 8000 });
const tooltipText = (await tooltip.innerText()).trim();
```

### C. 确认弹窗（Modal / Dialog）与单选 Scope（如 Single / Future）
```js
const dialog = page.locator('[role="dialog"], .ant-modal-content:visible').last();
await dialog.waitFor({ state: 'visible', timeout: 10000 });

// 选择 scope（优先按 label / radio 文本）
await dialog.getByText(/This and following|Future|未来/i).click();

// 串联点击确认按钮与后端 DELETE/POST 响应
const [resp] = await Promise.all([
  page.waitForResponse(
    (r) => r.url().includes('/crm/tasks') && ['DELETE', 'POST', 'PUT'].includes(r.request().method()),
    { timeout: 15000 }
  ),
  dialog.getByRole('button', { name: /OK|Confirm|Delete|确认|删除/i }).click(),
]);
```

### D. 搜索框过滤与防抖等待
不要 `fill()` 后立刻去读表格（前端通常有 300–500ms 防抖 + 请求耗时）：

```js
const searchInput = page.getByPlaceholder(/Search|搜索/i).first();
await Promise.all([
  page.waitForResponse((r) => r.url().includes('/tasks') && r.status() === 200, { timeout: 15000 }),
  (async () => {
    await searchInput.fill(uniqueTitle);
    await searchInput.press('Enter');
  })(),
]);
```

### E. 分段列表 / 虚拟滚动（Pipeline Segmented List）
- 列表项可能不在首屏 DOM：先尝试搜索/筛选；若无搜索框，对滚动容器分步 `evaluate(el => el.scrollTop += 600)` 并循环检测目标 `uniqueTitle` 是否出现（带最大步数上限如 20 步，防止死循环）。

---

### F. 等待 Loading 遮罩消失 & 避免强点隐藏原生 `<input>`（防“点不到”高频坑）
Element Plus / Ant Design 在异步加载时常覆盖半透明遮罩（`.el-loading-mask` / `.ant-spin-spinning`），且 Checkbox / Radio 的原生 `<input>` 往往是 `opacity: 0` 隐藏态，直接 `.click()` 极易超时：

```js
// 1. 关键点击前先等全局/弹窗内 Loading 遮罩消失
async function waitUiSettled(scope, timeout = 12000) {
  const masks = scope.locator('.el-loading-mask:visible, .ant-spin-spinning:visible');
  if (await masks.count().catch(() => 0)) {
    await masks.first().waitFor({ state: 'hidden', timeout }).catch(() => {});
  }
}

// 2. 勾选 Element Plus / Ant Design 表格复选框：点可见包装壳，不硬点隐藏 input
await waitUiSettled(dialog);
const checkboxShell = row.locator('label.el-checkbox, .el-checkbox__inner, .ant-checkbox-wrapper').first();
await checkboxShell.scrollIntoViewIfNeeded();
await checkboxShell.click({ timeout: 10000 });
```

---

### G. 源码 vs 运行时 DOM 常见差异排雷 & `trial` 试点击预检

只读 Vue/React 模板源码仍容易踩以下 4 类“源码≠真实 DOM”差异，写脚本前必须对照探针核实：

| 源码写法 | 运行时真实 DOM 常见坑 | 正确定位方式 |
|---|---|---|
| `{{ $t('crm.btn.delete') }}` | 源码是 i18n Key，页面实际渲染可能是中文或英文，且按钮文字可能含图标空格 | 查对应语言包 + 探针打印 `innerText`，优先用正则 `/Delete\|删除/i` 或 `data-testid` |
| `<el-table-column fixed="right">` | Element/AntD 固定列会在主表与固定层各渲染一份 DOM（`count === 2`），直接点容易命中被隐藏的那份 | 限定 `.el-table__fixed-right` / 可见行容器，或过滤 `:visible` 确保 `count === 1` |
| `<el-checkbox>` / `<a-radio>` / `<el-switch>` | 原生 `<input>` 被 `opacity: 0` 或 `0x0` 隐藏，点 `input` 必超时 | 点可见包装壳（`label.el-checkbox` / `.ant-checkbox-wrapper`），并用 `isChecked()` 核验结果 |
| `<el-dropdown>` / `<a-popover>` / `<a-modal>` | 浮层挂在 `document.body` Portal，不在触发按钮父节点下 | 点击触发器后，从全局可见浮层容器（`[role="menu"]:visible` / `[role="dialog"]:visible`）定位 |

**复杂点击前可用 `click({ trial: true })` 做无副作用预检**（只校验可见、稳定、未被遮挡、可接收指针事件，不真正触发提交）：
```js
await expect(targetBtn).toHaveCount(1, { timeout: 10000 });
await targetBtn.click({ trial: true, timeout: 5000 }); // 预检通过再正式串联接口点击
```

---

## 3. 等待策略速查

| 场景 | 正确写法 | 禁止写法 |
|---|---|---|
| 点击保存/删除后等接口 | `Promise.all([page.waitForResponse(...), btn.click()])` | `btn.click(); await page.waitForTimeout(3000);` |
| 页面导航后等加载完成 | `await page.goto(url, { waitUntil: 'domcontentloaded' })` + 等关键 API 或元素可见 | `waitUntil: 'networkidle'` |
| 等元素出现/消失 | `await loc.waitFor({ state: 'visible' \| 'hidden', timeout: 15000 })` | `if (await loc.isVisible())` 一次性判断 |
| 等列表刷新 | 等列表 API 返回 200 后再用 `waitFor` 确认新文本出现或旧文本消失 | 盲 sleep |
