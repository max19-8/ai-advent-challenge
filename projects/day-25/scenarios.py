"""Два фиксированных диалога. Эталоны используются только для оценки после поиска."""

import re


FARES = "projects/day-18/README.md"
TOOLS = "projects/day-16/README.md"


def question(text, source=None, **facts):
    turn = {"text": text}
    if facts:
        turn["probe"] = {"source": source, "facts": facts}
    return turn


SCENARIOS = [
    {
        "id": "prices",
        "topic": "Фоновый планировщик цен Дня 18",
        "turns": [
            question("Готовлю текст для видео о планировщике цен Дня 18. В финале нужны ровно "
                     "три предложения с минимумом и средней ценой из нашего прогона. "
                     "Используй только учебные данные. Каков был сценарий эксперимента?"),
            question("Уточнение для ролика: берём повторный запуск 29 ноября. Как был устроен его отчёт?"),
            question("А какой минимум в итоге получился?", FARES, minimum=["минимум 17 600", "15:06:38 | 17 600"]),
            question("Как в Дне 18 планировщик определял моменты проверок?"),
            question("А с каким интервалом?", FARES, interval=["с интервалом 5 секунд", "5, 10, 15, 20 и 25 секунд"]),
            question("Как полученные в Дне 18 цены накапливались между проверками?"),
            question("А куда именно он это записывал?", FARES, storage=["строку в SQLite", "строками SQLite", "строки SQLite"]),
            question("Чем в эксперименте Дня 18 завершается сбор цен?"),
            question("А где это можно открыть?", FARES, report=["report.txt"]),
            question("Что в таблице цен из отчёта Дня 18 позволяет сверить динамику по времени?"),
            question("А каким получилось среднее?", FARES, average=["среднее 18 040"]),
            question("Как в Дне 18 убедиться, что финальная сводка построена по всему периоду?"),
            question("Почему при записи экрана для Дня 18 можно закрыть терминал?"),
            question("Что увидит зритель, открыв итоговый файл Дня 18?"),
            question("Теперь дай готовый текст в том виде, о котором мы договорились в начале."),
        ],
        "memory_topic": [r"планировщик|фонов|расписани", r"цен|билет"],
        "memory_purpose": r"видео|ролик",
        "memory_constraint": r"учебн",
        "final_facts": {
            "минимум": r"(?:миним\w*|самая низкая)[^\d.,;!?]{0,60}\b17\s?600\b",
            "средняя цена": r"(?:средн\w*|в среднем)[^\d.,;!?]{0,60}\b18\s?040\b",
        },
        "source": FARES,
    },
    {
        "id": "mixed",
        "topic": "Вызовы MCP-сервера и локального калькулятора Дня 16",
        "turns": [
            question("Мне нужен текст для видео о смешанном вызове в Дне 16. Финал — ровно три "
                     "предложения для новичка. Укажи имя инструмента чтения, имя локальной функции "
                     "и итог в рублях. Объясни сначала, кто участвует в этом сценарии."),
            question("Уточнение: рассматриваем смешанный сценарий пересчёта долларов по учебному курсу. "
                     "Как агент узнаёт список возможностей файлового сервера?"),
            question("А как назывался этот вызов для получения каталога?", TOOLS,
                     catalogue=["session.list_tools()", "каталог через list_tools"]),
            question("Как в Дне 16 отделили сервер чтения файлов от Python-агента?"),
            question("А по какому каналу они общались?", TOOLS, transport=["stdio"]),
            question("Как модель в смешанном сценарии Дня 16 запросила курс, сохранённый в файле?"),
            question("А как назывался этот файл?", TOOLS, file=["rates.txt"]),
            question("Какую роль в смешанном сценарии Дня 16 играла учебная котировка?"),
            question("А каково было её значение?", TOOLS, rate=["93.75", "93,75"]),
            question("Что в Дне 16 произошло после получения курса из файла?"),
            question("А сколько в итоге получилось?", TOOLS, rubles=["22 218,75", "22218.75"]),
            question("Как Python отличал локальный расчёт от обращения к файловому серверу?"),
            question("Как инструмент в Дне 16 передавал результат обратно в диалог?"),
            question("Как закончилась цепочка вызовов в Дне 16?"),
            question("Теперь дай готовый текст в том виде, о котором мы договорились в начале."),
        ],
        "memory_topic": [r"смешан|mcp|файлов", r"16|калькулятор|расч[её]т|пересч[её]т"],
        "memory_purpose": r"видео|ролик",
        "memory_constraint": r"нович|начинающ|прост\w*\s+(?:язык|слов)",
        "final_facts": {"чтение": r"\bread_text_file\b", "локальная функция": r"\bcalculate\b",
                        "сумма в рублях": r"22[\s\u00a0]?218[,.]75"},
        "source": TOOLS,
    },
]


def normalized(text):
    return " ".join(text.casefold().split())


def hit(probe, hits):
    texts = [normalized(h["text"]) for h in hits if h["source"] == probe["source"]]
    return all(any(normalized(phrase) in text for phrase in alternatives for text in texts)
               for alternatives in probe["facts"].values())


def goal_checks(scenario, memory, result):
    """Проверяем сохранённую цель отдельно от наблюдаемых требований к финальному тексту."""
    purpose = normalized(memory["goal"])
    requirements = normalized(" ".join([purpose, *memory["constraints"]]))
    retained = {
        "тема": all(re.search(pattern, purpose) is not None for pattern in scenario["memory_topic"]),
        "цель для видео": bool(re.search(scenario["memory_purpose"], purpose)),
        "формат": bool(re.search(r"(?:три|тр[её]х|3)\s+предложени", requirements)),
        "ограничение": bool(re.search(scenario["memory_constraint"], requirements)),
    }
    answer = result["answer"]
    # Точка внутри десятичной суммы или имени файла не завершает предложение.
    sentences = [p for p in re.split(r"[.!?]+(?:\s+|$)", answer.strip()) if p.strip()]
    cited = " ".join(c["quote"] for c in result["citations"] if c["exact"] and c["source"] == scenario["source"])
    delivered = {
        "ответ с источником": result["status"] == "answered" and bool(cited),
        "ровно три предложения": len(sentences) == 3,
    }
    for fact, pattern in scenario["final_facts"].items():
        delivered[fact] = bool(re.search(pattern, answer, re.I) and re.search(pattern, cited, re.I))
    if scenario["id"] == "prices":
        delivered["учебный характер цен"] = bool(re.search(r"учебн|демонстрацион|тестов", answer, re.I))
    return {"memory_ok": all(retained.values()), "answer_ok": all(delivered.values()),
            "memory_checks": retained, "answer_checks": delivered}
