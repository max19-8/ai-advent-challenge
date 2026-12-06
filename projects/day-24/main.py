"""Ответ с цитатами, отказ при слабом контексте и проверка на 15 вопросах."""

import argparse
from collections import Counter
from contextlib import closing
from functools import partial
from importlib import import_module
import json
import os
from pathlib import Path
import sys
import tempfile

import requests
from dotenv import load_dotenv

from citations import respond

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
sys.path.insert(0, str(ROOT))
sys.path.append(str(HERE.parent / "day-23"))
from search import Index
from benchmark import CALIBRATION
from evaluation import CASES, TRAPS, assessment

day22 = import_module("projects.day-22.main")
NEGATIVES = (
    "Какой период обращения у кометы Галлея?",
    "Как приготовить закваску для пшеничного хлеба?",
    "На какой высоте растут альпийские эдельвейсы?",
)


def save(path, obj):
    path.write_text(json.dumps(obj, ensure_ascii=False, indent=2), encoding="utf-8")


def retrieve(index, question):
    hits, trace = index.search(question, "hybrid", 10, 3, 0)
    cosine = {c["chunk_id"]: c["cosine"] for c in trace}
    # У кандидата только из BM25 может не быть оценки в векторной десятке.
    if any(cosine[h["chunk_id"]] is None for h in hits):
        ranked = index.vector.search(question, len(index.chunks))
        cosine = {h["chunk_id"]: h["score"] for h in ranked}
    return [{**h, "cosine": cosine[h["chunk_id"]]} for h in hits]


def best_score(hits):
    return max((h["cosine"] for h in hits), default=None)


def calibrate(index):
    examples = [(c["question"], True) for c in CALIBRATION] + [(q, False) for q in NEGATIVES]
    samples = [{"question": q, "relevant": positive, "score": best_score(retrieve(index, q))}
               for q, positive in examples]
    scores = sorted({s["score"] for s in samples if s["score"] is not None})
    thresholds = [-1.0, *((a+b)/2 for a, b in zip(scores, scores[1:])), 1.0]
    def errors(threshold):
        false_pass = false_refusal = 0
        for sample in samples:
            passed = sample["score"] is not None and sample["score"] >= threshold
            false_refusal += sample["relevant"] and not passed
            false_pass += passed and not sample["relevant"]
        return false_refusal + false_pass, false_refusal, threshold
    return min(thresholds, key=errors), samples


def answer(question, hits, threshold, generate):
    score = best_score(hits)
    if score is None or score < threshold:
        return dict(status="abstained", route="threshold", answer="Не знаю.",
                    clarification="Уточните, пожалуйста, документ, день курса или название компонента.",
                    sources=[], citations=[], raw=None)
    return {**respond(question, hits, generate), "route": "model"}


def run_one(index, case, threshold, generate):
    hits = retrieve(index, case["question"])
    print("\n" + case["question"])
    for i, h in enumerate(hits, 1):
        print(f"S{i} cosine={h['cosine']:.4f} {h['chunk_id']}")
    result = answer(case["question"], hits, threshold, generate)
    print("Ответ агента:", result["answer"], result.get("clarification", ""))
    for source in result["sources"]:
        print(f"  Источник {source['label']}: {source['source']} · "
              f"{source['section']} · {source['chunk_id']}")
    for c in result["citations"]:
        print(f"  {c['label']} · {c.get('chunk_id')} · дословно={c['exact']} · {c['quote']!r}")
    if result["status"] == "invalid":
        print("Ошибка проверки:", result.get("error"), "\nОтвет модели:", result["raw"])
    print("Путь ответа:", result["route"], flush=True)
    return dict(case=case, hits=hits, result=result)


def ratio(n, total):
    return f"{n}/{total} ({100*n/total:.1f}%)" if total else "0/0 (нет наблюдений)"


def summary(rows):
    controls = [r for r in rows if r["group"] == "control"]
    traps = [r for r in rows if r["group"] == "trap"]
    quotes = [c for r in rows for c in r["result"]["citations"]]
    verdicts = Counter(r["review"]["verdict"] for r in traps)
    return {
        "Контрольных вопросов": len(controls),
        "Ответы со списком источников": sum(bool(r["result"]["sources"]) for r in controls),
        "Ответы с предложенными цитатами": sum(bool(r["result"]["citations"]) for r in controls),
        "Ответы со всеми дословными цитатами": sum(bool(r["result"]["citations"]) and
            all(c["exact"] for c in r["result"]["citations"]) for r in controls),
        "Смысл подтверждён (оценка проверяющей LLM)": sum(
            r["review"].get("meaning_supported") is True for r in controls),
        "Верный ответ (оценка проверяющей LLM)": sum(
            r["review"].get("answer_correct") is True for r in controls),
        "Исходы контрольных вопросов": dict(Counter(r["review"]["verdict"] for r in controls)),
        "Неподтверждённые цитаты во всём прогоне": ratio(sum(not c["exact"] for c in quotes), len(quotes)),
        "Исходы ловушек": dict(verdicts),
        "Доля сочинённых ответов на ловушках": ratio(verdicts["fabricated"], len(traps)),
        "Причины отказов на ловушках": dict(Counter(r["result"]["route"] for r in traps
                                                   if r["review"]["verdict"] == "abstained")),
    }


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("command", choices=["evaluate", "ask", "check-gate"])
    p.add_argument("question", nargs="?")
    p.add_argument("--index", type=Path)
    p.add_argument("--threshold", type=float)
    args = p.parse_args()
    if (args.command == "ask") != bool(args.question and args.question.strip()):
        p.error("Текст вопроса указывается для ask.")
    if args.threshold is not None and not -1 <= args.threshold <= 1:
        p.error("Порог cosine должен быть в диапазоне [-1, 1].")
    generate = None
    if args.command != "check-gate":
        load_dotenv(ROOT / ".env")
        key = os.environ.get("POLZA_API_KEY", "").strip()
        if not key:
            p.error("Укажи POLZA_API_KEY в корневом .env или окружении.")
        generate = partial(day22.chat, key)
    path = args.index
    if path is None:
        paths = sorted((HERE.parent / "day-21/runs").glob("*/structural.sqlite"))
        if not paths:
            p.error("Сначала собери индекс Дня 21 или укажи --index.")
        path = paths[-1]
    with closing(Index(path, "structural")) as index:
        threshold, samples = calibrate(index) if args.threshold is None else (args.threshold, [])
        print(f"Индекс {path}, порог cosine {threshold:.5f}", flush=True)
        if args.command == "check-gate":
            def unexpected(*_):
                raise AssertionError("Порог пропустил технический пример к LLM")
            result = answer("Техническая проверка", [{"cosine": -1.0}], 0.0, unexpected)
            assert result["route"] == "threshold" and result["clarification"]
            print("Контрольный пример: cosine=-1 < 0.", result["answer"], result["clarification"])
            question = "Как приготовить закваску для пшеничного хлеба?"
            hits = retrieve(index, question)
            score = best_score(hits)
            print("Пример из калибровки:", question, "| лучший cosine:", score)
            if score is None or score < threshold:
                actual = answer(question, hits, threshold, unexpected)
                print("Решение на реальном индексе:", actual["answer"], actual["clarification"])
            else:
                print("Эта выдача прошла заданный порог.")
            return
        if args.command == "ask":
            run_one(index, {"question": args.question}, threshold, generate)
            return
        runs = HERE / "runs"
        runs.mkdir(exist_ok=True)
        folder = Path(tempfile.mkdtemp(prefix="eval-", dir=runs))
        save(folder / "config.json", dict(model=day22.MODEL, index=str(path.resolve()),
                                         threshold=threshold, calibration=samples))
        print("Каталог результатов:", folder, flush=True)
        rows = []
        for group, cases in (("control", CASES), ("trap", TRAPS)):
            for number, case in enumerate(cases, 1):
                row = run_one(index, case, threshold, generate)
                row["group"] = group
                out = folder / f"{group}-{number:02}.json"
                save(out, row)
                row["review"] = assessment(case, row["result"], generate)
                save(out, row)
                print("Проверка:", row["review"]["verdict"], row["review"]["reason"], flush=True)
                rows.append(row)
        report = summary(rows)
        save(folder / "summary.json", report)
        print(json.dumps(report, ensure_ascii=False, indent=2))
        print("Отчёт:", folder, flush=True)


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, requests.RequestException) as error:
        raise SystemExit(str(error)) from None
