---
name: devloop-init
description: >
  Use when the user asks to initialize, bootstrap, create, or optimize `.devloop/`
  and `AGENTS.md` in any codebase so AI agents can run the full development lifecycle
  (requirements -> plan/architecture -> implementation -> automated tests -> live run &
  evidence -> commit & PR) and quickly discover business context, code structure,
  real tech stack (down to encryption/ORM/email/MQ packages with official doc URLs),
  startup commands, test configs, and PR gates.
  Don't use for routine feature coding inside a repo that already has an up-to-date `.devloop/`.
---

# devloop-init — 项目 `.devloop/` 全流程开发目录初始化与重构 Skill

本 Skill 用于在**任意代码仓库**中，基于真实源码与依赖清单，一键初始化或重构 `.devloop/` 目录与根入口 `AGENTS.md`，使任何 AI Agent（Antigravity / Claude Code / Cursor / Kiro / Codex / Paperclip）都能在 1–2 跳内看懂业务与代码，并按统一门禁跑完开发全流程。

---

## 一、核心原则（严格遵守）

1. **100% 基于本仓真实扫描，严禁臆造**：
   - 每一个框架版本、包名（大到运行时，小到加密/邮件/ORM/迁移/MQ/测试）、启动命令、端口、健康检查路径、配置文件路径，都必须从当前仓库文件实测读取。
   - 若某项信息（如独立前端仓库、测试账号、远端环境地址）不在当前仓库内，明确标注「待补充」或指向对应外部入口，绝不编造。
2. **聚焦「业务 + 代码」，显式屏蔽噪音目录**：
   - **优先扫描**：依赖清单、启动入口、目录结构、核心业务模块/路由/Service/Entity、外部 Client、后台任务、配置模板、测试工程，以及仓内已有的权威开发文档（`ontology/`、`CONTEXT.md`、`CLAUDE.md`、`.cursorrules`、`.kiro/steering/`、`.kiro/skills/`、`.planning/codebase/`）。
   - **默认忽略（不扫描，且写入生成文档的忽略清单）**：`docs/`（历史过程文档，除非用户显式指定）、`node_modules/`、`bin/`、`obj/`、`dist/`、`build/`、`.venv/`、`vendor/`、`logs/`、锁文件（`package-lock.json`/`pnpm-lock.yaml`/`yarn.lock`）以及超大自动生成文件（如 `Migrations/*.Designer.cs`、`*ModelSnapshot.cs`）。
3. **单一事实来源（索引而非复制）**：
   - 若仓库已存在 `CONTEXT.md`、`CLAUDE.md`、`ontology/`、`.kiro/steering/`、`.planning/codebase/` 或已有 `.devloop/*` 专项 Skill，**只做索引和关键铁律提炼，不全文搬运，不破坏已有 Skill**。
4. **安全红线**：
   - 严禁把真实密码、API Key、Token、数据库连接串或未脱敏凭据写入 `.devloop/` 或 `AGENTS.md`。配置文件只列路径与用途。

---

## 二、标准执行流程（5 步）

### Step 1：探测仓库类型与现有资产
并行检查仓库根目录与关键目录，识别：
- **语言与工程形态**：.NET (`*.sln`, `*.csproj`) / Node (`package.json`, `pnpm-workspace.yaml`) / Python (`pyproject.toml`, `requirements.txt`) / Go (`go.mod`) / Java (`pom.xml`, `build.gradle*`) / Rust (`Cargo.toml`) / 前后端混合或纯后端。
- **已有 AI/开发上下文**：`AGENTS.md`、`CLAUDE.md`、`.cursorrules`、`.devloop/`、`CONTEXT.md`、`ontology/`、`.kiro/`、`.planning/codebase/`。
- **当前分支与工作区状态**：确认所有要引用的文件路径在当前分支真实存在。

### Step 2：真实检索技术栈、业务模块与启动配置
按需精准读取（不要全仓盲扫）：
1. **依赖清单全量提取**：扫描全部项目清单文件（如全部 `.csproj` 或 `package.json` / `go.mod` / `pyproject.toml`），按类别归纳：
   - 运行时与 Web 框架
   - 数据访问、ORM、缓存与迁移工具
   - **加密与安全**（认证/授权、字段加密、哈希、JWT/OAuth2、防注入/文件消毒）
   - 配置中心、日志与服务治理
   - 后台任务与消息队列
   - 邮件、通知与外部通信
   - 文档/模板/存储/规则引擎等专项包
   - 测试框架与断言/Mock 库
   - 为每类关键技术附上**权威官方文档 URL**，便于 AI 在开发时按需查询。
2. **业务与代码地图提取**：
   - 工程/模块目录划分与分层依赖方向。
   - **项目目录与职责地图**：基于真实源码标出页面、布局、路由定义/注册、共享组件、业务组件、状态管理、API Client、类型/模型、样式/资源和测试所在位置；仅列本仓实际存在的类别。不能仅凭目录名推断职责，应检查入口、导入关系与代表性文件。
   - **前端调用链**：选取相关业务的代表页面，追踪「URL/路由 → 页面/布局 → 业务组件/共享组件 → 状态或 Hook/Composable → API Client」；说明菜单、权限守卫、懒加载或文件路由约定（实际存在时）。区分前端页面路由与后端 API 路由，记录公共组件与模块私有组件边界及新增页面/路由的真实注册点。
   - 地图使用「职责 | 实际目录/文件 | 代表入口 | 修改时联动位置」表，附精简源码目录树与可点击文件锚点。覆盖主要结构和代表性链路，不逐个枚举全部组件；纯后端按 Controller/Endpoint、Service/Handler、Domain、Repository/ORM、Job 等实际职责整理，不虚构页面或组件。
   - 核心业务模块 → 路由前缀 → 核心 Service/Handler 映射表。
   - 外部系统集成（第三方 Client / SDK / Webhook）。
   - 典型样板模块锚点（如 `DevTemplate` 或代表性 CRUD 模块）与高频编码铁律/踩坑点。
3. **启动、测试与交付锚点提取**：
   - 启动入口文件、`launchSettings.json` / `package.json` scripts / `Makefile` / `Dockerfile`、监听端口、Swagger/健康检查端点。
   - 配置文件清单（区分入库模板 vs gitignore 本地配置）。
   - 自动化测试命令、格式化/Lint 门禁命令、Git 分支/Commit/PR 约定。

### Step 3：规划并生成目录结构
按 [`references/templates.md`](references/templates.md) 的模板结构，在目标仓库生成以下文件（若仓库已有专项 Skill，保留并在总目录中登记）：

```text
<repo-root>/
├── AGENTS.md                                  ← 跨 Agent 总入口（指向 .devloop/README.md + 常用命令 + 扫描边界与红线）
├── CLAUDE.md / .cursorrules                   ← 若已存在，仅在顶部追加 1~3 行指向 .devloop/README.md，不覆盖原内容
└── .devloop/
    ├── README.md                              ← 递归目录树 + 8 类高频速查表 + 6 阶段门禁 + 扫描策略（优先读 vs 忽略）
    ├── <repo-slug>-devloop/
    │   └── SKILL.md                           ← 总路由 Skill（含 Use when / Don't use when frontmatter）
    └── knowledge/
        ├── 01-project-overview.md             ← 项目概览、源码目录职责地图、页面/组件/路由关系、业务模块与外部集成、事实源索引
        ├── 02-tech-stack.md                   ← 全量技术栈清册（精确版本 + 本仓用法 + 官方文档 URL）
        ├── 03-guides/                         ← 2~4 份贴合本仓技术栈的实操手册（语法/迁移/ORM与加密/任务与配置）
        └── 04-run-test-deliver.md             ← 前后端启动方式、测试配置地图、单测/格式门禁、实测留证模板、PR 交付模板
```

> **指南拆分建议**：`knowledge/03-guides/` 根据实际技术栈动态命名（不要照抄不相关的技术名）。例如：
> - .NET 项目：`dotnet-and-csharp.md`、`efcore-migrations.md`、`sqlsugar-and-encryption.md`、`jobs-config-and-messaging.md`
> - Node/TS 前端项目：`typescript-and-framework.md`、`state-routing-and-api.md`、`build-env-and-proxy.md`
> - Python/Go/Java 项目：按「语言与框架惯例」「ORM/数据库迁移」「安全/加密/配置」「异步任务/MQ」切分。

目录地图默认放在 `01-project-overview.md` 的独立章节；大型前端或 monorepo 可按实际复杂度拆到专项指南，并从概览与 README 链接，不复制两份事实。生成入口明确：先读索引，再按当前任务、角色和阶段读取对应章节；需求侧读业务与入口，开发/审查侧读相关组件、路由和边界，测试侧读目标入口、交互链及运行留证指南，不要求通读 `.devloop/`。双仓库各自记录本仓事实，跨仓关联只写已核实的接口/入口。

### Step 4：自动化校验（交付前必跑）
1. **相对链接零断链校验**：遍历 `AGENTS.md` 与 `.devloop/**/*.md` 中所有相对 Markdown 链接（忽略 `http://`、`https://`、`mailto:` 和纯 `#anchor`），确认目标文件在当前工作区 100% 存在（`Broken links: 0`）。
2. **敏感信息巡检**：检查生成文件是否意外包含密码、ConnectionString、Bearer Token、API Key、私钥。
3. **启动命令核验**：逐条核对写入 `AGENTS.md` 与 `04-run-test-deliver.md` 的命令、profile 名、npm/pnpm script 名、端口与健康检查路径与仓库源码完全一致。
4. **结构地图核验**：核对实际路径及代表性路由到页面、组件到 API 的导入/注册链。动态路由无法静态确定时标注证据与限制，不编造 URL；目录改名或路由机制变更后更新受影响地图和索引。

### Step 5：汇报结果（不自动提交）
- 用简洁清单列出新增/更新的文件（带可点击链接）、扫描范围与排除目录、链接/安全校验结果。
- 标出任何需要用户补充的仓库外信息（如测试账号、前端仓路径、CI/PR 目标分支规则）。
- **默认不执行 `git commit` / `git push`**，等待用户确认后再提交。
