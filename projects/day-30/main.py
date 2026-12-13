"""День 30. Веб-чат и прогон гибридного RAG."""

import argparse
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from functools import partial
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from importlib import import_module
import json
import os
from pathlib import Path
import sqlite3
import sys
import tempfile
from threading import Lock, Thread

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
sys.path.insert(0, str(ROOT))
sys.path.extend(str(HERE.parent / day) for day in ("day-28", "day-29"))
day28 = import_module("projects.day-28.main")

import requests
from dotenv import load_dotenv

from experiment import dataset, format_report, row_for, summarize
from router import Cloud, LOCAL_MODEL, Local, Router
from runtime import start_ollama

MAX_BODY = 200_000


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def reply(self, status, payload):
        self.send_bytes(status, "application/json; charset=utf-8",
                        json.dumps(payload, ensure_ascii=False).encode("utf-8"))

    def send_bytes(self, status, content_type, body):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path == "/":
            self.send_bytes(200, "text/html; charset=utf-8", (HERE / "index.html").read_bytes())
        elif self.path == "/api/status":
            router = self.server.router
            self.reply(200, {"cloud_configured": bool(router.cloud.key), "offline": router.offline})
        else:
            self.reply(404, {"error": "Страница не найдена."})

    def do_POST(self):
        if self.path != "/api/chat":
            self.reply(404, {"error": "Страница не найдена."})
            return
        try:
            size = int(self.headers.get("Content-Length", "0"))
            if self.headers.get_content_type() != "application/json" or not 0 < size <= MAX_BODY:
                raise ValueError
            self.connection.settimeout(5)
            data = json.loads(self.rfile.read(size))
            question = data["question"]
            note = data.get("reference", "")
            if not isinstance(question, str) or not 1 <= len(question.strip()) <= 1200:
                raise ValueError
            if not isinstance(note, str) or len(note) > 40000:
                raise ValueError
            permitted = data.get("permit_cloud", False)
            high_accuracy = data.get("high_accuracy", False)
            if type(permitted) is not bool or type(high_accuracy) is not bool:
                raise ValueError
        except (ValueError, TypeError, KeyError, OSError):
            self.reply(400, {"error": "Укажи вопрос до 1 200 символов и текст источника до 40 000 символов."})
            return
        if not self.server.generation_lock.acquire(blocking=False):
            self.reply(409, {"error": "Модель занята другим запросом."})
            return
        try:
            result = self.server.router.handle(question.strip(), note.strip(), permitted=permitted,
                                               high_accuracy=high_accuracy)
        except (KeyError, OSError, RuntimeError, ValueError, sqlite3.Error, requests.RequestException):
            self.reply(502, {"error": "Не удалось обработать запрос. Проверь Ollama и локальный индекс."})
        else:
            self.reply(200, result)
        finally:
            self.server.generation_lock.release()


def server_for(router, port):
    server = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    server.router = router
    server.generation_lock = Lock()
    return server


@contextmanager
def local_retrieval(path):
    # FTS5 соединение принадлежит одному потоку на всём протяжении работы.
    with ThreadPoolExecutor(max_workers=1, thread_name_prefix="rag-search") as executor:
        index = executor.submit(day28.day24.Index, path, "structural").result()

        def retrieve(question):
            return executor.submit(day28.day24.retrieve, index, question).result()

        try:
            yield retrieve
        finally:
            executor.submit(index.close).result()


@contextmanager
def background(router):
    with server_for(router, 0) as server:
        thread = Thread(target=server.serve_forever, kwargs={"poll_interval": 0.1})
        thread.start()
        try:
            yield f"http://127.0.0.1:{server.server_port}"
        finally:
            server.shutdown()
            thread.join()


def benchmark(router, folder, offline_check):
    cases = dataset(day28.day24.CASES)
    if offline_check:
        cases = [next(case for case in cases if case["id"] == key) for key in ("day22-5", "long-1")]
    rows = []
    with background(router) as base, requests.Session() as session:
        session.trust_env = False
        for case in cases:
            label = f"{case['id']} · {case['group']}"
            print(label, flush=True)
            response = session.post(base + "/api/chat", json={
                "question": case["question"], "reference": case["reference"],
                "permit_cloud": case.get("permit_cloud", True),
                "high_accuracy": case.get("high_accuracy", False),
            }, timeout=(4, 200))
            response.raise_for_status()
            result = response.json()
            row = row_for(case, result)
            rows.append(row)
            day28.write_json(folder / "results.json", rows)
            print(f"  {row['route']} · {row['mode']} · подтверждён: {row['correct']}"
                  f" · cloud attempted: {row['cloud']['attempted']}", flush=True)
            if row["group"] == "private" and row["cloud"]["attempted"]:
                raise ValueError("Нарушен запрет на отправку приватного запроса.")
    summary = summarize(rows)
    if offline_check:
        first, second = rows
        summary["offline_confirmed"] = (
            first["route"] == "local" and first["correct"] and
            second["mode"] == "cloud_unreachable" and second["cloud"]["error"] == "unreachable"
            and second["route"] != "cloud"
        )
    day28.write_json(folder / "summary.json", summary)
    path = folder / "report.md"
    path.write_text(format_report(summary, rows, "Офлайн" if offline_check else "Гибридный прогон"),
                    encoding="utf-8")
    print(f"Таблица: {path}", flush=True)
    if offline_check and not summary["offline_confirmed"]:
        raise ValueError("Офлайн-проверка не подтвердилась. См. маршруты в отчёте.")
    if not offline_check and not router.offline and not summary["cloud_successful_answers"]:
        raise ValueError("Нет подтверждённых облачных ответов. См. отчёт.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--evaluate", action="store_true", help="прогнать 20 запросов через HTTP API")
    modes.add_argument("--offline-check", action="store_true",
                       help="прогнать два запроса после физического отключения сети")
    parser.add_argument("--offline", action="store_true", help="запретить все обращения в облако")
    parser.add_argument("--port", type=int, default=8100)
    parser.add_argument("--index", type=Path)
    parser.add_argument("--env-file", type=Path)
    args = parser.parse_args()
    if args.offline_check and args.offline:
        parser.error("--offline-check проверяет реальную недоступность сети и не сочетается с --offline.")
    try:
        if not args.offline:
            load_dotenv((args.env_file or ROOT / ".env").expanduser())
            if args.env_file is None and not os.getenv("POLZA_API_KEY"):
                load_dotenv(ROOT.parent / "ai-advent-challenge" / ".env")
        key = os.getenv("POLZA_API_KEY", "").strip() if not args.offline else ""
        if (args.evaluate or args.offline_check) and not args.offline and not key:
            raise ValueError("Для живого сравнения нужен серверный POLZA_API_KEY.")
        path = day28.index_path(args.index)
        tokenizer = day28.TokenCounter()
        render = partial(tokenizer.template.render, tools=[], add_generation_prompt=True)

        def count(items):
            return tokenizer.text(render(messages=items))

        (HERE / "runs").mkdir(exist_ok=True)
        folder = Path(tempfile.mkdtemp(prefix="run-", dir=HERE / "runs"))
        print(f"Артефакты: {folder}", flush=True)
        with local_retrieval(path) as retrieve, start_ollama(folder) as ollama:
            tags = ollama.request("/api/tags")["models"]
            if not any(item["name"] == LOCAL_MODEL for item in tags):
                raise ValueError(f"Скачай {LOCAL_MODEL} через Ollama.")
            with requests.Session() as local_session, requests.Session() as cloud_session:
                local_session.trust_env = False
                local = Local(local_session, ollama.base, lambda items: render(messages=items))
                cloud = Cloud(cloud_session, day28.day24.day22.API, day28.day24.day22.MODEL, key)
                router = Router(local, cloud, retrieve, count,
                                offline=args.offline)
                if args.evaluate or args.offline_check:
                    benchmark(router, folder, args.offline_check)
                else:
                    with server_for(router, args.port) as server:
                        print(f"Чат: http://127.0.0.1:{server.server_port}", flush=True)
                        server.serve_forever()
    except (OSError, ValueError, RuntimeError, sqlite3.Error, requests.RequestException) as error:
        parser.exit(1, f"Ошибка: {error}\n")
    except KeyboardInterrupt:
        parser.exit(130, "Остановлено. Завершённые запросы сохранены.\n")


if __name__ == "__main__":
    main()
