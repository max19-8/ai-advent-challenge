"""Потоковый замер отдельного экземпляра Ollama и его дочерних процессов."""

from contextlib import contextmanager, suppress
import json
import os
from pathlib import Path
import shutil
import signal
import socket
import subprocess
from threading import Event, Thread
from time import monotonic, sleep

import requests

HOST = "127.0.0.1"


def descendants(table, root):
    """Все потомки известного PID. Строка команды процесса не нужна."""
    found = {root}
    while True:
        related = {pid for pid, (parent, _) in table.items() if parent in found}
        if related <= found:
            return found - {root}
        found.update(related)


def process_memory(root):
    try:
        result = subprocess.run(["/bin/ps", "-axo", "pid=,ppid=,rss="],
                                capture_output=True, text=True, timeout=2, check=True)
        table = {}
        for line in result.stdout.splitlines():
            if not line.strip():
                continue
            pid, parent, rss = map(int, line.split())
            table[pid] = (parent, rss)
        children = descendants(table, root)
        if root not in table or not children:
            return None
        return {"pids": sorted(children), "rss_bytes": sum(table[pid][1] for pid in children) * 1024}
    except (OSError, ValueError, subprocess.SubprocessError):
        return None


def check_pressure():
    try:
        result = subprocess.run(
            ["/usr/sbin/sysctl", "-n", "kern.memorystatus_vm_pressure_level"],
            capture_output=True, text=True, timeout=2, check=True,
        )
    except (OSError, subprocess.SubprocessError):
        return None
    return result.stdout.strip()


@contextmanager
def sample_memory(root):
    samples = []
    stopped = Event()

    def read():
        row = process_memory(root)
        if row:
            samples.append(row)

    def poll():
        while not stopped.wait(0.15):
            read()

    read()
    thread = Thread(target=poll, daemon=True)
    thread.start()
    try:
        yield samples
    finally:
        stopped.set()
        thread.join()
        read()


class Ollama:
    def __init__(self, session, port, pid):
        self.session = session
        self.base = f"http://{HOST}:{port}"
        self.pid = pid

    def request(self, path, data=None):
        if data is None:
            response = self.session.get(self.base + path, timeout=(3, 10))
        else:
            response = self.session.post(self.base + path, json=data, timeout=(3, 90))
        with response:
            response.raise_for_status()
            return response.json()

    def models(self):
        return {item["name"]: item for item in self.request("/api/ps")["models"]}

    def unload(self, model):
        if model in self.models():
            self.request("/api/generate", {"model": model, "keep_alive": 0, "stream": False})
        deadline = monotonic() + 10
        while self.models():
            if monotonic() > deadline:
                raise ValueError("Не удалось выгрузить предыдущую модель из тестовой Ollama.")
            sleep(0.15)

    def warm(self, model, window):
        return self.request("/api/generate", {
            "model": model, "prompt": "", "keep_alive": "5m", "stream": False,
            "options": {"num_ctx": window},
        })

    def generate(self, model, window, prompt, reserve, schema):
        chunks = []
        final = {}
        first_token = None
        failure = None
        payload = {
            "model": model, "prompt": prompt, "raw": True, "stream": True, "keep_alive": "5m",
            "format": schema,
            "options": {"num_ctx": window, "num_predict": reserve, "seed": 42, "temperature": 0},
        }
        with sample_memory(self.pid) as samples:
            started = monotonic()
            try:
                with self.session.post(self.base + "/api/generate", json=payload,
                                       stream=True, timeout=(3, 90)) as response:
                    response.raise_for_status()
                    for line in response.iter_lines(chunk_size=1):
                        if not line:
                            continue
                        event = json.loads(line)
                        if event.get("error"):
                            raise ValueError(event["error"])
                        fragment = event.get("response", "")
                        if fragment:
                            if first_token is None:
                                first_token = monotonic() - started
                            chunks.append(fragment)
                        if event.get("done"):
                            final = event
                            break
                    if not final:
                        raise ValueError("Поток закончился до финального события Ollama.")
            except (requests.RequestException, ValueError) as error:
                failure = str(error)
            elapsed = monotonic() - started
        try:
            state = self.models().get(model, {})
        except requests.RequestException as error:
            state = {}
            failure = failure or f"Не удалось проверить состояние Ollama: {error}"
        tokens, duration = final.get("eval_count"), final.get("eval_duration")
        return {
            "raw": "".join(chunks), "error": failure, "finish": final.get("done_reason"),
            "first_token_s": first_token, "wall_s": elapsed, "memory_samples": samples,
            "peak_rss_bytes": max((row["rss_bytes"] for row in samples), default=None),
            "ollama_size_bytes": state.get("size"), "effective_window": state.get("context_length"),
            "api_prompt_tokens": final.get("prompt_eval_count"), "output_tokens": tokens,
            "load_ns": final.get("load_duration"),
            "tokens_per_s": tokens * 1e9 / duration if tokens is not None and duration else None,
        }


def stop_owned(process):
    with suppress(ProcessLookupError):
        os.killpg(process.pid, signal.SIGTERM)
    try:
        process.wait(timeout=5)
    except subprocess.TimeoutExpired:
        with suppress(ProcessLookupError):
            os.killpg(process.pid, signal.SIGKILL)
        process.wait(timeout=5)


@contextmanager
def start_ollama(folder: Path):
    executable = shutil.which("ollama")
    if executable is None:
        raise ValueError("Команда ollama не найдена.")
    with socket.socket() as listener:
        listener.bind((HOST, 0))
        port = listener.getsockname()[1]
    env = {**os.environ, "OLLAMA_HOST": f"{HOST}:{port}", "OLLAMA_NO_CLOUD": "true",
           "OLLAMA_NOPRUNE": "true", "OLLAMA_NUM_PARALLEL": "1", "OLLAMA_MAX_LOADED_MODELS": "1"}
    with (folder / "ollama.log").open("w") as log, requests.Session() as session:
        session.trust_env = False
        process = subprocess.Popen([executable, "serve"], env=env, start_new_session=True,
                                   stdout=log, stderr=subprocess.STDOUT)
        try:
            server = Ollama(session, port, process.pid)
            deadline = monotonic() + 30
            while process.poll() is None and monotonic() < deadline:
                try:
                    server.request("/api/version")
                    break
                except requests.RequestException:
                    sleep(0.15)
            else:
                raise ValueError(f"Ollama не запустилась. См. {folder / 'ollama.log'}.")
            yield server
        finally:
            stop_owned(process)
