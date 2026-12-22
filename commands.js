import {commit} from './catalog.js';
import {context,effective,effects} from './features.js?v=3';
import {dockerSteps} from './docker.js?v=4';

export const upstream = 'https://gitcode.com/Ascend/MindIE-Motor';
export const docs = `${upstream}/blob/${commit}/docs/zh/user_guide`;
export const source = r => `${upstream}/tree/${commit}/model_configs/${r.path}`;
const roles = {e:'Encode', p:'Prefill', d:'Decode', h:'Hybrid'};
export function capacity(r) {
  const active = Object.keys(roles).filter(key => r[key][0]);
  let npu = 0;
  const detail = active.map(key => {
    const [instances,pods,units] = r[key];
    npu += instances*pods*units;
    return `${roles[key]} ${instances} 实例 × ${pods} Pod × ${units} NPU`;
  }).join('，');
  const layout = active.map(k => r[k][0] + (k === 'h' ? ' Hybrid' : k.toUpperCase())).join(' + ');
  return {npu,layout,detail};
}

function notes(r) {
  const hints = [];
  if (r.weights) hints.push(`请使用 ${r.weights} 格式的权重。`);
  if (r.context) hints.push(`模板的最大序列长度为 ${Number(r.context).toLocaleString('zh-CN')} 个 token。`);
  if (r.e[0]) hints.push('准备兼容严格 EPD 路由的 Motor 镜像和支持 encoder-only 的独立镜像。参考单图 FP8、8K 上下文的典配，核对 PR / DT 标签、EC 服务地址、网络与共享内存。');
  if (r.model.startsWith('Qwen3.8')) hints.push('检查 MemCache 与 MemFabric，版本均需达到 1.3.0 或以上。');
  if (r.engine === 'SGLang') hints.push('使用支持 SGLang 的镜像，逐项检查配置里的节点选择器，尤其是 kubernetes.io/hostname 示例值。');
  if (r.path.endsWith('ucm_pd')) hints.push('预先准备支持 RWX 的存储类，对齐 storage_class_name、storage_backends 与 mount_path。');
  if (r.feature === '长上下文') hints.push('保留长上下文模板的最大序列长度和缓存参数，核对设备可用内存与通信配置。');
  if (r.backend) hints.push(`此配置使用 ${({memcache:'MemCache',mooncake:'Mooncake'})[r.backend] || r.backend}，请核对镜像依赖和节点间网络。`);
  return hints.join('');
}

const input = (name, label, value) => value ?
  `${name}='${value.replaceAll("'", "'\\''")}'` :
  `read -rp "${label}：" ${name} </dev/tty`;

function prepare(r, docker) {
  const {npu,detail} = capacity(r);
  const env = docker ? '在各台服务器上准备 Docker、Python 3 和部署依赖。按上方菜单顺序分步复制命令。前三步在服务器 1 的同一个 Bash 终端中运行。' :
    `在有 kubectl 权限的管理机上确认当前集群和可用资源。${r.mode==='infer_service_set'?'集群需安装 MindCluster InferOperator。':''}点击 Copy all，将全部命令粘贴到 Bash 终端执行。也可以在同一个终端依次执行 Prepare、Configure、Deploy，每步成功后再继续。`;
  return {
    group: docker?'Host 1 · Prepare':'Prepare', title:'准备部署环境',
    body: `本配方共需 ${npu} 个 NPU（${detail}）。按环境文档安装驱动、固件及运行时，确保各节点已加载匹配 ${r.hw} 与 ${r.engine} 的镜像，并能从同一路径访问 ${r.model} 权重。${notes(r)}在准备配置的机器上安装 Git、Python 3（含 venv 和 pip）及 vi。${env}`,
    code: `git clone --filter=blob:none --no-checkout \\
  ${upstream}.git "$WORK"
git -C "$WORK" checkout --detach ${commit}
cd "$WORK/examples/deployer"
python3 -m venv "$WORK/.venv"
source "$WORK/.venv/bin/activate"
python3 -m pip install -r requirements.txt`,
  };
}

function configure(r, params, docker, changes) {
  const mount = docker?'/data':'/mnt';
  const editEnv = changes.some(i=>i.py?.includes('env_cfg'));
  return {
    group:docker?'Host 1 · Configure':'Configure', title:'填写镜像、权重与安全配置',
    body: `按提示填写镜像全名和权重目录的绝对路径。在 Environment 中预填的值会直接写入命令。命令将复制原配置并应用已选特性。在各相关节点预置 ${mount}/motor-secrets/${r.ns}/ 下的 ca.pem、server.crt、server.key 和 mgmt-api-key，确认容器可读。示例使用 PEM 证书、无口令私钥和单行管理密钥，请限制读取权限。跨主机访问管理接口时请配置 mgmt_tls_config 并限制管理端口访问。在 vi 中核对 user_config.json 和 env.json 的权重格式、挂载、网卡与节点标签，用 :wn 切换到下一份文件，最后用 :wq 保存退出。`,
    code: `CFG="$WORK/examples/recipe-config"
mkdir -m 700 "$CFG"
TEMPLATE="$WORK/model_configs/${r.path}"
install -m 600 "$TEMPLATE"/{user_config.json,env.json} "$CFG/"
NS="${r.ns}"
${input('IMAGE','Motor 镜像名及标签',params.image)}
${input('WEIGHTS','模型权重绝对路径',params.weights)}
${r.e[0]?input('ENCODE_IMAGE','Encode 镜像名及标签',params.encode)+'\nexport ENCODE_IMAGE\n':''}export CFG NS IMAGE WEIGHTS
${changes.filter(i=>i.before).map(i=>i.before+'\n').join('')}python3 - <<'PY'
import json, os
from pathlib import Path

path = Path(os.environ["CFG"]) / "user_config.json"
cfg = json.loads(path.read_text(encoding="utf-8"))
${editEnv?`env_path = path.with_name("env.json")
env_cfg = json.loads(env_path.read_text(encoding="utf-8"))
`:''}deploy = cfg["motor_deploy_config"]
ns, image, weights = (os.environ[k] for k in ("NS", "IMAGE", "WEIGHTS"))
if not image or not weights.startswith("/") or weights == "/":
    raise SystemExit("请检查镜像和权重路径")
deploy.update(image_name=image, weight_mount_path=weights, job_id=ns)
${r.e[0]?`if not os.environ["ENCODE_IMAGE"]:
    raise SystemExit("请填写 Encode 镜像")
cfg["motor_engine_encode_config"]["image_name"] = os.environ["ENCODE_IMAGE"]
`:''}for name, section in cfg.items():
    if not name.startswith("motor_engine_"):
        continue
    engine = section.get("engine_config", {})
    for key in ("model", "model-path", "model_path"):
        if key in engine:
            engine[key] = weights

base = f"${mount}/motor-secrets/{ns}"
tls = deploy.setdefault("tls_config", {}).setdefault("infer_tls_config", {})
tls.update(enable_tls=True, ca_file=base+"/ca.pem",
           cert_file=base+"/server.crt", key_file=base+"/server.key",
           passwd_file="")
cfg["motor_coordinator_config"]["mgmt_api_key_config"] = {
    "enable_api_key": True, "api_key_file": base+"/mgmt-api-key"
}
${changes.filter(i=>i.py).map(i=>`\n# ${i.label}\n${i.py}\n`).join('')}
${editEnv?'env_path.write_text(json.dumps(env_cfg, indent=2, ensure_ascii=False), encoding="utf-8")\n':''}path.write_text(json.dumps(cfg, indent=2, ensure_ascii=False), encoding="utf-8")
PY
vi -n "$CFG/user_config.json" "$CFG/env.json" </dev/tty`,
  };
}

function kubernetes(r) {
  return [{
    group:'Deploy', title:'预演并部署到 Kubernetes',
    body: `先核对集群、命名空间 ${r.ns} 和预演生成的 YAML。部署脚本会检查推理 TLS 和管理 API Key。请先解决预检错误，确认没有同名服务或端口冲突后再输入 yes。脚本会自动创建缺失的命名空间。服务启动后，检查 Pod 的 READY 和 STATUS，并记录 Coordinator 的实际推理端口。`,
    code: `kubectl config current-context
python3 deploy.py --config_dir "$CFG" --dry-run
read -rp "确认在 ${r.ns} 部署？输入 yes 继续：" CONFIRM </dev/tty
[[ "$CONFIRM" == yes ]] && python3 deploy.py --config_dir "$CFG" --nostep`,
  },{
    optional:true,title:'验证模型列表与对话推理',
    body: `等待所有推理实例就绪，输入证书覆盖的主机名或 IP 及实际端口（模板为 ${r.port}）。输入客户端可读的 CA 文件路径。若额外启用了推理鉴权，请输入推理密钥，切勿使用管理密钥。检查 /v1/models 返回的名称与服务名 ${r.service} 是否一致，确认对话请求返回正常内容。若遇到 503，请检查实例加载进度并在就绪后重试。`,
    code: `(
set +x
set -eu
kubectl get pods,svc -n "${r.ns}" -o wide
read -rp "就绪后输入推理地址（主机:端口）：" ENDPOINT </dev/tty
read -rp "客户端 CA 文件绝对路径：" INFER_CA </dev/tty
read -rsp "推理 API Key（未启用则回车）：" KEY </dev/tty
echo
URL="https://\${ENDPOINT:?请填写推理地址}/v1"
request() {
  local args=(-fNsS --cacert "\${INFER_CA:?请填写 CA 路径}")
  if [[ -n "$KEY" ]]; then
    printf 'Authorization: Bearer %s\\n' "$KEY" | curl "\${args[@]}" -H @- "$@"
  else
    curl "\${args[@]}" "$@"
  fi
}
request "$URL/models"
echo
request "$URL/chat/completions" \\
  -H "Content-Type: application/json" \\
  -d '{"model":"${r.service}","messages":[{"role":"user","content":"你好，请介绍一下自己。"}],"max_tokens":64,"stream":true}'
)`,
  }];
}

export function steps(template, platform, params={}, ctx=context(template,platform)) {
  const r=effective(ctx), changes=effects(ctx);
  const docker = platform === 'Docker';
  if (docker && !r.ready) throw new Error('此模板未列入 Docker 部署表');
  const plan=[prepare(r,docker),configure(r,params,docker,changes),...(docker?dockerSteps(r):kubernetes(r))];
  if (changes.some(i=>i.id==='manual')) {
    plan[0].code += '\necho "请记录部署工作目录：$WORK"';
  }
  const checks=changes.filter(i=>i.after);
  if(checks.length) plan.push({
    optional:true,title:'部署后检查及可选操作',
    body:checks.map(i=>i.title+'。'+i.guide).join(' '),
    code:`(
set -eu
NS="${r.ns}"
${checks.map(i=>`# ${i.title}\n`+(i.id==='manual'?`read -rp "需要手动调整实例数？输入 yes 继续：" RESIZE </dev/tty
if [[ "$RESIZE" == yes ]]; then
read -rp "原部署工作目录的绝对路径：" WORK </dev/tty
[[ "$WORK" == /* ]] || exit 1
cd "$WORK/examples/deployer"
CFG="$WORK/examples/recipe-config"
test -f "$CFG/user_config.json"
source "$WORK/.venv/bin/activate"
${i.after}
fi`:i.after)).join('\n\n')}
)`,
  });
  return plan;
}

const workspace = 'WORK=$(mktemp -d "$PWD/motor.XXXXXX")';
const run = code => `(\nset -euo pipefail\n${code}\n)`;

export function script(plan,index=-1) {
  const required=plan.filter(step=>!step.optional);
  const section=i=>`# ${i+1}. ${required[i].title}\n${required[i].code}`;
  // Separate pastes share only WORK. Keep shell options and exits local to each step.
  if (index===0) return `${workspace} && ${run(section(0))}`;
  if (index===1) return run(section(1)+'\ntouch "$CFG/.configured"');
  if (index===2) return run(`CFG="$WORK/examples/recipe-config"
test -f "$CFG/.configured" || { echo "请先完成配置"; exit 1; }
cd "$WORK/examples/deployer"
source "$WORK/.venv/bin/activate"
${section(2)}`);
  if (index>2) return section(index);

  // The first three steps run together on the deployment host. Docker roles run separately.
  const setup=run(`${workspace}\n${section(0)}\n\n${section(1)}\n\n${section(2)}`);
  if (required.length===3) return setup;
  const hosts=required.slice(3).map((_,i)=>section(i+3));
  return ['# Docker 多机部署，请在对应主机分步执行',setup,...hosts].join('\n\n');
}
