# Motor-Recipes 站点负载与存储架构设计

- **文档状态**：P0 评审修订版（2026-12-31 修订：明确前端设计与技术栈自主选型、不照搬上游，保留静态分片与双层存储硬红线）
- **适用阶段**：P1 私仓孵化（人工验证 + 轻托管）→ P2 正式上线（轻量 SSG + OBS + CI/Nightly）
- **配套文档**：[01 · 总体定位与架构设计](./01-architecture-overview.md) ｜ [02 · Recipe 与验证记录 Schema 规范](./02-recipe-and-record-schema.md)

---

## 1. 架构参照与自主选型原则

站点与存储架构坚持**“借鉴成熟静态载荷与双层留证红线，但网页前端设计与技术栈自主建设、不照抄上游”**：
- **存储与载荷参照**：早期 `vllm-ascend-recipes`（静态托管 + 对象存储 OBS 留证）与新主干 `vllm-project/recipes`（构建期产出静态 JSON API）均证明，百级至数百级配方完全无需运行时数据库；
- **前端不盲从照搬**：不为了凑“同栈”硬套早期独立站的 Astro 页面模板，也不照抄 `recipes.vllm.ai` 的 Next.js 重运行时前端（其聚焦单命令行参数拼接，而 Motor-Recipes 聚焦**生产集群典配 + 四层真机验证证据透视**，信息架构不同）。只要严守第 2 节的**静态预渲染、三层 JSON 分片与传输体积预算**，前端设计与构建工具按自身轻量化体验自主定夺。

### 1.1 社区静态站实测参照 vs 当前 Demo 基线

| 维度 | 社区静态配方站实测参照 | 当前本地 Demo（现状实测） | 演进方向 |
| --- | --- | --- | --- |
| 站点架构 | Astro SSG + React 岛屿，**零运行时 DB**，静态托管 | 单页原生前端（13 个 JS/CSS），无构建打包、无预渲染 | 演进为多页静态预渲染 + 按需挂载交互岛屿 |
| 首页载荷 | HTML 40.6 KB + 共享 CSS 46 KB + **455 B JS（零框架）** | 首屏未压缩全量加载 **~268 KB**（含 90 KB PNG Logo、50 KB CSS、104 KB 全量逻辑 JS） | Logo 换 SVG；首页剥离配置器与特性规则 JS |
| 目录与 API | 浏览页 HTML 压缩 **26 KB**；`/models.json` **38.8 KB**（41 条） | 内联 `catalog.js` 19.6 KB（51 条），无公开 JSON 端点 | 抽出轻量 `/models.json`，百级配方走纯客户端过滤 |
| 详情页载荷 | HTML 压缩 **32.6 KB**（命令预渲染）+ 交互岛屿按需加载 | 与首页混为一页，无 JS 无法展示，SEO 弱 | 预渲染命令与静态说明兼顾 SEO 与“复制即跑” |
| 存储与回写 | 摘要按硬件覆盖写仓库 + 原始产物进对象存储 OBS | 无验证记录存储 | 摘要覆盖写防 Git 膨胀，原始大产物走外部存储 |

### 1.2 必须补齐的 4 个工程空白

1. **Git 仓库防膨胀**：四层结构化 `record.yaml` 比单行状态摘要重，不能每次回归都往主仓库新增永久目录；
2. **逐请求大明细分离**：`goodput` 计算依赖 AISBench 3.1 的逐请求明细 `*_details.jsonl` 及其引用的时间戳数据库 `db_data/<hash>.db`（SQLite `numpy_store` 表；单次 10 min 压测原始体积可达 30–100 MB），必须强制 gzip（推荐后处理内联展开为单文件 `aisbench_details.jsonl.gz`，否则须同传 `db_data/*.db.gz`）且只放外部存储；
3. **对象存储前缀与 TTL 契约**：按用途分前缀配置原生 Lifecycle 自动过期，避免存储成本失控；
4. **验证记录前端分片**：四层 checks 与历史归档绝不塞进全量 `/models.json`，按模型/档位懒加载。

---

## 2. 网站负载与前端架构设计

### 2.1 静态构建与数据流（零运行时 DB）

```mermaid
flowchart LR
  Repo["Git 仓库 (recipes/ + verification/latest/)"] --> Validate["zod Schema 互锁校验"]
  Validate --> Build["轻量 SSG 静态构建（零运行时 DB）"]
  Build --> Pages["静态 HTML（首页 / 目录 / 详情页预渲染）"]
  Build --> IndexAPI["/models.json（轻量全量索引）"]
  Build --> DetailAPI["/api/recipes/<model>.json & /api/verification/<id>.json"]
  Pages --> Host["静态托管 + CDN（Brotli/Gzip + 长缓存）"]
  IndexAPI --> Host
  DetailAPI --> Host
```

### 2.2 页面路由与按需 Hydration 分层

| 路由 | 渲染策略 | 交互岛屿（JS Hydration） | 设计要点 |
| --- | --- | --- | --- |
| `/`（首页） | 纯静态预渲染 | **零框架运行时 JS**（仅主题/语言内联脚本 < 1 KB） | 极速首屏；偏好走 `localStorage` 防闪烁 |
| `/browse`（目录页） | 预渲染卡片列表 | 轻量客户端筛选岛屿（硬件/引擎/模式/状态/特性/搜索） | 500 档以内纯客户端过滤 < 10 ms，零搜索后端成本 |
| `/recipes/<model>`（详情页） | 静态预渲染档位说明、命令、坑表与徽章 | 按需岛屿：级联配置器、命令复制与参数高亮、验证证据抽屉 | URL 同步五维键（必含模型段）；无 JS 仍可阅读和复制基础命令 |
| `/features`（特性指南） | 纯静态预渲染 | 轻量反查筛选 | 展示特性词汇表、互斥约束与对应配方 |
| `/models.json` | 构建期静态 JSON | — | 机器可读全量索引，供 CLI 与 AI Agent 消费 |

### 2.3 三层 JSON 数据分片

| 端点 | 包含内容 | 严禁包含 | 体积预期（300 档 gzip） |
| --- | --- | --- | --- |
| `/models.json` | 五维键、模型/硬件/引擎/模式/精度、`recommended`、`features_enabled`、`version_pairing`、`verification.status`、核心性能摘要 3 值 | 完整命令模板、详细 `checks[]`、历史 runs、长文本坑表 | **~25–45 KB** |
| `/api/recipes/<model>.json` | 该模型所有档位的参数、命令模板、`constraints`、`known_issues`、最新验证摘要 | 历史版本全量 runs、原始日志 | **~5–20 KB / 模型** |
| `/api/verification/<recipe-id>.json` | 完整四层 `checks`、`artifacts` 链接、`corrections` 审计信息、历史版本归档摘要 | 原始 `run.log` / `aisbench_details.jsonl.gz` | **~3–10 KB / 档位**（展开验证面板时懒加载） |

### 2.4 性能预算红线（CI 资产检查）

| 指标 | 预算上限（Brotli/Gzip 传输后） |
| --- | --- |
| 首页总传输体积（HTML + CSS + JS + 图标） | **≤ 60 KB** |
| 目录页 HTML + 筛选 JS | **≤ 90 KB** |
| 详情页 HTML（预渲染） | **≤ 45 KB** |
| 详情页交互 JS（含框架运行时） | **≤ 75 KB** |
| 单张图标 / Logo | **≤ 5 KB**（统一矢量 SVG，消灭现 Demo 90 KB PNG） |
| `/models.json` | **≤ 50 KB** |
| 缓存策略 | 哈希静态资源 `max-age=31536000, immutable`；HTML/JSON 走 ETag 协商缓存 |

### 2.5 分阶段前端演进

- **P1（私仓孵化 · 最小改造现有 Demo）**：
  1. Logo PNG 换 SVG（立减 ~85 KB）；
  2. 将目录数据抽为静态 `/models.json`；
  3. 配置器逻辑（池化/调度/容错/命令生成模块）改为进入详情视图时动态 `import()`；
  4. 托管层开启 Brotli/Gzip，露出验证状态徽章与版本配套。
- **P2（正式上线 · 轻量静态预渲染与规模化）**：
  1. 落地多页静态预渲染（SSG）+ 按需轻量交互模块（前端视觉交互自主设计，构建栈可选轻量自研静态生成或 Astro 等无重运行时方案，不照抄上游重框架）；
  2. 落地三层 JSON 分片、双语支持与 PR 预览部署。

---

## 3. 存储架构与私仓目录规范

### 3.1 三层物理分置

核心红线：**结构化状态与摘要进 Git 仓库；原始日志、原生工具输出与逐请求明细进外部证据库；过程日志留 CI 平台。**

| 存储层 | 存放内容 | P1 私仓孵化期 | P2 正式上线期 |
| --- | --- | --- | --- |
| **层 1：Git 仓库**（唯一真相源） | `recipes/` 定义与工件、`verification/latest/`、`verification/releases/`、`verification/corrections.json` | 人工 PR 提交与回写 | 人工 PR（配方）+ CI Bot 自动回写（状态） |
| **层 2：外部原始证据库** | `run.log`、`aisbench.json`/`.csv`、`summary.csv`、`aisbench_details.jsonl.gz`（及未内联展开时的 `db_data/*.db.gz`）、`report.ctrf.json`、`plot.html` | **私仓 Release 附件或团队现有存储/制品库**（免新申请 OBS） | 独立 **S3 兼容对象存储（推荐华为云 OBS）**，配前缀 TTL 与脱敏 |
| **层 3：CI 平台日志** | 流水线控制台日志 | 暂不使用（`ci_log_url` 填 `null`） | 随平台策略保留（30–90 天），关键失败摘录同步留证 |

> **解耦设计**：Schema 与前端仅依赖 `record.yaml` 中的 `artifacts.artifact_base_url`（标准 HTTPS URL）。P1 使用轻托管，P2 切换至正式 OBS 时仅改上传目标，数据模型与站点代码零改动。

### 3.2 私仓推荐目录树与防膨胀规则

```text
motor-recipes/
├── docs/design/                        # 正式架构与 Schema 规范（本套文档）
├── recipes/
│   └── <model>/<hardware>/<engine>/<mode>/<precision>/
│       ├── recipe.yaml                 # G1 配方定义（含工具派生回写的 verification 摘要）
│       └── deploy.yaml                 # 或 Motor 典配工件模板
├── verification/
│   ├── latest/                         # 【热区·覆盖写】每档位仅保留最新一次有效记录
│   │   └── <model>/<hardware>/<engine>/<mode>/<precision>/
│   │       └── record.yaml             # 重跑直接覆盖，避免 Git 仓库目录爆炸
│   ├── releases/                       # 【冷区·不可变归档】仅主版本发布或 exemplar 定稿时落盘
│   │   └── <valid_for_pairing>/
│   │       └── <model>/<hardware>/<engine>/<mode>/<precision>/
│   │           └── record.yaml
│   └── corrections.json                # 误报审计更正表（永久留痕）
├── src/                                # 站点源码与 zod 校验器
│   └── lib/schema.mjs                  # zod 单一契约与互锁规则
└── .github/ (或 .gitcode/)             # P2 接入：nightly 名单与 CI workflow
```

**仓库硬约束（本地脚本 & CI 门禁）**：
1. 每次常规重跑**只覆盖** `verification/latest/<recipe-id>/record.yaml`，不按 `run_id` 在主仓库无限新建目录；
2. 仅主版本配套发布或样板定稿时归档至 `verification/releases/<valid_for_pairing>/`；
3. 阻断提交 **> 512 KB** 的单文件，禁止提交 `*.jsonl`、`*.jsonl.gz`、`*.db`、`*.db.gz`、`*.h5`、`*.log`、`*.tar` 等大产物或二进制数据库。

### 3.3 P2 对象存储（OBS）桶前缀、TTL 与安全边界

P2 正式接入对象存储与 CI/Nightly 时，按保留周期分前缀配置原生 Lifecycle Rule 自动清理：

```text
obs://<bucket-name>/
├── exemplar/<valid_for_pairing>/<recipe-id>/<run-id>/   # TTL: 归档后 ≥ 365 天（或 2 年）
│   ├── run.log / capability.log / smoke.log
│   ├── aisbench.json / aisbench.csv / summary.csv
│   ├── aisbench_details.jsonl.gz                        # 强制 gzip（体积降 5~8×；推荐内联展开时间戳）
│   ├── db_data/<hash>.db.gz                             # 可选；保留原生 __db_ref__ 引用时同传
│   ├── report.ctrf.json
│   └── plot.html
├── release/<valid_for_pairing>/<recipe-id>/<run-id>/    # TTL: ≥ 365 天
├── nightly/<yyyy-mm>/<recipe-id>/<run-id>/              # TTL: 30 天自动过期
└── pr/<pr-number>/<run-id>/                             # TTL: 14 天自动过期
```

**安全与运维规范**：
- **失败也留证**：CI 上传步骤强制配置 `if: always()`，保证失败运行的日志同样归档，供排障与误报审计；
- **Fork PR 密钥隔离**：外部 fork PR 不注入对象存储写入密钥，仅跑静态校验，真机验证与上传须经维护人审批后在受信任环境执行；
- **写前脱敏**：上传日志与命令前自动脱敏凭证、Token、内部桶密钥及私有 IP；
- **读权限**：对外公开发布时配置**对象公网匿名只读 + 禁用列桶（Disable ListBucket）** + HTTPS 域名；私仓孵化期仅内部可见。

### 3.4 容量估算（P2 高水位上限参考）

按 P2 规模化上限（100 个推荐档位、每日全量跑一次、单次明细 `aisbench_details.jsonl` 原始 ~50 MB / gzip 后 ~8 MB、其余产物 ~2 MB）测算；P1 样板期实际总占用 **< 500 MB**。

| 存储层 | P2 高水位稳态 / 年增量 | 评估 |
| --- | --- | --- |
| Git 主仓库 `latest/` | **~0.5 MB**（稳态） | 极轻 |
| Git 主仓库 `releases/`（按 4 主版本/年） | **~2 MB / 年** | 无膨胀风险 |
| OBS `nightly/`（30 天 TTL，gzip 后） | **~30 GB**（不压缩则 ~156 GB） | 强制 gzip 收益显著 |
| OBS `exemplar/release/`（留存 2 年） | **~8 GB** | 成本极低 |
| OBS `pr/`（14 天 TTL） | **~0.5 GB** | 成本极低 |

---

## 4. 已确认架构决策汇总

| 编号 | 决策项 | 已确认结论 | 落地阶段 |
| --- | --- | --- | --- |
| **S1** | 站点技术栈与 Schema 校验 | Schema 校验继续采用 **Zod**（已在 P1 落地，与前端框架解耦）；前端设计与技术栈**自主选型、不照抄上游**，P1 增量优化现有原生 ES 模块前端，P2 采用满足 §2.4 体积预算的轻量 SSG 预渲染 + 三层 JSON 分片 | Zod + 轻量改造：P1；SSG 预渲染：P2 |
| **S2** | 原始证据托管与权限 | P1 私仓用 **Release 附件或团队现有存储/制品库**；P2 切 **OBS 公网只读（禁列桶）+ 写前脱敏** | 轻托管：P1；OBS：P2 |
| **S3** | 明细压缩与 `nightly/` TTL | 上传前强制 **gzip**（`.jsonl.gz`）；P2 `nightly/` 默认 **30 天 TTL**（`exemplar/release/` ≥365 天） | 压缩：P1；TTL：P2 |
| **S4** | CI 状态回写分支策略 | P1 人工 PR 提交；P2 初期 CI Bot 直推主分支覆盖 `latest/`，规模扩大后按需迁独立 `verification-data` 分支 | P2 |
