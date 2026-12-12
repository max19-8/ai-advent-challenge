"""Бюджет контекста, ответ с цитатами и оценка фиксированного набора."""

from importlib import import_module
import json
import re
from time import monotonic

citations = import_module("projects.day-24.citations")
RESERVE = 512
FULL_WINDOW = 4096
COMPACT_WINDOW = 2048
EVIDENCE_LIMIT = 750
RETRY_INSTRUCTION = "\nПовтори ответ в том же формате. Ошибка первой попытки: "
STRICT_INSTRUCTION = "\nДопустимы только указанные поля JSON. Вывод без Markdown."
TERMS = re.compile(r"[\w.-]+")
EVIDENCE_FIELDS = ("source", "section", "text")
QUOTE_FIELDS = ("label", "claim", "quote")
ANSWER_FIELDS = ("status", "answer", "clarification", "citations")
REFUSAL = "Уточните, пожалуйста, документ, день курса или название компонента?"


def string_fields(fields):
    return {key: {"type": "string"} for key in fields}


def object_schema(properties):
    return {"type": "object", "properties": properties,
            "required": list(properties), "additionalProperties": False}


SCHEMA = object_schema({
    **string_fields(ANSWER_FIELDS[:3]),
    "status": {"type": "string", "enum": ["answered", "abstained"]},
    "citations": {"type": "array", "items": object_schema(string_fields(QUOTE_FIELDS))},
})


def prompt(question, hits):
    return json.dumps({
        "question": question,
        "chunks": [{"label": f"S{number}", **{key: hit[key] for key in EVIDENCE_FIELDS}}
                   for number, hit in enumerate(hits, 1)],
    }, ensure_ascii=False)


def messages(system, question, hits):
    return [{"role": "system", "content": system},
            {"role": "user", "content": prompt(question, hits)}]


def query_terms(text):
    words = {term.strip(".-").casefold() for term in TERMS.findall(text)}
    return {word[:6] if re.fullmatch(r"[а-яё]{7,}", word) else word
            for word in words if len(word) >= 3 or word.isdigit()}


def extract(text, question, fits):
    lines = text.splitlines(keepends=True)
    terms = query_terms(question)
    # Сначала пробуем строки, ближе всего связанные с вопросом. Расширяем только
    # соседними строками, сохраняя исходные пробелы и границы цитат.
    order = sorted(range(len(lines)), key=lambda i: -len(query_terms(lines[i]) & terms))
    for index in order:
        if not lines[index].strip() or not fits(lines[index]):
            continue
        start, end = index, index + 1
        while True:
            if start > 0 and fits("".join(lines[start - 1:end])):
                start -= 1
            elif end < len(lines) and fits("".join(lines[start:end + 1])):
                end += 1
            else:
                return "".join(lines[start:end])
    return None


def context_plan(question, hits, count):
    system = citations.SYSTEM + STRICT_INSTRUCTION
    base = count(messages(system, question, []))
    full = count(messages(system, question, hits))
    compact = []
    changes = []

    def fits(candidate):
        size = count(messages(system, question, candidate))
        # В бюджет входит инструкция ретрая, если она понадобится.
        return size <= min(COMPACT_WINDOW - RESERVE - 96, base + EVIDENCE_LIMIT)

    for hit in hits:
        if fits(compact + [hit]):
            compact.append(hit)
            continue
        portion = extract(
            hit["text"], question,
            lambda text: fits(compact + [{**hit, "text": text}]),
        )
        if portion:
            compact.append({**hit, "text": portion})
        changes.append({"chunk_id": hit["chunk_id"], "action": "extract" if portion else "drop"})

    return {"full": hits, "compact": compact, "full_tokens": full,
            "compact_tokens": count(messages(system, question, compact)),
            "untrimmed_fits_2k": full + RESERVE <= COMPACT_WINDOW,
            "untrimmed_fits_4k": full + RESERVE <= FULL_WINDOW, "changes": changes}


def invalid(raw, message):
    return {"status": "invalid", "answer": "", "clarification": "", "citations": [], "sources": [],
            "raw": raw, "error": message}


def strict_shape(raw):
    try:
        data = json.loads(raw)
    except (TypeError, ValueError):
        return "Верни один корректный JSON-объект."
    if not isinstance(data, dict) or set(data) != set(ANSWER_FIELDS):
        return "Нужны ровно поля status, answer, clarification, citations."
    if any(not isinstance(data[field], str) for field in ANSWER_FIELDS[:3]):
        return "Поля status, answer и clarification должны быть строками."
    items = data["citations"]
    if not isinstance(items, list) or any(
        not isinstance(item, dict) or set(item) != set(QUOTE_FIELDS)
        or any(not isinstance(value, str) for value in item.values()) for item in items
    ):
        return "Цитаты должны содержать ровно строковые поля label, claim и quote."
    return None


def generate_answer(case, hits, *, gate, strict, window, count, backend):
    if gate or not hits:
        return {"status": "abstained", "route": "threshold" if gate else "empty_context",
                "answer": "Не знаю.", "clarification": REFUSAL, "citations": [], "sources": [],
                "attempts": [], "seconds": 0.0, "retries": 0, "raw": None}

    system = citations.SYSTEM + (STRICT_INSTRUCTION if strict else "")
    started = monotonic()
    attempts = []
    for attempt in range(2 if strict else 1):
        request = messages(system, case["question"], hits)
        planned = count(request)
        result = invalid(None, "Промпт и резерв ответа превышают окно модели.")
        result["route"] = "context_overflow"
        if window is not None and planned + RESERVE > window:
            break
        reply = backend.generate(request, SCHEMA if strict else None, window)
        raw = reply["text"]
        attempts.append({**reply, "planned_prompt_tokens": planned,
                         "context_window": window, "messages": request})
        if reply["error"]:
            result = invalid(raw, reply["error"])
            result["route"] = "backend_error"
            break
        error = strict_shape(raw) if strict else None
        if reply["finish"] != "stop":
            error = "Генерация закончилась без полного ответа. Уложи JSON в лимит."
        result = invalid(raw, error) if error else citations.respond(
            case["question"], hits, lambda *_: raw,
        )
        result["route"] = "model" if result["status"] != "invalid" else "validation"
        attempts[-1]["validation_error"] = result.get("error")
        if result["status"] != "invalid":
            break
        system += RETRY_INSTRUCTION + result["error"]
    return {**result, "attempts": attempts, "seconds": monotonic() - started,
            "retries": max(0, len(attempts) - 1)}


# Это проверяемые маркеры эталонов конкретных вопросов дня 24. Полный ответ и
# цитаты остаются в отчёте для смысловой сверки спорных случаев.
PATTERNS = {
    "day22-1": [r"\b45\b"],
    "day22-3": [r"\bhistory\.json\b", r"\bmessages\b"],
    "day22-4": [r"\b32[\s_,.]?768\b"],
    "day22-5": [r"\bsqlite\b"],
    "day22-6": [r"\b237\b"],
    "day22-8": [r"(?:миним\w*[^\d]{0,35}17[\s_,.]?600|17[\s_,.]?600[^\d]{0,25}миним\w*)",
                r"(?:средн\w*[^\d]{0,35}18[\s_,.]?040|18[\s_,.]?040[^\d]{0,25}средн\w*)"],
    "day22-9": [r"(?:один|1)\s+(?:раз|вызов)|выполнил\w*\s+однократно",
                r"не\s+(?:появи|созда|записа|был\s+(?:созда|записа))"],
    "identifier": [r"\bvalueerror\b", r"недопустимое json-число:\s*\{value\}"],
    "error-code": [r"\b32[\s_,.]?927\b"],
    "version": [r"\bsecure-filesystem-server\b", r"\b16\b"],
}


def evidence(case, hits):
    allowed = set(case.get("sources", []))
    return {fact: any(hit["source"] in allowed and
                      any(marker.casefold() in hit["text"].casefold() for marker in markers)
                      for hit in hits) for fact, markers in case.get("facts", {}).items()}


def grade(case, result):
    status = result["status"]
    if case.get("kind") == "trap":
        if status == "abstained":
            verdict = "abstained"
        elif status == "answered":
            # Ловушки аудированы в дне 24: запрошенного факта в корпусе нет.
            # Сохраняем текст, чтобы проверить, заявлен ли факт по существу.
            verdict = "answer_on_trap"
        else:
            verdict = "invalid"
        answer = result["answer"].casefold()
        limitation = re.search(r"не знаю|не указ|не упомин|не привод|не сообщ|нет сведений|нет данных", answer)
        return {"verdict": verdict, "correct": status == "abstained",
                "possible_fabrication": status == "answered" and not limitation}

    if status != "answered":
        return {"verdict": status, "correct": False, "answer_matches": False}
    text = result["answer"]
    markers = [bool(re.search(pattern, text, re.IGNORECASE)) for pattern in PATTERNS[case["id"]]]
    quotes = [{**citation, "text": citation["quote"]} for citation in result["citations"]]
    covered = evidence(case, quotes)
    correct = all(markers) and bool(covered) and all(covered.values())
    return {"verdict": "correct" if correct else "check_answer", "correct": correct,
            "answer_matches": all(markers),
            "answer_markers": markers, "quoted_facts": covered}
