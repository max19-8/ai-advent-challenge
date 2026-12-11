"""Локальный веб-чат с потоковой генерацией Ollama."""

import argparse
from contextlib import contextmanager, suppress
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import logging
from pathlib import Path
import select
import socket
from threading import Event, Lock, Thread
from time import monotonic
from uuid import uuid4

from ollama import Ollama, OllamaError

STATIC = Path(__file__).resolve().parent / "static"
MAX_BODY = 32 * 1024
MAX_PROMPT = 4000
ASSETS = {
    "/": ("index.html", "text/html; charset=utf-8"),
    "/app.js": ("app.js", "text/javascript; charset=utf-8"),
    "/style.css": ("style.css", "text/css; charset=utf-8"),
}
LOG = logging.getLogger("day27")


class Stopped(Exception):
    pass


class Generation:
    def __init__(self):
        self.id = uuid4().hex[:8]
        self.finished = Event()
        self.lock = Lock()
        self.reason = None
        self.timeout_at = None
        self.timeout_message = None
        self.socket = None

    def deadline(self, seconds, message):
        with self.lock:
            self.check()
            self.timeout_at = monotonic() + seconds
            self.timeout_message = message

    @contextmanager
    def upstream(self, sock):
        with self.lock:
            self.check()
            self.socket = sock
        try:
            yield
        finally:
            with self.lock:
                self.socket = None

    def check(self):
        if self.reason:
            raise Stopped(self.reason)

    def stop(self, reason):
        with self.lock:
            self._stop(reason)

    def _stop(self, reason):
        if self.finished.is_set() or self.reason is not None:
            return
        self.reason = reason
        if self.socket is not None:
            with suppress(OSError):
                self.socket.shutdown(socket.SHUT_RDWR)

    def watch(self, client):
        while not self.finished.is_set():
            try:
                # Контент запроса уже прочитан. EOF означает разрыв со стороны браузера.
                readable, _, _ = select.select([client], [], [], 0.1)
                if readable:
                    self.stop("client_disconnected")
                    return
            except (OSError, ValueError):
                self.stop("client_disconnected")
                return
            with self.lock:
                if self.timeout_at is not None and monotonic() >= self.timeout_at:
                    self._stop("timeout")
                    return


class Chat:
    def __init__(self, ollama):
        self.ollama = ollama
        self.lock = Lock()
        self.active = None
        self.closing = False

    def claim(self):
        with self.lock:
            if self.active is None and not self.closing:
                self.active = Generation()
                return self.active
        return None

    def release(self, job):
        with self.lock:
            self.active = None
            job.finished.set()

    def shutdown(self):
        with self.lock:
            self.closing = True
            job = self.active
        if job is not None:
            job.stop("app_shutdown")
            job.finished.wait(timeout=5)


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def setup(self):
        super().setup()
        self.connection.settimeout(5)

    def do_GET(self):
        if self.path in ASSETS:
            name, content_type = ASSETS[self.path]
            self.reply(200, content_type, (STATIC / name).read_bytes())
        else:
            self.error_reply(404, "Страница не найдена.")

    def do_POST(self):
        if self.path != "/api/chat":
            self.error_reply(404, "Страница не найдена.")
            return
        if self.headers.get_content_type() != "application/json":
            self.error_reply(415, "Запрос должен содержать JSON.")
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if not 0 < length <= MAX_BODY:
                raise ValueError
            payload = json.loads(self.rfile.read(length))
            prompt = payload.get("prompt", "") if isinstance(payload, dict) else ""
            if not isinstance(prompt, str) or not 0 < len(prompt.strip()) <= MAX_PROMPT:
                raise ValueError
        except (ValueError, OSError):
            with suppress(OSError):
                self.error_reply(400, f"Введи от 1 до {MAX_PROMPT} символов.")
            return

        job = self.server.chat.claim()
        if job is None:
            self.error_reply(409, "Модель занята. Попробуй после завершения текущего ответа.")
            return
        self.stream(job, prompt.strip())

    def reply(self, status, content_type, body):
        self.headers_for(status, content_type, len(body))
        self.wfile.write(body)

    def error_reply(self, status, message):
        self.reply(status, "application/json; charset=utf-8",
                   json.dumps({"message": message}, ensure_ascii=False).encode())

    def headers_for(self, status, content_type, length=None):
        self.close_connection = True
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Connection", "close")
        self.send_header("Cache-Control", "no-store")
        if length is not None:
            self.send_header("Content-Length", str(length))
        self.end_headers()

    def event(self, name, **data):
        payload = json.dumps(data, ensure_ascii=False)
        self.wfile.write(f"event: {name}\ndata: {payload}\n\n".encode())

    def stream(self, job, prompt):
        ollama = self.server.chat.ollama
        watcher = Thread(target=job.watch, args=(self.connection,), daemon=True)
        watcher.start()
        has_text = False

        def send(text):
            nonlocal has_text
            job.check()
            if not has_text:
                self.event("status", message="Модель отвечает…")
                LOG.info("%s first_token", job.id)
                has_text = True
            self.event("token", text=text)

        try:
            self.headers_for(200, "text/event-stream; charset=utf-8")
            self.event("status", message="Проверяем модель…")
            LOG.info("%s accepted model=%s", job.id, ollama.model)
            if not ollama.is_loaded(job):
                self.event("status", message="Загружаем модель…")
                LOG.info("%s loading", job.id)
                ollama.load(job)
            job.check()
            self.event("status", message="Ждём начало ответа…")
            ollama.generate(job, prompt, send)
            job.check()
            self.event("done")
            LOG.info("%s done", job.id)
        except (OllamaError, Stopped) as error:
            reason = job.reason
            if reason == "client_disconnected":
                LOG.info("%s cancelled reason=client_disconnected", job.id)
            elif reason == "app_shutdown":
                LOG.info("%s cancelled reason=app_shutdown", job.id)
                with suppress(OSError):
                    self.event("cancelled", message="Приложение остановлено.")
            else:
                message = job.timeout_message if reason == "timeout" else str(error)
                LOG.warning("%s error partial=%s %s", job.id, has_text, message)
                with suppress(OSError):
                    self.event("error", message=message, partial=has_text)
        except OSError:
            job.stop("client_disconnected")
            LOG.info("%s cancelled reason=client_disconnected", job.id)
        finally:
            self.server.chat.release(job)
            watcher.join(timeout=0.2)
            LOG.info("%s released", job.id)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=8097, help="локальный порт веб-чата")
    parser.add_argument("--model", default="qwen2.5:3b", help="имя установленной модели Ollama")
    args = parser.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s")
    chat = Chat(Ollama(args.model))
    with ThreadingHTTPServer(("127.0.0.1", args.port), Handler) as server:
        server.chat = chat
        LOG.info("Чат: http://127.0.0.1:%s · %s", server.server_port, args.model)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            LOG.info("Остановка приложения")
        finally:
            chat.shutdown()


if __name__ == "__main__":
    main()
