# Recipe 验证资产计划书（G1/G2 Schema 草案 v0.1）

- 状态：**草案**，供 P0 评审；数值类字段待样板验证后回填定稿
- 日期：2026-12-29
- 范围：昇腾推理配方网站（Motor-Recipes）· 模型配方层

---

## 1. 背景

### 1.1 核心判断

本项目的核心资产是**验证结果**，不是部署文档。验证结果不是"一份数据"，而是一条链：

```
配方档位（唯一键） → 验证方法 → 验证记录（环境+指标+原始证据） → 判定与状态 → 页面/API/AI 投影
```

现有站点的主要问题（详见《Motor-Recipes网站分析与开发计划.xlsx》问题清单）：

1. "一条 Recipe"粒度不统一，51 条计数口径对不上，URL 可省略模型段；
2. 命令是手写散文，杂乱无可读性，配置器与指南存在两套真相；
3. Supported/Example 状态手写，无验证证据支撑；
4. 无版本绑定，结果会静默过期；
5. 验证输出无结构化数据，页面/对比视图/AI 均无法消费。

### 1.2 参照体系（已调研核实）

| 体系 | 层 | 借鉴点 |
| --- | --- | --- |
| Dynamo Recipes | 模型配方层 | 目录路径即档位键；方法是可执行工件（deploy.yaml + perf.yaml）；质量门槛清单制；三层信任且"未 benchmark"显式呈现；标准化结构 + agent skills 供 AI 效仿 |
| AICR | 环境层 | phase/check 证据组织；CTRF 测试报告格式；每行证据附复现 CLI；UNTESTED≠通过、worst-first 聚合 |
| vLLM-Ascend | 模型层现状 | 教程命令 + Validation Records（精度）+ MindIE Motor 性能基线，可作样板原料 |

Dynamo 关键事实（qwen3-32b/vllm/disagg-kv-router，已核实）：

- `deploy.yaml` = 部署/引擎配置：完整 vllm 引擎参数、副本数（6P2D）、镜像版本钉死（vllm-runtime:1.3.0）、GPU/RDMA 资源；
- `perf.yaml` = 纯负载配置，钉死四样：工具版本（aiperf==0.12.0）、数据集及来源（Mooncake trace）、负载参数（--fixed-schedule --streaming）、**SLO 及格线直接写进命令**（`--goodput "time_to_first_token:2000 inter_token_latency:25"`）；
- perf.yaml 内嵌 readiness 等待循环（curl /v1/models 直到就绪），endpoint 引用 deploy.yaml 的服务名，两份配置靠同目录绑定；
- 差异注意：Dynamo 仓库只存"怎么测"，测出的数字在文档页与 job 日志，不进仓库。**本项目把结构化验证记录回写仓库，比其多走一步，这正是核心资产的落点。**

### 1.3 范围边界

**本项目只做模型配方层。环境/集群层交给 AICR**，明确不做：

- 环境配方生成、版本锁定 bundle（Helm/Terraform）；
- 集群安装与集群级验证（MindCluster/K8s 平台安装等）；
- CANN×驱动×固件兼容矩阵的**维护**（只引用现成配套查询）；
- SLSA/SBOM 供应链、多方签名公开证据看板。

保留项：模型层验证记录中仍有**环境快照字段**——只记录"在什么版本环境下测的"，不负责搭建/锁定/验证该环境。

### 1.4 关键决策（已确认）

| # | 决策 | 设计影响 |
| --- | --- | --- |
| D1 | 只验证**推荐配置**（主流档位），特性验证也只在推荐档位 | G1 增加 recommended 标记；覆盖矩阵 = 推荐档位 × 主版本；其余档位显式 Example/未验证 |
| D2 | 只验证**主版本配套**（Motor + vLLM-Ascend + CANN 单组配套） | 版本要求 = 单组配套声明；历史配套标 historical；主版本升级触发重验 |
| D3 | **草案先行**：结构性字段验证前评审，数值类字段样板验证后回填定稿 | P0 产出为草案评审；定稿在样板跑通后 |
| D4 | 样板策略：选 1 个材料最全的模型 × 2~3 个推荐档位跑通 | 全局模板其他模型直接继承；实例部分是效仿对象；用第二个模型试接入作为打样验收 |
| D5 | 仓库为唯一真相源，页面是投影；命令从配置生成 | 部署命令与验证命令同源，消灭两套/三套真相 |

---

## 2. 资产清单

### 2.1 全局模板资产（做一次，所有模型继承）

| # | 资产 | 内容 | 产出阶段 |
| --- | --- | --- | --- |
| G1 | Recipe schema | 五维键 + 特性集 + 版本要求声明 + 信任状态 + URL 规则（本文第 3 节） | P0 草案 → 样板后定稿 |
| G2 | 验证记录 schema | run + 环境快照 + 四层 checks + metrics + artifacts + 状态推导（本文第 4 节） | P0 草案 → 样板后定稿 |
| G3 | 验证方法模板 | 部署工件模板（Motor 典配 JSON / vllm serve 两套）、smoke 模板、perf 模板（inference-perf）、精度模板（AISBench）；方法描述格式（AI-readable：目的/前提/步骤/预期输出/失败排查） | P0 |
| G4 | 负载 profile 库 | 命名 profile：ISL/OSL 分布、并发/速率、数据集、时长、warmup；首批 2~3 个（chat、agentic 等） | P0 |
| G5 | 判定规则库 | 各硬件及格线、精度偏差容忍度、Supported/Example 推导、worst-first、UNTESTED≠通过 | P0 框架，数值样板后回填 |
| G6 | 命令生成管线 | 配置 → 人类可读命令 + AI 可执行步骤（argv + 环境 + 预期输出） | P0 规则，P1 实现 |
| G7 | 证据归档规范 | 原始日志/工具原生输出的存储与引用格式（CTRF 可选）；摘要指标可溯源 | P0 |
| G8 | 生命周期策略 + 效仿指南 | 版本绑定/重验触发/归档规则；给 AI 的 agent skill（照样板为新模型写配方） | P1 沉淀 |

### 2.2 模型实例资产（样板模型产出，其他模型效仿的部分）

| # | 资产 | 粒度 |
| --- | --- | --- |
| M1 | 模型声明：权重来源/量化档、精度基线（对模型卡）、特性集声明 | 每模型 |
| M2 | 可部署工件：Motor 典配实例 / vllm serve 配置（G3 模板 + M1 参数生成） | 每档位 |
| M3 | 验证方法实例：smoke 请求、特性级 check、精度配置、perf profile 引用 | 每档位 |
| M4 | 验证记录：环境快照 + 四层 metrics + 原始证据 | 每档位 × 每次运行 |
| M5 | 信任状态（由 M4 + G5 推导，禁止手写） | 每档位 |
| M6 | 页面投影：详情页/徽章/性能表（由数据生成） | 每档位 |

### 2.3 现有可复用材料

- 51 条模型×硬件组合 + Motor 典配 JSON → M2 原料；
- vLLM-Ascend 教程（命令、精度 Validation Records）→ M1/M3 原料；
- 现有站点（motor-recipes-local）→ M6 投影载体，P1 小改不动架构；
- 《Motor-Recipes网站分析与开发计划.xlsx》→ P0/P1 任务沿用，版本管理项按 D2 裁剪。

### 2.4 工作内容

**P0 · 设计定稿（草案评审）**

1. G1 + G2 两个 schema 定稿评审（本文档）；
2. 验证分层与 check 项定稿：部署 → 功能（含特性级）→ 精度 → 性能；不含集群 readiness；
3. 工具链选型（inference-perf / AISBench / smoke 脚本）及版本钉死；
4. G4 首批 profile 定义；
5. G5 判定框架与状态推导规则（及格线数值留待回填）；
6. 版本要求声明规则：单组主配套（D2）；兼容矩阵只引用不维护；
7. G6 命令生成规则；推荐档位清单与打标规则（D1）。

**P1 · 样板执行与最小露出**

8. 选样板模型 + 2~3 个推荐档位（材料最全者优先，如 GLM×A3×vLLM-Ascend）；
9. 真机跑四层验证，记录回写仓库；
10. 现有页面最小露出：徽章带验证信息 + 版本标注；
11. 沉淀 G8 效仿指南，用第二个模型试接入验证可效仿性（打样验收标准）。

### 2.5 明确不做（交给 AICR/环境层）

环境配方生成与版本锁定 bundle、集群安装与集群级验证、兼容矩阵维护、SLSA/SBOM、多方签名证据看板。

---

## 3. G1 · Recipe Schema（草案）

### 3.1 设计原则

1. **五维键唯一**：模型 × 硬件 × 引擎 × 模式 × 精度，一条 recipe = 一个可部署、可验证的档位；
2. **路径即键**（学 Dynamo）：`recipes/<model>/<hardware>/<engine>/<mode>/<precision>/recipe.yaml`，URL 与路径同源，模型段不可省略；
3. **状态推导不手写**：recipe 中的 status 是派生缓存，真相源 = G2 记录 + G5 规则；
4. **版本要求 = 单组主配套**（D2）；
5. **recommended 显式打标**（D1），验证覆盖只针对推荐档位。

### 3.2 Schema

归属标注：`[结构]` = 全局模板，P0 定一次；`[实例]` = 每模型/每档位填写。

```yaml
# G1 · Recipe 定义（每档位一份）
# 路径: recipes/<model>/<hardware>/<engine>/<mode>/<precision>/recipe.yaml
recipe_schema_version: "0.1"            # [结构] schema 自身版本

id: glm-5.2/a3/vllm-ascend/agg/w8a8     # [实例] 五维键，与目录/URL 同源

model:
  name: GLM-5.2                         # [实例]
  weights:                              # [实例]
    source: <HF/ModelScope repo 或内部地址>
    revision: <权重版本>
    quant: w8a8                         # 与键中精度一致
  accuracy_baseline:                    # [实例] 每模型一份，各档位共享
    reference: model-card               # 基线来源：模型卡 / GPU 实测
    scores: {}                          # 如 {gsm8k: 0.87}；样板验证后回填

hardware:
  series: A3                            # [实例] A2 | A3 | 950DT
  npu_count: 16
  interconnect: <拓扑描述>               # HCCS/RoCE 等

engine:
  name: vllm-ascend                     # [实例] motor | vllm-ascend | sglang
  # 引擎版本见 version_pairing，避免两处写

mode: agg                               # [实例] agg | pd-disagg | 其他已定义模式
precision: w8a8                         # [实例] 与 model.weights.quant 一致

recommended: true                       # [实例] 推荐档位标记（D1）
recommended_reason: <典配/主流组合依据>   # 打标规则 P0 定

features_enabled:                       # [实例] 本档位启用的特性
  - kv_affinity                         # 特性 check 只挂推荐档位
  - rate_limit

version_pairing:                        # [实例] 单组主版本配套（D2）
  motor: "3.2.0"                        # engine=motor 时为主体
  vllm_ascend: "0.30.0"
  cann: "8.x"
  # 驱动/固件要求：引用环境层配套查询，不在此维护

deploy_artifact:                        # [实例] 由 G3 模板 + 模型参数生成（D5）
  type: vllm-serve                      # motor-json | vllm-serve | sglang
  path: ./deploy.yaml                   # 或 config.json / serve 参数文件
  config_digest: sha256:<...>           # 配置指纹，与 G2 记录绑定

verification:                           # 派生字段，只读，由工具生成，禁止手写
  coverage: [deployment, functional]    # 已验证层
  status: example                       # supported | example | untested（G5 推导）
  last_record: <record_id>
  valid_for_pairing: <配套标识>

lifecycle:
  historical: false                     # 主版本升级后置 true 并归档（D2）
```

### 3.3 字段归属速览

| 层 | 字段 | 谁填 |
| --- | --- | --- |
| 全局结构 | schema 版本、字段定义、枚举、URL 规则、派生规则 | P0 一次定稿 |
| 每模型 | weights、accuracy_baseline、特性集声明 | 模型负责人 |
| 每档位 | 五维键、recommended、features_enabled、version_pairing、deploy_artifact | 模型负责人 + 生成 |
| 派生只读 | verification.*、lifecycle.historical | 工具计算 |

---

## 4. G2 · 验证记录 Schema（草案）

### 4.1 设计原则

1. **绑定**：每条记录必须挂 recipe_id + config_digest；配置变更 = 新记录，旧记录归档；
2. **四层 checks**：部署 → 功能（含特性级）→ 精度 → 性能；每层独立 verdict；
3. **指标与判定分离**：metrics 是事实，verdict 是规则作用于事实；改及格线不用重跑；
4. **证据双层**：结构化摘要（机器/AI/页面）+ 原始归档（审计/重跑），摘要可溯源；
5. **worst-first 聚合，UNTESTED≠通过**（学 AICR）；
6. **版本绑定有效期**：记录只对验证时的主配套有效（D2）。

### 4.2 Schema

```yaml
# G2 · 验证记录（每次验证运行一份）
# 路径: verification/<recipe-id>/<run-id>/record.yaml + artifacts/
record_schema_version: "0.1"            # [结构]

record_id: glm52-a3-vllm-agg-w8a8-20261229-001
recipe_id: glm-5.2/a3/vllm-ascend/agg/w8a8   # 绑定 G1
config_digest: sha256:<...>                  # 必须与 G1.deploy_artifact 一致

run:
  verifier: {org: <组织>, identity: <人/系统>}  # 谁
  timestamp: 2026-12-29T10:00:00+08:00          # 何时
  purpose: exemplar                             # exemplar | regression | revalidation

environment:                              # 快照：只记录，不搭建（范围边界）
  npu: {model: A3, count: 16, interconnect: <...>}
  stack:
    motor: "3.2.0"
    vllm_ascend: "0.30.0"
    cann: "8.x"
    driver: <版本>
    firmware: <版本>
    image_digest: sha256:<...>
  weights: {revision: <...>, quant: w8a8}
  tools:                                  # 验证方法本身版本化
    inference_perf: <版本>
    aisbench: <版本>

workload: chat-1k1k-c64                   # 引用 G4 共享 profile 库

checks:                                   # 四层；每层可含多个 check 项
  - phase: deployment
    checks:
      - {id: service_ready, verdict: pass, evidence: artifacts/deploy.log}

  - phase: functional
    checks:
      - {id: smoke_chat, verdict: pass, evidence: artifacts/smoke.log}
      - id: feature_kv_affinity           # 特性级 check，与 features_enabled 对应
        feature: kv_affinity
        verdict: pass
        evidence: artifacts/kv_affinity.log

  - phase: accuracy
    checks:
      - id: gsm8k
        metrics: {score: 0.86, baseline: 0.87, deviation: -0.01}
        threshold: {max_deviation: 0.02}  # [数值] 样板验证后回填
        verdict: pass

  - phase: performance
    workload: chat-1k1k-c64
    metrics:                              # 字段以工具实际输出为准，样板后定稿
      output_tps: <...>
      ttft_p50_ms: <...>
      ttft_p99_ms: <...>
      itl_ms: <...>
      goodput: <...>
    thresholds:                           # G5 及格线；学 Dynamo goodput 写进压测命令
      ttft_p99_ms: 2000
      itl_ms: 25
    verdict: pass

verdict_summary:                          # 派生，工具计算
  aggregation: worst-first
  untested: []                            # 显式列出未测项；UNTESTED≠通过
  overall: pass                           # pass | partial | fail

artifacts:                                # 原始证据（G7 规范）
  commands:                               # 实际执行的完整命令（argv 结构化）
    - {purpose: deploy, argv: [...], expected: <成功判据>}
    - {purpose: perf, argv: [...], expected: <...>}
  raw_log: artifacts/run.log
  tool_output: artifacts/inference-perf.json   # 工具原生输出
  report: <可选人类可读报告链接>

status_effect:                            # 派生：对 G1.verification.status 的作用
  promotes_to: supported                  # 或维持 example（按 G5 规则）
  valid_for_pairing: <配套标识>            # 主版本升级即失效，触发重验
```

### 4.3 状态推导规则（G5 框架草案，数值待回填）

| 状态 | 条件 |
| --- | --- |
| `supported` | 推荐档位 + 主配套下四层全部 pass + 记录在有效期内 |
| `example` | 部署（+功能）pass，但精度/性能未测或未达标；untested 项显式列出 |
| `untested` | 无验证记录 |

聚合规则：

- 任一 check fail → overall fail；
- 任一 check untested → overall 至多 partial，**UNTESTED 永不等于通过**；
- 主版本配套升级 → 旧记录 valid_for_pairing 失配 → 状态降为 example/historical，直至重验；
- 状态一律由工具推导回写，禁止手写。

### 4.4 示例（示意值，非实测）

样板档位 `glm-5.2/a3/vllm-ascend/agg/w8a8`，主配套 Motor 3.2.0 + vLLM-Ascend 0.30.0 + CANN 8.x，profile `chat-1k1k-c64`：部署 pass、smoke pass、kv_affinity pass、gsm8k 0.86（基线 0.87，偏差 -0.01，容忍 0.02 内）pass、性能 ttft_p99 1800ms / itl 22ms（及格线 2000/25）pass → overall pass → status supported。若精度未跑，则 untested: [accuracy]，overall partial，status example。

---

## 5. 评审重点（开放问题）

| # | 问题 | 决策时点 |
| --- | --- | --- |
| 1 | 推荐档位清单与打标规则（谁说了算、依据什么） | P0 |
| 2 | 主版本配套的具体版本号（Motor / vLLM-Ascend / CANN） | P0 |
| 3 | 首批 profile：chat 的 ISL/OSL/并发取值；agentic trace 来源（Mooncake 或其他） | P0 |
| 4 | 特性 check 项清单：每个 features_enabled 的判定方法与预期输出 | P0 |
| 5 | 及格线数值、精度偏差容忍度 | 样板验证后回填 |
| 6 | metrics 字段细节（以 inference-perf/AISBench 实际输出为准） | 样板验证后回填 |
| 7 | 证据格式：采用 CTRF 还是自定义最小格式 | P0 |
| 8 | 工具版本钉死（inference-perf / AISBench） | P0 |
| 9 | G1/G2 定稿 | 样板跑通 + 第二模型试接入后 |

---

## 6. 附：与现有开发计划的对应

- 本计划书 G1/G2 = xlsx P0-1（统一对象）+ P0-5（数据模型）的展开与合并；
- D2 单组主配套 = P0-4 版本管理的最小可行版，多版本矩阵裁剪；
- 验证四层 + 特性级 check = P0-2 验证范围的细化（原"部署+精度+性能"补功能层）；
- G6 命令生成 = 问题 5（两套真相）的解法；
- G8 效仿指南 = 打样验收标准（第二模型可接入）。