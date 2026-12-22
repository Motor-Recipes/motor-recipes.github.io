"""Regenerate catalog.js with python tools/catalog.py /path/to/MindIE-Motor."""
import json
from pathlib import Path
import re
import subprocess
import sys

src = Path(sys.argv[1])
commit = subprocess.check_output(['git', '-C', src, 'rev-parse', 'HEAD'], text=True).strip()
guide = src / 'docs/zh/user_guide/deployment/README.md'
templates = {}
for row in guide.read_text(encoding='utf-8').splitlines():
    if '已完成' not in row:
        continue
    for path in re.findall(r'href="[^"]*model_configs/(vllm/models/[^"]+)"', row):
        templates[path.rstrip('/')] = re.search(r'<tr><td>([^<]+)<', row)[1]

def entry(path):
    folder = src / 'model_configs' / path
    cfg, env = (json.loads((folder / f).read_text(encoding='utf-8'))
                for f in ('user_config.json', 'env.json'))
    c = cfg['motor_deploy_config']
    def shape(role):
        return [c.get(k, 0) for k in (f'{role}_instances_num',
                f'single_{role}_instance_pod_num', f'{role}_pod_npu_num')]
    base = path.replace('/long_context/', '/').split('/epd_')[0]
    model = templates.get(base)
    if not model:
        if 'deepseek_v4_flash' in path:
            model = 'DeepSeek-V4-Flash'
        elif 'glm5.1' in path:
            model = 'GLM-5.1'
        elif path in ('vllm', 'sglang', 'vllm/ucm_pd', 'vllm/single_container') or 'qwen3_8b' in path:
            model = 'Qwen3-8B'
        else:
            raise ValueError(f'Unmapped template {path}')
    provider = {'DeepSeek':'DeepSeek', 'GLM':'智谱 AI', 'MiniMax':'MiniMax',
                'Qwen':'通义千问'}[re.match('[A-Za-z]+', model)[0]]
    engine = (cfg.get('motor_engine_prefill_config') or cfg['motor_engine_union_config'])['engine_config']
    feature = next((label for key, label in [
        ('long_context', '长上下文'), ('pd_hybrid', 'PD 混部'),
        ('epd_dt_pod', 'EPD · DT Pod'), ('epd_pr_dt_pod', 'EPD · PR + DT Pod'),
        ('epd_pr_dt_server', 'EPD · PR + DT Server'), ('single_container', '单容器'),
        ('ucm_pd', 'UCM 多级缓存')] if key in path), 'PD 分离')
    store = cfg.get('kv_cache_store_config') or {}
    kv = bool(store) or (engine.get('kv_transfer_config') or {}).get('kv_connector') == 'MultiConnector'
    service = engine.get('served_model_name') or engine.get('served-model-name')
    weights = re.search(r'GLM-[\d.]+-([a-zA-Z0-9-]+)权重', c.get('weight_mount_path', ''))
    ns = c.get('job_id', 'mindie-motor')
    if re.search(r'-[a-z]\d{8}', ns):
        ns = 'mindie-motor-sglang'
    item = dict(path=path, model=model, provider=provider,
                hw={'800I_A2':'A2','800I_A3':'A3','Ascend950':'950'}[c['hardware_type']],
                engine='vLLM' if path.startswith('vllm') else 'SGLang',
                feature=feature, ready=path in templates,
                context=engine.get('max_model_len') or engine.get('max-model-len'),
                weights=weights[1] if weights else None,
                p=shape('p'), d=shape('d'), e=shape('e'), h=shape('hybrid'),
                mode=c.get('deploy_mode', 'infer_service_set'), kv=kv, backend=store.get('backend'), service=service, ns=ns,
                port=c.get('coordinator_infer_node_port', 31015))
    assert service and (all(item['h']) or (all(item['p']) and all(item['d']))), path
    return item

paths = sorted(p.parent.relative_to(src/'model_configs').as_posix()
               for p in (src/'model_configs').rglob('user_config.json'))
assert set(templates).issubset(paths)
recipes = [entry(p) for p in dict.fromkeys([*templates, *paths])]
out = Path(__file__).resolve().parents[1] / 'catalog.js'
out.write_text('// Generated from MindIE-Motor by tools/catalog.py\n'
               f"export const commit = '{commit}';\nexport const recipes = [\n"
               + ''.join('  '+json.dumps(r, ensure_ascii=False)+',\n' for r in recipes)
               + '];\n', encoding='utf-8')
print(len(recipes), 'configurations,', len(templates), 'marked completed')
