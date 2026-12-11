"""Потоковый клиент локальной Ollama."""

from contextlib import contextmanager
from http.client import HTTPConnection, HTTPException
import json

HOST = "127.0.0.1"
PORT = 11434
CONTEXT = 2048
KEEP_ALIVE = "5m"
MAX_REPLY = 768


class OllamaError(Exception):
    pass


def explain(message):
    lower = message.lower()
    if any(phrase in lower for phrase in (
        "out of memory", "not enough memory", "requires more system memory",
        "failed to allocate", "insufficient memory",
    )):
        return "Ollama сообщила, что модели не хватило памяти."
    if any(phrase in lower for phrase in ("not found", "no such file", "does not exist")):
        return "Модель или её файл не найдены. Проверь имя модели и выполни ollama pull."
    return f"Ошибка Ollama: {message}"


class Ollama:
    def __init__(self, model, first_token_timeout=45, idle_timeout=15, *, port=PORT):
        self.model = model
        self.first_token_timeout = first_token_timeout
        self.idle_timeout = idle_timeout
        self.port = port

    @contextmanager
    def request(self, job, path, payload=None):
        connection = HTTPConnection(HOST, self.port, timeout=3)
        try:
            connection.connect()
            sock = connection.sock
            sock.settimeout(None)
            with job.upstream(sock):
                body = json.dumps(payload).encode() if payload is not None else None
                method = "POST" if payload is not None else "GET"
                connection.request(method, path, body, {"Content-Type": "application/json"})
                with connection.getresponse() as response:
                    if response.status != 200:
                        detail = response.read(4096).decode(errors="replace")
                        try:
                            detail = json.loads(detail)["error"]
                        except (ValueError, KeyError, TypeError):
                            detail = detail or f"HTTP {response.status}"
                        raise OllamaError(explain(str(detail)))
                    yield response
        except ConnectionRefusedError as error:
            raise OllamaError("Ollama недоступна. Запусти ollama serve и повтори запрос.") from error
        except (OSError, HTTPException) as error:
            raise OllamaError("Соединение с Ollama прервалось.") from error
        finally:
            connection.close()

    def is_loaded(self, job):
        job.deadline(5, "Ollama не ответила на проверку состояния модели.")
        with self.request(job, "/api/ps") as response:
            data = self.read_json(response)
        try:
            return any(
                entry["name"] == self.model and entry.get("context_length") == CONTEXT
                for entry in data["models"]
            )
        except (TypeError, KeyError) as error:
            raise OllamaError("Ollama вернула неожиданный список загруженных моделей.") from error

    def payload(self, prompt, stream):
        return {"model": self.model, "prompt": prompt, "stream": stream,
                "keep_alive": KEEP_ALIVE,
                "options": {"num_ctx": CONTEXT, "num_predict": MAX_REPLY}}

    def load(self, job):
        job.deadline(60, "Модель не загрузилась за 60 секунд.")
        with self.request(job, "/api/generate", self.payload("", False)) as response:
            data = self.read_json(response)
        if data.get("error"):
            raise OllamaError(explain(str(data["error"])))
        if not data.get("done"):
            raise OllamaError("Ollama не подтвердила завершение загрузки модели.")

    def generate(self, job, prompt, send):
        job.deadline(self.first_token_timeout, "Ollama не начала ответ вовремя.")
        with self.request(job, "/api/generate", self.payload(prompt, True)) as response:
            for line in response:
                if not line.strip():
                    continue
                try:
                    part = json.loads(line)
                except ValueError as error:
                    raise OllamaError("Ollama прислала повреждённый фрагмент ответа.") from error
                if not isinstance(part, dict):
                    raise OllamaError("Ollama прислала неожиданный фрагмент ответа.")
                if part.get("error"):
                    raise OllamaError(explain(str(part["error"])))
                text = part.get("response", "")
                if text:
                    if not isinstance(text, str):
                        raise OllamaError("Ollama прислала неожиданный текст ответа.")
                    job.deadline(self.idle_timeout, "Ollama перестала присылать ответ.")
                    send(text)
                if part.get("done") is True:
                    return
        raise OllamaError("Поток Ollama оборвался до конца ответа.")

    @staticmethod
    def read_json(response):
        try:
            data = json.load(response)
        except (UnicodeError, ValueError) as error:
            raise OllamaError("Ollama вернула повреждённый ответ.") from error
        if not isinstance(data, dict):
            raise OllamaError("Ollama вернула неожиданный ответ.")
        return data
