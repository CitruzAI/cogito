#!/usr/bin/env python3
"""Downloads BIRD mini-dev (SQLite) and lays it out for the harness:

    evals/.data/bird/questions.json      the 500 SQLite questions
    evals/.data/bird/db/<db_id>.sqlite   one file per database

Questions come from the Hugging Face dataset birdsql/bird_mini_dev (the canonical, corrected version) when it has
them; databases come from it too when it ships them, otherwise from the official minidev.zip. Run from
implementations/cogito/. Needs: pip install huggingface_hub pyarrow
"""
import glob
import json
import os
import shutil
import sys
import urllib.request
import zipfile

OUT = os.environ.get("BIRD_DIR", os.path.join("evals", ".data", "bird"))
RAW = os.path.join(OUT, "raw")
ZIP_URL = "https://bird-bench.oss-cn-beijing.aliyuncs.com/minidev.zip"
FIELDS = ("question_id", "db_id", "question", "evidence", "SQL", "difficulty")


def records_from(path):
    if path.endswith(".parquet"):
        import pyarrow.parquet as pq
        return pq.read_table(path).to_pylist()
    with open(path, encoding="utf-8") as f:
        if path.endswith(".jsonl"):
            return [json.loads(line) for line in f if line.strip()]
        data = json.load(f)
        return data if isinstance(data, list) else []


def looks_like_questions(rows):
    return len(rows) >= 400 and all(k in rows[0] for k in ("question_id", "db_id", "question", "SQL"))


def find_questions(root, prefer_sqlite=True):
    candidates = []
    for ext in ("json", "jsonl", "parquet"):
        candidates += glob.glob(os.path.join(root, "**", f"*.{ext}"), recursive=True)
    # The SQLite split: its file name says sqlite, or it is the only split with the right shape.
    candidates.sort(key=lambda p: (0 if "sqlite" in os.path.basename(p).lower() else 1, p))
    for path in candidates:
        if prefer_sqlite and any(x in os.path.basename(path).lower() for x in ("mysql", "postgres", "gold", "pred")):
            continue
        try:
            rows = records_from(path)
        except Exception:
            continue
        if looks_like_questions(rows):
            return path, rows
    return None, None


def find_dbs(root):
    found = {}
    for path in glob.glob(os.path.join(root, "**", "*.sqlite"), recursive=True):
        found.setdefault(os.path.splitext(os.path.basename(path))[0], path)
    return found


def main():
    os.makedirs(RAW, exist_ok=True)
    hf_dir = os.path.join(RAW, "hf")
    try:
        from huggingface_hub import snapshot_download
        snapshot_download(repo_id="birdsql/bird_mini_dev", repo_type="dataset", local_dir=hf_dir)
    except Exception as e:  # keep going with the zip
        print(f"[prepare] Hugging Face download failed: {e}", file=sys.stderr)

    qpath, questions = find_questions(hf_dir)
    dbs = find_dbs(hf_dir)
    needed = {q["db_id"] for q in questions} if questions else set()
    if not questions or not needed <= set(dbs):
        zip_path = os.path.join(RAW, "minidev.zip")
        if not os.path.exists(zip_path):
            print(f"[prepare] downloading {ZIP_URL}")
            urllib.request.urlretrieve(ZIP_URL, zip_path)
        with zipfile.ZipFile(zip_path) as z:
            z.extractall(os.path.join(RAW, "zip"))
        for k, v in find_dbs(os.path.join(RAW, "zip")).items():
            dbs.setdefault(k, v)
        if not questions:
            qpath, questions = find_questions(os.path.join(RAW, "zip"))
    if not questions:
        sys.exit("[prepare] no BIRD mini-dev question file found")

    rows = [{k: q.get(k) for k in FIELDS} for q in questions]
    needed = {q["db_id"] for q in rows}
    missing = sorted(needed - set(dbs))
    if missing:
        sys.exit(f"[prepare] databases not found: {missing}")
    os.makedirs(os.path.join(OUT, "db"), exist_ok=True)
    for db_id in needed:
        shutil.copyfile(dbs[db_id], os.path.join(OUT, "db", f"{db_id}.sqlite"))
    with open(os.path.join(OUT, "questions.json"), "w", encoding="utf-8") as f:
        json.dump(rows, f, ensure_ascii=False, indent=1)
    print(f"[prepare] {len(rows)} questions from {qpath}, {len(needed)} databases -> {OUT}")


if __name__ == "__main__":
    main()
