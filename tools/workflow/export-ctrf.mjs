import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import YAML from 'yaml';
import { RecordSchema } from '../../src/lib/schema.mjs';
import { exportRecordToCtrf } from '../../src/lib/derive.mjs';

export function exportCtrfFile(recordPath, outPath) {
  const raw = YAML.parse(fs.readFileSync(recordPath, 'utf8'));
  const record = RecordSchema.parse(raw);
  const ctrf = exportRecordToCtrf(record, record.verdict_summary);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(ctrf, null, 2) + '\n', 'utf8');
  return ctrf;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [recordPath, outPath] = process.argv.slice(2);
  if (!recordPath || !outPath) {
    console.error('Usage: node tools/workflow/export-ctrf.mjs <record.yaml> <report.ctrf.json>');
    process.exit(1);
  }
  const ctrf = exportCtrfFile(path.resolve(recordPath), path.resolve(outPath));
  console.log(
    `Exported CTRF report (${ctrf.results.summary.tests} tests: ${ctrf.results.summary.passed} passed, ${ctrf.results.summary.failed} failed, ${ctrf.results.summary.pending} pending) -> ${outPath}`
  );
}
