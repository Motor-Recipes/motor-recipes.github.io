// Docker Only runs one inference container per host. Each launch stays attached.
const root = '/home/examples';
const deploy = `python3 ${root}/deployer/docker_deploy.py \\\n  --config_dir ${root}/config`;

function launch(host, name, role, instance, kv) {
  const management = role === 'coordinator,controller';
  const prompts = [
    'read -rp "本机业务 IPv4 和网卡名（空格分隔）：" NODE_IP NIC',
    ': "${NODE_IP:?请填写本机 IP}" "${NIC:?请填写网卡名}"',
  ];
  if (host !== 1) {
    prompts.push('read -rp "服务器 1 业务 IPv4：" CTRL_IP', ': "${CTRL_IP:?请填写管理面 IP}"');
  }
  const ctrl = host === 1 ? '"$NODE_IP"' : '"$CTRL_IP"';
  const args = [
    deploy,
    `--container-name motor-${name} --role ${role}`,
    instance && `--instance-name ${instance}`,
    '--pod-ip "$NODE_IP" --nic-name "$NIC"',
    !management && `--coordinator-ip ${ctrl} --controller-ip ${ctrl}`,
    kv && role !== 'kv_store' && `--kv-store-ip ${ctrl}`,
  ];
  return ['(', 'set -eu', ...prompts, args.filter(Boolean).join(' \\\n  '), ')'].join('\n');
}

export function dockerSteps(r) {
  const count = r.p[0] * r.p[1] + r.d[0] * r.d[1];
  const steps = [
    {
      title: '服务器 1 · 核对部署计划',
      body: `setup 最后会显示部署计划。为 ${r.model} 准备 ${count} 台 ${r.hw} 服务器，每台运行一个推理容器。核对预览中的节点数与角色。后续命令沿用原始实例划分，修改过拓扑时以预览为准。各机需有新目录的创建权限，已有 ${root} 时请先检查，避免覆盖。`,
      code: `(
set -eu
umask 077
test -f docker_deploy.py
docker image inspect "$IMAGE" >/dev/null
test -d "$WEIGHTS"
mkdir ${root}
mkdir ${root}/config
cp -a "$PWD" ${root}/deployer
cp "$CFG/user_config.json" "$CFG/env.json" ${root}/config/
${deploy} --show-commands
)`,
    },
    {
      arg: 'sync', title: count === 2 ? '服务器 2 · 同步配置' : `服务器 2 至 ${count} · 同步配置`,
      body: '在其余每台宿主机上分别执行一次，使用有读取权限的 SSH 账号。先确保各机安装了部署脚本依赖，已加载同名镜像，并按配置在相同路径准备好权重、证书与密钥。只从可信的服务器 1 拉取脚本和配置，核对 SSH 主机指纹。全部同步成功后再启动。',
      code: `(
set -eu
umask 077
read -rp "服务器 1 SSH 地址（用户@主机）：" SRC
: "\${SRC:?请填写 SSH 地址}"
mkdir ${root}
scp -r -- "$SRC:${root}/deployer" "$SRC:${root}/config" ${root}/
python3 - <<'PY'
import json, os, subprocess
with open('${root}/config/user_config.json') as f:
    cfg = json.load(f)['motor_deploy_config']
subprocess.run(['docker', 'image', 'inspect', cfg['image_name']],
               check=True, stdout=subprocess.DEVNULL)
if not os.path.isdir(cfg['weight_mount_path']):
    raise SystemExit('请检查本机权重挂载路径')
PY
)`,
    },
    {
      arg: 'ctrl', title: '服务器 1 · 启动管理面',
      body: '先启动 Coordinator 和 Controller。执行 ip -4 route get 对端IP，取 src 后的本机地址和 dev 后的网卡名。各角色均在宿主机前台运行，请保留终端，后续每个角色另开一个终端。',
      code: launch(1, 'ctrl', 'coordinator,controller', null, r.kv),
    },
  ];
  if (r.kv) {
    steps.push({
      arg: 'kvs', title: '服务器 1 · 启动 KV 缓存池',
      body: '该配置启用了 KV 缓存池。在服务器 1 的新终端中启动 kv_store，使用与管理面相同的业务 IP 和网卡。',
      code: launch(1, 'kvs', 'kv_store', null, true),
    });
  }
  let host = 0;
  for (const [role, [instances, pods, cards]] of [['Prefill', r.p], ['Decode', r.d]]) {
    for (let index = 0; index < instances; index++) {
      const instance = role[0].toLowerCase() + index;
      for (let pod = 0; pod < pods; pod++) {
        host++;
        const name = pods === 1 ? instance : `${instance}-${pod}`;
        const part = pods === 1 ? '' : `（${pod + 1}/${pods}）`;
        const address = host === 1
          ? '在新终端中使用管理面的 IP 和网卡。'
          : '填写本机业务 IP、网卡和服务器 1 的业务 IP。';
        steps.push({
          arg: name, title: `服务器 ${host} · ${role} ${instance}${part}`,
          body: `容器 motor-${name} 使用 ${cards} 张 NPU。${address}${pods > 1 ? '同一实例的各节点共用实例名，请启动全部分片，无需等待单个分片就绪。' : ''}`,
          code: launch(host, name, role.toLowerCase(), instance, r.kv),
        });
      }
    }
  }
  steps.push({
    optional: true, title: '服务器 1 · 验证 HTTPS 推理',
    body: '所有实例启动后另开终端。输入与推理证书匹配的主机名或 IP 和端口（默认 1025），使用推理服务的 CA。启用鉴权时输入推理 API Key。模型列表和流式回复正常返回即验证成功，HTTP 503 表示服务可能仍在加载。',
    code: `(
set +x
set -eu
read -rp "推理地址（主机:端口）：" ENDPOINT
read -rp "推理 CA 文件绝对路径：" INFER_CA
read -rsp "推理 API Key（未启用则回车）：" KEY
echo
URL="https://\${ENDPOINT:?请填写推理地址}/v1"
request() {
  local args=(-sS -N --cacert "$INFER_CA" -w '\\nHTTP %{http_code}\\n')
  if [[ -n "$KEY" ]]; then
    printf 'Authorization: Bearer %s\\n' "$KEY" | curl "\${args[@]}" -H @- "$@"
  else
    curl "\${args[@]}" "$@"
  fi
}
request "$URL/models"
PAYLOAD=$(python3 - <<'PY'
import json
with open('${root}/config/user_config.json') as f:
    engine = json.load(f)['motor_engine_prefill_config']['engine_config']
print(json.dumps({
    'model': engine['served_model_name'],
    'messages': [{'role': 'user', 'content': '你好，请介绍一下自己。'}],
    'max_tokens': 36, 'stream': True
}))
PY
)
request "$URL/chat/completions" -H "Content-Type: application/json" -d "$PAYLOAD"
)`,
  });
  return steps;
}
