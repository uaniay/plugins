# 防卡死脚本骨架、进程清理、失败自动诊断与根因归类

## 0. 重跑前清理残留测试进程（强制）

上一轮 Playwright 脚本超时或异常退出后，常残留孤儿 `chromium` / `chrome`、`playwright` driver 或临时拉起的前后端测试服务，导致端口冲突、用户目录锁死或旧会话串扰。重跑前按以下步骤清理（仅清本测试相关进程，绝不误杀 Paperclip 平台主进程）：

```bash
# 1. 先检查当前残留的浏览器与 Playwright 测试进程
ps -ef | grep -E "chromium|chrome|playwright|vite|dotnet.*5019" | grep -v grep

# 2. 清理残留的 headless 浏览器与本任务临时测试进程（先 TERM 再必要时 KILL）
pkill -f "chromium.*--headless" 2>/dev/null || true
pkill -f "chrome.*--headless" 2>/dev/null || true
pkill -f "playwright" 2>/dev/null || true

# 3. 若本轮需要重启本地测试端口，先确认端口已释放再启动新流程
ss -ltnp | grep -E ":5019|:5173" || true
```

> 清理完成后再启动新的测试服务与 Playwright 脚本，确保新流程在干净进程环境下运行。

## 1. 防卡死脚本标准骨架

每个独立 Playwright 验收脚本都应具备：全局超时保护、console/network 监听、失败自动落盘脱敏诊断包、`finally` 必关浏览器。

```js
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const GLOBAL_TIMEOUT_MS = 120_000;
const OUT_DIR = process.env.QA_OUT_DIR || './evidence';
fs.mkdirSync(OUT_DIR, { recursive: true });

function redact(value) {
  return String(value || '')
    .replace(/(Bearer\s+)[A-Za-z0-9._-]+/gi, '$1***')
    .replace(/("?(?:password|token|accessToken|cookie|authorization|secret)"?\s*[:=]\s*"?)[^",;\s}]+/gi, '$1***');
}

async function run() {
  const timer = setTimeout(() => {
    console.error('[FATAL] Global script timeout reached');
    process.exit(124);
  }, GLOBAL_TIMEOUT_MS);

  const consoleErrors = [];
  const failedRequests = [];
  let browser;
  let page;

  try {
    browser = await chromium.launch({
      headless: true,
      args: ['--no-sandbox', '--disable-dev-shm-usage'],
    });
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    page = await context.newPage();
    page.setDefaultTimeout(15_000);
    page.setDefaultNavigationTimeout(25_000);

    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(redact(msg.text()).slice(0, 300));
    });
    page.on('pageerror', (err) => {
      consoleErrors.push('[pageerror] ' + redact(err.message).slice(0, 300));
    });
    page.on('response', (res) => {
      if (res.status() >= 400) {
        failedRequests.push({
          status: res.status(),
          method: res.request().method(),
          url: redact(res.url()).slice(0, 220),
        });
      }
    });

    // === 在此执行业务步骤 ===

  } catch (err) {
    // 失败自动留证：截图 + 诊断 JSON（绝不吞错）
    if (page && !page.isClosed()) {
      await page.screenshot({ path: path.join(OUT_DIR, 'failure-screenshot.png'), fullPage: true }).catch(() => {});
      const diag = {
        error: redact(err.stack || err.message),
        url: page.url(),
        title: await page.title().catch(() => ''),
        consoleErrors: consoleErrors.slice(-20),
        failedRequests: failedRequests.slice(-20),
        visibleButtons: await page.locator('button:visible').allInnerTexts().then((t) => t.slice(0, 30)).catch(() => []),
      };
      fs.writeFileSync(path.join(OUT_DIR, 'failure-diagnostic.json'), JSON.stringify(diag, null, 2));
    }
    throw err;
  } finally {
    clearTimeout(timer);
    if (browser) await browser.close().catch(() => {});
  }
}

run().catch((e) => {
  console.error(redact(e.message));
  process.exit(1);
});
```

---

## 2. 失败诊断与根因快速归类表

拿到 `failure-screenshot.png` + `failure-diagnostic.json` 后，按以下顺序判定原因（不要拍脑袋）：

| 观测信号 | 首选归类 | 必做动作 |
|---|---|---|
| `url` 跳回 `/login` 或截图出现 `Access forbidden`，且 `failedRequests` 有 `401/403` | **认证 / 会话 / 权限问题** | 检查 token 提取是否与前端源码一致；清缓存重登 1 次；仍 401 则回报认证阻塞 |
| 页面正常打开，但 `locator.waitFor` 超时，且 `visibleButtons` 显示按钮文案不同或菜单在 Portal 下 | **测试脚本 / 定位器问题** | 对照前端源码组件结构修正定位器后**立即重跑**，不得记为产品缺陷 |
| `failedRequests` 出现 `500` 或业务返回 `success=false` | **代码缺陷 / DB 迁移 / 数据问题** | 查后端日志异常堆栈 + DB 表结构 + 对应源码 `file:line`，在报告中写明具体原因 |
| `net::ERR_CONNECTION_REFUSED` / `ERR_TIMED_OUT` / `502/504` | **网络 / 运行时服务未就绪** | 核查前后端端口、代理配置、健康接口和外部依赖可达性 |
| 接口返回 200 但后续 `PUT/DELETE /{id}` 返回 404，且 ID 末尾为 `00` | **测试脚本 64-bit ID 精度丢失** | 改用 `safeJsonParsePreserveBigInt` 保留字符串 ID 后重跑 |

---

## 3. 交付证据与截图可见性约定

上传到 Paperclip 附件前必须确认：
- **截图无需打马赛克（重要）**：测试环境 UI 截图是面向人类的回归证据，页面上的业务/测试数据（如任务标题、状态、列表、弹窗、Tooltip 等）**必须保持原图清晰、对人类可见**，不要对页面截图打马赛克、模糊或涂黑（仅避免在展示明文密码/密钥的界面截图即可）。
- **禁止上传敏感凭据文件/字段**：`storageState.json`、完整 `appsettings*.json`、原始 HAR、含 `Authorization` / `Cookie` / `accessToken` / 密码的日志必须脱敏后再上传。
- **必须配对**：关键步骤原始清晰 PNG 截图 + 同一次操作的脱敏 API 请求/响应摘要 + DB 前后查询结果。
