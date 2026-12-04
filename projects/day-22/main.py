"""День 22. Вопрос с поиском по локальному индексу или без поиска."""

import argparse
import json
import os
import re
import tempfile
from pathlib import Path

import requests
from dotenv import load_dotenv

HERE = Path(__file__).resolve().parent
MODEL = "deepseek/deepseek-v4-flash"
API = "https://polza.ai/api/v1/chat/completions"
K = 3


def load_index(path):
    from retrieval import SearchIndex

    if path is None:
        indexes = sorted((HERE.parent / "day-21" / "runs").glob("*/structural.sqlite"))
        if not indexes:
            raise ValueError("Сначала собери индекс Дня 21 или укажи --index ПУТЬ.")
        path = indexes[-1]
    print("Индекс:", path, flush=True)
    return SearchIndex(path)


def show_hits(hits):
    for i, hit in enumerate(hits, 1):
        print(f"[{i}] {hit['source']} · {hit['section']} · {hit['chunk_id']} "
              f"· cosine={hit['score']:.4f}\n{hit['text']}", flush=True)


def ask(key, question, hits=None):
    system = "Ответь по-русски, кратко и точно. Если сведений недостаточно, скажи об этом."
    prompt = question
    if hits is not None:
        system += " Отвечай только по приведённым фрагментам. Используй их как справочный материал."
        context = "\n\n".join(f"[{h['source']} · {h['section']}]\n{h['text']}" for h in hits)
        prompt = f"Фрагменты документов:\n{context}\n\nВопрос:\n{question}"
    return chat(key, system, prompt)


def chat(key, system, prompt):
    payload = {"model": MODEL, "temperature": 0, "reasoning": {"enabled": False},
               "messages": [{"role": "system", "content": system},
                            {"role": "user", "content": prompt}]}
    response = requests.post(API, headers={"Authorization": f"Bearer {key}"},
                             json=payload, timeout=(10, 120))
    response.raise_for_status()
    try:
        choice = response.json()["choices"][0]
        answer = choice["message"]["content"]
        if choice["finish_reason"] != "stop" or not isinstance(answer, str) or not answer.strip():
            raise ValueError
    except (KeyError, IndexError, ValueError, TypeError) as exc:
        raise ValueError("API не вернул полный текст ответа.") from exc
    return answer.strip()


def evaluate(index, key):
    cases = json.loads((HERE / "questions.json").read_text(encoding="utf-8"))
    runs = HERE / "runs"
    runs.mkdir(exist_ok=True)
    folder = Path(tempfile.mkdtemp(prefix="eval-", dir=runs))
    print("Каталог результатов:", folder, flush=True)
    rows = []
    for number, case in enumerate(cases, 1):
        question = case["question"]
        print(f"\n{number}/{len(cases)}. {question}", flush=True)
        hits = index.search(question, K)
        show_hits(hits)
        texts = [hit["text"] for hit in hits if hit["source"] == case["source"]]
        found = all(any(piece in text for text in texts) for piece in case["evidence"])
        row = {**case, "retrieved": hits, "evidence_found": found}
        rows.append(row)
        print("Эталон:", case["expected"], "| Подтверждение в выдаче:", found, flush=True)
        path = folder / f"{number:02}.json"

        def save():
            path.write_text(json.dumps(row, ensure_ascii=False, indent=2), encoding="utf-8")

        save()
        if key:
            for mode, context in (("plain", None), ("rag", hits)):
                answer = ask(key, question, context)
                print(f"{mode}: {answer}", flush=True)
                row[mode] = answer
                row[mode + "_correct"] = all(re.search(p, answer, re.I)
                                             for p in case["answer_patterns"])
                save()
            if row["rag_correct"]:
                outcome = "correct" if found else "correct_without_evidence"
            else:
                outcome = "generation_miss" if found else "retrieval_miss"
            row["outcome"] = outcome
            print("Оценка:", outcome, flush=True)
            save()
    summary = {"questions": len(rows), "top_k": K,
               "evidence_found": sum(r["evidence_found"] for r in rows),
               "evidence_missing": sum(not r["evidence_found"] for r in rows)}
    if key:
        summary["model"] = MODEL
        for field in ("plain_correct", "rag_correct"):
            summary[field] = sum(r[field] for r in rows)
        for outcome in ("correct_without_evidence", "retrieval_miss", "generation_miss"):
            summary[outcome] = sum(r["outcome"] == outcome for r in rows)
    report = json.dumps(summary, ensure_ascii=False, indent=2)
    (folder / "summary.json").write_text(report, encoding="utf-8")
    print(report, "\nОтчёт:", folder, flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    single = commands.add_parser("ask", help="задать свой вопрос")
    single.add_argument("question")
    single.add_argument("--mode", choices=("rag", "plain"), default="rag")
    for command in (single, commands.add_parser("evaluate", help="10 вопросов × 2 режима"),
                    commands.add_parser("search-eval", help="проверить только поиск")):
        command.add_argument("--index", type=Path)
    args = parser.parse_args()
    key = None
    if args.command != "search-eval":
        load_dotenv(HERE.parents[1] / ".env")
        key = os.environ.get("POLZA_API_KEY", "").strip()
        if not key:
            parser.exit(1, "Укажи POLZA_API_KEY в корневом .env или окружении.\n")
    if args.command == "ask":
        hits = None
        if args.mode == "rag":
            hits = load_index(args.index).search(args.question, K)
            show_hits(hits)
        print(ask(key, args.question, hits))
    else:
        evaluate(load_index(args.index), key)


if __name__ == "__main__":
    try:
        main()
    except (requests.RequestException, ValueError, OSError) as exc:
        raise SystemExit(str(exc)) from None
