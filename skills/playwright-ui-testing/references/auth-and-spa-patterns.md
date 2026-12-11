# 认证态自愈、长整型 ID 与测试数据隔离

## 1. 一切基于实际代码核实，严禁盲猜（登录 Token / 路由 / 接口）

当脚本需要复现登录、读取认证态、定位页面元素或调后端 API 时，**必须先读真实源码**：
1. **登录与 Token 存储**：先读登录提交与回调代码（看后端返回后前端具体怎么持久化）、`storageCache` / `cacheEnum` 和 `axios` 请求拦截器，确认：
   - Token 存储在 `localStorage`、`sessionStorage` 还是 `cookie`；
   - 是否经过封装或加密（如 `{ value: { accessToken: { token: "..." } }, expire: ... }`）；
   - 请求头是否需要附加租户/组织头（如 `TenantId`、`X-Tenant-Id`、`Company-Id`）。
2. **页面与接口事实**：查页面组件源码确认真实按钮/弹窗/菜单触发逻辑，查前端 API 文件与后端 Controller/Service 确认精确的 URL、请求体必填字段与返回结构。
3. **禁止凭猜测硬编码**（例如把 `.value.accessToken.token` 错写成 `.value`，或瞎猜接口路径、按钮文案、字段名）。

---

## 2. 认证健康探针与自动重登（防 401 / 脏缓存死循环）

`storageState` 在 SSO/IDM 环境下可能过期或被并发登录踢掉，有时甚至出现 `ISLOGIN=true` 但 `accessToken` 为空的半残状态。

```js
async function ensureAuthenticated(context, page, { baseUrl, probeApiUrl, doFreshLogin }) {
  // 1. 先用真实受保护接口探活（不信任仅靠 URL 或 ISLOGIN 标记）
  const probeOk = await page.evaluate(async (url) => {
    try {
      const res = await fetch(url, { credentials: 'include' });
      return res.status === 200;
    } catch {
      return false;
    }
  }, probeApiUrl).catch(() => false);

  if (probeOk) return { relogged: false };

  // 2. 探活失败：彻底清掉旧 Cookie 和 Storage，防止脏状态干扰重登
  await context.clearCookies();
  await page.goto(baseUrl, { waitUntil: 'domcontentloaded', timeout: 20000 });
  await page.evaluate(() => {
    try { localStorage.clear(); sessionStorage.clear(); } catch {}
  });

  // 3. 走一次完整登录并复检
  await doFreshLogin(page);
  const afterOk = await page.evaluate(async (url) => {
    const res = await fetch(url, { credentials: 'include' });
    return res.status === 200;
  }, probeApiUrl).catch(() => false);

  if (!afterOk) {
    throw new Error('AUTH_PROBE_FAILED_AFTER_FRESH_LOGIN');
  }
  return { relogged: true };
}
```

- **上限规则**：每次运行最多自动重登 **1 次**；若重登后仍 401 或跳回 `Access forbidden`，立即停止并归因为**认证/会话环境问题**，不要无限重试。

---

## 3. 64-bit Snowflake / 长整型 ID 精度保护（高危坑！）

JavaScript 的 `Number.MAX_SAFE_INTEGER` 只有 16 位（`9007199254740991`）。后端（.NET / Java / Go）返回 18–19 位 Snowflake ID（如 `2130958306322309120`）时，直接 `await response.json()` 会悄悄把末尾几位四舍五入，导致后续 `PUT/DELETE /{id}` 404 或删错数据！

**安全提取方法**（零依赖）：
```js
// 读取原始文本，把 16 位以上的 JSON 数值字段转为字符串后再 parse
function safeJsonParsePreserveBigInt(rawText) {
  const quoted = rawText.replace(/([:\[,]\s*)(\d{16,})(\s*[,}\]])/g, '$1"$2"$3');
  return JSON.parse(quoted);
}

const rawText = await resp.text();
const data = safeJsonParsePreserveBigInt(rawText);
// 此时 data.data.id 为精确字符串 "2130958306322309120"
```

---

## 4. 测试数据命名与隔离

- 每次运行生成唯一前缀：`const RUN_TAG = \`QA-\${ISSUE_ID}-\${Date.now()}\`;`
- 所有新建的 Task / Company / Contact / Deal 标题都带上 `RUN_TAG`，便于：
  1. 在 UI 搜索框中精准过滤出唯一记录（避免翻页或误删他人数据）；
  2. 在 DB 查询中用 `WHERE title LIKE 'QA-CRM21-%'` 精准比对前后状态；
  3. **测试数据默认保留、无需清理**：测试完成后无需额外删除测试数据，保留在测试环境中方便人类肉眼复核（仅当用例本身验证删除功能时执行删除操作；注意仍须按规范清理残留的 Playwright / 浏览器进程）。
