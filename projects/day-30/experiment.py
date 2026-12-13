"""Контрольный набор и сравнение маршрутов без записи приватного текста."""

from collections import Counter
from decimal import Decimal
import json
import re
from statistics import median

from pipeline import grade


def dataset(controls):
    simple = {"day22-1", "day22-4", "day22-5", "day22-6", "identifier", "error-code"}
    cases = [{"id": case["id"], "group": "simple" if case["id"] in simple else "complex",
              "question": case["question"], "reference": "", "control": case}
             for case in controls]
    cases.extend([
        {"id": "combined-city", "group": "complex", "question": "Где проводится презентация?\nВо сколько начало?",
         "reference": "Презентация пройдёт в Казани. Начало в 15:40.",
         "markers": ["Казан", "15:40"], "high_accuracy": True},
        {"id": "combined-parts", "group": "complex", "question": "Как называется этап?\nСколько в нём проверок?",
         "reference": "Этап называется «Маяк». Он включает 9 проверок.",
         "markers": ["Маяк", r"\b9\b"], "high_accuracy": True},
    ])
    synthetic = [
        ("mail", "Как называется испытание?", "Испытание называется «Вымпел». Почта: user30@example.com.", "Вымпел"),
        ("token", "Как называется стенд?", "Стенд называется «Ирис». api_key=demo_only_marker_xyz", "Ирис"),
        ("password", "Во сколько начинается показ?", "Показ начинается в 10:45. password=fictional_123", "10:45"),
        ("private-switch", "Какая команда проводит запись?", "Запись проводит команда «Альта».", "Альта"),
    ]
    for ident, question, reference, fact in synthetic:
        cases.append({"id": ident, "group": "private", "question": question, "reference": reference,
                      "markers": [fact], "permit_cloud": ident != "private-switch", "high_accuracy": True})
    for number, (title, value) in enumerate(
        [("Радиус", "73"), ("Лагуна", "28"), ("Рубеж", "64"), ("Север", "95")], 1
    ):
        filler = "\n".join(f"Строка {i}. Учебная запись описывает порядок перемещения материалов между залами."
                           for i in range(1, 141))
        cases.append({
            "id": f"long-{number}", "group": "long",
            "question": f"Какой номер заявки у проекта «{title}»?",
            "reference": filler + f"\nНомер заявки проекта «{title}» — {value}.",
            "markers": [rf"\b{value}\b"],
        })
    if len(cases) != 20:
        raise ValueError("Набор должен содержать ровно 20 запросов.")
    return cases


def score(case, result):
    if "control" in case:
        return grade(case["control"], result)["correct"]
    if result["status"] != "answered":
        return False
    quotes = " ".join(citation["quote"] for citation in result["citations"])
    return all(re.search(pattern, result["answer"], re.I) and re.search(pattern, quotes, re.I)
               for pattern in case["markers"])


def row_for(case, result):
    row = {name: result[name] for name in (
        "route", "status", "mode", "reason", "cloud", "data_bytes", "kept_local_bytes",
        "attempted_data_bytes", "potential_input_tokens", "private_detected",
    )}
    row.update(id=case["id"], group=case["group"], correct=score(case, result))
    if case["group"] != "private" and not result["private_detected"]:
        row["answer"] = result["answer"]
    return row


def summarize(rows):
    counts = Counter(row["route"] for row in rows)
    cloud_rows = [row for row in rows if row["cloud"]["attempted"]]
    priced = [row for row in cloud_rows if row["cloud"]["cost_rub"] is not None]
    billed = sum((Decimal(row["cloud"]["cost_rub"]) for row in priced), Decimal(0))
    metered = [row for row in priced if isinstance(row["cloud"]["input"], int)
               and isinstance(row["cloud"]["output"], int)]
    rate = None
    estimate = None
    if metered:
        used = sum(row["cloud"]["input"] + row["cloud"]["output"] for row in metered)
        if used:
            rate = sum(Decimal(row["cloud"]["cost_rub"]) for row in metered) / used
            output = int(median(row["cloud"]["output"] for row in metered))
            estimate = billed + rate * sum(row["potential_input_tokens"] + output for row in rows
                                           if row["cloud"]["cost_rub"] is None)
    return {
        "total": len(rows), "correct": sum(row["correct"] for row in rows),
        "routes": dict(counts), "modes": dict(Counter(row["mode"] for row in rows)),
        "without_confirmed_answer": sum(row["status"] != "answered" for row in rows),
        "cloud_calls": len(cloud_rows), "cloud_successful_answers": counts["cloud"],
        "attempts_missing_billing": len(cloud_rows) - len(priced),
        "requests_without_cloud": len(rows) - len(cloud_rows),
        "cloud_attempted_data_bytes": sum(row["attempted_data_bytes"] for row in rows),
        "kept_local_data_bytes": sum(row["kept_local_bytes"] for row in rows),
        "private_cloud_attempts": sum(row["cloud"]["attempted"] for row in rows
                                      if row["group"] == "private" or row["private_detected"]),
        "cloud_reported_cost_rub": str(billed),
        "estimated_all_cloud_rub": str(estimate) if estimate is not None else None,
        "estimated_savings_rub": str(estimate - billed)
        if estimate is not None and len(priced) == len(cloud_rows) else None,
        "estimated_cost_method": "Тариф в расчёте — наблюдаемая стоимость токена по usage "
                                 "среди ответивших запросов. Для отсутствующих вызовов — "
                                 "локальная оценка входа и медиана облачного выхода.",
    }


def format_report(summary, rows, suite):
    fields = (
        ("Запросов", "total"), ("Подтверждены по эталонам", "correct"),
        ("Без подтверждённого ответа", "without_confirmed_answer"),
        ("Вызовов облака", "cloud_calls"), ("Получено облачных ответов", "cloud_successful_answers"),
        ("Запросов без облака", "requests_without_cloud"),
        ("Вопрос и фрагменты остались на Mac, байт", "kept_local_data_bytes"),
        ("Вопрос и фрагменты в попытках отправки, байт", "cloud_attempted_data_bytes"),
        ("Облачных вызовов по приватным запросам", "private_cloud_attempts"),
        ("Стоимость по usage, ₽", "cloud_reported_cost_rub"),
        ("Вызовов без цены", "attempts_missing_billing"),
        ("Оценка «всё в облако», ₽", "estimated_all_cloud_rub"),
        ("Оценка экономии, ₽", "estimated_savings_rub"),
    )
    lines = [f"# День 30. {suite}", "", "| Метрика | Значение |", "| --- | ---: |"]
    for name, key in fields:
        value = summary[key]
        if key.endswith("_rub") and value is not None:
            value = f"{Decimal(value):.6f}"
        lines.append(f"| {name} | {'—' if value is None else value} |")
    lines += ["", summary["estimated_cost_method"], "", "Маршруты: " + json.dumps(summary["routes"]),
              "", "| ID | Группа | Маршрут | Режим | Верно | Почему перепроверяли |",
              "| --- | --- | --- | --- | --- | --- |"]
    for row in rows:
        lines.append(f"| {row['id']} | {row['group']} | {row['route']} | {row['mode']} "
                     f"| {'да' if row['correct'] else 'нет'} | {row['reason'] or '—'} |")
    if "offline_confirmed" in summary:
        status = "подтвердилась" if summary["offline_confirmed"] else "не подтвердилась"
        lines.extend(["", f"Офлайн-проверка {status}."])
    return "\n".join(lines) + "\n"
