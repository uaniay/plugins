# `.devloop/` 生成模板参考

> 由 `devloop-init` Skill 在 Step 3 按需加载。所有占位符 `<...>` 必须替换为当前仓库真实扫描出的内容，禁止留空模板或臆造内容。

---

## 1. 根目录 `AGENTS.md` 模板

```markdown
# AGENTS.md — <Project Name> Agent 总入口

> **任何 AI Agent 开始任务前，请先阅读 [`.devloop/README.md`](.devloop/README.md)。**

先用索引定位，再仅阅读当前角色、阶段与任务涉及的章节及必要引用，不要求通读 `.devloop/`。项目结构以真实源码地图为入口。

`.devloop/README.md` 是本仓库唯一的**递归总目录与 6 阶段全流程入口**，包含：
- 项目结构、核心业务模块、启动入口与权威文档索引
- 基于本仓真实依赖清单检索的全量技术栈清册（含加密、ORM、迁移、任务/MQ 及官方文档链接）
- 需求分析 → Plan/架构设计 → 开发 → 自动化测试 → 启动实测与留证 → 提交代码和 PR 的门禁与模板

## 常用命令速查
- 还原/安装、编译、启动服务（含端口/健康检查）、运行单测、迁移、格式化/Lint 命令（全部从本仓真实提取）。

## 强制红线与扫描边界
- **扫描边界（防噪音）**：优先读 `.devloop/`、业务本体/领域词典、架构规范与源码；**默认不要扫描 `docs/`**（历史过程文档）、锁文件与超大自动生成文件，除非用户明确指定。
- **本仓核心工程红线**：列出本仓最重要的 3~5 条不可违背规则（如 ORM/迁移/安全/多租户/提交规范）。
```

---

## 2. `.devloop/README.md` 骨架

必须包含以下 5 个一级分节：

1. **一、递归目录树（按需 1 跳直达）**：以缩进树列出 `.devloop/` 下所有文件及其 `#anchor` 二级目录，让 Agent 一次定位到具体章节。
2. **二、8 类高频信息速查表**：
   - 项目结构与分层（页面、组件、布局、路由、状态、API Client 等职责定位）
   - 业务本体 / 领域词典（如有）
   - 业务模块与代码地图
   - 技术说明与框架清册（含加密/核心包与官方文档）
   - 高频实操手册（`knowledge/03-guides/`）
   - 项目启动入口在哪
   - 如何启动前后端
   - 测试配置与测试账号在哪
3. **三、全流程 6 阶段路由与硬门禁**（表格：阶段 / 必读文档 / 必须产出 / 进入下一阶段的硬门禁）：
   - 1. 需求分析
   - 2. Plan & 架构设计
   - 3. 开发实现
   - 4. 自动化测试
   - 5. 启动实测 & 留证（含 `TEST-REPORT.md`、操作前后截图、脱敏日志）
   - 6. 提交代码 & PR（含代码自检与 PR 模板）
4. **四、上下文扫描策略（聚焦业务与代码，避免噪音）**：明确列出「优先读」「按需精读」「默认忽略（含 `docs/`）」。
5. **五、维护约定**：单一事实来源、Skill frontmatter 规范、无凭据红线、Review 踩坑回写机制。

速查表与阶段路由链接到实际章节：需求分析定位业务模块与页面入口；开发/审查定位相关目录、组件边界、路由注册与数据链；测试定位目标页面/API 及运行留证说明。不把“必读文档”理解为每个阶段通读全部文档。

---

## 3. `.devloop/<repo-slug>-devloop/SKILL.md` 骨架

```markdown
---
name: <repo-slug>-devloop
description: >
  Use when starting ANY task in <repo-name> — requirements analysis, planning/architecture,
  implementation, automated/live testing, evidence collection, or PR delivery. Acts as the
  master router to .devloop/README.md, .devloop/knowledge/, and project-specific skills.
  Don't use for repositories outside <repo-name>.
---
```
正文简明列出 5~6 个阶段的按需阅读路径与扫描边界（控制在 25 行以内）。

---

## 4. `.devloop/knowledge/` 四份核心文档要求

- **`01-project-overview.md`**：
  1. 项目简介与分层依赖图（ASCII）
  2. 工程/包目录地图：精简源码目录树与「职责 | 实际目录/文件 | 代表入口 | 修改时联动位置」表。前端按实际项目标出页面、布局、路由、共享/业务组件、状态、Hook/Composable、API Client、类型、样式/资源和测试；后端按实际分层整理。只保留存在的类别，不凭 `components`、`views` 等目录名推测用途。
  3. 核心业务模块（模块 → 路由/入口 → 核心 Service）与外部系统集成表
  4. 项目启动入口与关键锚点（带相对链接）
  5. 高频开发铁律（从现有规则/源码提炼，每条写清「必须做法」与「原因/常见坑」）
  6. 业务与代码事实源索引（含默认忽略目录清单）
  7. 前端存在时，给出代表性「URL/路由 → 页面/布局 → 组件 → 状态/Hook → API Client」链路及源码链接，注明公共组件与模块私有组件边界、新增页面/路由的实际注册点；菜单/权限守卫/懒加载/文件路由按实际情况记录。前端路由与后端 API 分开描述，无法确认的动态路径说明限制。大型地图可拆为专项指南并在此索引，不重复维护。
- **`02-tech-stack.md`**：
  - 按「运行时与 Web 框架 / 数据访问与迁移 / 加密与安全 / 配置日志与治理 / 后台任务与 MQ / 邮件与通知 / 文档模板存储 / 测试框架」分类列表。
  - 每行必须含：**包名或组件 | 精确版本 | 本仓实际用途/文件锚点 | 官方文档 URL**。
- **`03-guides/*.md`**（2~4 份）：
  - 每份控制在 80~180 行，结构为：**常用语法/命令速查 + 本仓真实用法与已知踩坑 + 官方文档引导链接**。
- **`04-run-test-deliver.md`**：
  1. 后端启动方式（精确命令、端口、健康检查、Swagger）
  2. 前端启动与联调方式（精确命令与环境对照表；若为纯前端或纯后端则据实写明）
  3. 测试配置地图（文件路径 + 是否入库 + 用途，零凭据）
  4. 自动化测试与格式/Lint 门禁命令
  5. 启动实测与 `TEST-REPORT.md` 证据留存模板（含 AC 核对表、截图/脱敏日志/测试数据清理）
  6. 提交代码与 PR 交付（自检清单、分支/Commit 约定、PR 描述模板）

---

## 5. 跨平台相对链接校验脚本参考

### Windows (PowerShell)
```powershell
$files = @('AGENTS.md') + (Get-ChildItem -Path '.devloop' -Recurse -Filter '*.md' | ForEach-Object { $_.FullName })
$broken = @()
foreach ($f in $files) {
  $full = (Resolve-Path $f).Path; $dir = Split-Path $full -Parent
  $content = Get-Content $full -Raw
  foreach ($m in [regex]::Matches($content, '\[[^\]]+\]\(([^)#]+)(?:#[^)]+)?\)')) {
    $t = $m.Groups[1].Value.Trim()
    if ($t -match '^(https?://|mailto:|#)') { continue }
    if (-not (Test-Path (Join-Path $dir $t))) { $broken += "$full -> $t" }
  }
}
Write-Output "Checked files: $($files.Count), Broken links: $($broken.Count)"
$broken | ForEach-Object { Write-Output "BROKEN: $_" }
```

### macOS / Linux (Python 3)
```bash
python3 -c '
import pathlib, re
files = [pathlib.Path("AGENTS.md")] + list(pathlib.Path(".devloop").rglob("*.md"))
broken = []
for f in files:
    if not f.exists(): continue
    for m in re.finditer(r"\[[^\]]+\]\(([^)#]+)(?:#[^)]+)?\)", f.read_text(encoding="utf-8")):
        t = m.group(1).strip()
        if re.match(r"^(https?://|mailto:|#)", t): continue
        if not (f.parent / t).resolve().exists():
            broken.append(f"{f} -> {t}")
print(f"Checked files: {len(files)}, Broken links: {len(broken)}")
for b in broken: print("BROKEN:", b)
'
```
