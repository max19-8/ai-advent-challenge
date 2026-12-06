"""Диалоговый RAG: интерактивный чат и сравнение двух поисковых запросов."""

import argparse
from contextlib import closing
from functools import partial
import json
import os
from pathlib import Path
import sqlite3
import tempfile

import requests
from dotenv import load_dotenv

from engine import day24, turn
from scenarios import SCENARIOS, goal_checks, hit
from store import Store

HERE = Path(__file__).resolve().parent
RUNS = HERE / "runs"


def show(row):
    result = row["result"]
    print("Исходная реплика:", row["user"])
    print("Восстановленный запрос:", row["query"] or "(нужно уточнение)")
    print("Память задачи:", json.dumps(row["memory"], ensure_ascii=False))
    text = " ".join(filter(None, (result.get("answer"), result.get("clarification"))))
    print("Ответ:", text or result.get("error") or "Подтверждённого ответа нет.")
    show_sources(result)
    print(flush=True)


def show_sources(result):
    print("Источники:")
    for source in result["sources"]:
        print(f"  [{source['label']}] {source['source']} · {source['section']} · {source['chunk_id']}")
        for citation in result["citations"]:
            if citation["label"] == source["label"] and citation["exact"]:
                print("   ", citation["quote"])
    if not result["sources"]:
        print("  Подтверждающих источников нет.")


def chat(store, session, index, threshold, generate):
    version, _, _ = store.load(session)
    print(f"Диалог {session}, сохранено ходов: {version}. Команды /history, /memory, /exit.")
    while True:
        try:
            message = input("Вы: ").strip()
        except (KeyboardInterrupt, EOFError):
            print()
            return
        if message == "/exit":
            return
        if message == "/history":
            for pair in store.history(session):
                print("Вы:", pair["user"], "\nАгент:", pair["assistant"])
                show_sources(pair["result"])
        elif message == "/memory":
            print(json.dumps(store.load(session)[2], ensure_ascii=False, indent=2))
        elif message:
            show(turn(store, session, message, index, threshold, generate))


def save(path, data):
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")


def evaluate(index, threshold, generate, path):
    RUNS.mkdir(exist_ok=True)
    folder = Path(tempfile.mkdtemp(prefix="eval-", dir=RUNS))
    print("Каталог отчёта:", folder, flush=True)
    report = []
    save(folder / "config.json", dict(index=str(path.resolve()), threshold=threshold,
                                     model=day24.day22.MODEL, top_k=3, history_pairs=4))
    with closing(Store(folder / "dialogs.sqlite")) as store:
        for scenario in SCENARIOS:
            session = scenario["id"]
            directory = folder / session
            directory.mkdir()
            probes = []
            statuses = {}
            with_sources = 0
            for number, step in enumerate(scenario["turns"], 1):
                print(f"\n{session} · ход {number}/{len(scenario['turns'])}", flush=True)
                probe = step.get("probe")
                row = turn(store, session, step["text"], index, threshold, generate,
                           compare=bool(probe))
                show(row)
                result = row["result"]
                status = result["status"]
                statuses[status] = statuses.get(status, 0) + 1
                with_sources += bool(result["sources"])
                if probe:
                    original = hit(probe, row["raw_hits"])
                    resolved = hit(probe, row["hits"])
                    row["comparison"] = dict(probe=probe, raw_hit=original, resolved_hit=resolved)
                    probes.append(dict(turn=number, raw_hit=original, resolved_hit=resolved))
                    for name, hits in (("Исходная", row["raw_hits"]), ("Восстановленная", row["hits"])):
                        print(f"{name} выдача:", [h["chunk_id"] for h in hits])
                    print("Все ожидаемые факты найдены: исходный запрос =", original,
                          ", восстановленный =", resolved, flush=True)
                save(directory / f"{number:02}.json", row)
            goals = goal_checks(scenario, row["memory"], result)
            report.append(dict(scenario=session, turns=number, probes=probes, statuses=statuses,
                               with_sources=with_sources, final_goal=goals))
            print("Проверка цели на 15-м ходу:", json.dumps(goals, ensure_ascii=False), flush=True)
    probes = [p for s in report for p in s["probes"]]
    summary = dict(turns=sum(s["turns"] for s in report), probes=len(probes),
                   raw_hits=sum(p["raw_hit"] for p in probes),
                   resolved_hits=sum(p["resolved_hit"] for p in probes),
                   improved=sum(not p["raw_hit"] and p["resolved_hit"] for p in probes),
                   worsened=sum(p["raw_hit"] and not p["resolved_hit"] for p in probes),
                   turns_with_sources=sum(s["with_sources"] for s in report),
                   memory_goal_passes=sum(s["final_goal"]["memory_ok"] for s in report),
                   final_answer_passes=sum(s["final_goal"]["answer_ok"] for s in report))
    save(folder / "summary.json", dict(summary=summary, scenarios=report))
    print(json.dumps(summary, ensure_ascii=False, indent=2), "\nОтчёт:", folder, flush=True)


def replay_finals(previous, index, threshold, generate):
    """Повторяет последний ход каждого сценария в отдельной копии предшествующей беседы."""
    RUNS.mkdir(exist_ok=True)
    folder = Path(tempfile.mkdtemp(prefix="finals-", dir=RUNS))
    print("Каталог повторной проверки:", folder, flush=True)
    checks = {}
    with closing(Store(folder / "dialogs.sqlite")) as store:
        for scenario in SCENARIOS:
            session = scenario["id"]
            files = sorted((previous / session).glob("[0-9][0-9].json"))
            if len(files) != len(scenario["turns"]):
                raise ValueError(f"Нужен завершённый отчёт для сценария {session}.")
            for version, file in enumerate(files[:-1]):
                old = json.loads(file.read_text(encoding="utf-8"))
                result = old["result"]
                assistant = " ".join(filter(None, (result["answer"], result["clarification"])))
                if not assistant:
                    assistant = "Не удалось подтвердить ответ: " + result.get("error", "ошибка проверки")
                store.save(session, version, old["user"], assistant, old["memory"], result)
            last = json.loads(files[-1].read_text(encoding="utf-8"))
            row = turn(store, session, last["user"], index, threshold, generate)
            show(row)
            checks[session] = goal_checks(scenario, row["memory"], row["result"])
            save(folder / f"{session}.json", row)
    save(folder / "summary.json", dict(previous=str(previous.resolve()), checks=checks))
    print(json.dumps(checks, ensure_ascii=False, indent=2), "\nОтчёт:", folder, flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)
    interactive = sub.add_parser("chat", help="диалог с сохранением истории")
    interactive.add_argument("--session", default="default", help="имя диалога")
    finals = sub.add_parser("finals", help="повторить два финальных хода сохранённого прогона")
    finals.add_argument("previous", type=Path)
    for command in (interactive, finals, sub.add_parser("evaluate", help="два сценария по 15 ходов")):
        command.add_argument("--index", type=Path, help="structural.sqlite Дня 21")
    args = parser.parse_args()
    load_dotenv(HERE.parents[1] / ".env")
    key = os.environ.get("POLZA_API_KEY", "").strip()
    if not key:
        parser.error("Укажи POLZA_API_KEY в корневом .env или окружении.")
    path = args.index
    if path is None:
        paths = sorted((HERE.parent / "day-21/runs").glob("*/structural.sqlite"))
        if not paths:
            parser.error("Собери индекс Дня 21 или укажи --index.")
        path = paths[-1]
    generate = partial(day24.day22.chat, key)
    with closing(day24.Index(path, "structural")) as index:
        threshold, _ = day24.calibrate(index)
        print(f"Индекс: {path}\nПорог Дня 24: {threshold:.5f}", flush=True)
        if args.command == "evaluate":
            evaluate(index, threshold, generate, path)
        elif args.command == "finals":
            replay_finals(args.previous, index, threshold, generate)
        else:
            with closing(Store(RUNS / "chat.sqlite")) as store:
                chat(store, args.session, index, threshold, generate)


if __name__ == "__main__":
    try:
        main()
    except (requests.RequestException, OSError, sqlite3.Error, ValueError, RuntimeError) as exc:
        raise SystemExit(str(exc)) from None
