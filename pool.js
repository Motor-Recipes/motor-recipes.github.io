const dir = 'inference_scheduling/kv_cache_store/';
const isUcm = r => r.path === 'vllm/ucm_pd';

export function defaultBackend(r) {
  return isUcm(r) ? 'ucm' : r.backend || 'memcache';
}

function poolLimit({r}) {
  if (r.engine !== 'vLLM' || !r.p[0] || !r.d[0] || r.e[0]) return '需要 vLLM 的 PD 分离配方';
  if (r.mode === 'single_container') return '本配方采用单容器部署，未配置独立的池化服务';
  if (r.path === 'vllm/models/deepseek_v4_flash/A5') return '该模板使用 V2 传输，混合注意力池化需要 MooncakeHybridConnector';
  return '';
}

function backendLimit(ctx, id) {
  const {r, platform} = ctx;
  if (isUcm(r) && id !== 'ucm') return '此模板固定使用 UCM 的共享存储和连接器';
  if (id === 'yuanrong' && r.hw === '950') return '元戎教程仅列出 A2 与 A3';
  if (platform === 'Docker' && id === 'ucm') return '本方案需要 Kubernetes 的 RWX 存储卷';
  if (platform === 'Docker' && id === 'yuanrong') return '本方案使用 Kubernetes Pod 启动元戎 Worker';
  return poolLimit(ctx);
}

export const backends = [
  {id:'memcache', title:'MemCache', desc:'按硬件选择进程内或独立进程模式', doc:dir+'memcache.md', doc950:dir+'memcache_950.md'},
  {id:'mooncake', title:'Mooncake', desc:'通过共享内存池复用 KV，支持按水位淘汰', doc:dir+'mooncake.md'},
  {id:'yuanrong', title:'元戎 Yuanrong', desc:'接入外部 ETCD，随引擎启动 Worker', doc:dir+'yuanrong.md'},
  {id:'ucm', title:'UCM', desc:'Prefill 侧使用 Cache 与 POSIX 分层存储', doc:dir+'ucm.md'},
].map(item => ({...item, disabled:ctx => backendLimit(ctx,item.id)}));

// Keep all model-specific transport settings, including hybrid attention and P/D topology.
function connectors(backend) {
  const ucm = backend === 'ucm';
  const store = ucm ? `    if side == "decode":
        engine["kv_transfer_config"] = {**outer, **transport}
        continue
    pool_store = ucm_template["motor_engine_prefill_config"]["engine_config"]["kv_transfer_config"]["kv_connector_extra_config"]["connectors"][1]
    pool_store["kv_connector_extra_config"]["ucm_connectors"][0]["ucm_connector_config"]["posix_capacity_gb"] = 400`
    : `    pool_store = chain[1] if paired else dict(kv_connector="AscendStoreConnector", kv_role=transfer["kv_role"])
    pool_store.setdefault("kv_connector_extra_config", {})["backend"] = "${backend}"`;
  return `for side in ("prefill", "decode"):
    engine = cfg[f"motor_engine_{side}_config"]["engine_config"]
    transfer = engine["kv_transfer_config"]
    paired = transfer["kv_connector"] == "MultiConnector"
    chain = transfer["kv_connector_extra_config"]["connectors"] if paired else [transfer]
    transport = chain[0]
    outer = {k:v for k,v in transfer.items() if k not in ("kv_connector", "kv_connector_extra_config")}
${store}
    engine["kv_transfer_config"] = dict(outer, kv_connector="MultiConnector",
        kv_connector_extra_config={"connectors": [transport, pool_store]})`;
}

function memcache({r, on}) {
  const standalone = r.hw === 'A3' || on.has('migration');
  const a5worker = r.hw === '950' && !standalone;
  const mode = standalone ? 'standalone' : 'inprocess';
  const protocol = {A2:'device_rdma', A3:'device_sdma', '950':'device_urma'}[r.hw];
  const unit = standalone ? '每个独立 LocalService' : '每个引擎 worker';
  return {
    before:`read -rp "${unit} 的 DRAM 容量（整数 GB）: " MMC_GB </dev/tty
export MMC_GB`,
    py:`import re
mmc_size = os.environ["MMC_GB"].strip()
if not mmc_size.isdecimal() or not 1 <= int(mmc_size) <= 1024:
    raise SystemExit("MemCache 容量需在 1–1024 GB 之间，请核对实际可用内存")
mmc_size = str(int(mmc_size)) + "GB"
${r.backend === 'memcache' ? 'cfg["kv_cache_store_config"].update' : 'cfg["kv_cache_store_config"] = dict'}(backend="memcache", local_service_mode="${mode}")
${a5worker ? 'env_cfg.setdefault("motor_common_env", {})["MMC_A5_INPROCESS_DRAM_SIZE"] = mmc_size\n' : ''}for mode in ("inprocess", "standalone"):
    conf = Path("startup/roles/kv_store_backends/memcache") / f"mmc-local-{mode}.conf"
    text = conf.read_text(encoding="utf-8")
    size = ${a5worker ? '"0GB"' : `mmc_size if mode == "${mode}" else "0GB"`}
    for key, value in {"protocol":"${protocol}", "dram.size":size}.items():
        name = "ock.mmc.local_service." + key
        text, count = re.subn("(?m)^" + re.escape(name) + " *=.*$", name + " = " + value, text)
        if count != 1:
            raise SystemExit(f"请检查 {conf} 的 {name}")
    conf.write_text(text, encoding="utf-8")`,
    guide:`MemCache 采用 ${mode} 模式和 ${protocol} 协议。请按${unit}填写可分配的 DRAM 容量，预留系统和推理内存。${r.hw === '950' ? '本方案按 Device UB 配置，跨超节点使用 1825 网卡时请先按 950 教程调整链路。' : r.hw === 'A3' ? '请确认 HCCS 链路可用。' : '请确认 RoCE 链路可用。'}`
  };
}

function mooncake({r}) {
  return {
    py:r.backend === 'mooncake' ? '' : `cfg["kv_cache_store_config"] = dict(backend="mooncake", enable=True, port=50088,
    global_segment_size="2GB", eviction_high_watermark_ratio=0.9, eviction_ratio=0.1)`,
    guide:`${r.backend === 'mooncake' ? '保留原配方的 Mooncake 容量和淘汰参数。' : 'Mooncake 初始分配 2GB 内存段，水位达到 90% 时淘汰 10%。'}请按硬件核对通信链路，并确保连接与传输超时均小于 KV 租约时长。`
  };
}

function yuanrong() {
  return {
    before:`read -rp "元戎使用的外部 ETCD 地址（IPv4:端口）: " YR_ETCD </dev/tty
export YR_ETCD`,
    py:`import ipaddress
etcd = os.environ["YR_ETCD"].strip()
host, _, port = etcd.partition(":")
ipaddress.IPv4Address(host)
if not port.isdecimal() or not 1 <= int(port) <= 65535:
    raise SystemExit("ETCD 端口需在 1–65535 之间")
cfg["kv_cache_store_config"] = dict(backend="yuanrong", etcd_address=etcd,
    worker_port=18481, shared_memory_size_mb=51200, worker_launcher=dict(
        start_args=[{"datasystem_home_dir":"/home/yuanrong"}, {"timeout":90}],
        worker_args=[{"node_timeout_s":20}, {"node_dead_timeout_s":30}]))`,
    guide:'镜像中预装元戎数据系统 wheel，确认 dscli 可用，所有 Pod 能访问外部 ETCD。每个 Worker 预留 50 GiB 共享内存和 18481 端口。'
  };
}

function ucm() {
  return {
    before:`read -rp "支持 ReadWriteMany 的 StorageClass 名称: " UCM_CLASS </dev/tty
export UCM_CLASS`,
    py:`import re
storage_class = os.environ["UCM_CLASS"].strip()
if len(storage_class) > 253 or not all(re.fullmatch("[a-z0-9]([-a-z0-9]*[a-z0-9])?", x) for x in storage_class.split(".")):
    raise SystemExit("请检查 StorageClass 名称")
ucm_template = json.loads((path.parents[2] / "model_configs/vllm/ucm_pd/user_config.json").read_text(encoding="utf-8"))
cfg["kv_cache_store_config"] = ucm_template["kv_cache_store_config"]
volume = ucm_template["motor_deploy_config"]["storage"][0]
volume["storage_class_name"] = storage_class
deploy["storage"] = [v for v in deploy.get("storage", []) if v.get("mount_path") != volume["mount_path"]] + [volume]
deploy.setdefault("dshm_size", "128Gi")`,
    guide:'在 Prefill 镜像预装 UCM，填写可动态分配 512 GiB RWX 卷的 StorageClass，检查 /mnt/ucm 可写。缓存预留 64 GB，POSIX 层设为 400 GB。Decode 保留直传，Motor 后端仍使用 Mooncake。'
  };
}

export const pooling = [
  {
    id:'pool', title:'KV Cache 池化', desc:'跨实例复用已计算的前缀缓存', doc:dir+'README.md',
    defaultOn:({r}) => Boolean(r.kv),
    disabled:ctx => ctx.r.kv ? '原配方内置池化，请保留连接器配置' : poolLimit(ctx),
    apply:ctx => {
      const {backend, r} = ctx;
      const result = {memcache, mooncake, yuanrong, ucm}[backend](ctx);
      if (!r.kv || defaultBackend(r) !== backend || backend === 'ucm') {
        result.py += '\n' + connectors(backend);
      }
      return result;
    }
  },
  {
    id:'migration', title:'KV Cache 迁移', desc:'故障重配置或主动缩容前转移缓存', doc:dir+'kv_migration.md',
    disabled:({r,platform,on,backend}) => {
      if (r.hw === 'A2') return '需要 A3 或 950 的独立 LocalService';
      if (platform !== 'Kubernetes') return '需要 Kubernetes 独立引擎 Pod';
      if (!on.has('pool') || backend !== 'memcache') return '请先开启 KV Cache 池化并选择 MemCache';
      return '';
    },
    apply:() => ({
      py:`cfg.setdefault("motor_controller_config", {}).setdefault("fault_tolerance_config", {}).update(
    enable_fault_tolerance=True, enable_kv_migration=True,
    enable_kv_migration_on_reconfiguration=True, kv_migration_timeout_sec=30)
cfg["kv_cache_store_config"].update(local_service_mode="standalone", enable_kv_drain_on_scale_in=True)`,
      guide:'已启用故障容错和独立进程模式，迁移超时 30 秒。确认 MemCache 支持异步 drain，命名空间已配置 Role 与 RoleBinding。保留同模型、引擎和并行配置的健康目标实例及足够 DRAM，通过日志中的 drain_id 检查迁移。'
    })
  }
];
