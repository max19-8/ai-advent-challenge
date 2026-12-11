"""Прогон жизненного цикла веб-чата одной командой."""

from contextlib import contextmanager, redirect_stderr, redirect_stdout, suppress
from http.client import HTTPConnection, HTTPException
from http.server import ThreadingHTTPServer
from io import StringIO
import json
import logging
import os
from pathlib import Path
import shutil
import signal
import socket
import subprocess
import sys
from tempfile import TemporaryFile
from threading import Thread
from time import monotonic, sleep
import unittest

from main import Chat, Handler
from ollama import HOST, Ollama

HERE = Path(__file__).resolve().parent
MODEL = "qwen2.5:3b"
QUESTION = "Сколько будет 17 × 24? Ответь одним числом."
LONG = "Дай 100 пронумерованных идей для проектов на Python. Каждую опиши двумя предложениями."
TIMEOUT = 75


def check(condition, message):
    if not condition:
        raise RuntimeError(message)


def call(port, path, prompt=None, timeout=TIMEOUT):
    connection = HTTPConnection(HOST, port, timeout=timeout)
    body = json.dumps({"prompt": prompt}).encode() if prompt is not None else None
    try:
        connection.request("POST" if body is not None else "GET", path, body,
                           {"Content-Type": "application/json"})
        return connection, connection.getresponse()
    except (OSError, HTTPException):
        connection.close()
        raise


@contextmanager
def request(port, path, prompt=None, timeout=TIMEOUT):
    connection, response = call(port, path, prompt, timeout)
    try:
        with response:
            yield response
    finally:
        connection.close()


def events(response):
    name, data = None, None
    for line in response:
        line = line.decode().rstrip("\r\n")
        if line.startswith("event: "):
            name = line[7:]
        elif line.startswith("data: "):
            data = json.loads(line[6:])
        elif not line and name is not None and data is not None:
            yield name, data
            name, data = None, None


def describe(rows):
    return [data.get("message", name) for name, data in rows if name != "token"]


def answer(port, *, cold=False):
    with request(port, "/api/chat", QUESTION) as response:
        check(response.status == 200, f"Чат ответил HTTP {response.status}.")
        rows = list(events(response))
    text = "".join(data["text"] for name, data in rows if name == "token")
    check(rows and rows[-1][0] == "done" and "408" in text, f"Ответ не получен: {describe(rows)}")
    if cold:
        check("Загружаем модель…" in describe(rows), f"Холодная загрузка не зафиксирована: {describe(rows)}")
    return text


def waiting_job(chat):
    with chat.lock:
        job = chat.active
    check(job is not None, "Длинная генерация уже успела завершиться.")
    return job


def start_long(port):
    connection, response = call(port, "/api/chat", LONG)
    try:
        check(response.status == 200, f"Длинный запрос получил HTTP {response.status}.")
        stream = events(response)
        chunks = []
        for name, data in stream:
            if name == "token":
                chunks.append(data["text"])
                if len(chunks) == 3:
                    return connection, response, stream, chunks
            if name == "error":
                raise RuntimeError(data["message"])
        raise RuntimeError("Длинный запрос завершился до трёх фрагментов.")
    except BaseException:
        response.close()
        connection.close()
        raise


@contextmanager
def web_chat(ollama_port, model=MODEL):
    class DemoHandler(Handler):
        def log_request(self, *args, **kwargs):
            pass

    with ThreadingHTTPServer((HOST, 0), DemoHandler) as server:
        server.chat = Chat(Ollama(model, port=ollama_port))
        thread = Thread(target=server.serve_forever, kwargs={"poll_interval": 0.1})
        thread.start()
        try:
            yield server
        finally:
            server.chat.shutdown()
            server.shutdown()
            thread.join()


def private_port():
    with socket.socket() as listener:
        listener.bind((HOST, 0))
        return listener.getsockname()[1]


def stop_owned_ollama(process, *, abrupt=False):
    with suppress(ProcessLookupError):
        os.killpg(process.pid, signal.SIGKILL if abrupt else signal.SIGTERM)
    try:
        process.wait(timeout=5)
    except subprocess.TimeoutExpired:
        with suppress(ProcessLookupError):
            os.killpg(process.pid, signal.SIGKILL)
        process.wait(timeout=5)


@contextmanager
def ollama_server(executable, port):
    env = {**os.environ, "OLLAMA_HOST": f"{HOST}:{port}", "OLLAMA_NO_CLOUD": "true",
           "OLLAMA_MAX_LOADED_MODELS": "1", "OLLAMA_NUM_PARALLEL": "1", "OLLAMA_NOPRUNE": "true"}
    with TemporaryFile(mode="w+t", encoding="utf-8") as log:
        process = subprocess.Popen(
            [executable, "serve"], env=env, stdout=log, stderr=subprocess.STDOUT,
            start_new_session=True,
        )
        try:
            deadline = monotonic() + 30
            while process.poll() is None and monotonic() < deadline:
                try:
                    with request(port, "/api/version", timeout=0.5) as response:
                        if response.status == 200 and json.load(response).get("version"):
                            break
                except (OSError, HTTPException, ValueError):
                    pass
                sleep(0.15)
            else:
                raise RuntimeError("Изолированная Ollama не запустилась.")
            check(process.poll() is None, "Изолированная Ollama завершилась при запуске.")
            yield process
        except (RuntimeError, OSError, HTTPException):
            log.seek(0)
            print("Последние строки изолированной Ollama:", *log.readlines()[-6:], sep="\n", file=sys.stderr)
            raise
        finally:
            if process.poll() is None:
                stop_owned_ollama(process)


def busy_and_cancel(server):
    port = server.server_port
    connection, response, _, chunks = start_long(port)
    try:
        job = waiting_job(server.chat)
        with request(port, "/api/chat", QUESTION) as busy:
            message = json.load(busy)["message"]
            check(busy.status == 409 and "занята" in message, f"Ожидали HTTP 409: {message}")
        print(f"✓ Первые фрагменты {chunks!r} получены, второй запрос сразу получил HTTP 409.")
    finally:
        response.close()
        connection.close()
    check(job.finished.wait(5) and job.reason == "client_disconnected",
          "После отключения клиента запрос не освободился вовремя.")
    answer(port)
    print("✓ Клиент отключился, генерация отменена, следующий запрос прошёл.")


def interrupt_model(server, process):
    connection, response, stream, _ = start_long(server.server_port)
    try:
        stop_owned_ollama(process, abrupt=True)
        rows = list(stream)
        check(rows and rows[-1][0] == "error" and rows[-1][1].get("partial") is True,
              f"Ожидали ошибку после части ответа: {describe(rows)}")
        print(f"✓ Реальный обрыв Ollama после первого фрагмента: {rows[-1][1]['message']}")
    finally:
        response.close()
        connection.close()


def app_shutdown(server):
    connection, response, stream, _ = start_long(server.server_port)
    try:
        job = waiting_job(server.chat)
        server.chat.shutdown()
        rows = list(stream)
        check(job.finished.is_set() and job.reason == "app_shutdown" and
              rows and rows[-1][0] == "cancelled", f"Приложение не отменило ответ: {describe(rows)}")
        print("✓ При штатной остановке приложения активная генерация отменяется.")
    finally:
        response.close()
        connection.close()


def demo():
    tests = unittest.defaultTestLoader.discover(str(HERE), pattern="test_chat.py")
    log = StringIO()
    with redirect_stderr(log), redirect_stdout(log):
        result = unittest.TextTestRunner(stream=log).run(tests)
    check(result.wasSuccessful(), f"Проверки с сервером-имитацией не прошли.\n{log.getvalue()}")
    print(f"✓ Пройдены {result.testsRun} автоматических проверок, включая нехватку памяти и таймауты.")
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s")
    executable = shutil.which("ollama")
    check(executable, "Ollama не найдена в PATH.")
    try:
        port = private_port()
    except OSError as error:
        raise RuntimeError(f"Не удалось открыть локальный порт для прогона Ollama: {error}") from error
    with web_chat(port) as server:
        with ollama_server(executable, port) as process:
            with request(port, "/api/tags") as response:
                models = json.load(response)["models"]
                check(any(entry["name"] == MODEL for entry in models),
                      f"Локальные веса не найдены. Один раз выполни ollama pull {MODEL}.")
            with request(server.server_port, "/") as page:
                check(page.status == 200 and b"/app.js" in page.read(), "Чат не отдал страницу.")
            print(f"✓ Локальный холодный старт: ответ модели — {answer(server.server_port, cold=True)}.")
            busy_and_cancel(server)
            with web_chat(port, "day27-missing:1b") as missing:
                with request(missing.server_port, "/api/chat", QUESTION) as response:
                    rows = list(events(response))
                check(rows and rows[-1][0] == "error" and "не найдены" in rows[-1][1]["message"],
                      f"Не показана причина отсутствия модели: {describe(rows)}")
                print("✓ Реальная Ollama вернула ошибку отсутствующей модели.")
            interrupt_model(server, process)

        with request(server.server_port, "/api/chat", QUESTION) as response:
            rows = list(events(response))
        check(rows and rows[-1][0] == "error" and "недоступна" in rows[-1][1]["message"],
              f"Не показана недоступность Ollama: {describe(rows)}")
        print("✓ Приложение отвечает понятной ошибкой, пока Ollama остановлена.")

        with ollama_server(executable, port):
            answer(server.server_port, cold=True)
            print("✓ После перезапуска Ollama чат снова отвечает.")
            app_shutdown(server)


if __name__ == "__main__":
    try:
        demo()
    except (RuntimeError, OSError, HTTPException, ValueError) as error:
        sys.exit(f"Демонстрация остановилась: {error}")
    except KeyboardInterrupt:
        sys.exit("Демонстрация остановлена.")
    print("Демонстрация дня 27 завершена.")
