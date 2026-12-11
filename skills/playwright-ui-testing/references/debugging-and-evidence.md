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

// 点击失败专用取证：核查命中数、可见/禁用态、遮罩层与中心点拦截元素
async function diagnoseClickTarget(page, locator, label = 'target') {
  const result = { label, count: 0, activeMasks: 0, sample: null, hitAtCenter: null };
  try {
    result.activeMasks = await page.locator('.el-loading-mask:visible, .ant-spin-spinning:visible, .el-overlay:visible').count().catch(() => 0);
    if (!locator) return result;
    result.count = await locator.count().catch(() => 0);
    if (result.count > 0) {
      const first = locator.first();
      const visible = await first.isVisible().catch(() => false);
      const enabled = await first.isEnabled().catch(() => false);
      const box = await first.boundingBox().catch(() => null);
      const text = await first.innerText().then((t) => t.trim().slice(0, 80)).catch(() => '');
      result.sample = { visible, enabled, text, box };
      if (box && box.width > 0 && box.height > 0) {
        const cx = box.x + box.width / 2;
        const cy = box.y + box.height / 2;
        result.hitAtCenter = await page.evaluate(({ x, y }) => {
          const el = document.elementFromPoint(x, y);
          if (!el) return null;
          return {
            tag: el.tagName.toLowerCase(),
            id: el.id || '',
            className: String(el.className || '').slice(0, 120),
            role: el.getAttribute('role') || '',
            text: (el.innerText || '').trim().slice(0, 80),
          };
        }, { x: cx, y: cy }).catch(() => null);
      }
    }
  } catch (e) {
    result.diagnoseError = redact(e.message);
  }
  return result;
}

async function run() {
  const timer = setTimeout(() => {
    console.error('[FATAL] Global script timeout reached');
    process.exit(124);
  }, GLOBAL_TIMEOUT_MS);

  const consoleErrors = [];
  const failedRequests = [];
  const recentRequests = [];
  let lastTargetLocator = null;
  let lastTargetLabel = '';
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
      const entry = {
        status: res.status(),
        method: res.request().method(),
        url: redact(res.url()).slice(0, 220),
      };
      if (res.request().resourceType() === 'xhr' || res.request().resourceType() === 'fetch') {
        recentRequests.push(entry);
        if (recentRequests.length > 30) recentRequests.shift();
      }
      if (res.status() >= 400) {
        failedRequests.push(entry);
      }
    });

    // === 在此执行业务步骤（关键点击前记录 lastTargetLocator / lastTargetLabel）===

  } catch (err) {
    // 失败自动留证：截图 + 诊断 JSON（绝不吞错）
    if (page && !page.isClosed()) {
      await page.screenshot({ path: path.join(OUT_DIR, 'failure-screenshot.png'), fullPage: true }).catch(() => {});
      const clickDiagnosis = await diagnoseClickTarget(page, lastTargetLocator, lastTargetLabel);
      const diag = {
        error: redact(err.stack || err.message),
        url: page.url(),
        title: await page.title().catch(() => ''),
        clickDiagnosis,
        consoleErrors: consoleErrors.slice(-20),
        failedRequests: failedRequests.slice(-20),
        recentRequests: recentRequests.slice(-15),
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

## 2. 点击与执行失败的 4 类根因分诊表（严禁把脚本/环境问题误判为代码缺陷）

拿到 `failure-screenshot.png` + `failure-diagnostic.json` 后，**必须按以下顺序逐项排除（“点不到”默认先怀疑环境/脚本/数据前提，不直接判 `CODE_FAIL`）**：

| 观测信号 | 首选归类 | 必做动作 |
|---|---|---|
| `net::ERR_CONNECTION_REFUSED` / `ERR_TIMED_OUT` / `502/504` / 临时服务退出 | **`ENV_BLOCKED`（运行环境/服务）** | 核查前后端端口、代理配置、健康接口与依赖服务；重跑前清理残留进程 |
| `url` 跳回 `/login` 或截图出现 `Access forbidden`，且 `failedRequests` 有 `401/403` | **`ENV_BLOCKED`（认证/会话）** | 检查 token 提取是否与前端源码一致；清缓存重登 1 次；仍 401 则回报认证阻塞 |
| `clickDiagnosis.count === 0`，但截图显示页面正常且按钮存在（只是文案/i18n/Portal/容器作用域写错） | **`SCRIPT_ISSUE`（脚本定位器）** | 对照前端源码 + 截图 + `visibleButtons` 修正定位器，**当轮自修重跑（最多 2 次）**，严禁记为产品缺陷 |
| `clickDiagnosis.count > 1`（如固定列双份 DOM）或 `hitAtCenter` 显示被 Loading/Overlay/表头挡住、或 `intercepts pointer events` / 点了隐藏原生 `<input>` | **`SCRIPT_ISSUE`（脚本写法/等待）** | 加 `waitUiSettled()`、限定可见容器或改点包装壳，**当轮自修重跑（最多 2 次）**；2 次仍不通标 `SCRIPT_BLOCKED` |
| 接口返回 200 但后续 `PUT/DELETE /{id}` 返回 404，且 ID 末尾为 `00` | **`SCRIPT_ISSUE`（64-bit ID 截断）** | 改用 `safeJsonParsePreserveBigInt` 保留字符串 ID 后当轮重跑 |
| `clickDiagnosis.count === 0` 或 `enabled === false`，且查前端源码确认受 `v-if` / 权限指令 / 业务前置状态控制，当前测试数据或账号未满足条件 | **`DATA_OR_PERM`（前置数据/权限）** | 补齐测试数据状态或切换符合条件的账号；若环境能力清单明确不具备该权限则归类 `ENV_OUT_OF_SCOPE` |
| 已确认服务健康、认证有效、前置条件满足，但：① 截图肉眼可见页面崩溃/核心控件按源码本该渲染却未渲染，且伴有 `pageerror`；或 ② 点击已真实发出目标请求（见 `recentRequests`）但后端返回 500 或**非预期**业务失败 | **`CODE_FAIL`（真实代码缺陷）** | 查前后端源码 `file:line` + 后端日志堆栈 + DB 状态；**注意**：若接口返回 `success=false` 属于源码设计的预期业务校验（如重复提交/非法参数校验用例），不得误判为缺陷 |

> **`CODE_FAIL` 硬举证红线**：凡是脚本在 `click()` / `waitFor()` 阶段超时而**未发出目标业务请求**的失败，报告中若要判定为 `CODE_FAIL`，必须同时给出：① 失败清晰截图、② `clickDiagnosis` 诊断 JSON、③ 对应前端源码 `file:line` 证明“在当前数据与权限下该控件本应可见可点却因代码 Bug 未渲染或抛 JS 异常”。缺少任一项一律不得判 `CODE_FAIL`。

---

## 3. 交付证据与截图可见性约定

上传到 Paperclip 附件前必须确认：
- **截图无需打马赛克（重要）**：测试环境 UI 截图是面向人类的回归证据，页面上的业务/测试数据（如任务标题、状态、列表、弹窗、Tooltip 等）**必须保持原图清晰、对人类可见**，不要对页面截图打马赛克、模糊或涂黑（仅避免在展示明文密码/密钥的界面截图即可）。
- **禁止上传敏感凭据文件/字段**：`storageState.json`、完整 `appsettings*.json`、原始 HAR、含 `Authorization` / `Cookie` / `accessToken` / 密码的日志必须脱敏后再上传。
- **必须配对**：关键步骤原始清晰 PNG 截图 + 同一次操作的脱敏 API 请求/响应摘要 + DB 前后查询结果。
