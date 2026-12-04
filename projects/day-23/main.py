"""Сравнение поиска в двух индексах Дня 21."""

import argparse
from contextlib import ExitStack
from importlib import import_module
import json
import os
from pathlib import Path
import sys
import tempfile

import requests
from dotenv import load_dotenv

from benchmark import CALIBRATION, CASES, grade
from search import Index

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
sys.path.insert(0, str(ROOT))
day22 = import_module("projects.day-22.main")
REWRITE_PROMPT = (
    "Перепиши вопрос пользователя в один короткий поисковый запрос по документации. "
    "Сохрани точные имена, версии, номера дней и коды. Не отвечай на вопрос, "
    "не добавляй предполагаемый ответ. Верни только текст запроса."
)


def save(path, data):
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")


def index_folder(path):
    if path is not None:
        return path
    runs = HERE.parent / "day-21" / "runs"
    pairs = sorted(p for p in runs.glob("*") if all(
        (p / f"{name}.sqlite").is_file() for name in ("fixed", "structural")))
    if not pairs:
        raise ValueError("Укажи --indexes с парой баз либо сначала запусти День 21.")
    return pairs[-1]


def calibrate(indexes, before, after):
    candidates = []
    for index in indexes.values():
        for case in CALIBRATION:
            hits, _ = index.search(case["question"], "vector", before, after, 0)
            candidates.append((case, hits))
    trials = []
    thresholds = {-1.0, 1.0}
    thresholds.update(hit["score"] for _, hits in candidates for hit in hits)
    for threshold in sorted(thresholds):
        scores = [grade(case, [h for h in hits if h["score"] >= threshold])
                  for case, hits in candidates]
        trials.append(dict(threshold=threshold, hits=sum(s["hit"] for s in scores),
                           junk=sum(s["junk"] for s in scores)))
    # Общий порог для обеих нарезок. При равных результатах берём самый строгий из одинаково успешных.
    best = min(trials, key=lambda row: (-row["hits"], row["junk"], -row["threshold"]))
    return best["threshold"], trials


def table(rows, indexes, modes):
    lines = ["| Индекс | Режим | Все факты найдены | Первый полезный на месте 1 | "
             "Лишних / передано | Пустой контекст |",
             "| --- | --- | ---: | ---: | ---: | ---: |"]
    for mode in modes:
        for family in indexes:
            group = [r for r in rows if r["mode"] == mode and r["index"] == family]
            metrics = [r["metrics"] for r in group]
            good = sum(m["hit"] for m in metrics)
            first = sum(m["first_rank"] == 1 for m in metrics)
            junk = sum(m["junk"] for m in metrics)
            total = sum(len(r["hits"]) for r in group)
            empty = sum(not r["hits"] for r in group)
            lines.append(f"| {family} | {mode} | {good}/{len(group)} | {first}/{len(group)} "
                         f"| {junk}/{total} | {empty} |")
    lines.extend(["", "Сравнение нарезок по режимам (сначала полное подтверждение, "
                  "затем меньше лишних чанков, затем больше первых полезных мест):", ""])
    for mode in modes:
        ranks = {}
        for family in indexes:
            metrics = [r["metrics"] for r in rows if r["mode"] == mode and r["index"] == family]
            ranks[family] = (sum(m["hit"] for m in metrics), -sum(m["junk"] for m in metrics),
                             sum(m["first_rank"] == 1 for m in metrics))
        best = max(ranks.values())
        winners = [name for name, rank in ranks.items() if rank == best]
        lines.append(f"- {mode}: " + ("ничья" if len(winners) > 1 else winners[0]))
    return "\n".join(lines)


def run(args, indexes, key):
    modes = ["vector", "filter", "hybrid"]
    if key:
        modes.append("rewrite")
    runs = HERE / "runs"
    runs.mkdir(exist_ok=True)
    folder = Path(tempfile.mkdtemp(prefix="compare-", dir=runs))
    print("Результаты:", folder, flush=True)
    threshold = args.threshold
    trials = []
    if threshold is None:
        threshold, trials = calibrate(indexes, args.before, args.after)
    print(f"Кандидатов на поиск: {args.before}, в контексте до {args.after}, "
          f"порог cosine: {threshold}", flush=True)
    save(folder / "config.json", dict(indexes=str(args.indexes.resolve()), modes=modes,
         before=args.before, after=args.after, threshold=threshold, calibration=trials,
         calibration_questions=[case["question"] for case in CALIBRATION],
         rewrite_model=day22.MODEL if key else None))
    rows = []
    demo_hits = None
    for number, case in enumerate(CASES, 1):
        question = case["question"]
        print(f"\n{number}. {question}", flush=True)
        rewritten = None
        if key:
            rewritten = day22.chat(key, REWRITE_PROMPT, question)
            print("Поисковый запрос от LLM:", rewritten, flush=True)
        question_rows = []
        for family, index in indexes.items():
            for mode in modes:
                query = rewritten if mode == "rewrite" else question
                search_mode = "vector" if mode == "rewrite" else mode
                hits, trace = index.search(query, search_mode, args.before, args.after, threshold)
                metrics = grade(case, hits)
                row = dict(index=family, mode=mode, query=query, hits=hits, metrics=metrics,
                           candidates=trace)
                question_rows.append(row)
                rows.append(row)
                sources = ", ".join(h["chunk_id"] for h in hits)
                print(f"  {family}/{mode}: найдено={metrics['hit']}, "
                      f"первый полезный={metrics['first_rank']}, лишних={metrics['junk']} "
                      f"| {sources}", flush=True)
                if mode == "filter":
                    drops = [f"{c['cosine']:.3f}" for c in trace
                             if c["decision"] == "below_threshold"]
                    print("    Ниже порога:", ", ".join(drops) or "нет", flush=True)
                if number == 1 and family == "structural" and mode == "rewrite":
                    demo_hits = hits
        save(folder / f"{number:02}.json", dict(question=question, expected=case["expected"],
             rewritten=rewritten, results=question_rows))
    report = table(rows, indexes, modes)
    (folder / "comparison.md").write_text(report + "\n", encoding="utf-8")
    print("\n" + report, flush=True)
    if key:
        question = CASES[0]["question"]
        answer = (day22.ask(key, question, demo_hits) if demo_hits
                  else "В отобранных фрагментах нет подтверждения.")
        print("\nДемонстрация RAG:", question, "\nОтвет:", answer, flush=True)
        save(folder / "answer.json", dict(question=question, hits=demo_hits, answer=answer))
    print("Таблица:", folder / "comparison.md", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=("compare", "offline"))
    parser.add_argument("--indexes", type=Path, help="каталог с fixed.sqlite и structural.sqlite")
    parser.add_argument("--before", type=int, default=10)
    parser.add_argument("--after", type=int, default=3)
    parser.add_argument("--threshold", type=float, help="заменить автоматический порог cosine")
    args = parser.parse_args()
    if not 1 <= args.after <= args.before:
        parser.error("Нужно 1 ≤ after ≤ before.")
    if args.threshold is not None and not -1 <= args.threshold <= 1:
        parser.error("Порог cosine должен лежать в диапазоне [-1, 1].")
    key = None
    if args.command == "compare":
        load_dotenv(ROOT / ".env")
        key = os.getenv("POLZA_API_KEY", "").strip()
        if not key:
            parser.error("Для compare укажи POLZA_API_KEY в корневом .env или окружении.")
    args.indexes = index_folder(args.indexes)
    with ExitStack() as stack:
        indexes = {}
        encoder = None
        for family in ("fixed", "structural"):
            index = Index(args.indexes / f"{family}.sqlite", family, encoder=encoder)
            encoder = index.vector.encoder
            stack.callback(index.close)
            indexes[family] = index
        run(args, indexes, key)


if __name__ == "__main__":
    try:
        main()
    except (OSError, requests.RequestException, ValueError) as exc:
        raise SystemExit(str(exc)) from None
