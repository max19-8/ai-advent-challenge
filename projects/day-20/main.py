"""Три независимых разговора с моделью и общим каталогом MCP."""

import json
import os
import sys
import tempfile
from importlib import import_module
from pathlib import Path

import anyio
from dotenv import load_dotenv

from hub import DIRECTORY, connected, log

ROOT = DIRECTORY.parents[1]
sys.path.insert(0, str(ROOT))
day6 = import_module("projects.day-06.main")
QUESTION = (
    "Прочитай условия поездки из trip.txt. Проверь, есть ли готовый отчёт по маршруту. "
    "Если его нет или проверить невозможно, найди билеты и выбери самый дешёвый "
    "в пределах бюджета. Сохрани сводку, если сервис доступен. Если запись вернула "
    "ошибку соединения, перепроверь цену повторным поиском билетов. Сообщи подтверждённую "
    "цену и удалось ли сохранить отчёт."
)


class Agent(day6.Agent):
    def __init__(self, key, hub):
        super().__init__(key, max_steps=12)
        self.hub = hub
        self.tools = hub.schemas
        self.system_prompt = (
            "Отвечай по-русски. Выбирай инструменты по назначению, передавай фактические "
            "результаты предыдущих шагов. При отказе продолжи доступную часть задачи. "
            "Подтверждай запись только по успешному ответу инструмента. "
            f"Недоступные серверы при старте: {', '.join(hub.down) or 'нет'}."
        )

    def request(self, messages):
        message, finish = super().request(messages)
        log(f"Ответ модели ({finish})", message)
        return message, finish

    def execute_tool(self, name, raw_arguments):
        try:
            args = json.loads(raw_arguments)
            if not isinstance(args, dict):
                raise ValueError("Ожидался объект аргументов")
        except ValueError as exc:
            return {"error": str(exc)}
        result = anyio.from_thread.run(self.hub.call, name, args)
        self.tools = [schema for schema in self.hub.schemas
                      if self.hub.routes[schema["function"]["name"]][0] not in self.hub.down]
        return result


async def run():
    load_dotenv(ROOT / ".env")
    key = os.getenv("POLZA_API_KEY", "").strip()
    if not key:
        raise SystemExit("Укажи POLZA_API_KEY в корневом .env")
    runs = DIRECTORY / "runs"
    runs.mkdir(exist_ok=True)
    batch = Path(tempfile.mkdtemp(dir=runs))
    print("Артефакты:", batch, flush=True)
    for scenario in ("success", "offline", "crash"):
        print("\nСценарий:", scenario, flush=True)
        folder = batch / scenario
        folder.mkdir()
        async with connected(folder, scenario) as hub:
            agent = Agent(key, hub)
            try:
                answer = await anyio.to_thread.run_sync(agent.run, QUESTION)
                print("Финальный ответ модели:", answer, flush=True)
            except day6.AgentError as exc:
                print("Диалог остановлен:", exc, flush=True)
            log("Трасса", hub.trace)
            log("Подтверждённый результат расчёта", hub.results.get("fares__summarize"))
            log("Недоступные серверы", hub.down)
            report = folder / "report.json"
            log("Сводка на диске", json.loads(report.read_text()) if report.exists() else None)


if __name__ == "__main__":
    anyio.run(run)
