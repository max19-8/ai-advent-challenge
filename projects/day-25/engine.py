"""Один ход чата: память задачи, восстановление вопроса и подтверждённый ответ."""

from importlib import import_module
import json
from pathlib import Path
import re
import sys

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parents[1]))
sys.path.append(str(HERE.parent / "day-24"))
day24 = import_module("projects.day-24.main")

HISTORY_PAIRS = 4
MEMORY = """Веди рабочую память диалога. Прочитай новую реплику по смыслу в контексте беседы.
Определи, какой результат хочет получить пользователь, какие условия он задал и что уточнил.
Верни JSON {"updates": {...}}. В updates включи только изменившиеся поля:
goal — полная цель строкой, constraints и clarified — полные обновлённые списки строк.
Учитывай изменения договорённостей, сохраняй действующие. Новый частный вопрос сам по себе
не отменяет прежнее задание. Если ничего не изменилось, верни {"updates":{}}.
Используй только сведения пользователя; предыдущие ответы ассистента не являются требованиями."""
RESTORE = """По исходной реплике, недавней истории и обновлённой памяти подготовь
самостоятельный вопрос для поиска документов. Установи, какие факты нужны для исполнения
нынешней просьбы; при обращении к прежней договорённости используй сохранённую цель.
Ограничения на форму ответа оставь для этапа генерации. Сохрани идентификаторы,
не придумывай значения фактов. Верни JSON с полями query и clarification: заполни
query либо, если предмет неясен, задай уточняющий вопрос в clarification.
Оба поля — строки. Оставь неиспользованное поле пустой строкой. Верни только JSON."""
ANSWER_CONTEXT = """Ответь на исходную реплику question. search_query раскрывает предмет
вопроса. Учитывай цель, ограничения и подтверждённые пользователем уточнения из
task_memory и ход беседы из recent_turns. Выполни запрошенную форму итогового ответа.
Доказательствами проектных фактов служат исключительно тексты из текущих chunks.
Часть chunks может происходить из прежних подтверждённых ссылок этой беседы.
Проверь, что документ и описанный в нём эксперимент относятся к текущей задаче.
Включай только запрошенные факты, соблюдай условия из памяти и подтверждай каждый факт
подходящей по смыслу цитатой. При отказе заверши clarification
вопросительным знаком. Предпочтения о форме ответа выполняй в поле answer."""

FENCE = re.compile(r"\A```(?:json)?[ \t]*\r?\n(.*)\r?\n```\Z", re.IGNORECASE | re.DOTALL)


def unwrap_json(raw):
    """Принять также JSON внутри единственного внешнего Markdown-блока."""
    match = FENCE.fullmatch(raw.strip())
    return match.group(1) if match else raw


def plan_turn(user, recent, memory, generate):
    context = {"user": user, "recent_turns": recent, "task_memory": memory}
    memory_raw = generate(MEMORY, json.dumps(context, ensure_ascii=False))
    record = json.loads(unwrap_json(memory_raw))
    updates = record.get("updates") if isinstance(record, dict) else None
    if not isinstance(updates, dict) or updates.keys() - memory.keys():
        raise ValueError("Обновление памяти: ожидался объект updates с известными полями.")
    updated = {**memory, **updates}
    if not isinstance(updated["goal"], str) or not all(
        isinstance(updated[key], list) and all(isinstance(v, str) and v.strip() for v in updated[key])
        for key in ("constraints", "clarified")
    ):
        raise ValueError("Некорректный тип поля памяти задачи.")

    context["task_memory"] = updated
    prompt = json.dumps(context, ensure_ascii=False)
    attempts = []
    for _ in range(2):
        raw = generate(RESTORE, prompt)
        try:
            query, clarify = parse_rewrite(raw)
        except ValueError as exc:
            attempts.append({"raw": raw, "error": str(exc)})
            prompt = json.dumps({**context, "previous_response": raw,
                                 "validation_error": str(exc)}, ensure_ascii=False)
        else:
            attempts.append({"raw": raw})
            return query, clarify, updated, attempts, memory_raw
    return "", "", updated, attempts, memory_raw


def parse_rewrite(raw):
    proposal = json.loads(unwrap_json(raw))
    if not isinstance(proposal, dict):
        raise ValueError("Ожидался JSON-объект с query и clarification.")
    fields = []
    for key in ("query", "clarification"):
        value = proposal.get(key)
        if value is None:
            value = ""
        if not isinstance(value, str):
            raise ValueError(f"Поле {key} должно быть строкой.")
        fields.append(value.strip())
    query, clarify = fields
    if bool(query) == bool(clarify):
        raise ValueError("Заполни ровно одно поле: query либо clarification.")
    return query, clarify


def previous_evidence(index, history, query, fresh_hits, threshold):
    """Заново открываем источники этой сессии по ID и сверяем цитаты с текущей базой."""
    existing = {hit["chunk_id"] for hit in fresh_hits}
    candidates = set()
    for turn_record in history:
        result = turn_record["result"]
        if result["status"] != "answered":
            continue
        for citation in result["citations"]:
            key = citation["chunk_id"]
            if not citation["exact"] or key in existing:
                continue
            chunk = index.chunks.get(key)
            if chunk and chunk["source"] == citation["source"] and citation["quote"] in chunk["text"]:
                candidates.add(key)
    if not candidates:
        return []
    ranked = index.vector.search(query, len(index.chunks))
    return [{**h, "cosine": h["score"]} for h in ranked
            if h["chunk_id"] in candidates and h["score"] >= threshold][:3]


def original_quotes(raw, context):
    """Копируем совпавший диапазон исходного текста при разнице только в пробелах."""
    try:
        data = json.loads(raw)
    except ValueError:
        return raw
    if not isinstance(data, dict) or not isinstance(data.get("citations"), list):
        return raw
    texts = {c["label"]: c["text"] for c in context}
    for item in data["citations"]:
        if not isinstance(item, dict) or not isinstance(item.get("label"), str):
            continue
        text = texts.get(item["label"], "")
        quote = item.get("quote")
        if not isinstance(quote, str) or not quote.strip() or quote in text:
            continue
        pattern = r"\s+".join(re.escape(word) for word in quote.split())
        match = re.search(pattern, text)
        if match:
            item["quote"] = match.group()
    return json.dumps(data, ensure_ascii=False)


def turn(store, session, user, index, threshold, generate, compare=False):
    user = user.strip()
    if not user:
        raise ValueError("Введите непустую реплику.")
    version, history, memory = store.load(session)
    recent = history[-HISTORY_PAIRS:]
    query, clarification, updated, attempts, memory_raw = plan_turn(user, recent, memory, generate)
    raw_hits = day24.retrieve(index, user) if compare else None

    hits = []
    recalled = []
    if query:
        hits = raw_hits if compare and query == user else day24.retrieve(index, query)

        recalled = previous_evidence(index, store.history(session), query, hits, threshold) if version else []
        model_raw = None

        def contextual_answer(system, prompt):
            nonlocal model_raw
            payload = json.loads(prompt)
            payload.update(search_query=query, task_memory=updated, recent_turns=recent)
            model_raw = generate(system + "\n" + ANSWER_CONTEXT, json.dumps(payload, ensure_ascii=False))
            return original_quotes(unwrap_json(model_raw), payload["chunks"])

        result = day24.answer(user, hits + recalled, threshold, contextual_answer)
        result["model_raw"] = model_raw
    elif clarification:
        result = {"status": "abstained", "route": "clarification", "answer": "",
                  "clarification": clarification, "citations": [], "sources": [], "raw": None}

    else:
        result = {"status": "invalid", "route": "rewrite", "answer": "", "clarification": "",
                  "sources": [], "citations": [], "raw": attempts[-1]["raw"],
                  "error": "Сбой восстановления запроса: " + attempts[-1]["error"]}

    assistant = " ".join(filter(None, (result["answer"], result["clarification"])))
    if not assistant:
        assistant = "Не удалось подтвердить ответ: " + result.get("error", "ошибка проверки")
    store.save(session, version, user, assistant, updated, result)
    return {"user": user, "query": query, "memory": updated, "result": result,
            "hits": hits, "raw_hits": raw_hits, "recalled_hits": recalled, "memory_before": memory,
            "memory_raw": memory_raw, "planner_raw": attempts[-1]["raw"], "planner_attempts": attempts, "recent_pairs": len(recent), "number": version + 1}
