"""Проверки HTTP/SSE и отмены через пары сокетов, без запуска Ollama."""

from http.client import HTTPConnection, HTTPResponse
import json
import socket
from threading import Event, Thread
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import demo
from main import Chat, Handler
from ollama import Ollama


def json_reply(sock, status, data):
    body = json.dumps(data).encode()
    sock.sendall(f"HTTP/1.1 {status}\r\nConnection: close\r\nContent-Length: {len(body)}\r\n\r\n".encode() + body)


def begin_stream(sock):
    sock.sendall(b"HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Type: application/x-ndjson\r\n\r\n")


class ChatTest(unittest.TestCase):
    def setUp(self):
        self.threads = []
        self.errors = []
        self.offline = False
        self.loaded = False
        self.load_error = None
        self.mode = "success"
        self.calls = []
        self.disconnected = Event()
        self.waiting_at_upstream = Event()
        self.chat = Chat(Ollama("qwen2.5:3b", idle_timeout=0.2))
        self.server = SimpleNamespace(chat=self.chat)

        class LocalConnection(HTTPConnection):
            def connect(connection):
                if self.offline:
                    raise ConnectionRefusedError
                connection.sock, remote = socket.socketpair()
                self.start(self.serve_ollama, remote)

        patcher = patch("ollama.HTTPConnection", LocalConnection)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.addCleanup(self.cleanup_threads)

    def start(self, handler, sock):
        def run():
            with sock:
                sock.settimeout(4)
                try:
                    handler(sock)
                except Exception as error:
                    self.errors.append(error)

        thread = Thread(target=run, daemon=True)
        self.threads.append(thread)
        thread.start()

    def cleanup_threads(self):
        self.chat.shutdown()
        for thread in self.threads:
            thread.join(5)
            self.assertFalse(thread.is_alive())
        self.assertEqual(self.errors, [])

    def serve_ollama(self, sock):
        with sock.makefile("rb") as source:
            _, path, _ = source.readline().split()
            length = 0
            while (line := source.readline().strip()):
                if line.lower().startswith(b"content-length:"):
                    length = int(line.split(b":", 1)[1])
            body = json.loads(source.read(length)) if length else {}
        self.calls.append((path, body))
        if path == b"/api/ps":
            models = [{"name": "qwen2.5:3b", "context_length": 2048}] if self.loaded else []
            json_reply(sock, "200 OK", {"models": models})
        elif not body["stream"]:
            if self.load_error:
                status, error = self.load_error
                json_reply(sock, status, {"error": error})
            else:
                self.loaded = True
                json_reply(sock, "200 OK", {"done": True})
        elif self.mode == "silent_start":
            self.waiting_at_upstream.set()
            if sock.recv(1) == b"":
                self.disconnected.set()
        elif self.mode == "demo":
            begin_stream(sock)
            if body["prompt"] == demo.LONG:
                for token in ("one", " two", " three"):
                    sock.sendall(json.dumps({"response": token}).encode() + b"\n")
                if sock.recv(1) == b"":
                    self.disconnected.set()
            else:
                sock.sendall(b'{"response":"408","done":true}\n')
        else:
            begin_stream(sock)
            sock.sendall(b'{"response":"first","done":false}\n')
            if self.mode == "success":
                sock.sendall(b'{"response":" second","done":false}\n{"done":true}\n')
            if self.mode == "stall":
                if sock.recv(1) == b"":
                    self.disconnected.set()

    def request(self, path="/api/chat", prompt="hello"):
        browser, remote = socket.socketpair()
        browser.settimeout(4)
        self.addCleanup(browser.close)
        self.start(lambda s: Handler(s, ("local", 0), self.server), remote)
        body = json.dumps({"prompt": prompt}).encode()
        if path == "/api/chat":
            headers = (f"POST {path} HTTP/1.1\r\nHost: localhost\r\n"
                       f"Content-Type: application/json\r\nContent-Length: {len(body)}\r\n\r\n")
            browser.sendall(headers.encode() + body)
        else:
            browser.sendall(f"GET {path} HTTP/1.1\r\nHost: localhost\r\n\r\n".encode())
        response = HTTPResponse(browser)
        self.addCleanup(response.close)
        response.begin()
        return browser, response

    def test_page_and_cold_then_warm_stream(self):
        _, page = self.request("/")
        self.assertIn("Локальный чат", page.read().decode())
        _, cold = self.request()
        body = cold.read().decode()
        states = ("Загружаем модель", "Ждём начало ответа", "Модель отвечает", "first", "second", "event: done")
        offsets = [body.index(state) for state in states]
        self.assertEqual(offsets, sorted(offsets))
        self.assertEqual([payload.get("stream") for _, payload in self.calls], [None, False, True])
        _, warm = self.request()
        self.assertNotIn("Загружаем модель", warm.read().decode())
        self.assertEqual([payload.get("stream") for _, payload in self.calls], [None, False, True, None, True])

    def test_busy_disconnect_cancels_upstream_and_releases_slot(self):
        self.chat.ollama.idle_timeout = 3
        self.mode = "stall"
        browser, first = self.request()
        self.assertIn(b'first', self.read_first_token(first))
        active = self.chat.active
        _, busy = self.request()
        self.assertEqual(busy.status, 409)
        self.assertIn("Модель занята", busy.read().decode())
        self.assertFalse(self.disconnected.is_set())
        browser.shutdown(socket.SHUT_RDWR)
        self.assertTrue(self.disconnected.wait(2))
        self.assertTrue(active.finished.wait(2))
        self.mode = "success"
        _, next_answer = self.request()
        self.assertIn(b"event: done", next_answer.read())

    def test_shutdown_cancels_upstream(self):
        self.chat.ollama.idle_timeout = 3
        self.mode = "stall"
        _, answer = self.request()
        self.read_first_token(answer)
        self.chat.shutdown()
        self.assertTrue(self.disconnected.wait(2))
        self.assertIn(b"event: cancelled", answer.read())
        self.assertIsNone(self.chat.active)

    def test_demo_http_client_disconnects_and_checks_recovery(self):
        self.mode = "demo"
        self.chat.ollama.idle_timeout = 3

        class BrowserConnection(HTTPConnection):
            def connect(connection):
                connection.sock, remote = socket.socketpair()
                connection.sock.settimeout(4)
                self.start(lambda s: Handler(s, ("local", 0), self.server), remote)

        with patch.object(demo, "HTTPConnection", BrowserConnection):
            demo.busy_and_cancel(SimpleNamespace(server_port=0, chat=self.chat))
        self.assertTrue(self.disconnected.wait(2))

    def test_disconnect_while_waiting_for_first_token(self):
        self.mode = "silent_start"
        browser, answer = self.request()
        line = answer.readline()
        while line and "Ждём начало ответа" not in line.decode():
            line = answer.readline()
        self.assertTrue(line)
        self.assertTrue(self.waiting_at_upstream.wait(2))
        active = self.chat.active
        browser.shutdown(socket.SHUT_RDWR)
        self.assertTrue(self.disconnected.wait(2))
        self.assertTrue(active.finished.wait(2))

    def test_ollama_not_running(self):
        self.offline = True
        _, answer = self.request()
        body = answer.read().decode()
        self.assertIn("Ollama недоступна", body)
        self.assertIn("event: error", body)
        self.assertNotIn("event: done", body)

    def test_missing_model_and_oom(self):
        for status, detail, message in (
            ("404 Not Found", "model not found", "не найдены"),
            ("500 Error", "requires more system memory", "не хватило памяти"),
        ):
            with self.subTest(status=status):
                self.load_error = status, detail
                _, response = self.request()
                body = response.read().decode()
                self.assertIn(message, body)
                self.assertIn("event: error", body)
                self.assertNotIn("event: done", body)

    def test_broken_stream_preserves_partial_and_accepts_next(self):
        self.mode = "broken"
        _, answer = self.request()
        body = answer.read().decode()
        self.assertIn("first", body)
        self.assertIn("Поток Ollama оборвался", body)
        self.assertIn('"partial": true', body)
        self.assertNotIn("event: done", body)
        self.mode = "success"
        _, next_answer = self.request()
        self.assertIn(b"event: done", next_answer.read())

    def test_idle_timeout_closes_upstream(self):
        self.mode = "stall"
        _, answer = self.request()
        body = answer.read().decode()
        self.assertIn("перестала присылать ответ", body)
        self.assertIn('"partial": true', body)
        self.assertTrue(self.disconnected.wait(2))

    def test_first_token_timeout_closes_upstream(self):
        self.chat.ollama.first_token_timeout = 0.2
        self.mode = "silent_start"
        _, answer = self.request()
        body = answer.read().decode()
        self.assertIn("не начала ответ вовремя", body)
        self.assertIn('"partial": false', body)
        self.assertTrue(self.disconnected.wait(2))

    def read_first_token(self, response):
        body = b""
        while line := response.readline():
            body += line
            if b'event: token\ndata: {"text": "first"}\n\n' in body:
                return body
        self.fail(f"Поток завершился до первого фрагмента: {body!r}")


if __name__ == "__main__":
    unittest.main()
