# Motor-Recipes Workflow 脚本说明

配套规范：[01 · 总体定位与架构设计](../../docs/design/01-architecture-overview.md) ｜ [02 · Recipe 与验证记录 Schema](../../docs/design/02-recipe-and-record-schema.md) ｜ [03 · 站点负载与存储架构](../../docs/design/03-site-and-storage.md)

## 常用命令

```bash
# 1. 安装依赖（Node.js 22+）
npm install

# 2. 自动计算 config_digest、推导 verification/lifecycle 状态并刷新 models.json
npm run recipe:sync

# 3. 强校验所有 recipe.yaml / record.yaml / corrections.json 及防膨胀门禁（CI 同款）
npm run recipe:validate

# 4. 运行端到端单元测试（含 zod 9 条互锁规则、JCS 指纹、状态推导与 AISBench 后处理）
npm run workflow:test
```

## 真机验证后处理（AISBench 3.1）

```bash
# 联读 <dataset>.json + <dataset>.csv + *_details.jsonl + db_data/*.db（零第三方 Python 依赖）
python3 tools/workflow/aisbench_postprocess.py \
  --perf-dir /path/to/performances/<model-abbr> \
  --accuracy-csv /path/to/summary/summary_<ts>.csv \
  --ttft-slo-ms 2000 \
  --tpot-slo-ms 50 \
  --out-dir ./artifacts_out

# 将验证记录导出为标准 CTRF 报告（冻结映射：untested -> pending）
node tools/workflow/export-ctrf.mjs \
  verification/latest/<recipe-id>/record.yaml \
  ./artifacts_out/report.ctrf.json
```

> **注意**：`artifacts_out/` 下的 `aisbench_details.jsonl.gz`、`report.ctrf.json` 与原始日志仅上传至外部证据存储（通过 `record.yaml` 的 `artifacts.artifact_base_url` 引用），严禁提交到 Git 仓库。
