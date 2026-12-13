"""Локальная попытка, программная проверка и запрет облачной отправки."""

from decimal import Decimal, InvalidOperation
import json
import re

import requests

from pipeline import RESERVE, SCHEMA, STRICT_INSTRUCTION, citations, context_plan, invalid, messages, strict_shape
from backends import Local as OllamaLocal

LOCAL_MODEL = "qwen2.5:7b"
WINDOW = 2048
SYSTEM = citations.SYSTEM + STRICT_INSTRUCTION
PRIVATE_PATTERNS = (
    re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----", re.I),
    re.compile(r"\b(?:sk-|ghp_|github_pat_|xox[baprs]-|AIza)[A-Za-z0-9_-]{8,}", re.I),
    re.compile(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b"),
    re.compile(r"\b(?:[a-z][a-z0-9]*_)*(?:password|passwd|secret|(?:api[_ -]?)?token|api[_ -]?key|пароль)"
               r"\s*[:=]\s*[\"']?[^\s\"']{5,}", re.I),
    re.compile(r"\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b"),
)


def private_text(value):
    return any(pattern.search(value) for pattern in PRIVATE_PATTERNS)


def content_bytes(question, hits):
    return sum(len(value.encode("utf-8")) for value in [question, *(h["text"] for h in hits)])


def money(value):
    if value is None:
        return None
    try:
        amount = Decimal(str(value))
    except InvalidOperation:
        return None
    return str(amount) if amount.is_finite() and amount >= 0 else None


def validated(question, hits, reply):
    raw = reply.get("text") or ""
    error = strict_shape(raw)
    if reply.get("error"):
        return invalid(raw, "Модель недоступна или вернула ошибку.")
    if reply.get("finish") != "stop":
        return invalid(raw, "Модель не закончила ответ.")
    if error:
        return invalid(raw, error)
    return citations.respond(question, hits, lambda *_: raw)


class Local(OllamaLocal):
    def __init__(self, session, base, render):
        super().__init__(session, base, render)
        self.name = LOCAL_MODEL


class Cloud:
    def __init__(self, session, endpoint, model, key):
        self.session = session
        self.endpoint = endpoint
        self.model = model
        self.key = key

    def generate(self, request, *, permitted, private, offline):
        texts = [message["content"] for message in request]
        data = {"attempted": False, "input": None, "output": None, "cost_rub": None, "body_bytes": 0}
        if not permitted or private or offline or not self.key or any(private_text(text) for text in texts):
            return {**data, "error": "blocked"}
        payload = {"model": self.model, "messages": request, "max_tokens": RESERVE, "temperature": 0,
                   "reasoning": {"enabled": False}}
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        data.update(attempted=True, body_bytes=len(body))
        try:
            response = self.session.post(self.endpoint, data=body, headers={
                "Authorization": f"Bearer {self.key}", "Content-Type": "application/json",
            }, timeout=(5, 60))
            response.raise_for_status()
            result = response.json()
            choice = result["choices"][0]
            usage = result.get("usage") or {}
            amount = usage.get("cost_rub")
            if amount is None:
                amount = usage.get("cost")
            return {**data, "error": None, "text": choice["message"]["content"],
                    "finish": choice["finish_reason"], "input": usage.get("prompt_tokens"),
                    "output": usage.get("completion_tokens"), "cost_rub": money(amount)}
        except (requests.ConnectionError, requests.Timeout):
            return {**data, "error": "unreachable"}
        except (requests.RequestException, ValueError, KeyError, IndexError, TypeError):
            return {**data, "error": "upstream"}


def local_reply(local, count, question, hits):
    request = messages(SYSTEM, question, hits)
    if count(request) + RESERVE > WINDOW:
        return invalid("", "Локальный промпт превышает окно 2K.")
    return validated(question, hits, local.generate(request, SCHEMA, WINDOW))


class Router:
    def __init__(self, local, cloud, retrieve, count, *, offline=False):
        self.local = local
        self.cloud = cloud
        self.retrieve = retrieve
        self.count = count
        self.offline = offline

    def handle(self, question, note, *, permitted, high_accuracy):
        # Вставленная заметка — самостоятельный источник. Для вопросов по курсу
        # используем подготовленный локальный индекс.
        hits = ([{"chunk_id": "note", "source": "Текст пользователя", "section": "Заметка", "text": note}]
                if note else self.retrieve(question))
        plan = context_plan(question, hits, self.count)
        local = local_reply(self.local, self.count, question, plan["compact"])
        cloud_input = messages(SYSTEM, question, hits)
        private = any(private_text(value) for value in [question, *(hit["text"] for hit in hits)])
        reason = None
        if not plan["untrimmed_fits_2k"]:
            reason = "Полный контекст превышает локальное окно 2K."
        elif local["status"] != "answered":
            reason = local.get("error") or "Локальная модель не подтвердила ответ."
        elif len([line for line in question.splitlines() if line.strip()]) >= 2 or question.count("?") >= 2:
            reason = "Несколько подвопросов: требуется перепроверить полноту."
        elif high_accuracy:
            reason = "Пользователь запросил перепроверку."

        result = local
        route = "local"
        mode = "hybrid" if self.cloud.key else "local_only"
        cloud = {"attempted": False, "input": None, "output": None, "cost_rub": None,
                 "body_bytes": 0, "error": None}
        if self.offline:
            mode = "offline"
        elif private or not permitted:
            mode = "private" if private else "local_only"
        elif reason and self.cloud.key:
            cloud = self.cloud.generate(cloud_input, permitted=permitted, private=private,
                                        offline=self.offline)
            if cloud["error"] is None:
                checked = validated(question, hits, cloud)
                if checked["status"] != "invalid":
                    result, route = checked, "cloud"
                else:
                    cloud["error"] = "validation"
            if cloud["error"] == "unreachable":
                mode = "cloud_unreachable"

        if result["status"] == "invalid":
            result = {"status": "invalid", "answer": "Подтверждённый ответ получить не удалось.",
                      "clarification": "", "sources": [], "citations": []}
            route = "unanswered"

        data_bytes = content_bytes(question, hits)
        labels = {"local_only": "Только локально", "private": "Приватный запрос · только локально",
                  "offline": "Офлайн · только локально", "cloud_unreachable": "Облако недоступно · локальный режим",
                  "hybrid": "Гибрид"}
        return {
            "status": result["status"], "answer": result["answer"], "clarification": result["clarification"],
            "sources": result["sources"], "citations": result["citations"], "route": route,
            "mode": mode, "mode_label": labels[mode], "reason": reason,
            "cloud": {key: value for key, value in cloud.items() if key not in {"text", "finish"}},
            "private_detected": private, "cloud_permitted": permitted,
            "potential_input_tokens": self.count(cloud_input),
            "data_bytes": data_bytes, "kept_local_bytes": 0 if cloud["attempted"] else data_bytes,
            "attempted_data_bytes": data_bytes if cloud["attempted"] else 0,
        }
