// Role and cache settings follow docs/zh/user_guide/features at the catalog commit.
const scheduler = 'scheduler = cfg["motor_coordinator_config"].setdefault("scheduler_config", {})';
const role = r => r.h[0] ? 'union' : 'prefill';
const pinnedAffinity = r => r.path === 'sglang/models/deepseek_v4_flash_0731/A3';
const read = (name, label) => `read -rp "${label}：" ${name} </dev/tty
export ${name}`;

// The main attention group's event size can differ from the engine's block size.
function eventSize(r) {
  if (r.engine !== 'vLLM' || r.feature === '长上下文') return null;
  if (r.model === 'GLM-5.3-Flash') return 1152;
  if (r.model === 'DeepSeek-V4-Pro') return {A2:256, A3:512, '950':128}[r.hw];
  if (['DeepSeek-V3.1','DeepSeek-V4-Flash','DeepSeek-V4.1-Flash',
    'GLM-5.1','GLM-5.2','GLM-5.3','Qwen3-235B'].includes(r.model)) return 128;
  return null;
}

function affinity({r,on}) {
  if (pinnedAffinity(r)) return {
    py:'cfg["kv_conductor_config"]["model_path"] = weights',
    guide:'此模板已配置 KV 亲和。保留原有 128 token 事件粒度和回放端口，按新权重路径更新 KV Conductor。'
  };
  const size = eventSize(r);
  const vllm = r.engine === 'vLLM';
  const fixBlock = r.model === 'DeepSeek-V4-Pro' && r.hw === 'A2';
  return {
    before:size ? '' : read('KV_BLOCK_SIZE','请根据主注意力组 BlockStored 事件输入实际 token 粒度'),
    py:`${scheduler}
scheduler["prefill_scheduler_type"] = "kv_cache_affinity"
for role_key in ("motor_engine_prefill_env", "motor_engine_decode_env", "motor_engine_union_env"):
    if role_key in env_cfg:
        env_cfg[role_key].setdefault("PYTHONHASHSEED", 0)
kv_engine = cfg["motor_engine_${role(r)}_config"]["engine_config"]
${fixBlock ? 'kv_engine["block-size"] = 64\n' : ''}${!vllm ? `for key in ("disable_radix_cache", "disable-radix-cache"):
    if key in kv_engine:
        kv_engine[key] = False
` : `kv_engine.pop("no-enable-prefix-caching", None)
kv_engine["enable-prefix-caching"] = True
`}kv_engine.setdefault("kv-events-config", {}).update(
    publisher="zmq", enable_kv_cache_events=True, endpoint="tcp://*:5557", topic="kv-events")
event_size = ${size || 'int(os.environ["KV_BLOCK_SIZE"])'}
if event_size <= 0:
    raise SystemExit("KV 事件粒度须为正整数")
cfg.setdefault("kv_conductor_config", {}).update(
    block_size=event_size, http_server_port=13333, model_path=weights, engine_type="${r.engine.toLowerCase()}")${vllm && !on.has('render') ? '\ncfg["motor_coordinator_config"].setdefault("render_config", {})["enable"] = False' : ''}`,
    guide:`核对 ${role(r)} 的 KV 事件端口 5557 与 Conductor 的 13333 端口。${size ? `按典配使用 ${size} token 的事件粒度。` : '先用基线日志确认主注意力组的实际事件粒度。'}${fixBlock ? '本例固定 Prefill 的 block-size 为 64。' : ''}修改并行参数或引擎版本后，检查 event_parsed 日志。${on.has('pool') ? '此处仅启用显存亲和，若需统计池化命中，请另接后端事件源。' : ''}`
  };
}

export const scheduling = [
  {
    id:'bucket', title:'动态分桶', desc:'按请求长度与实时负载分配推理实例。', doc:'inference_scheduling/dynamic_bucket.md',
    disabled:({r,on}) => r.h[0] && on.has('affinity') ? '混部的 Union 只能选择一种内置策略，已选择 KV 亲和。' : '',
    apply:({r}) => {
      const target = r.h[0] ? 'Union' : 'Decode';
      const boundary = Math.min(32768, Math.floor(r.context / 2) || 32768);
      return {
        py:`${scheduler}
scheduler.update(${r.h[0] ? 'prefill' : 'decode'}_scheduler_type="dynamic_bucket",
                 dynamic_bucket_boundaries=[${boundary}], dynamic_bucket_counts=[1, 1])`,
        guide:`在 ${target} 端以 ${boundary} token 划分长短请求，实例按 1∶1 分配。只有一个实例时无法分流，建议扩至两个以上后检查分桶日志。`
      };
    }
  },
  {
    id:'plugin', title:'自定义选点插件', desc:'优先采用自定义选点策略，异常时回退到内置策略。', doc:'inference_scheduling/scheduler_policy_plugin.md',
    apply:({r}) => ({
      before:read('MOTOR_PLUGIN','已安装的选点插件入口名'),
      py:`${scheduler}
plugin_name = os.environ["MOTOR_PLUGIN"].strip()
if not plugin_name:
    raise SystemExit("请提供选点插件入口名")
scheduler["policy_plugin"] = [{
    "role": ["${role(r)}"], "name": plugin_name,
    "timeout_ms": 100, "startup_timeout_ms": 5000, "cooldown_seconds": 30
}]`,
      guide:`在所有 Coordinator 推理镜像预装可信的 API v2 插件，填写 mindie_motor.scheduling_policies 入口名。检查 Scheduling plugin loaded 日志中的 ${role(r)} 角色。`
    })
  },
  {
    id:'affinity', title:'KV Cache 亲和', desc:'优先路由到已有相同前缀缓存的实例。', doc:'inference_scheduling/kvcache_affinity.md',
    defaultOn:({r}) => pinnedAffinity(r),
    disabled:({r,on}) => pinnedAffinity(r) ? '源模板已启用 KV 亲和。' :
      r.h[0] && on.has('bucket') ? '混部的 Union 已选择动态分桶。' : '',
    apply:affinity
  },
  {
    id:'render', title:'Render 分词', desc:'在 CPU 侧执行对话模板渲染与分词。', doc:'inference_scheduling/render.md',
    apply:() => ({
      py:`cfg["motor_coordinator_config"].setdefault("render_config", {}).update(
    enable=True, backend="python", endpoint={"host": "127.0.0.1", "port": 8100})`,
      guide:'使用支持 vllm launch render 的镜像，预留 CPU 与 8100 端口，确认 Render 可读取相同版本的权重、分词器和对话模板。'
    })
  },
  {
    id:'agent', title:'Agent 会话亲和', desc:'让同一会话的多轮请求复用推理实例。', doc:'inference_scheduling/agent_hint.md',
    apply:() => ({
      py:`env_cfg.setdefault("motor_coordinator_env", {}).update(
    MOTOR_SESSION_AFFINITY="1", MOTOR_SESSION_AFFINITY_SHARED="1")`,
      guide:'确认 Coordinator 可写 /dev/shm。客户端启用 Agent Hint 插件发送 X-Agent-Hint 请求头，连续发送同一会话请求，查看 scheduled 日志中的 aff 字段。'
    })
  },
  {
    id:'tokens', title:'max_tokens 自适应', desc:'根据剩余上下文动态收紧输出长度上限。', doc:'inference_scheduling/max_tokens_adaptation.md',
    apply:({r}) => ({
      before:r.context ? '' : read('MOTOR_CONTEXT','引擎实际可用上下文上限，分离部署取两端较小值'),
      py:`budget = cfg["motor_coordinator_config"]
budget["context_budget_mode"] = "on"${r.h[0] || !r.context ? `
context_limit = ${r.context || 'int(os.environ["MOTOR_CONTEXT"])'}
if context_limit <= 0:
    raise SystemExit("上下文上限须为正整数")
budget.setdefault("aigw", {}).update(p_max_seqlen=context_limit, d_max_seqlen=context_limit)` : ''}`,
      guide:'确认 Coordinator 可读取同版本分词器，并核对 aigw 上下文上限。仅调整正整数 max_tokens 或 max_completion_tokens，输入已超长时需先缩短输入。'
    })
  }
];

function autoScale({r}) {
  const policy = n => `{"min_replicas": 1, "max_replicas": ${Math.max(n, 4)}, "target": 0.8}`;
  return {
    before:r.h[0] ? read('UNION_METRIC','Union 已注册的外部利用率指标名，指标值范围 0 至 1') : '',
    py:r.h[0] ? `metric = os.environ["UNION_METRIC"].strip()
if not metric:
    raise SystemExit("混部必须填写外部指标名称")
cfg["scaling_policy"] = {"union": ${policy(r.h[0])}}
cfg["scaling_policy"]["union"]["metric"] = metric` :
      `cfg["scaling_policy"] = {
    "prefill": ${policy(r.p[0])},
    "decode": ${policy(r.d[0])}
}`,
    after:'kubectl get hpa -n "$NS"',
    guide:'先安装 Infer Operator 26.1.0 或以上版本和外部指标适配器，按角色聚合利用率并匹配 HPA 的标签选择器。示例目标为 80%，按 NPU 余量核对副本上下限，部署后确认 HPA 能读取指标。'
  };
}

export const scaling = [
  {
    id:'auto', title:'自动扩缩容', desc:'根据各角色的负载指标自动调整副本数。', doc:'scaling_deployment/auto_scaling.md',
    disabled:({r,on}) => !['infer_service_set','rbg'].includes(r.mode) ? '需要 InferServiceSet 或 RBG 部署模式。' :
      on.has('manual') ? '请先取消同角色的手动扩缩容。' : '',
    apply:autoScale
  },
  {
    id:'manual', title:'手动扩缩容', desc:'部署完成后按需修改已有角色的实例数。', doc:'scaling_deployment/manual_scaling.md',
    disabled:({r,on}) => r.mode === 'single_container' ? '单容器不支持手动扩缩容。' :
      on.has('auto') ? '请先停用同角色的自动扩缩容策略。' : '',
    apply:({r}) => ({
      after:`(
set -eu
kubectl config current-context
kubectl get configmap motor-config -n "$NS"
vi "$CFG/user_config.json" </dev/tty
read -rp "确认对 $NS 更新实例数？输入 yes 继续：" SCALE_CONFIRM </dev/tty
if [[ "$SCALE_CONFIRM" == yes ]]; then
  python3 deploy.py --config_dir "$CFG" --update_instance_num
  kubectl get pods -n "$NS" -o wide
fi
)`,
      guide:`服务部署完成后按需执行。在原配置 motor_deploy_config 中仅改 ${r.h[0] ? 'hybrid_instances_num' : 'p_instances_num 或 d_instances_num'}，实例数保持在 1 至 16 之间，不改镜像或挂载。`
    })
  },
  {
    id:'snapshot', title:'容器快照', desc:'保存运行状态，后续启动时从快照恢复。', doc:'scaling_deployment/container_snapshot.md',
    disabled:({r,on}) => r.hw === '950' ? '容器快照仅支持 A2 和 A3。' :
      r.mode !== 'infer_service_set' ? '需要默认的 MindCluster CRD 部署模式。' :
      on.has('pool') || on.has('dp') || on.has('d2d') ? '与 KV 池化、DP 域缩容、D2D 权重加载互斥。' : '',
    apply:() => ({
      before:[read('HOST_SNAPSHOT','宿主机快照目录绝对路径，不得挂入容器'), read('DEVICE_SNAPSHOT','设备快照权重目录绝对路径')].join('\n'),
      py:`host_snap, device_snap = (Path(os.environ[k]) for k in ("HOST_SNAPSHOT", "DEVICE_SNAPSHOT"))
if any(not p.is_absolute() or ".." in p.parts or p == Path("/") for p in (host_snap, device_snap)):
    raise SystemExit("请指定独立的快照绝对路径")
for mount in (Path("/mnt"), Path(weights), device_snap):
    if host_snap == mount or host_snap in mount.parents or mount in host_snap.parents:
        raise SystemExit("宿主机快照目录不得与容器挂载目录重叠")
cfg["motor_container_snapshot_config"] = {
    "enable_snapshot": True, "host_snapshot_image_path": str(host_snap),
    "mnt_mount_path": "/mnt", "device_snapshot_weight_path": str(device_snap)
}`,
      guide:'需使用 Containerd、vLLM 与 vLLM-Ascend 0.30.0 配套镜像、openEuler 24.03 及以上版本或 HCE 3.0，并安装定制 CRIU 3.19。保留镜像中的快照补丁，关闭 Node Manager 配置热更新。首次冷启动制作快照，模型或并行配置变化时请更换快照目录。'
    })
  },
  {
    id:'d2d', title:'D2D 权重加载', desc:'从已就绪的同角色实例直传模型权重。', doc:'scaling_deployment/startup_acceleration.md',
    disabled:({r,on}) => r.hw === '950' ? 'D2D 权重加载仅支持 A2 和 A3。' :
      on.has('snapshot') ? '请先关闭容器快照。' : '',
    apply:({r}) => ({
      py:`for loader_role in ("prefill", "decode", "union"):
    section = cfg.get(f"motor_engine_{loader_role}_config")
    if section:
        engine = section["engine_config"]
        loader = engine.setdefault("model-loader-extra-config" if "model-loader-extra-config" in engine else "model_loader_extra_config", {})
        loader.update(source="auto", listen_port=10000)`,
      guide:`需要 vLLM Ascend 27.1 或以上版本。首个实例仍需本地权重，后续实例从同角色 ACTIVE 节点加载。预留 10000 加 rank 对应的集群内部端口，MTP 另加 10000。${['DeepSeek-V3.1','DeepSeek-V4-Flash','DeepSeek-V4-Pro','GLM-5.1'].includes(r.model) ? '请对照教程核对量化格式和 MTP 设置。' : '教程未列出此型号的验证结果，请先在测试集群验证。'}`
    })
  }
];
