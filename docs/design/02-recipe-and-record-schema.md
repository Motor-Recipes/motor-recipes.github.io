# Recipe 与验证记录 Schema 规范

- **文档状态**：P0 评审修订版（2026-12-31 修订：950 系列拆分为 `950DT / 950PR / 950PR-DT`、对齐 `vllm-project/recipes` 新主干映射并废止 `%%CONFIG%%` 字符串宏；AISBench 3.1 输出结构、逐请求 `goodput` 数据源与单机探针口径已按 A3 `Qwen3-8B` 实测对齐）
- **配套文档**：[01 · 总体定位与架构设计](./01-architecture-overview.md) ｜ [03 · 站点负载与存储架构设计](./03-site-and-storage.md)

---

## 1. Recipe Schema（`recipe.yaml`）

### 1.1 设计原则

1. **五维键唯一**：一条 Recipe 唯一对应一个可部署、可验证的档位：`模型 × 硬件 × 引擎 × 模式 × 精度`。
2. **路径即键**：仓库路径与站点 URL 同源，模型段不可省略：
   `recipes/<model>/<hardware>/<engine>/<mode>/<precision>/recipe.yaml`
3. **派生状态只读**：`verification.*` 与 `lifecycle.historical` 由工具根据验证记录与判定规则自动计算回写，严禁手写。
4. **例外与失败知识显式入库**：特性互斥约束（`constraints`）、踩坑记录（`known_issues`）、硬件能力门槛（`required_capabilities`）全部结构化声明，不依赖口口相传。

### 1.2 标准结构与样例（以 DeepSeek-V4.1 为例）

> 字段归属：`[全局结构]` 由本规范冻结；`[模型级]` 同模型各档位共享；`[档位级]` 每档填写；`[派生只读]` 由校验/发布工具计算。

```yaml
recipe_schema_version: "0.3"                                 # [全局结构]

id: deepseek-v4.1-flash/a3/motor/pd-disagg/w8a8              # [档位级] 五维键，与目录路径和 URL 逐段一致
config_digest: sha256:<...>                                  # [派生只读] 顶层配置指纹（RFC 8785 JCS，见 1.4）

model:
  name: DeepSeek-V4.1-Flash                                  # [模型级]
  weights:
    source: <官方 HF / ModelScope repo 或内部权重地址>
    revision: <权重版本或 commit>
    quant: w8a8                                              # 必须与五维键中的 precision 一致
  accuracy_baseline:                                         # [模型级] 各档位共享
    reference: model-card                                    # model-card | gpu-measured
    scores:                                                  # 样板实测后回填，如 {gsm8k: 0.87}
      {}

hardware:
  series: A3                                                 # [档位级] 枚举：A2 | A3 | 950DT | 950PR | 950PR-DT
  npu_count: 32                                              # 如 1P1D × 16 卡
  interconnect: HCCS                                         # HCCS | RoCE | UB 等拓扑描述
  upstream_profile: ascend_910c                              # [可选] 对应 vllm-project/recipes taxonomy.yaml 的硬件 ID（异构可省）

engine:
  name: motor                                                # [档位级] 枚举：motor | vllm-ascend | sglang

mode: pd-disagg                                              # [档位级] 枚举：agg | agg-multinode | pd-disagg | pd-hybrid（epd-disagg 预留 v2）
precision: w8a8                                              # [档位级] 必须与 model.weights.quant 一致

recommended: true                                            # [档位级] 推荐档位标记；验证与特性断言仅覆盖推荐档位
recommended_reason: MindIE Motor A3 典配主力 PD 分离组合      # recommended=true 时必填

features_enabled:                                            # [档位级] 必须全部属于 1.3 冻结词汇表
  - kv_pooling
  - kv_affinity

constraints:                                                 # [档位级] 显式特性互斥/必需条件声明
  - conflict: [spec_decode, kv_tiering]
    reason: 投机解码与分层 KV 缓存在当前版本存在并发冲突
    required: 启用分层缓存时必须关闭投机解码

known_issues:                                                # [档位级] 真实诊断过的失败知识（坑表）
  - symptom: <典型失败现象>
    root_cause: <根因定位>
    workaround: <规避方法或必需参数>

version_pairing:                                             # [档位级] 当前 Motor 最新主版本推荐配套（单组）
  motor: "<最新主版本>"                                       # engine=vllm-ascend 单机无 Motor 时可省略
  vllm_ascend: "<配套版本>"
  cann: "<配套版本>"
  # 集群组件（如 MindCluster）及驱动/固件要求只引用环境层配套表，不在此维护

deploy_artifact:                                             # [档位级] 可部署工件（命令与配置同源生成）
  type: motor-json                                           # motor-json | vllm-serve | sglang
  path: ./deploy.yaml                                        # 或 user_config.json / serve 配置
  images:                                                    # 镜像双指纹锁定；原厂镜像不 fork
    engine: sha256:<...>                                     # 底座引擎镜像 digest
    overlay: sha256:<...>                                    # 调度/附加层镜像 digest；单机无附加层时键必须存在且填 null
  required_capabilities:                                     # 硬件/传输能力门槛；缺能力启动即 fail-fast
    - hccs

verification:                                                # [派生只读] 由验证记录 + 判定规则自动回写，手写拒绝
  coverage: [deployment, functional, accuracy, performance]
  status: example                                            # supported | example | untested | failed
  last_record: <record_id>
  valid_for_pairing: <主配套规范化字符串>

lifecycle:                                                   # [派生只读]
  historical: false                                          # 主版本配套升级后置 true 并归档
```

### 1.3 冻结枚举与源字段映射

#### 1) 拓扑模式（`mode`）与历史配置映射

`mode` 只描述部署拓扑，**KV 池化/分层归特性维（`features_enabled`）**，避免拓扑枚举组合爆炸。

- **v1 冻结枚举**：`agg`（单机聚合）｜ `agg-multinode`（多机聚合/跨节点 TP）｜ `pd-disagg`（PD 分离）｜ `pd-hybrid`（PD 混部）
- **v2 预留**：`epd-disagg`（多模态 EPD 分离，当前暂缓）
- **硬件统一口径（强制拆开 950DT 与 950PR）**：
  - `hardware.series` 冻结枚举为 **`A2 | A3 | 950DT | 950PR | 950PR-DT`**（五维键 `id` 与目录路径段对应小写 `a2 | a3 | 950dt | 950pr | 950pr-dt`），**禁止使用模糊笼统的 `A5` 或裸 `950`**；
  - `950DT`（算力型，如 8×96 GB HBM）与 `950PR`（容量/高带宽型，如 1/8×128 GB HiBL）显存容量、带宽与并行切分完全不同，必须独立成档；当 Prefill/Encode 采用 `950DT`、Decode 采用 `950PR` 组成异构分离部署时，标记为 `950PR-DT`；
  - 可选字段 `hardware.upstream_profile` 用于关联上游 `vllm-project/recipes/taxonomy.yaml` 精确硬件 ID（如 `ascend_910b`、`ascend_910b4`、`ascend_910c`、`ascend_950dt`、`ascend_950dt_8x`、`ascend_950pr`、`ascend_950pr_8x`、`ascend_310p3`）。

| 既有配方形态 | 映射目标 |
| --- | --- |
| PD 分离 | `mode: pd-disagg` |
| PD 混部 | `mode: pd-hybrid` |
| 单容器部署（`single_container`） | `mode: agg`（具体部署形态在 `deploy_artifact` 注明） |
| 长上下文配置 | 不是 `mode`；归为上下文长度参数 + `recommended_reason` |
| UCM 多级缓存 | `mode: pd-disagg` + `features_enabled: [kv_pooling, kv_tiering]` |

#### 2) 特性词汇表（`features_enabled` v1 首批 9 项）

`features_enabled`、`constraints` 及特性级验证 check 均只允许引用下列规范名；其余 Motor 特性（如动态分桶、容器快照、D2D 权重加载、DP 域缩容、ScaleP2D、引擎快恢、自动扩缩容、虚推探针、链路追踪、数据混淆等）预留按需增补。

| 规范名 | Motor 既有配置 ID | `vllm-project/recipes` 上游对应项 | 说明 |
| --- | --- | --- | --- |
| `kv_affinity` | `affinity` | —（Motor 生产编排独占） | KV 亲和路由（vLLM 引擎下联动 Render） |
| `rate_limit` | `limit` | —（Motor 生产编排独占） | 入口服务限流（超限返回 HTTP 429） |
| `ha_failover` | `standby` | —（Motor 生产编排独占） | Controller / Coordinator 主备倒换 |
| `spec_decode` | —（引擎能力） | `features.spec_decoding` | 投机解码（MTP / Draft / DSpark） |
| `kv_pooling` | `pool` | `kv_offload: ascend_store_mooncake \| ascend_store_memcache` | KV Cache 池化（Motor 另覆盖 `yuanrong` / `ucm`） |
| `kv_tiering` | `pool`（`backend=ucm`） | —（Motor 生产编排独占） | KV 多级分层存储（UCM Cache + POSIX 分层） |
| `kv_migration` | `migration` | —（Motor 生产编排独占） | 故障重配置或缩容前 KV 迁移（依赖 `kv_pooling` 且限 memcache） |
| `prefix_caching` | — | `--enable-prefix-caching` | 引擎级前缀缓存 |
| `async_scheduling` | — | `--async-scheduling` | 异步调度 |

**已知典型互斥约束**（写入对应档位的 `constraints`）：
- 容器快照与 `kv_pooling` / DP 域缩容 / 引擎快恢 / D2D 权重加载互斥；
- D2D 权重加载与 DP 域缩容互斥；
- SGLang 引擎仅支持 Motor 特性子集（PD、插件、KV 亲和、扩缩容、重调度、重启、主备、健康探测、限流）；
- Docker 部署排除依赖 K8s 的特性（`kv_migration`、扩缩容、容器快照、实例重调度、快恢、ScaleP2D、DP 域缩容）。

### 1.4 配置指纹与配套标识规则

- **`config_digest`（顶层字段）**：
  - 计算公式：`sha256(RFC 8785 JCS(入参对象))`
  - **入参范围**：`deploy_artifact` 实际内容 + `features_enabled` + `images`（含 `engine` 与 `overlay`）+ `version_pairing` + `model.weights.{revision, quant}` + `hardware.{series, npu_count, interconnect, variant?, upstream_profile?}` + `required_capabilities` + `constraints`。
  - **确定性要求**：序列化严格遵循 **RFC 8785 (JCS)**；集合类数组（`features_enabled`、`required_capabilities`）计算前按字典序排序并去重；修改任一入参即产生新指纹，旧验证记录自动失效。
- **`valid_for_pairing`**：
  - 标准格式：`motor<ver>+vllm-ascend<ver>+cann<ver>`（如 `motor3.2.0+vllm-ascend0.30.0+cann9.2.1`）；
  - 单引擎变体（`engine=vllm-ascend` 且无 Motor）：省略 `motor` 段，记为 `vllm-ascend<ver>+cann<ver>`。

### 1.5 机器互锁校验规则（基于 `zod`）

校验逻辑以 **zod** 为唯一契约，本地单条命令与 CI 均强制执行，任一违反即阻断合入：

1. `id` 与仓库目录路径、URL 逐段一致（模型段不可省略）；
2. `precision === model.weights.quant`；
3. `features_enabled` 及 `constraints` 中引用的所有特性名必须属于冻结词汇表；
4. `mode`、`hardware.series`、`engine.name` 必须属于各自冻结枚举；
5. `version_pairing` 必含引擎主体版本与 `cann`（单机无 Motor 时允许省略 `motor`）；
6. `deploy_artifact.type` 与 `engine.name` 匹配；`config_digest` 由工具自动计算，手写拒绝；
7. `verification.*` 与 `lifecycle.historical` 为派生只读字段，手写拒绝；
8. `recommended === true` 时必须提供非空 `recommended_reason`；
9. `images.overlay` 键必须存在，无附加层统一填 `null`（禁止省略该键，防止跨语言哈希漂移）；
10. **昇腾部署工件静态防呆**（吸收上游 `ascend-checks.mjs` 核心规则）：`deploy_artifact` 内容禁止混入已知 NVIDIA/CUDA 默认镜像（如 `vllm/vllm-openai:`、`nvcr.io/nvidia/`）、CUDA wheel 索引、`VLLM_USE_DEEP_GEMM` / `VLLM_DEEP_GEMM_WARMUP`、残留 `FLASHINFER` 后端，或旧独立仓的 `%%CONFIG:...%%` 字符串条件宏；单机模式（`mode === 'agg'`）下并行度乘积（`TP × DP × PP`）不得超过 `hardware.npu_count`。

---

## 2. 验证记录 Schema（`record.yaml`）

### 2.1 设计原则

1. **强绑定**：每条记录绑定 `recipe_id` 与 `config_digest`，配置变化即需重验。
2. **四层独立校验**：`deployment` → `functional`（含特性生效断言）→ `accuracy` → `performance`，每层独立产出 `verdict`。
3. **指标与判定解耦**：`metrics` 记录客观测量值，`thresholds` 与 `verdict` 独立表达规则；调整及格线无需重跑真机。
4. **双层证据**：结构化摘要（`record.yaml`）进 Git 仓库；原始日志、工具原生输出、逐请求明细与 CTRF 导出视图存外部存储，通过 `artifact_base_url` 溯源（物理分置见 [03 文档](./03-site-and-storage.md)）。
5. **最差优先（worst-first）且未测不等于通过**：任一项 `fail` 即整体 `fail`；存在 `untested` 至多 `partial`。
6. **不可篡改、可审计更正**：历史误报通过独立 `corrections.json` 追加改判，不覆写原始记录。

### 2.2 标准结构

> 仓库路径：`verification/latest/<recipe-id>/record.yaml`（里程碑发布归档至 `verification/releases/<valid_for_pairing>/<recipe-id>/record.yaml`）。

```yaml
record_schema_version: "0.3"

record_id: dsv41f-a3-motor-pd-w8a8-20261230-001
recipe_id: deepseek-v4.1-flash/a3/motor/pd-disagg/w8a8
config_digest: sha256:<...>                                  # 必须与 G1 顶层 config_digest 一致

run:
  verifier: {org: <组织>, identity: <执行人或系统>}
  timestamp: 2026-12-30T10:00:00+08:00
  purpose: exemplar                                          # exemplar | regression | revalidation
  run_id: manual-20261230-01                                 # P1 人工跑用 manual-YYYYMMDD-NN；P2 CI 填 workflow run ID

environment:                                                 # 环境快照：只记录，不负责搭建
  npu: {model: A3, count: 32, interconnect: HCCS}
  stack:
    motor: "<最新主版本>"
    vllm_ascend: "<配套版本>"
    cann: "<配套版本>"
    driver: <驱动版本>
    firmware: null                                           # 固件版本；npu-smi board 返回 NA 时统一规范化为 null
    images:
      engine: sha256:<...>
      overlay: sha256:<...>                                  # 键必存在，单机无附加层填 null
  weights: {revision: <权重版本>, quant: w8a8}
  tools:
    aisbench: 3.1.20261013                                   # 主力工具（钉死 pip 发行版本或 commit）
    inference_perf: null                                     # 备选工具

workload: chat-1k1k-c64                                      # 引用第 3 节命名 Profile

checks:
  - phase: deployment
    checks:
      - {id: service_ready, verdict: pass, evidence: deploy.log}          # evidence 均相对 artifact_base_url 解析
      - {id: capability_hccs, verdict: pass, evidence: capability.log}    # 与 required_capabilities 一一对应

  - phase: functional
    checks:
      - {id: smoke_chat, verdict: pass, evidence: smoke.log}
      - id: feature_kv_affinity                                           # 与 features_enabled 对应
        feature: kv_affinity
        verdict: pass
        evidence: kv_affinity.log

  - phase: accuracy
    checks:
      - id: gsm8k
        dataset: {name: gsm8k, version: <版本>, samples: <样本数>}
        eval_config_digest: sha256:<...>                                  # 圈定解码参数、few-shot、模板、提取器与评测器版本
        comparable: true                                                  # true | false | unknown（无配置信息的外部基线标 false/unknown）
        metrics: {score: 0.86, baseline: 0.87, deviation: -0.01}          # 统一归一化为 [0, 1] 浮点（AISBench summary_*.csv 百分制入库 ÷100）
        threshold: {max_deviation: 0.02}                                  # [数值待样板回填]
        verdict: pass

  - phase: performance
    workload: chat-1k1k-c64
    metrics:                                                              # 按 AISBench 3.1 实测映射：延迟分位数取 *.csv，吞吐/计数取 *.json（见 3.1）
      ttft_ms: {avg: <...>, median: <...>, p99: <...>}                    # 来源：<dataset>.csv TTFT 行（去 " ms"）
      tpot_ms: {avg: <...>, median: <...>, p99: <...>}                    # 来源：<dataset>.csv TPOT 行（去 " ms"）
      itl_ms: {avg: <...>, median: <...>, p99: <...>}                     # 来源：<dataset>.csv ITL 行（去 " ms"）
      e2el_ms: {avg: <...>, median: <...>, p99: <...>}                    # 来源：<dataset>.csv E2EL 行（去 " ms"）
      input_token_throughput: <...>                                       # Token/s，来源：<dataset>.json "Input Token Throughput".total
      output_token_throughput: <...>                                      # Token/s，来源：<dataset>.json "Output Token Throughput".total
      total_token_throughput: <...>                                       # Token/s，来源：<dataset>.json "Total Token Throughput".total
      request_throughput: <...>                                           # Requests/s，来源：<dataset>.json "Request Throughput".total
      total_requests: <...>                                               # 来源：<dataset>.json "Total Requests".total
      success_requests: <...>                                             # 来源：<dataset>.json "Success Requests".total
      failed_requests: <...>                                              # 来源：<dataset>.json "Failed Requests".total
      benchmark_duration_s: <...>                                         # 秒；来源：<dataset>.json "Benchmark Duration".total（原生为 ms，入库 ÷1000）
      concurrency: <...>                                                  # 实际平均并发，来源：<dataset>.json "Concurrency".total
      max_concurrency: <...>                                              # 配置上限并发，来源：<dataset>.json "Max Concurrency".total
      goodput: <...>                                                      # 派生值 [0, 1]（联合 SLO 达标请求占比）：联读 *_details.jsonl + db_data/*.db 逐请求计算，严禁由分位数推导
    thresholds:                                                           # [数值待样板回填]
      ttft_p99_ms: 2000
      tpot_ms: 50
      itl_ms: 25
    verdict: pass

verdict_summary:                                             # [派生只读]
  aggregation: worst-first
  untested: []                                               # 显式列出未测层/项；UNTESTED 永不等于 pass
  overall: pass                                              # pass | partial | fail

artifacts:
  commands:                                                  # 实际执行的完整命令（argv 结构化）
    - {purpose: deploy, argv: [...], expected: <成功判据>}
    - {purpose: perf, argv: [...], expected: <成功判据>}
  artifact_base_url: <外部存储本次 run 目录 HTTPS URL>         # P1 为私仓 Release/内部存储；P2 为 OBS
  ci_log_url: null                                           # 可选；P1 人工跑填 null，P2 填 CI 日志 URL
  raw_log: run.log                                           # 以下均位于 artifact_base_url 下，不进 Git 仓库
  tool_output: aisbench.json                                 # 对应 AISBench <dataset>.json（吞吐/请求计数摘要）
  tool_csv: aisbench.csv                                     # 对应 AISBench <dataset>.csv（TTFT/TPOT/ITL/E2EL 分位数来源）
  accuracy_summary: summary.csv                              # 可选；精度层跑 ais_bench -m all 时产出的 summary_*.csv
  details: aisbench_details.jsonl.gz                         # 强制 gzip；推荐上传前内联展开逐请求时间戳/延迟，若保留原生 __db_ref__ 则须同传 details_db
  details_db: null                                           # 可选（如 db_data/<hash>.db.gz）；当 details 未内联展开时必填，存 SQLite numpy_store 时间戳
  report_ctrf: report.ctrf.json                              # CTRF 标准化导出视图
  report: plot.html                                          # 可选可视化报告链接（对应 AISBench <dataset>_plot.html）

status_effect:                                               # [派生只读]
  promotes_to: supported
  valid_for_pairing: <主配套规范化字符串>
```

### 2.3 状态推导与聚合规则

#### 1) 档位四态定义（`G1.verification.status`）

| 状态 | 触发条件 |
| --- | --- |
| `supported` | 推荐档位 + 当前主配套有效期内 + 四层检查全部 `pass` |
| `example` | 部署（+功能）`pass`，但精度/性能未测或未达及格线（`untested` 须显式列出） |
| `untested` | 无任何验证记录 |
| `failed` | 任一层检查 `fail` 或经审计改判为 `fail`（绝不降级伪装成 `example`；前端展示形态可在 P2 细化） |

- **版本过期降级**：主版本配套升级导致 `valid_for_pairing` 失配时，历史记录标 `lifecycle.historical: true`，档位状态降级直至重验。
- **模型级聚合（目录页汇总用）**：取该模型下**所有推荐档位**状态的 `worst-first` 聚合（任一 `failed` 则模型不标通过；存在 `untested` 至多 `partial`；全 `supported` 才标 `supported`）。非推荐档位不参与模型汇总，但在详情页显式列出。

#### 2) CTRF 导出契约

- **`record.yaml` 为真相源**，包含 `config_digest`、`valid_for_pairing`、`worst-first` 等业务语义；
- **`report.ctrf.json` 为每轮 checks 的标准导出视图**，随原始产物归档，供通用测试工具消费。由于 CTRF 枚举为 `passed | failed | skipped | pending | other`（无 `untested`），映射规则冻结为 **`untested → pending`**，`record.yaml` 继续保留 `untested: []` 以维持“未测不等于通过”。

### 2.4 误报审计更正机制（`verification/corrections.json`）

发现历史“假通过”时，向 `verification/corrections.json` 追加条目，不覆盖原始记录：

```yaml
- workflow_run_id: <被改判的 run_id>
  recipe_id: <精确五维键>
  params_sha256: <与 config_digest 同源同算法>  # 指纹匹配才生效，不误伤后续重跑
  evidence_url: <指向失败日志的外部链接>
  original_verdict: pass
  corrected_verdict: fail
  reason: <如"回答返回 null content 且被截断">
  auditor: {org: <组织>, identity: <审计人>}
  timestamp: 2026-12-30T14:00:00+08:00
```

- 审计更正生效后，工具按 2.3 重新推导档位及模型级状态；
- 预留按 `image_digest` 批量标失效/召回接口，以应对基础镜像爆出共性缺陷的场景。

---

## 3. 验证方法与负载 Profile 基线

### 3.1 工具链选型与 AISBench 3.1 实测输出契约

- **主力工具**：**AISBench**（`ais_bench_benchmark`，已在 Ascend A3 实测验证 `3.1.20261013`）统一承担精度与性能压测，每次运行钉死实际发行版本或 commit；`inference-perf` 作备选。
- **性能双文件解析契约（实测对齐）**：
  - **`<dataset>.json`**（吞吐、并发与请求计数）：键为带空格的 Title Case，值为 `{"total": ...}` 包装且字符串附带单位；解析器须剥离单位并统一口径——特别注意 `"Benchmark Duration".total` 原生单位为 **`ms`**，写入 `benchmark_duration_s` 时必须除以 `1000`。
  - **`<dataset>.csv`**（延迟分位数来源，不在 `*.json` 中）：表头为 `Performance Parameters,Stage,Average,Min,Max,Median,P75,P90,P99,N`，包含 `E2EL`、`TTFT`、`TPOT`、`ITL`、`InputTokens`、`OutputTokens`、`OutputTokenThroughput`、`PrefillTokenThroughput`。
  - **合成数据集配置约束**：使用 `SyntheticDataset` 的 `tokenid` 模式时，`TokenIdConfig.RequestSize` 为必填键。
- **`goodput` 逐请求计算与归档契约（实测修正）**：
  - AISBench 无原生 goodput 字段，且在 `3.1.x` 中 **`*_details.jsonl` 的 `time_points` 不再内联数组，而是存引用 `{"__db_ref__": <id>}` + `db_name: "<hash>.db"`**，真实逐 token 时间戳（`float64` `.npy` 二进制）存放在同级 `db_data/<db_name>` 的 SQLite `numpy_store(id, arr_blob)` 表中；
  - 后处理脚本须联读 `*_details.jsonl` 与 `db_data/<db_name>`，逐条计算 `TTFT = (tp[1] - tp[0]) * 1000`、`TPOT = (tp[-1] - tp[1]) * 1000 / max(output_tokens - 1, 1)`、`E2EL = (tp[-1] - tp[0]) * 1000`（实测与 CSV 分位数完全一致），并按联合 SLO（`TTFT ≤ 阈值` 且 `TPOT/ITL ≤ 阈值`）统计达标占比作为 `goodput`，**严禁从聚合分位数与成功请求数近似推算**；
  - 外部证据归档二选一：① 推荐在上传前由后处理脚本将逐请求延迟/时间戳内联展开写入自包含的 `aisbench_details.jsonl.gz`（免除复算时的 SQLite 依赖）；② 若保留原生 `*_details.jsonl` 格式，必须同步压缩归档 `details_db`（`db_data/<hash>.db.gz`）。
- **精度输出归一化与数据集目录约束（实测对齐）**：
  - `ais_bench -m all` 产出的 `summary_*.csv` 格式为 `dataset,version,metric,mode,<model_abbr>`，分值为 **百分制（`0–100`）**；写入 `record.yaml` 时统一除以 `100` 归一化为 `[0, 1]` 浮点，与 `model-card` 基线对齐；
  - 使用本地子集运行 `GSM8KDataset` 时，目录内须同时具备 `train.jsonl` 与 `test.jsonl`（即便仅评测 `test` split，缺 `train.jsonl` 会导致数据集加载失败）。

### 3.2 首批命名负载 Profile

| Profile ID | 定位 | 参数定义 | 说明 |
| --- | --- | --- | --- |
| `chat-1k1k-c64` | 常规对话压测 | 固定 ISL=1024 / OSL=1024，并发 64，持续时长 ≥10 min，warmup ≥128 请求（≥2×并发）或按时长预热 | v1 提案值，P1 样板实测后微调 |
| `agentic-multiturn` | 多轮智能体压测 | **v1 优先采用 AISBench 原生 ShareGPT / MT-Bench 多轮配置**（并发、时长与切分于 P1 首跑定稿） | 合成跨会话长前缀负载（源自 vLLM Mooncake Store 基准：10K 首轮 + 20K 共享前缀 + 每轮 ~2K 输入/900 输出 × ≤30 轮）留待需要专项验证 KV 池化/亲和命中率时启用 |

### 3.3 防误报冒烟、特性生效断言与薄预检

1. **任务级冒烟防误报**：仅 `/v1/models` 响应、无实际推理请求、返回错误 JSON/空内容、`curl` 退出码为 0 均不算通过，必须校验真实的任务生成结果；**针对默认开启思考模式（`<think>...</think>`）的模型（如 `Qwen3-8B`），过短的 `max_tokens`（如 `64`）会被思考内容耗尽并触发 `finish_reason: "length"`，冒烟模板须给足 `max_tokens`（如 `≥256`）或显式关闭思考模式，并同时校验正文与结束原因**；页面须明示“冒烟通过不代表精度达标”。
2. **特性级生效断言**（“回答正确不证明特性在工作”）：
   - **PD 分离**：校验 Decode 侧外部 KV 命中率 / P→D 交接计数，而非仅看回答正确；
   - **KV 池化 / 分层**：校验池化命中或落层计数；
   - **前缀缓存（`prefix_caching`）**：实测确认 vLLM-Ascend `/metrics` 暴露 `vllm:prefix_cache_queries_total`、`vllm:prefix_cache_hits_total` 与 `vllm:kv_cache_usage_perc`，可对重复前缀请求做前后快照 delta 断言；
   - **投机解码（`spec_decode`）**：复用 AISBench `--spec-decode`（对服务 Prometheus `/metrics` 做前后快照 delta 采接受率、接受长度与 draft 计数）；Motor PD 场景下须核实对接 Coordinator 聚合观测端口（默认 `:1027/metrics`）；
   - **KV 亲和（`kv_affinity`）**：Prometheus 前缀命中指标仅作辅助，须结合调度/路由日志确认亲和生效；
   - **服务限流（`rate_limit`）**：以超限返回 HTTP `429` 及 `X-RateLimit-*` 响应头为主要判据。
3. **部署层薄预检**：将 `required_capabilities` 一一映射为部署层 capability check，缺能力即 fail-fast，不建设重型集群诊断工具。**实测注意**：标准 `vllm-ascend` 容器内置 `npu-smi`，但**默认不含 `hccn_tool` 与 `ibstat`**（且部分驱动下 `npu-smi info -t board` 的 `Firmware Version` 返回 `NA`）；因此容器内基础探针以 `npu-smi` 为准，涉及 RDMA/HCCS 链路级探针（`sysfs` / `ibstat` / `hccn_tool`）的多机档位须在宿主机侧或具备对应工具挂载的环境中执行，避免因缺少二进制误报硬件不可用。

---

## 4. 存量配方迁移与信任降级规则

参考上游 `vllm-project/vllm-ascend/recipes/`（`overlays/` + `models/`）或既有 MindIE Motor `model_configs/` 典配迁入本体系时，遵守统一映射与降级红线：
- **源头以新主干为准**：引擎层参数参考 `vllm-project/vllm-ascend/recipes/` 的最新 overlay，不再从已停滞的早期独立仓迁移；历史目录中的 `A5` / 裸 `950` 必须按实际硬件核实拆分为 `950DT`、`950PR` 或 `950PR-DT`；
- **状态一律降级不继承**：上游标注的 `verified` / `supported` 仅经过 CPU 静态校验与贡献者人工声明，无本体系四层真机结构化记录支撑，迁入后一律记为 `untested` 或 `example`，经真机重验后才可晋级 `supported`；
- **旧文档性能/精度数字只作参考**：缺少数据集版本、样本数与 `eval_config_digest` 的历史数字不参与自动判定；
- **结构化工件、废止字符串宏**：采用结构化部署工件（Motor JSON / YAML 或规范化启动配置），不引入旧独立仓的 `%%CONFIG:key%%...%%/CONFIG:key%%` 字符串宏标记；由静态防呆门禁拦截残留占位符、未知参数与跨厂商环境变量泄漏。

---

## 5. 关键设计决策摘要（ADR）与 P1 待回填项

### 5.1 关键设计决策（ADR）

| 决策 | 核心理由 |
| --- | --- |
| 路径即五维键 | 消灭计数口径混乱与缺模型段深链接，目录天然对应 URL |
| KV 池化/分层归特性维而非 `mode` | 保持拓扑轴简洁（4 个枚举），与 Motor 既有配置器同构，避免组合爆炸 |
| `goodput` 强制由逐请求明细计算 | 聚合分位数无法数学推导联合 SLO 达标率；明细 gzip 存外部存储控制成本 |
| `record.yaml` 为真相源、CTRF 作导出视图 | CTRF 缺少 `untested`、配置指纹与 `worst-first` 语义，不能替代主记录 |
| 四态 + `lifecycle.historical` | 实测/审计失败落入 `failed` 不与 `example` 混淆，版本过期由 `historical` 独立表达 |
| 950 系列强制拆分为 `950DT / 950PR / 950PR-DT` | DT（96G HBM）与 PR（128G HiBL）显存与带宽差异巨大，且 Motor 存在 PR+DT 异构分离拓扑，笼统写 `950` 会导致切分与基线失真 |
| 校验实现选型 **zod**（与前端技术栈解耦） | 单文件 `.superRefine()` 表达跨字段互锁直观紧凑、已在 P1 闭环落地，且可按需导出 JSON Schema 供编辑器补全，不绑定特定前端框架 |

### 5.2 P1 样板实跑待回填清单（进展跟踪）

1. **AISBench 输出口径对齐（部分已完成）**：已通过单机 A3 `Qwen3-8B` 实测锁定 AISBench `3.1.20261013` 的 `*.json` + `*.csv` 双文件结构、`*_details.jsonl` + `db_data/*.db`（SQLite `numpy_store`）`goodput` 反算路径及 `summary_*.csv` 百分制格式；**剩余待 `DeepSeek-V4.1` 多机实跑核对**：空响应在 `Failed Requests` vs `Success Requests` 中的统计归属，以及 `--spec-decode` 对接 Motor Coordinator `:1027/metrics` 行为；
2. **`agentic-multiturn` 执行参数（待实跑）**：选定 ShareGPT 或 MT-Bench，补全数据集切分、并发、时长与 warmup；
3. **特性断言预期值与探针权限（部分已完成）**：已核实标准 `vllm-ascend` 容器仅有 `npu-smi`（无 `hccn_tool`/`ibstat`）及 `vllm:prefix_cache_*` 指标名；**剩余待实跑**：固化 Motor PD 场景下 `kv_affinity`、`kv_pooling`、`rate_limit` 等断言输出及多机宿主机/容器侧 RDMA 探针执行方式；
4. **及格线数值与基线（待实跑）**：回填 TTFT/TPOT/ITL 阈值、精度偏差容忍度与 `accuracy_baseline`，第二模型试接入验证后定稿。
