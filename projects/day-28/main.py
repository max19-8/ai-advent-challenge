"""День 28: сравнение полностью локального RAG с облачной генерацией."""

import argparse
from collections import Counter
from contextlib import closing
from functools import partial
from hashlib import sha256
from importlib import import_module
import json
import os
from pathlib import Path
from statistics import median
import sys
import tempfile
from time import monotonic

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
sys.path.insert(0, str(ROOT))
# Индекс использует локально сохранённую ревизию E5.
os.environ["HF_HUB_OFFLINE"] = "1"
os.environ["TRANSFORMERS_OFFLINE"] = "1"

import requests
from dotenv import load_dotenv

from backends import Cloud, Local, local_server
from pipeline import COMPACT_WINDOW, EVIDENCE_LIMIT, FULL_WINDOW, RESERVE
from pipeline import context_plan, evidence, generate_answer, grade

sys.path.append(str(HERE.parent / "day-24"))
day24 = import_module("projects.day-24.main")
TokenCounter = import_module("projects.day-10.tokens").TokenCounter
MODES = (
    ("local_plain", "full", False, FULL_WINDOW),
    ("local_strict", "full", True, FULL_WINDOW),
    ("local_compact", "compact", True, COMPACT_WINDOW),
    ("cloud_compact", "compact", True, None),
)
CODE_QUESTIONS = {"identifier"}


def write_json(path, data):
    temporary = path.with_suffix(".tmp")
    temporary.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    temporary.replace(path)


def index_path(explicit):
    if explicit:
        return explicit.expanduser().resolve()
    candidates = sorted((HERE.parent / "day-21" / "runs").glob("*/structural.sqlite"))
    if not candidates:
        candidates = sorted((ROOT.parent / "ai-advent-day-21" / "projects/day-21/runs")
                            .glob("*/structural.sqlite"))
    if not candidates:
        raise ValueError("Не найден structural.sqlite из дня 21. Передай --index ПУТЬ.")
    return candidates[-1]


def prepare(path, count, cases):
    with closing(day24.Index(path, "structural")) as index:
        threshold, calibration = day24.calibrate(index)
        prepared = []
        for case in cases:
            started = monotonic()
            hits = day24.retrieve(index, case["question"])
            search_seconds = monotonic() - started
            score = day24.best_score(hits)
            plan = context_plan(case["question"], hits, count)
            prepared.append({
                "case": case, "score": score, "gate": score is None or score < threshold,
                "search_seconds": search_seconds, "context": plan,
                "evidence_full": evidence(case, plan["full"]),
                "evidence_compact": evidence(case, plan["compact"]),
            })
    return prepared, threshold, calibration


def run_mode(mode, prepared, count, backend, progress):
    label, context, strict, window = mode
    for item in prepared:
        case = item["case"]
        result = generate_answer(case, item["context"][context], gate=item["gate"],
                                 strict=strict, window=window, count=count, backend=backend)
        review = grade(case, result)
        kind = case.get("kind", "control")
        if kind == "trap":
            category = kind
        elif case["id"] in CODE_QUESTIONS:
            category = "code"
        elif len(case["facts"]) > 1:
            category = "multiple_facts"
        else:
            category = "single_fact"
        row = {"mode": label, "id": case["id"], "kind": kind, "category": category,
               "search_seconds": item["search_seconds"], "result": result, "grade": review}
        progress(row)
        metrics = result["attempts"][-1] if result["attempts"] else {}
        print(f"{label:13} {case['id']:18} {result['route']}/{review['verdict']}  "
              f"вход {metrics.get('planned_prompt_tokens', '—')}  "
              f"API {metrics.get('reported_prompt_tokens', '—')}  "
              f"ретраи {result['retries']}  {result['seconds']:.2f} с", flush=True)
        if result.get("error"):
            print(f"  {result['error']}", flush=True)


def mode_summary(rows):
    control = [r for r in rows if r["kind"] == "control"]
    traps = [r for r in rows if r["kind"] == "trap"]
    results = [r["result"] for r in control]
    trap_verdicts = Counter(r["grade"]["verdict"] for r in traps)
    model_times = [result["seconds"] for result in results
                   if result["attempts"] and result["route"] != "backend_error"]
    total_times = [r["search_seconds"] + r["result"]["seconds"] for r in control]
    by_category = {}
    for row in rows:
        bucket = by_category.setdefault(row["category"], {"correct": 0, "total": 0})
        bucket["correct"] += row["grade"]["correct"]
        bucket["total"] += 1
    return {
        "controls": len(control), "correct": sum(r["grade"]["correct"] for r in control),
        "answers_matching_facts": sum(r["grade"]["answer_matches"] for r in control),
        "controls_with_sources": sum(bool(result["sources"]) for result in results),
        "controls_clean_first_attempt": sum(
            bool(r["attempts"]) and "validation_error" in r["attempts"][0]
            and r["attempts"][0]["validation_error"] is None for r in results
        ),
        "controls_retried": sum(r["retries"] > 0 for r in results),
        "control_retries": sum(r["retries"] for r in results),
        "fixed_validation_on_retry": sum(r["retries"] > 0 and r["status"] != "invalid" for r in results),
        "invalid_controls": sum(r["status"] == "invalid" for r in results),
        "backend_errors": sum(r["result"]["route"] == "backend_error" for r in rows),
        "median_generation_s": median(model_times) if model_times else None,
        "median_end_to_end_s": median(total_times) if total_times else None,
        "traps": len(traps), "trap_verdicts": dict(trap_verdicts),
        "trap_refusal_routes": dict(Counter(r["result"]["route"] for r in traps
                                           if r["result"]["status"] == "abstained")),
        "trap_answer_ids": [r["id"] for r in traps if r["grade"]["verdict"] == "answer_on_trap"],
        "possible_fabrication_ids": [r["id"] for r in traps if r["grade"]["possible_fabrication"]],
        "by_category": by_category,
    }


def movements(rows, prepared):
    by_mode = {(row["mode"], row["id"]): row for row in rows if row["kind"] == "control"}
    lost, improved = [], []
    for item in prepared:
        ident = item["case"]["id"]
        before, after = (by_mode.get((mode, ident)) for mode in ("local_strict", "local_compact"))
        if not before or not after:
            continue
        if before["result"]["route"] in {"backend_error", "context_overflow"} or after["result"]["route"] in {"backend_error", "context_overflow"}:
            continue
        if before["grade"]["correct"] and not after["grade"]["correct"]:
            missing = [fact for fact, present in item["evidence_full"].items()
                       if present and not item["evidence_compact"][fact]]
            lost.append({"id": ident, "missing_evidence_markers": missing,
                         "classification": "evidence_marker_removed" if missing else "evidence_markers_retained",
                         "compact_result": after["grade"]["verdict"]})
        elif not before["grade"]["correct"] and after["grade"]["correct"]:
            improved.append(ident)
    return lost, improved


def report(folder, prepared, rows):
    lost, improved = movements(rows, prepared)
    modes = {label: mode_summary(subset) for label, *_ in MODES
             if (subset := [row for row in rows if row["mode"] == label])}
    summary = {"modes": modes, "lost_after_compaction": lost, "improved_after_compaction": improved,
               "full_fits_2k": sum(x["context"]["untrimmed_fits_2k"] for x in prepared),
               "full_fits_4k": sum(x["context"]["untrimmed_fits_4k"] for x in prepared),
               "questions": len(prepared),
               "tokens_saved": sum(x["context"]["full_tokens"] - x["context"]["compact_tokens"]
                                   for x in prepared)}
    write_json(folder / "summary.json", summary)

    def seconds(value):
        return "—" if value is None else f"{value:.2f}"

    lines = [
        "# День 28. Локальный RAG", "",
        f"Полный промпт с резервом влезает в 2K для {summary['full_fits_2k']}/{len(prepared)}, "
        f"в 4K для {summary['full_fits_4k']}/{len(prepared)} вопросов. "
        f"Суммарная экономия входа — {summary['tokens_saved']} токенов.", "",
        "| Режим | Верно по маркерам и цитатам | Совпали факты | С источниками | Вопросов с ретраем | Ретраев | Исправлено | Отказов на ловушках | Ответов вместо отказа | Возможные выдумки | Генерация, с | Запрос целиком, с |",
        "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
    ]
    for label, data in modes.items():
        verdicts = data["trap_verdicts"]
        lines.append(
            f"| {label} | {data['correct']}/{data['controls']} | {data['answers_matching_facts']} "
            f"| {data['controls_with_sources']} "
            f"| {data['controls_retried']} | {data['control_retries']} | {data['fixed_validation_on_retry']} "
            f"| {verdicts.get('abstained', 0)}/{data['traps']} "
            f"| {verdicts.get('answer_on_trap', 0)}/{data['traps']} "
            f"| {len(data['possible_fabrication_ids'])}/{data['traps']} "
            f"| {seconds(data['median_generation_s'])} | {seconds(data['median_end_to_end_s'])} |"
        )
    lines.extend(["", "## Сокращение контекста", "",
                  f"- Потерянные ответы: {len(lost)}.",
                  f"- Улучшившиеся ответы: {', '.join(improved) or 'нет'}."])
    for item in lost:
        missing = ", ".join(item["missing_evidence_markers"]) or "известные маркеры остались"
        lines.append(f"- {item['id']}: {missing}. Итог: {item['compact_result']}.")
    lines.extend(["", "## По типам вопросов", "",
                  "| Режим | Один факт | Несколько фактов | Чтение кода | Ловушки |",
                  "| --- | ---: | ---: | ---: | ---: |"])
    for label, data in modes.items():
        groups = data["by_category"]
        cells = [f"{groups[k]['correct']}/{groups[k]['total']}" if k in groups else "—"
                 for k in ("single_fact", "multiple_facts", "code", "trap")]
        lines.append(f"| {label} | " + " | ".join(cells) + " |")
    lines.extend(["", "## Разбор вопросов", "",
                  "| Вопрос | Режим | Вердикт | Путь | Ретраев | Время генерации, с |",
                  "| --- | --- | --- | --- | ---: | ---: |"])
    for row in rows:
        result = row["result"]
        lines.append(f"| {row['id']} | {row['mode']} | {row['grade']['verdict']} "
                     f"| {result['route']} | {result['retries']} | {result['seconds']:.2f} |")
    lines.extend(["", "Время в сводке — медианы по контрольным вопросам. Ответы вместо отказа "
                  "и возможные выдумки на ловушках нужно сверить по тексту в results.json. "
                  "Схема и дословность цитаты не гарантируют, что ответ по смыслу верен. "
                  "Отказы по порогу не учитываются в медиане времени генерации.", ""])
    (folder / "report.md").write_text("\n".join(lines), encoding="utf-8")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--index", type=Path, help="готовый structural.sqlite Дня 21")
    parser.add_argument("--env-file", type=Path, help="файл с POLZA_API_KEY для сравнения")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--compare", action="store_true", help="добавить облачный прогон через Polza")
    mode.add_argument("--plan", action="store_true", help="только локальный поиск и размер промптов")
    mode.add_argument("--ask", help="задать один вопрос полностью локальному RAG")
    args = parser.parse_args()
    try:
        path = index_path(args.index)
        if args.compare:
            env_file = args.env_file or ROOT / ".env"
            load_dotenv(env_file.expanduser())
            if args.env_file is None and not os.getenv("POLZA_API_KEY"):
                load_dotenv(ROOT.parent / "ai-advent-challenge" / ".env")
            key = os.getenv("POLZA_API_KEY", "").strip()
            if not key:
                raise ValueError("Для --compare укажи POLZA_API_KEY или передай --env-file.")
        counter = TokenCounter()
        render = partial(counter.template.render, tools=[], add_generation_prompt=True)

        def count(messages):
            return counter.text(render(messages=messages))

        # Ту же строку, которую считаем, передаём Ollama в raw-режиме.
        (HERE / "runs").mkdir(exist_ok=True)
        folder = Path(tempfile.mkdtemp(prefix="eval-", dir=HERE / "runs"))
        print(f"Отчёт: {folder}", flush=True)
        if args.ask is not None and not args.ask.strip():
            raise ValueError("Введи непустой вопрос.")
        cases = ([{"id": "ask", "question": args.ask.strip()}] if args.ask is not None
                 else [*day24.CASES, *day24.TRAPS])
        prepared, threshold, calibration = prepare(path, count, cases)
        config = {"index": str(path), "index_sha256": sha256(path.read_bytes()).hexdigest(),
                  "threshold": threshold, "calibration": calibration, "reserve": RESERVE,
                  "full_window": FULL_WINDOW, "compact_window": COMPACT_WINDOW,
                  "evidence_limit": EVIDENCE_LIMIT, "cloud": args.compare,
                  "tokenizer": "Qwen2.5 (кэш дня 10)", "cloud_native_schema": False}
        write_json(folder / "config.json", config)
        write_json(folder / "retrieval.json", prepared)
        rows = []

        def save_row(row):
            rows.append(row)
            write_json(folder / "results.json", rows)

        if not args.plan:
            try:
                with requests.Session() as local_session, requests.Session() as cloud_session:
                    local_session.trust_env = False
                    with local_server(local_session, folder) as base:
                        backend = Local(local_session, base, lambda items: render(messages=items))
                        check = backend.check_schema()
                        write_json(folder / "schema_probe.json", check)
                        print("Ollama: живой запрос с JSON Schema прошёл.", flush=True)
                        if args.ask is None:
                            for item in MODES[:3]:
                                run_mode(item, prepared, count, backend, save_row)
                        else:
                            item = prepared[0]
                            result = generate_answer(cases[0], item["context"]["compact"],
                                                     gate=item["gate"], strict=True,
                                                     window=COMPACT_WINDOW, count=count, backend=backend)
                            write_json(folder / "answer.json", result)
                            if result["status"] == "invalid":
                                raise ValueError(result["error"])
                            print(result["answer"], result["clarification"])
                            for citation in result["citations"]:
                                print(f"  {citation['source']} · {citation['section']} · {citation['quote']}")
                    if args.compare:
                        backend = Cloud(cloud_session, day24.day22.API, day24.day22.MODEL,
                                        {"Authorization": f"Bearer {key}"})
                        run_mode(MODES[3], prepared, count, backend, save_row)
            finally:
                if args.ask is None:
                    report(folder, prepared, rows)
        else:
            report(folder, prepared, rows)
        if args.ask is None:
            print(f"Таблица: {folder / 'report.md'}", flush=True)
        if args.compare and not any(
            r["mode"] == "cloud_compact" and r["result"]["attempts"]
            and r["result"]["route"] != "backend_error" for r in rows
        ):
            raise ValueError("В облачном прогоне нет успешного обращения к API, см. results.json.")
    except (OSError, ValueError, RuntimeError, requests.RequestException) as error:
        parser.exit(1, f"Ошибка: {error}\n")


if __name__ == "__main__":
    main()
