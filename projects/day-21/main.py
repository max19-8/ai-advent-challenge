"""Построить, сравнить и проверить две версии индекса одного корпуса."""

import hashlib
import json
import sqlite3
import statistics
import subprocess
import tempfile
from bisect import bisect_left
from collections import Counter
from contextlib import closing
from datetime import datetime
from pathlib import Path

from chunking import chunks
from structure import analyze

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
BREAKS = ("sentence", "function", "table", "list")
CONTEXT = ("orphan_heading", "missing_signature", "missing_table_header")


def corpus():
    paths = [f"projects/day-{day:02}/README.md" for day in range(1, 21)]
    tracked = subprocess.check_output(["git", "ls-files", "-z", "--",
                                      "projects/day-06", "projects/day-19", "projects/day-20"],
                                     cwd=ROOT).decode().split("\0")
    return {p: (ROOT / p).read_text(encoding="utf-8") for p in paths + sorted(
        f for f in tracked if f.endswith(".py"))}


def write_index(path, strategy, docs, structures, encoder, config):
    sizes, examples = [], []
    breaks, context = Counter(), Counter()
    damaged = without_context = 0
    split_blocks = 0
    with closing(sqlite3.connect(path)) as db, db:
        db.executescript("""
            CREATE TABLE metadata(key TEXT PRIMARY KEY, value TEXT NOT NULL);
            CREATE TABLE chunks(
                chunk_id TEXT PRIMARY KEY, source TEXT NOT NULL, title TEXT NOT NULL,
                section TEXT NOT NULL, line_start INTEGER, line_end INTEGER,
                char_start INTEGER, char_end INTEGER, text TEXT NOT NULL, tokens INTEGER,
                breaks TEXT, context_flags TEXT, embedding BLOB NOT NULL);
        """)
        db.executemany("INSERT INTO metadata VALUES (?,?)",
                       {**config, "strategy": strategy}.items())
        for source, text in docs.items():
            suffix = Path(source).suffix
            document = structures[source]
            newlines = [i for i, char in enumerate(text) if char == "\n"]
            title = next((line[2:].strip() for line in text.splitlines() if line.startswith("# ")),
                         Path(source).name) if suffix == ".md" else Path(source).name
            records = []
            block_ends = {end for _, end in document.blocks}
            end = 0
            for start, stop in chunks(text, suffix, strategy, config["budget"], encoder.measure,
                                      encoder.offsets, document=document):
                if start != end or not start < stop <= len(text):
                    raise ValueError(f"Пропуск или пересечение диапазонов: {source}:{start}")
                end = stop
                split_blocks += stop not in block_ends
                part = text[start:stop]
                size = encoder.measure(part)
                if size > config["budget"]:
                    raise ValueError(f"Превышен бюджет: {source}:{start}")
                flags, lost = document.defects(start, stop)
                breaks.update(flags)
                context.update(lost)
                damaged += bool(flags)
                without_context += bool(lost)
                sizes.append(size)
                line = bisect_left(newlines, start) + 1
                records.append((f"{strategy}:{source}:{start}-{stop}", source, title,
                                document.section_at(start), line, bisect_left(newlines, stop-1)+1,
                                start, stop, part, size, json.dumps(sorted(flags)), json.dumps(sorted(lost))))
                if flags and len(examples) < 3:
                    examples.append({"source": source, "line": line, "offset": start,
                                     "breaks": sorted(flags), "start": part[:120], "end": part[-120:]})
            if end != len(text):
                raise ValueError(f"Потерян конец документа: {source}")
            for pos in range(0, len(records), 12):
                batch = records[pos:pos+12]
                vectors = encoder.encode([r[8] for r in batch])
                if len(vectors) != len(batch):
                    raise ValueError("Разное количество чанков и векторов")
                db.executemany("INSERT INTO chunks VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
                               [(*r, v.tobytes()) for r, v in zip(batch, vectors)])
            print(strategy, source, len(records), "чанков", flush=True)
    with closing(sqlite3.connect(path)) as db:
        count, sources, invalid = db.execute(
            "SELECT count(*), count(DISTINCT source), sum(length(embedding) != ?) FROM chunks",
            (4 * config["dimensions"],)).fetchone()
        if (count, sources, invalid) != (len(sizes), len(docs), 0):
            raise ValueError("Проверка сохранённого индекса не прошла")
    def totals(counter, names):
        return {key: counter[key] for key in names}

    return {"chunks": count, "boundaries_inside_blocks": split_blocks, "tokens": {"min": min(sizes), "median": statistics.median(sizes),
            "mean": round(statistics.mean(sizes), 2), "max": max(sizes)},
            "breaks_by_kind": totals(breaks, BREAKS), "chunks_with_breaks": damaged,
            "break_percent": round(100 * damaged / count, 2),
            "context_by_kind": totals(context, CONTEXT), "chunks_without_context": without_context,
            "without_context_percent": round(100 * without_context / count, 2), "examples": examples}


def example(folder, source, text):
    # Одна исходная строка в двух индексах: ищем границу fixed внутри метода Hub.call.
    method = text.index("    async def call(")
    finish = text.index("\n@asynccontextmanager", method)
    with closing(sqlite3.connect(folder / "fixed.sqlite")) as db:
        row = db.execute("SELECT min(char_start) FROM chunks WHERE source=? AND char_start>? "
                         "AND char_start<?", (source, method, finish)).fetchone()
    anchor = row[0] if row[0] is not None else method
    result = {}
    for strategy in ("fixed", "structural"):
        with closing(sqlite3.connect(folder / f"{strategy}.sqlite")) as db:
            db.row_factory = sqlite3.Row
            record = db.execute("SELECT chunk_id, line_start, line_end, section, text FROM chunks "
                                "WHERE source=? AND char_start<=? AND char_end>?",
                                (source, anchor, anchor)).fetchone()
            result[strategy] = dict(record)
    return result


def main():
    from embeddings import BUDGET, DIM, MODEL, PREFIX, REVISION, Encoder
    docs = corpus()
    manifest = {src: hashlib.sha256(t.encode()).hexdigest() for src, t in docs.items()}
    volume = {"documents": len(docs), "markdown_words": sum(len(t.split()) for s,t in docs.items()
              if s.endswith(".md")), "code_lines": sum(len(t.splitlines()) for s,t in docs.items()
              if s.endswith(".py"))}
    print("Корпус:", volume, flush=True)
    config = {"model": MODEL, "revision": REVISION, "budget": BUDGET, "dimensions": DIM,
              "passage_prefix": PREFIX, "query_prefix": "query: ", "dtype": "float32-le",
              "pooling": "masked mean, L2", "manifest": json.dumps(manifest, sort_keys=True)}
    encoder = Encoder()
    structures = {s: analyze(t, Path(s).suffix) for s,t in docs.items()}
    runs = HERE / "runs"
    runs.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=runs) as tmp:
        folder = Path(tmp) / "index"
        folder.mkdir()
        report = {"corpus": volume}
        for strategy in ("fixed", "structural"):
            report[strategy] = write_index(folder / f"{strategy}.sqlite", strategy, docs,
                                           structures, encoder, config)
            print(strategy, {k:v for k,v in report[strategy].items() if k != "examples"}, flush=True)
        source = "projects/day-20/hub.py"
        report["same_source_example"] = example(folder, source, docs[source])
        (folder / "comparison.json").write_text(json.dumps(report, ensure_ascii=False, indent=2))
        target = runs / datetime.now().strftime("%Y%m%d-%H%M%S-%f")
        folder.rename(target)
    for strategy, chunk in report["same_source_example"].items():
        print(f"\n{strategy}: {source}:{chunk['line_start']}–{chunk['line_end']}\n{chunk['text']}")
    print("\nОба индекса и comparison.json:", target, flush=True)


if __name__ == "__main__":
    main()
