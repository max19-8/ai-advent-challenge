"""Замеры двух локальных Qwen2.5 через потоковый API Ollama."""

import argparse
from datetime import datetime
import hashlib
from http.client import HTTPConnection, HTTPException
import json
import os
from pathlib import Path
import platform
import socket
from statistics import median
import tempfile
import time

from memory import Monitor, MIB, read_command, snapshot

HOST, PORT = "127.0.0.1", 11434
HERE = Path(__file__).resolve().parent
MODELS = ("qwen2.5:3b", "qwen2.5:7b")
CONTEXTS = (2048, 4096, 8192, 16384, 32768)
PROBE = "Верни только значение кода из первой строки."
NEEDLE = "ZEBRA-7194"
CASES = (
    ("arithmetic", "Сколько будет 17 × 24? Ответь одним числом.", 32),
    ("json", 'Заметка: «До 18 декабря Анна проверяет отчёт». Верни только JSON с ключами deadline и owner.', 96),
    ("python", "Напиши на Python dedupe(values) для списка целых чисел. Удали дубликаты и сохрани порядок. Только код.", 192),
)


def api(path, payload=None):
    connection = HTTPConnection(HOST, PORT, timeout=5)
    try:
        request(connection, path, payload)
        response = connection.getresponse()
        data = json.load(response)
        if response.status != 200:
            raise ValueError(data.get("error", f"HTTP {response.status}"))
        return data
    finally:
        connection.close()


def request(connection, path, payload):
    body = json.dumps(payload, ensure_ascii=False).encode() if payload is not None else None
    connection.request("POST" if body is not None else "GET", path, body,
                       {"Content-Type": "application/json"})


def loaded_models():
    return {entry["name"]: entry for entry in api("/api/ps")["models"]}


def unload(model):
    if model not in loaded_models():
        return
    api("/api/generate", {"model": model, "keep_alive": 0, "stream": False})
    deadline = time.monotonic() + 10
    while model in loaded_models():
        if time.monotonic() >= deadline:
            raise ValueError(f"Ollama не выгрузила {model} за 10 секунд.")
        time.sleep(0.2)


def model_info(entry):
    name = entry["name"]
    details = api("/api/show", {"model": name})
    metadata = details.get("model_info", {})
    token_limit = metadata.get(metadata.get("general.architecture", "") + ".context_length")
    weights = None
    model_dir = Path(os.getenv("OLLAMA_MODELS") or Path.home() / ".ollama" / "models").expanduser()
    manifest_path = model_dir / "manifests" / "registry.ollama.ai" / "library" / name.replace(":", "/")
    try:
        raw_manifest = manifest_path.read_bytes()
        if hashlib.sha256(raw_manifest).hexdigest() == entry["digest"].removeprefix("sha256:"):
            manifest = json.loads(raw_manifest)
            layer = next(layer for layer in manifest["layers"] if layer["mediaType"] == "application/vnd.ollama.image.model")
            weights = (model_dir / "blobs" / layer["digest"].replace(":", "-")).stat().st_size
    except (OSError, ValueError, KeyError, StopIteration):
        pass
    return {"name": name, "digest": entry["digest"], "size_tags_bytes": entry["size"],
            "weights_bytes": weights, "quantization": details["details"].get("quantization_level"),
            "context_limit": token_limit}


def measure(model, prompt, ctx, predict, timeout):
    baseline = snapshot()
    result = {"model": model, "prompt": prompt, "requested_ctx": ctx, "num_predict": predict,
              "memory_before": baseline, "status": "ok", "text": ""}
    if baseline["pressure"] in {"2", "4"}:
        result["status"] = "memory_pressure"
        result["error"] = "Повышенное давление на память перед запросом."
        return result

    payload = {"model": model, "prompt": prompt, "stream": True, "keep_alive": "5m",
               "options": {"num_ctx": ctx, "num_predict": predict, "temperature": 0, "seed": 42}}
    connection = HTTPConnection(HOST, PORT, timeout=timeout)
    chunks, final = [], {}
    first = None
    started = time.monotonic()
    ended = None
    try:
        connection.connect()
        sock = connection.sock

        def abort():
            try:
                sock.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass

        with Monitor(baseline, abort, max(0, timeout - (time.monotonic() - started))) as monitor:
            try:
                request(connection, "/api/generate", payload)
                with connection.getresponse() as response:
                    if response.status != 200:
                        error = json.load(response).get("error", f"HTTP {response.status}")
                        raise ValueError(error)
                    for line in response:
                        part = json.loads(line)
                        if part.get("error"):
                            raise ValueError(part["error"])
                        token = part.get("response", "")
                        if token:
                            if first is None:
                                first = time.monotonic() - started
                            chunks.append(token)
                        if part.get("done"):
                            final = part
                            break
                    if not final:
                        raise ValueError("Поток оборвался до финальной записи Ollama.")
            except (HTTPException, OSError, ValueError) as error:
                result["status"] = "timeout" if isinstance(error, TimeoutError) else "error"
                result["error"] = str(error)
            finally:
                ended = time.monotonic()
        if monitor.reason:
            result["status"] = monitor.reason
            result["error"] = "Прогон остановлен по лимиту времени или памяти."
        result["memory_samples"] = monitor.samples
    except (HTTPException, OSError) as error:
        result["status"] = "timeout" if isinstance(error, TimeoutError) else "error"
        result["error"] = str(error)
    finally:
        connection.close()

    result["wall_s"] = (ended if ended is not None else time.monotonic()) - started
    result["first_token_s"] = first
    result["text"] = "".join(chunks)
    peak = [row["runner_rss_bytes"] for row in result.get("memory_samples", [])
            if row["runner_rss_bytes"] is not None]
    result["peak_runner_rss_bytes"] = max(peak, default=None)
    for key in ("done_reason", "load_duration", "total_duration",
                "prompt_eval_count", "prompt_eval_duration", "eval_count", "eval_duration"):
        result[key] = final.get(key)
    for prefix in ("prompt_eval", "eval"):
        count, nanos = result[prefix + "_count"], result[prefix + "_duration"]
        result[prefix + "_tps"] = count * 1e9 / nanos if count is not None and nanos else None
    if result["status"] == "ok":
        try:
            entry = loaded_models().get(model, {})
            result["effective_ctx"] = entry.get("context_length")
            result["ollama_size_bytes"] = entry.get("size")
            result["ollama_size_vram_bytes"] = entry.get("size_vram")
        except (OSError, ValueError, HTTPException) as error:
            result["ps_error"] = str(error)
    return result


def filler(rows, variant):
    # Разный первый фрагмент исключает повторное использование длинного префикса.
    lines = [f"Эксперимент {variant}. Контрольный код: {NEEDLE}."]
    for index in range(rows):
        lines.append(f"Record {index:06d}: the evening train passes the river and reaches the station before sunset.")
    lines.append(PROBE)
    return "\n".join(lines)


def display(row):
    def cell(value, scale=1):
        return f"{value / scale:.2f}" if value is not None else "—"

    print(f"  {row['status']}  окно {row.get('effective_ctx') or '—'}/{row['requested_ctx']}  "
          f"вход {row.get('prompt_eval_count') or '—'} ток.  "
          f"load {cell(row.get('load_duration'), 1e9)} с  "
          f"обработка входа {cell(row.get('prompt_eval_duration'), 1e9)} с  "
          f"TTFT {cell(row.get('first_token_s'))} с  "
          f"генерация {cell(row.get('eval_tps'))} ток/с  "
          f"RSS {cell(row.get('peak_runner_rss_bytes'), MIB)} МиБ", flush=True)
    if row.get("error"):
        print(f"  Причина: {row['error']}", flush=True)
    if "needle_ok" in row:
        print(f"  Контрольный код: {'найден' if row['needle_ok'] else 'не найден'}", flush=True)


class StopRun(Exception):
    pass


def experiment(report, save, timeout):
    active = None

    def run(label, prompt, ctx=2048, predict=32, check=False, print_answer=False):
        print(f"\n{active} · {label}", flush=True)
        row = measure(active, prompt, ctx, predict, timeout)
        row["label"] = label
        if check:
            row["needle_ok"] = NEEDLE in row["text"]
        report["measurements"].append(row)
        save()
        display(row)
        if print_answer and row["text"]:
            print(f"  Ответ: {row['text']}", flush=True)
        if row["status"] != "ok":
            raise StopRun(f"{active} / {label}: {row['status']}")
        if row.get("effective_ctx") is not None and row["effective_ctx"] < ctx:
            raise StopRun(f"{active} / {label}: Ollama выделила только {row['effective_ctx']} токенов окна.")
        return row

    try:
        for model in report["models"]:
            active = model["name"]
            unload(active)
            unload(next(name for name in MODELS if name != active))
            timing = "Ответь примерно 60 словами: как работает очередь в кассе?"
            run("cold", timing, predict=96)
            warm = [run(f"warm-{index}", f"Тест {index}. {timing}", predict=96)
                    for index in range(1, 4)]
            report["warm_medians"][active] = {
                key: median(row[key] for row in warm) if all(row.get(key) is not None for row in warm) else None
                for key in ("first_token_s", "eval_tps", "load_duration")
            }
            for label, prompt, predict in CASES:
                run(label, prompt, predict=predict, print_answer=True)

            short = run("short-input", filler(0, "short"), check=True)
            long = run("long-input", filler(60, "long"), check=True)
            short_tokens, long_tokens = short.get("prompt_eval_count"), long.get("prompt_eval_count")
            if not short_tokens or not long_tokens or long_tokens <= short_tokens:
                raise StopRun(f"{active}: нет пригодного счётчика входных токенов для калибровки.")

            tokens_per_line = (long_tokens - short_tokens) / 60
            steps = CONTEXTS if active == MODELS[0] else (8192,)
            for ctx in steps:
                if model["context_limit"] and ctx > model["context_limit"]:
                    print(f"  {ctx}: выше окна модели {model['context_limit']}.", flush=True)
                    report["skipped_contexts"].append({"model": active, "requested_ctx": ctx,
                                                       "reason": "model_context_limit"})
                    continue
                rows = max(1, int((0.75 * ctx - short_tokens) / tokens_per_line))
                row = run(f"context-{ctx}", filler(rows, f"ctx-{ctx}"), ctx=ctx, check=True)
                count = row.get("prompt_eval_count")
                row["prompt_fill_ratio"] = count / ctx if count is not None else None
                if row["prompt_fill_ratio"] is not None:
                    print(f"  Заполнение по счётчику Ollama: {row['prompt_fill_ratio']:.1%}", flush=True)
                save()
            unload(active)
            active = None
    finally:
        if active:
            try:
                unload(active)
            except (OSError, HTTPException, ValueError) as error:
                report["cleanup_error"] = f"{active}: {error}"
                print(f"Не удалось подтвердить выгрузку {active}: {error}", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--timeout", type=int, default=180, help="лимит одного запроса в секундах (по умолчанию 180)")
    args = parser.parse_args()
    if args.timeout <= 0:
        parser.error("--timeout должен быть положительным.")
    if platform.system() != "Darwin":
        parser.error("Этот замер памяти предназначен для macOS.")
    try:
        version = api("/api/version")["version"]
        entries = {entry["name"]: entry for entry in api("/api/tags")["models"]}
        missing = [name for name in MODELS if name not in entries]
        if missing:
            raise ValueError("Сначала скачай модели: " + ", ".join(missing))
        unrelated = loaded_models().keys() - set(MODELS)
        if unrelated:
            raise ValueError("Перед замером выгрузи другие модели: " + ", ".join(sorted(unrelated)))
        models = [model_info(entries[name]) for name in MODELS]
    except (KeyError, OSError, HTTPException, ValueError) as error:
        parser.exit(1, f"Не удалось подготовить замер. Проверь ollama serve. {error}\n")

    (HERE / "runs").mkdir(exist_ok=True)
    folder = Path(tempfile.mkdtemp(prefix="bench-", dir=HERE / "runs"))
    output = folder / "results.json"
    report = {"started_at": datetime.now().astimezone().isoformat(), "ollama_version": version,
              "system": platform.platform(), "hardware": read_command("/usr/sbin/system_profiler", "SPHardwareDataType"),
              "models": models, "timeout_s": args.timeout, "measurements": [], "warm_medians": {},
              "skipped_contexts": [], "status": "running"}
    report["hardware"] = [line.strip() for line in report["hardware"].splitlines()
                          if line.strip().startswith(("Model Name:", "Chip:", "Memory:"))]

    def save():
        temporary = output.with_suffix(".tmp")
        temporary.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        temporary.replace(output)

    print(f"Ollama {version} · отчёт {output}", flush=True)
    for model in models:
        size = model["weights_bytes"] or model["size_tags_bytes"]
        print(f"{model['name']} · {model['quantization']} · {size / 1e9:.2f} ГБ", flush=True)
    save()
    try:
        experiment(report, save, args.timeout)
        report["status"] = "completed"
    except (StopRun, OSError, HTTPException, ValueError, KeyboardInterrupt) as error:
        report["status"] = "stopped"
        report["reason"] = str(error) or "Ctrl+C"
        print(f"Остановка: {report['reason']}", flush=True)
    finally:
        save()
        print(f"Результаты: {output}", flush=True)
    return 0 if report["status"] == "completed" else 1


if __name__ == "__main__":
    raise SystemExit(main())
