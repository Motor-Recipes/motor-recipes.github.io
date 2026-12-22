// Sections are merged into the original template. vLLM accepts both flag
// spellings, but writing both can discard options from the original section.
const additional = 'engine.setdefault("additional-config" if "additional-config" in engine else "additional_config", {})';
const controller = 'cfg.setdefault("motor_controller_config", {})';
const ft = controller + '.setdefault("fault_tolerance_config", {})';
const coord = 'cfg["motor_coordinator_config"]';
const roles = r => JSON.stringify(r.h[0] ? ['union'] : r.e[0] ? ['encode', 'prefill', 'decode'] : ['prefill', 'decode']);
const pd = r => r.p[0] && r.d[0] && !r.e[0] ? '' : '需要 PD 分离部署';
const snapshotConflict = on => on.has('snapshot') ? '请先关闭容器快照' : '';
const ask = (key, text) => `read -rp "${text}：" ${key} </dev/tty
export ${key}`;

// ScaleP2D must leave at least one healthy Prefill instance in service.
export const scalePrefill = r => Math.max(r.p[0], 1 + Math.ceil(r.d[1] / Math.max(1, r.p[1])));

export const recovery = [
  {
    id:'request', title:'请求重调度', desc:'节点故障时将流式请求转到健康实例续推。',
    doc:'fault_tolerance/request_rescheduler.md',
    disabled:({r}) => r.e[0] ? '需使用 PD 分离或混部路由' : '',
    apply:() => ({
      py:`retry = ${coord}.setdefault("exception_config", {})
retry.setdefault("reschedule_config", {})["enable"] = True
retry.setdefault("max_retry", 5)
retry.setdefault("retry_delay", 0.2)`,
      guide:'为故障后的转发预留健康实例和 Coordinator 缓存空间。输出后的续推要求 vLLM 支持 return_token_ids，仅用于 n=1 的普通文本流式请求，避免工具调用、结构化输出和多模态输入。',
    }),
  },
  {
    id:'reschedule', title:'实例重调度', desc:'由集群在健康节点重建故障实例。',
    doc:'fault_tolerance/instance_rescheduling.md',
    defaultOn:({platform}) => platform === 'Kubernetes',
    apply:({on}) => ({
      py:on.has('fast') ? `for role in ("prefill", "decode"):
    labels = cfg[f"motor_engine_{role}_config"].setdefault("additional_labels", {})
    labels["pod-rescheduling"] = "on"` : '',
      after:'kubectl get pods -n "$NS" -L fault-scheduling,fault-retry-times,pod-rescheduling',
      guide:'部署模板默认启用实例重调度。确认 MindCluster 和 Volcano 已安装，并预留符合节点标签与网络要求的备用 NPU。检查推理 Pod 标签，使用 external-force-pod-failed 时还需 pod-rescheduling=on。',
    }),
  },
  {
    id:'relaunch', title:'故障引擎重启', desc:'保留原容器和资源，重启故障引擎进程。',
    doc:'fault_tolerance/engine_relaunch.md',
    defaultOn:() => true,
    apply:({platform,on}) => ({
      py:`${ft}.update(
    enable_fault_tolerance=True, enable_engine_relaunch=True${on.has('scale') ? '' : ', enable_scale_p2d=False'})`,
      guide:'Controller 与 NodeManager 默认支持引擎重启。' + (platform === 'Docker' ? 'Docker 需另行配置容器重启管理，重启失败时需人工恢复。' : '观察 Controller 与 NodeManager 日志，确认故障实例重新就绪。'),
    }),
  },
  {
    id:'fast', title:'引擎快恢', desc:'在原实例上恢复 HBM 不可纠正错误。',
    doc:'fault_tolerance/fast_recovery.md',
    disabled:({r,on}) => pd(r) || (r.hw === 'A2' ? '仅支持 A3 超节点或 950 系列' :
      r.mode === 'single_container' ? '需要分角色管理的推理 Pod' : snapshotConflict(on)),
    apply:() => ({
      py:`${ft}.update(
    enable_fault_tolerance=True, enable_fast_recovery=True,
    enable_hbm_uce_recovery=True, enable_token_reinference=False,
    enable_no_fault_code_recovery=False)
for role in ("prefill", "decode"):
    engine = cfg[f"motor_engine_{role}_config"]["engine_config"]
    engine.update(enable_fault_tolerance=True, cpu_distributed_timeout_seconds=30)
    ${additional}["npu_op_timeout_seconds"] = 30`,
      guide:'确认 DevicePlugin 能上报故障码，镜像支持 vLLM 原生容错。这里仅开启 P、D 两端的 HBM UCE 快恢，可与请求重调度共用。灵衢网络 Token 重推需要双 Pod 跨机 Decode，且与请求重调度冲突，保持关闭。',
    }),
  },
  {
    id:'scale', title:'ScaleP2D 恢复', desc:'严重故障时释放部分 Prefill 资源重建 Decode。',
    doc:'fault_tolerance/scale_p2d.md',
    disabled:({r}) => pd(r) || (r.hw === '950' ? '仅支持 A2 或 A3 同构节点' :
      r.mode !== 'infer_service_set' ? '需要 InferServiceSet 管理 P、D 实例' : ''),
    apply:({r}) => ({
      py:`deploy["p_instances_num"] = ${scalePrefill(r)}
if "prefill" in cfg.get("scaling_policy", {}):
    policy = cfg["scaling_policy"]["prefill"]
    policy.update(min_replicas=deploy["p_instances_num"], max_replicas=max(policy["max_replicas"], deploy["p_instances_num"] + 1))
${ft}.update(
    enable_fault_tolerance=True, enable_scale_p2d=True,
    scale_p2d_d_instance_reinit_wait_timeout=60, strategy_center_check_interval=1)`,
      guide:`使用 MindCluster 26.1.0 及以上版本，确认 P 和 D 可共享同规格节点。配方配置 ${scalePrefill(r)} 个 P 实例，确保释放资源后仍保留至少 1 个。仅处理 L4 及以上 Decode 故障，扩缩容时也要保留冗余。`,
    }),
  },
  {
    id:'dp', title:'DP 域缩容', desc:'移除故障 DP rank，由剩余专家继续推理。',
    doc:'fault_tolerance/dp_scale_down.md',
    disabled:({r,on}) => r.hw !== 'A3' ? '仅支持 A3 超节点' :
      r.h[0] || r.e[0] || !r.path.startsWith('vllm/models/') ? '当前模板缺少支持多 DP 和专家并行的 Decode 配置' :
      on.has('d2d') ? '请先关闭 D2D，使用默认权重加载器' : snapshotConflict(on),
    apply:() => ({
      before:ask('REDUNDANT_EXPERTS','冗余专家数（按单 DP rank 专家槽位数 × 预计移除次数估算）'),
      py:`redundant = int(os.environ["REDUNDANT_EXPERTS"])
engine = cfg["motor_engine_decode_config"]["engine_config"]
if redundant < 1 or engine.get("data_parallel_size", 1) < 2 or not engine.get("enable_expert_parallel"):
    raise SystemExit("DP 域缩容需要多 DP、专家并行和冗余专家")
${ft}.update(
    enable_fault_tolerance=True, enable_dp_scale_down=True,
    dp_scale_down_config=dict(request_timeout_sec=10.0, poll_interval_sec=1.0, execution_deadline_sec=60))
engine.update(enable_fault_tolerance=True, data_parallel_external_lb=True,
              data_parallel_size_local=1, enable_dsa_cp=False,
              enable_eplb=True, cpu_distributed_timeout_seconds=30)
engine["prefill-context-parallel-size" if "prefill-context-parallel-size" in engine else "prefill_context_parallel_size"] = 1
engine.setdefault("eplb_config", {})["num_redundant_experts"] = redundant
${additional}["ft_communication_abort_timeout"] = 30
budget = int(engine.get("max-num-batched-tokens", engine.get("max_num_batched_tokens", 32)))
engine["cudagraph_capture_sizes"] = sorted(set([4, 8, 12, 16, 20, 24, 28, 32, budget]))
env_cfg.setdefault("motor_common_env", {})["ASCEND_LOCAL_COMM_RES"] = json.dumps({"version": "1.2"})
env_cfg.setdefault("motor_engine_decode_env", {}).update(
    TASK_QUEUE_ENABLE="0", HCCL_ASYNC_ERROR_HANDLING="0", HCCL_EXEC_TIMEOUT="29")`,
      guide:'仅修改 Decode。使用 DefaultModelLoader，核实 vLLM-Ascend 支持容错与 EPLB。按专家槽位规划冗余并预留显存。核对 CUDA Graph 最大捕获尺寸能覆盖模板批次预算，长上下文尤其要评估显存开销。',
    }),
  },
  {
    id:'standby', title:'主备倒换', desc:'为 Controller 和 Coordinator 各部署主备副本。',
    doc:'fault_tolerance/standby.md',
    disabled:({r,platform}) => platform === 'Docker' ? 'Docker 主备需按双机 HA 教程单独规划容器与探测地址' :
      r.mode === 'single_container' ? '需要独立部署 Controller 和 Coordinator 主备副本' : '',
    apply:() => ({
      before:ask('ETCD_HOST','ETCD 服务证书覆盖的主机名或 IPv4，不含协议与端口'),
      py:`import re
host = os.environ["ETCD_HOST"].strip()
if not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9.-]*", host):
    raise SystemExit("请核对 ETCD 主机名或 IPv4")
for name in ("controller", "coordinator"):
    component = cfg.setdefault(f"motor_{name}_config", {})
    component.setdefault("standby_config", {})["enable_master_standby"] = True
    component.setdefault("etcd_config", {}).update(etcd_host=host, etcd_port=2379)
    if deploy.get("deploy_mode", "infer_service_set") == "infer_service_set":
        spec = component.setdefault("template_spec", {}).setdefault("spec", {})
        pod = spec.setdefault("template", {}).setdefault("spec", {})
        anti = pod.setdefault("affinity", {}).setdefault("podAntiAffinity", {})
        anti.setdefault("requiredDuringSchedulingIgnoredDuringExecution", []).append({
            "labelSelector": {"matchLabels": {"app": f"mindie-motor-{name}"}},
            "topologyKey": "kubernetes.io/hostname"
        })
deploy.setdefault("tls_config", {})["etcd_tls_config"] = {
    "enable_tls": True, "ca_file": "/mnt/motor-etcd-tls/ca.pem",
    "cert_file": "/mnt/motor-etcd-tls/client.pem", "key_file": "/mnt/motor-etcd-tls/client.key"
}`,
      guide:'预先部署支持双向 TLS 的三节点 ETCD 集群，限制 2379 端口访问，并在各节点 /mnt/motor-etcd-tls/ 准备 ca.pem、client.pem、client.key。检查反亲和性，确保同一组件的两个 Pod 分布在不同节点，正常情况下仅主副本就绪。',
      after:'kubectl get pods -n "$NS" -o wide',
    }),
  },
  {
    id:'health', title:'虚推健康探测', desc:'通过轻量推理检测引擎是否仍能生成内容。',
    doc:'fault_tolerance/sim_inference.md',
    disabled:({r}) => r.e[0] ? '仅适用于 PD 分离或混部' : '',
    defaultOn:({r}) => r.engine === 'SGLang',
    apply:({r}) => r.engine === 'SGLang' ? {
      guide:'NodeManager 启动 SGLang 时默认启用原生生成式 /health 探针，无需额外打开 vLLM 虚推开关。',
    } : {
      py:`for role in ${roles(r)}:
    cfg[f"motor_engine_{role}_config"].setdefault("health_check_config", {}).update(
        enable_virtual_inference=True, npu_usage_threshold=3, max_failure_count=6,
        virtual_inference_warmup_timeout=300.0, virtual_inference_timeout=5.0,
        health_collector_timeout=5, health_collector_timeout_retry_attempts=3)
    env_cfg.setdefault(f"motor_engine_{role}_env", {})["ASCEND_GLOBAL_LOG_LEVEL"] = "3"`,
      guide:'确认引擎最终日志级别为 ERROR。Motor 只探测 vLLM 非 headless 的 DP rank 0 端点，预热超时为 300 秒，常规探测超时为 5 秒。',
    },
  },
  {
    id:'limit', title:'服务限流', desc:'按推理 Worker 设置入口请求额度。',
    doc:'fault_tolerance/rate_limiting.md',
    apply:() => ({
      before:ask('WORKER_LIMIT','每个推理 Worker 每 60 秒请求额度（回车采用 1000）'),
      py:`quota = int(os.environ["WORKER_LIMIT"] or "1000")
if quota < 1:
    raise SystemExit("每个 Worker 请求额度须为正整数")
${coord}.setdefault("rate_limit_config", {}).update(
    enable_rate_limit=True, provider="simple", max_requests=quota, window_size=60)`,
      guide:'simple 模式下，每个 Worker 单独维护令牌桶。按总额度除以 Worker 数量设置单进程额度，超限返回 HTTP 429，客户端应退避重试。',
    }),
  },
];

export const security = [
  {
    id:'precision', title:'精度检测', desc:'检测 Decode 输出中异常重复的 Token。',
    doc:'maintenance_testing_security/precision_detection.md',
    disabled:({r}) => pd(r),
    apply:({r}) => ({
      py:`engine = cfg["motor_engine_decode_config"]["engine_config"]
runtime = ${additional}.setdefault("runtime_config", {})
runtime.setdefault("detector", {}).setdefault("token_repeat", {})["enabled"] = True
${controller}["precision_auto_recovery_enabled"] = False`,
      guide:(r.hw === '950' ? 'Decode 须使用 950PR。' : '') + '使用带 Runtime Guard 的 vLLM-Ascend 镜像，通过 Coordinator 发起推理。重复 Token 告警仅供排查，请对照输出和日志人工确认，自动终止实例保持关闭。',
    }),
  },
  {
    id:'trace', title:'链路追踪', desc:'将 Coordinator 与推理引擎的调用链导出到 OTLP。',
    doc:'maintenance_testing_security/tracing.md',
    apply:({r}) => ({
      before:ask('OTLP_URL','OTLP/HTTP 接收地址（https://主机:4318/v1/traces）'),
      py:`from urllib.parse import urlsplit
endpoint = os.environ["OTLP_URL"].strip()
url = urlsplit(endpoint)
if url.scheme != "https" or not url.hostname or url.username is not None or not url.path.endswith("/v1/traces") or url.query or url.fragment:
    raise SystemExit("请使用不含凭据的 HTTPS OTLP/HTTP 地址，路径以 /v1/traces 结尾")
${coord}.setdefault("tracer_config", {})["endpoint"] = endpoint
otel = dict(OTEL_EXPORTER_OTLP_TRACES_INSECURE="false",
            OTEL_EXPORTER_OTLP_TRACES_PROTOCOL="http/protobuf")
env_cfg.setdefault("motor_coordinator_env", {}).update(OTEL_SERVICE_NAME="mindie-motor", **otel)
for role in ${roles(r)}:
    cfg[f"motor_engine_{role}_config"]["engine_config"]["otlp-traces-endpoint"] = endpoint
    env_cfg.setdefault(f"motor_engine_{role}_env", {}).update(OTEL_SERVICE_NAME=f"vllm-server-{role}", **otel)`,
      guide:'在镜像内安装 OpenTelemetry SDK 与 OTLP 导出器，预先配置 HTTPS 接收端。使用私有 CA 时挂载证书并设置 OTEL_EXPORTER_OTLP_TRACES_CERTIFICATE。请求完成后按 trace ID 核对各段耗时。',
    }),
  },
  {
    id:'pmcc', title:'数据混淆推理', desc:'借助 Render 和预混淆权重保护文本 Token。',
    doc:'maintenance_testing_security/data_obfuscation.md',
    disabled:({r}) => pd(r),
    apply:() => ({
      before:ask('OBF_FILE','离线权重对应的混淆参数 JSON 绝对路径（权限 600）'),
      py:`secret = Path(os.environ["OBF_FILE"])
if not secret.is_absolute() or not secret.is_file() or secret.stat().st_mode & 0o077:
    raise SystemExit("请使用仅当前用户可读的混淆参数文件")
params = json.loads(secret.read_text(encoding="utf-8"))
seed, ids = params.get("seed_content"), params.get("token_white_list")
if not isinstance(seed, str) or not seed.strip() or not isinstance(ids, list) or not all(type(i) is int and i >= 0 for i in ids):
    raise SystemExit("请检查混淆参数 seed_content 和 token_white_list")
path.chmod(0o600)
${coord}.setdefault("render_config", {}).update(
    enable=True, backend="python", enable_token_only_decode=True)
${coord}["token_obfuscation_config"] = {
    "enable": True, "token_white_list": ids, "seed_content": seed, "image_config": {"enable": False}
}`,
      guide:'仅开启文本混淆。先用同版 ai-asset-obfuscate 生成混淆权重，权重路径指向该目录。另备权限 600 的 JSON，包含相同 seed_content 字符串及 token_white_list 整数数组。限制配置文件、生成物及 ConfigMap 读权限，严禁将种子入库或写入日志。仅使用 /v1/chat/completions 和 /v1/completions，流式调用需 vLLM 0.27.0 及以上版本。',
    }),
  },
];
