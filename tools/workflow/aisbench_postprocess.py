#!/usr/bin/env python3
"""
AISBench 3.1 post-processor for Motor-Recipes (zero third-party dependencies).

Reads an AISBench 3.1 performance directory containing:
  - <dataset>.json               (Title Case keys with {"total": "..."} values)
  - <dataset>.csv                (E2EL/TTFT/TPOT/ITL percentiles)
  - <dataset>_details.jsonl      (per-request records with time_points.__db_ref__)
  - db_data/<db_name>            (SQLite numpy_store table with .npy float64 blobs)
and optionally an accuracy summary CSV (summary_*.csv, 0-100 percentage scale).

Outputs:
  1. metrics_summary.json        Normalized directly to Motor-Recipes record.yaml v0.3
  2. aisbench_details.jsonl.gz   Self-contained per-request JSONL (gzip) with inlined
                                 ttft_ms / tpot_ms / e2el_ms / time_points
"""

from __future__ import annotations

import argparse
import array
import ast
import csv
import gzip
import json
import re
import sqlite3
import struct
import sys
from pathlib import Path
from typing import Any


_NUM_RE = re.compile(r"^\s*([-+]?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?)")


def parse_number(value: Any) -> float:
    if isinstance(value, (int, float)):
        return float(value)
    match = _NUM_RE.match(str(value))
    if not match:
        raise ValueError(f"Cannot parse numeric value from: {value!r}")
    return float(match.group(1))


def parse_npy_1d_float64(blob: bytes) -> list[float]:
    """Decode a 1-D little-endian float64 .npy blob without requiring numpy."""
    if len(blob) < 10 or blob[:6] != b"\x93NUMPY":
        raise ValueError("Invalid .npy blob header")
    major, _minor = blob[6], blob[7]
    if major == 1:
        header_len = struct.unpack("<H", blob[8:10])[0]
        offset = 10
    elif major in (2, 3):
        header_len = struct.unpack("<I", blob[8:12])[0]
        offset = 12
    else:
        raise ValueError(f"Unsupported .npy format version: {major}")

    header = ast.literal_eval(blob[offset : offset + header_len].decode("latin1").strip())
    descr = header.get("descr")
    if descr not in ("<f8", "=f8", "f8"):
        raise ValueError(f"Unsupported .npy dtype for time_points: {descr!r}")

    data_bytes = blob[offset + header_len :]
    arr = array.array("d")
    arr.frombytes(data_bytes)
    if sys.byteorder != "little":
        arr.byteswap()
    return list(arr)


def parse_perf_json(json_path: Path) -> dict[str, Any]:
    raw = json.loads(json_path.read_text(encoding="utf-8"))

    def total(key: str) -> Any:
        entry = raw[key]
        return entry["total"] if isinstance(entry, dict) else entry

    duration_raw = str(total("Benchmark Duration"))
    duration_val = parse_number(duration_raw)
    if "ms" in duration_raw.lower():
        duration_s = round(duration_val / 1000.0, 4)
    else:
        duration_s = round(duration_val, 4)

    result: dict[str, Any] = {
        "total_requests": int(round(parse_number(total("Total Requests")))),
        "success_requests": int(round(parse_number(total("Success Requests")))),
        "failed_requests": int(round(parse_number(total("Failed Requests")))),
        "concurrency": round(parse_number(total("Concurrency")), 4),
        "request_throughput": round(parse_number(total("Request Throughput")), 4),
        "output_token_throughput": round(parse_number(total("Output Token Throughput")), 4),
        "total_token_throughput": round(parse_number(total("Total Token Throughput")), 4),
        "benchmark_duration_s": duration_s,
    }
    if "Max Concurrency" in raw:
        result["max_concurrency"] = int(round(parse_number(total("Max Concurrency"))))
    if "Input Token Throughput" in raw:
        result["input_token_throughput"] = round(
            parse_number(total("Input Token Throughput")), 4
        )
    return result


def parse_perf_csv(csv_path: Path) -> dict[str, dict[str, float]]:
    mapping = {
        "TTFT": "ttft_ms",
        "TPOT": "tpot_ms",
        "ITL": "itl_ms",
        "E2EL": "e2el_ms",
    }
    out: dict[str, dict[str, float]] = {}
    with csv_path.open("r", encoding="utf-8", newline="") as f:
        reader = csv.DictReader(f)
        for row in reader:
            param = (row.get("Performance Parameters") or "").strip()
            stage = (row.get("Stage") or "total").strip()
            if param in mapping and stage == "total":
                out[mapping[param]] = {
                    "avg": round(parse_number(row["Average"]), 3),
                    "median": round(parse_number(row["Median"]), 3),
                    "p99": round(parse_number(row["P99"]), 3),
                }
    missing = [v for v in mapping.values() if v not in out]
    if missing:
        raise ValueError(f"Missing latency rows in {csv_path}: {missing}")
    return out


def parse_accuracy_csv(csv_path: Path) -> list[dict[str, Any]]:
    """Parse AISBench summary_*.csv and normalize 0-100 scores to [0, 1]."""
    results: list[dict[str, Any]] = []
    with csv_path.open("r", encoding="utf-8", newline="") as f:
        reader = csv.DictReader(f)
        fieldnames = reader.fieldnames or []
        meta_cols = {"dataset", "version", "metric", "mode"}
        model_cols = [c for c in fieldnames if c not in meta_cols]
        if not model_cols:
            raise ValueError(f"No model score column found in {csv_path}")
        score_col = model_cols[0]
        for row in reader:
            raw_score = (row.get(score_col) or "").strip()
            if raw_score in ("", "-"):
                score = None
            else:
                val = parse_number(raw_score)
                score = round(val / 100.0 if val > 1.0 else val, 6)
            version = (row.get("version") or "").strip()
            results.append(
                {
                    "dataset": (row.get("dataset") or "").strip(),
                    "version": None if version in ("", "-") else version,
                    "metric": (row.get("metric") or "").strip(),
                    "mode": (row.get("mode") or "").strip(),
                    "score": score,
                }
            )
    return results


def process_details_and_goodput(
    perf_dir: Path,
    details_path: Path,
    out_details_gz: Path,
    ttft_slo_ms: float | None,
    tpot_slo_ms: float | None,
    include_time_points: bool = True,
) -> dict[str, Any]:
    con_cache: dict[str, sqlite3.Connection] = {}
    total_rows = 0
    valid_rows = 0
    good_rows = 0

    out_details_gz.parent.mkdir(parents=True, exist_ok=True)
    try:
        with details_path.open("r", encoding="utf-8") as fin, gzip.open(
            out_details_gz, "wt", encoding="utf-8"
        ) as fout:
            for line in fin:
                line = line.strip()
                if not line:
                    continue
                total_rows += 1
                row = json.loads(line)
                success = str(row.get("success", "")).lower() == "true"

                tp_field = row.get("time_points")
                tp: list[float] = []
                if isinstance(tp_field, dict) and "__db_ref__" in tp_field:
                    db_name = row.get("db_name")
                    if not db_name:
                        raise ValueError(f"Row {total_rows} has __db_ref__ but missing db_name")
                    if db_name not in con_cache:
                        db_path = perf_dir / "db_data" / db_name
                        if not db_path.exists():
                            raise FileNotFoundError(f"Missing SQLite timestamp DB: {db_path}")
                        con_cache[db_name] = sqlite3.connect(str(db_path))
                    ref_id = int(tp_field["__db_ref__"])
                    rec = (
                        con_cache[db_name]
                        .execute("SELECT arr_blob FROM numpy_store WHERE id=?", (ref_id,))
                        .fetchone()
                    )
                    if rec is None:
                        raise KeyError(f"numpy_store id={ref_id} not found in {db_name}")
                    tp = parse_npy_1d_float64(rec[0])
                elif isinstance(tp_field, list):
                    tp = [float(x) for x in tp_field]

                n_out = int(row.get("output_tokens") or 0)
                ttft_ms = None
                tpot_ms = None
                e2el_ms = None
                slo_ok = False

                if success and len(tp) >= 2:
                    valid_rows += 1
                    ttft_ms = round((tp[1] - tp[0]) * 1000.0, 3)
                    e2el_ms = round((tp[-1] - tp[0]) * 1000.0, 3)
                    tpot_ms = round(
                        (tp[-1] - tp[1]) * 1000.0 / max(n_out - 1, 1), 3
                    )
                    ttft_pass = ttft_slo_ms is None or ttft_ms <= ttft_slo_ms
                    tpot_pass = tpot_slo_ms is None or tpot_ms <= tpot_slo_ms
                    slo_ok = ttft_pass and tpot_pass
                    if slo_ok:
                        good_rows += 1

                enriched = {
                    "id": row.get("id"),
                    "uuid": row.get("uuid"),
                    "success": success,
                    "error_info": row.get("error_info", ""),
                    "input_tokens": int(row.get("input_tokens") or 0),
                    "output_tokens": n_out,
                    "ttft_ms": ttft_ms,
                    "tpot_ms": tpot_ms,
                    "e2el_ms": e2el_ms,
                    "slo_ok": slo_ok,
                }
                if include_time_points:
                    enriched["time_points"] = tp
                fout.write(json.dumps(enriched, ensure_ascii=False) + "\n")
    finally:
        for con in con_cache.values():
            con.close()

    goodput = round(good_rows / total_rows, 4) if total_rows > 0 else 0.0
    return {
        "total_rows": total_rows,
        "valid_rows": valid_rows,
        "good_rows": good_rows,
        "goodput": goodput,
    }


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Post-process AISBench 3.1 outputs into Motor-Recipes metrics & gzipped details."
    )
    parser.add_argument(
        "--perf-dir",
        required=True,
        type=Path,
        help="Path to AISBench performances/<model-abbr> directory",
    )
    parser.add_argument(
        "--dataset",
        default=None,
        help="Dataset file prefix (auto-detected if only one *_details.jsonl exists)",
    )
    parser.add_argument(
        "--accuracy-csv",
        type=Path,
        default=None,
        help="Optional AISBench summary_*.csv path for normalized accuracy extraction",
    )
    parser.add_argument("--ttft-slo-ms", type=float, default=2000.0)
    parser.add_argument("--tpot-slo-ms", type=float, default=50.0)
    parser.add_argument(
        "--out-dir",
        required=True,
        type=Path,
        help="Directory to write metrics_summary.json and aisbench_details.jsonl.gz",
    )
    args = parser.parse_args()

    perf_dir: Path = args.perf_dir
    if args.dataset:
        prefix = args.dataset
    else:
        candidates = sorted(perf_dir.glob("*_details.jsonl"))
        if len(candidates) != 1:
            raise SystemExit(
                f"Expected exactly 1 *_details.jsonl in {perf_dir}, found {len(candidates)}; pass --dataset"
            )
        prefix = candidates[0].name[: -len("_details.jsonl")]

    json_path = perf_dir / f"{prefix}.json"
    csv_path = perf_dir / f"{prefix}.csv"
    details_path = perf_dir / f"{prefix}_details.jsonl"

    for p in (json_path, csv_path, details_path):
        if not p.exists():
            raise SystemExit(f"Required AISBench output missing: {p}")

    perf_metrics = parse_perf_json(json_path)
    perf_metrics.update(parse_perf_csv(csv_path))

    args.out_dir.mkdir(parents=True, exist_ok=True)
    out_details_gz = args.out_dir / "aisbench_details.jsonl.gz"
    gp = process_details_and_goodput(
        perf_dir=perf_dir,
        details_path=details_path,
        out_details_gz=out_details_gz,
        ttft_slo_ms=args.ttft_slo_ms,
        tpot_slo_ms=args.tpot_slo_ms,
    )
    perf_metrics["goodput"] = gp["goodput"]

    summary: dict[str, Any] = {
        "dataset_prefix": prefix,
        "slo": {
            "ttft_ms": args.ttft_slo_ms,
            "tpot_ms": args.tpot_slo_ms,
        },
        "goodput_stats": gp,
        "performance_metrics": perf_metrics,
    }

    if args.accuracy_csv:
        summary["accuracy"] = parse_accuracy_csv(args.accuracy_csv)

    out_summary = args.out_dir / "metrics_summary.json"
    out_summary.write_text(json.dumps(summary, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(
        f"Processed {prefix}: {gp['good_rows']}/{gp['total_rows']} goodput={gp['goodput']:.4f}, "
        f"TTFT p99={perf_metrics['ttft_ms']['p99']} ms, TPOT p99={perf_metrics['tpot_ms']['p99']} ms -> {out_summary}"
    )


if __name__ == "__main__":
    main()
