import {commit} from './catalog.js';
import {context,effective,effects} from './features.js?v=3';
import {dockerSteps} from './docker.js?v=3';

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
  const platform = docker ? 'Docker' : 'Kubernetes';
  const env = docker ? '在每台服务器上准备 Docker、Python 3、pip 及部署依赖。将同一份脚本传到各台服务器。在服务器 1 的脚本目录中运行 setup 命令，后续按顺序从上方菜单选择各主机的命令。' :
    `将脚本传到有 kubectl 权限的管理机，确认当前集群和可用资源。${r.mode==='infer_service_set'?'集群需安装 MindCluster InferOperator。':''}在脚本所在目录运行上方命令一次，脚本会依次完成配置、预演和部署确认。`;
  return {
    arg: docker?'setup':'', title: '准备环境并运行脚本',
    body: `本配方共需 ${npu} 个 NPU（${detail}）。按环境文档安装驱动、固件及运行时，确保各节点已加载匹配 ${r.hw} 与 ${r.engine} 的镜像，并能从同一路径访问 ${r.model} 权重。${notes(r)}在准备配置的机器上安装 Git、Python 3（含 venv 和 pip）及 vi。点击 Download script 下载当前配方。${env}修改配方后请重新下载并核对文件名。`,
    code: `# ${r.model} · Ascend ${r.hw} · ${r.engine} · ${platform}
# ${r.feature} · ${npu} NPU · ${capacity(r).layout}
WORK=$(mktemp -d "$PWD/motor.XXXXXX")
echo "部署工作目录：$WORK"
git clone --filter=blob:none --no-checkout \\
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
  return {
    title:'填写镜像、权重与安全配置',
    body: `按提示填写镜像全名和权重目录的绝对路径。在 Environment 中预填的值会直接写入脚本。脚本将复制原配置并应用已选特性，请记下终端打印的部署工作目录。在各相关节点预置 ${mount}/motor-secrets/${r.ns}/ 下的 ca.pem、server.crt、server.key 和 mgmt-api-key，确认容器可读。示例使用 PEM 证书、无口令私钥和单行管理密钥，请限制读取权限。跨主机访问管理接口时请配置 mgmt_tls_config 并限制管理端口访问。在 vi 中核对 user_config.json 和 env.json 的权重格式、挂载、网卡与节点标签，用 :wn 切换到下一份文件，最后用 :wq 保存退出。`,
    code: `CFG="$WORK/examples/recipe-config"
mkdir -m 700 "$CFG"
TEMPLATE="$WORK/model_configs/${r.path}"
cp "$TEMPLATE"/{user_config.json,env.json} "$CFG/"
chmod 600 "$CFG"/{user_config.json,env.json}
NS="${r.ns}"
${input('IMAGE','Motor 镜像名及标签',params.image)}
${input('WEIGHTS','模型权重绝对路径',params.weights)}
${r.e[0]?input('ENCODE_IMAGE','Encode 镜像名及标签',params.encode)+'\nexport ENCODE_IMAGE\n':''}export CFG NS IMAGE WEIGHTS
${changes.map(i=>i.before).filter(Boolean).join('\n')}
python3 - <<'PY'
import json, os
from pathlib import Path

path = Path(os.environ["CFG"]) / "user_config.json"
cfg = json.loads(path.read_text(encoding="utf-8"))
env_path = path.with_name("env.json")
env_cfg = json.loads(env_path.read_text(encoding="utf-8"))
deploy = cfg["motor_deploy_config"]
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
${changes.filter(i=>i.py).map(i=>`\n# ${i.label}\n${i.py}`).join('\n')}

env_path.write_text(json.dumps(env_cfg, indent=2, ensure_ascii=False), encoding="utf-8")
path.write_text(json.dumps(cfg, indent=2, ensure_ascii=False), encoding="utf-8")
PY
vi -n "$CFG/user_config.json" "$CFG/env.json" </dev/tty`,
  };
}

function kubernetes(r) {
  return [{
    title:'预演并部署到 Kubernetes',
    body: `先核对集群、命名空间 ${r.ns} 和预演生成的 YAML。部署脚本会检查推理 TLS 和管理 API Key。请先解决预检错误，确认没有同名服务或端口冲突后再输入 yes。脚本会自动创建缺失的命名空间。服务启动后，检查 Pod 的 READY 和 STATUS，并记录 Coordinator 的实际推理端口。`,
    code: `kubectl config current-context
python3 deploy.py --config_dir "$CFG" --dry-run
read -rp "确认在 $NS 部署？输入 yes 继续：" CONFIRM </dev/tty
if [[ "$CONFIRM" == yes ]]; then
  python3 deploy.py --config_dir "$CFG" --nostep
else
  echo "已取消部署"
  exit 1
fi`,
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
  plan[0].code += '\n# Features: '+changes.map(i=>i.label).join(', ');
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

// Each argument starts a command. Setup also runs the configuration and plan review.
export function script(plan) {
  const actions=[];
  for(const step of plan) {
    if(step.optional) continue;
    if(step.arg!==undefined) actions.push({arg:step.arg,parts:[]});
    actions.at(-1).parts.push(`# ${step.title}\n${step.code}`);
  }
  const body = actions.length===1 ? actions[0].parts.join('\n\n') :
    `case "\${1:-}" in
${actions.map(({arg,parts})=>`${arg})\n${parts.join('\n\n')}\n;;`).join('\n')}
*) echo "用法：bash $0 {${actions.map(a=>a.arg).join('|')}}" >&2; exit 2 ;;
esac`;
  // Also isolate shell options and exits when a user pastes the script into Bash.
  return `#!/usr/bin/env bash\n(\nset -euo pipefail\n${body}\n)\n`;
}

export function deployment(r,plan) {
  const content=script(plan);
  // Distinguish downloaded configurations, including changes made in Environment.
  let tag=0;
  for(let i=0;i<content.length;i++) tag=(Math.imul(31,tag)+content.charCodeAt(i))>>>0;
  const model=r.model.replace(/[^A-Za-z0-9.-]/g,'-');
  const name=`motor-${model}-${r.hw}-${tag.toString(36)}.sh`;
  const commands=plan.filter(step=>step.arg!==undefined).map(({arg,title})=>({
    arg,title,command:`bash ./${name}${arg?' '+arg:''}`,
  }));
  return {content,name,commands};
}
