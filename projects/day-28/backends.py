"""Локальная генерация Ollama и облачная генерация для сравнения."""

from contextlib import contextmanager
import json
import os
import shutil
import socket
import subprocess
from time import monotonic, sleep

import requests

from pipeline import RESERVE

MODEL = "qwen2.5:3b"
HOST = "127.0.0.1"


class Backend:
    def __init__(self, session, url, name, headers=None):
        self.session = session
        self.url = url
        self.name = name
        self.headers = headers

    def send(self, payload, parse):
        started = monotonic()
        try:
            response = self.session.post(self.url, json=payload, headers=self.headers, timeout=(10, 120))
            response.raise_for_status()
            reply = parse(response.json())
            return {**reply, "error": None, "seconds": monotonic() - started}
        except (requests.RequestException, KeyError, IndexError, TypeError, ValueError) as error:
            detail = str(error)
            if isinstance(error, requests.HTTPError):
                detail += f" · {error.response.text[:320]}"
            return {"text": "", "finish": None, "error": detail, "seconds": monotonic() - started}


class Local(Backend):
    def __init__(self, session, base, render):
        super().__init__(session, base + "/api/generate", MODEL)
        self.render = render

    def generate(self, messages, schema, window):
        data = {"model": self.name, "prompt": self.render(messages), "raw": True,
                "stream": False, "keep_alive": "5m",
                "options": {"num_ctx": window, "num_predict": RESERVE, "temperature": 0, "seed": 42}}
        if schema is not None:
            data["format"] = schema

        def parse(reply):
            return {"text": reply["response"], "finish": reply.get("done_reason"),
                    "reported_prompt_tokens": reply.get("prompt_eval_count"),
                    "reported_output_tokens": reply.get("eval_count"),
                    "load_ns": reply.get("load_duration"), "prompt_ns": reply.get("prompt_eval_duration"),
                    "generation_ns": reply.get("eval_duration")}

        return self.send(data, parse)

    def check_schema(self):
        schema = {"type": "object", "properties": {"ok": {"type": "boolean"}},
                  "required": ["ok"], "additionalProperties": False}
        reply = self.generate([{"role": "user", "content": 'Верни JSON {"ok":true}.'}], schema, 2048)
        if reply["error"]:
            raise ValueError("Ollama не приняла JSON Schema: " + reply["error"])
        try:
            answer = json.loads(reply["text"])
        except ValueError:
            answer = None
        if reply["finish"] != "stop" or not isinstance(answer, dict) or set(answer) != {"ok"} or type(answer["ok"]) is not bool:
            raise ValueError("Ollama не вернула объект с полем ok типа boolean.")
        return reply


class Cloud(Backend):
    def generate(self, messages, schema, window):
        # Та же инструкция и тот же локальный валидатор. Нативное ограничение
        # декодирования используется только на Ollama.
        payload = {"model": self.name, "messages": messages, "max_tokens": RESERVE,
                   "temperature": 0, "reasoning": {"enabled": False}}

        def parse(reply):
            choice = reply["choices"][0]
            usage = reply.get("usage") or {}
            return {"text": choice["message"].get("content") or "",
                    "finish": choice.get("finish_reason"), "reported_prompt_tokens": usage.get("prompt_tokens"),
                    "reported_output_tokens": usage.get("completion_tokens")}

        return self.send(payload, parse)


@contextmanager
def local_server(session, folder):
    existing = f"http://{HOST}:11434"

    def tags(url):
        response = session.get(url + "/api/tags", timeout=1)
        response.raise_for_status()
        return response.json()["models"]

    try:
        models = tags(existing)
    except requests.ConnectionError:
        pass
    else:
        if not any(model["name"] == MODEL for model in models):
            raise ValueError(f"Локальная модель отсутствует. Выполни ollama pull {MODEL}.")
        yield existing
        return

    executable = shutil.which("ollama")
    if executable is None:
        raise ValueError("Команда ollama не найдена.")
    with socket.socket() as listener:
        listener.bind((HOST, 0))
        port = listener.getsockname()[1]
    base = f"http://{HOST}:{port}"
    env = {**os.environ, "OLLAMA_HOST": f"{HOST}:{port}", "OLLAMA_NO_CLOUD": "true",
           "OLLAMA_NOPRUNE": "true", "OLLAMA_MAX_LOADED_MODELS": "1"}
    log_path = folder / "ollama.log"
    with log_path.open("w") as log, subprocess.Popen(
        [executable, "serve"], env=env, stdout=log, stderr=subprocess.STDOUT,
    ) as process:
        try:
            deadline = monotonic() + 35
            while process.poll() is None and monotonic() < deadline:
                try:
                    models = tags(base)
                except requests.RequestException:
                    sleep(0.25)
                    continue
                if not any(model["name"] == MODEL for model in models):
                    raise ValueError(f"Локальная модель отсутствует. Выполни ollama pull {MODEL}.")
                break
            else:
                raise ValueError(f"Ollama не запустилась. Лог: {log_path}")
            yield base
        finally:
            if process.poll() is None:
                process.terminate()
                try:
                    process.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    process.kill()
