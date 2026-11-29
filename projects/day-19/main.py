"""Композиция инструментов с проверкой аргументов перед каждым вызовом."""

import json
import os
import sys
import tempfile
from importlib import import_module
from pathlib import Path

import anyio
from dotenv import load_dotenv
from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client

DIRECTORY = Path(__file__).resolve().parent
ROOT = DIRECTORY.parents[1]
sys.path.insert(0, str(ROOT))
day6 = import_module("projects.day-06.main")
SCENARIOS = [
    ("success", "Москва → Стамбул", "none"),
    ("empty", "Москва → Осло", "none"),
    ("summary-error", "Москва → Стамбул", "summarize"),
    ("save-error", "Москва → Стамбул", "save"),
]


def log(label, data):
    print(label, json.dumps(data, ensure_ascii=False), flush=True)


class Pipeline(day6.Agent):
    system_prompt = (
        "Найди предложения, обработай их и сохрани сводку через доступные инструменты. "
        "Запрашивай по одному инструменту за шаг. Используй данные предыдущего вызова. "
        "При пустой выдаче или ошибке остановись и объясни причину. Отвечай по-русски."
    )

    def __init__(self, key, session, tools, route):
        super().__init__(key)
        self.session = session
        self.tools = [{"type": "function", "function": {
            "name": t.name, "description": t.description, "parameters": t.inputSchema,
        }} for t in tools]
        self.next_tool = "search_offers"
        self.expected = {"route": route}
        self.reason = ""
        self.saved = None
        self.executed = []

    def request(self, messages):
        message, finish = super().request(messages)
        log(f"Ответ LLM ({finish})", message)
        if len(message.get("tool_calls") or []) > 1:
            raise day6.AgentError("Запрошено несколько зависимых шагов до получения результата")
        return message, finish

    def stop(self, reason):
        self.reason = reason
        self.next_tool = None
        print("Стоп:", reason, flush=True)
        return {"stopped": reason}

    def execute_tool(self, name, raw_arguments):
        log("Запрошен вызов", {"name": name, "arguments": raw_arguments})
        if self.next_tool is None:
            print("Вызов отклонён: цепочка завершена", flush=True)
            raise day6.AgentError(f"После завершения запрошен {name}")
        if name != self.next_tool:
            return self.stop(f"Запрошен {name}, ожидался {self.next_tool}")
        try:
            arguments = json.loads(raw_arguments, parse_constant=day6.reject_constant)
        except ValueError as error:
            return self.stop(f"{name}: некорректный JSON: {error}")
        if json.dumps(arguments, sort_keys=True) != json.dumps(self.expected, sort_keys=True):
            log("Ожидались аргументы", self.expected)
            return self.stop(f"{name}: аргументы расходятся с данными предыдущего шага или маршрутом")
        self.executed.append(name)
        reply = anyio.from_thread.run(self.session.call_tool, name, arguments)
        if reply.isError:
            detail = " ".join(part.text for part in reply.content if part.type == "text")
            return self.stop(f"{name}: {detail}")
        data = reply.structuredContent
        log(f"MCP ← {name}", data)
        if name == "search_offers":
            if not data["offers"]:
                self.stop("search_offers: предложений нет")
            else:
                self.next_tool, self.expected = "summarize_offers", data
        elif name == "summarize_offers":
            self.next_tool, self.expected = "save_report", {"summary": data}
        else:
            self.next_tool = None
            self.saved = data["path"]
        return data


async def run():
    load_dotenv(ROOT / ".env")
    key = os.getenv("POLZA_API_KEY", "").strip()
    if not key:
        raise SystemExit("Укажи POLZA_API_KEY в корневом .env")
    runs = DIRECTORY / "runs"
    runs.mkdir(exist_ok=True)
    batch = Path(tempfile.mkdtemp(dir=runs))
    print("Папка эксперимента:", batch, flush=True)
    for scenario, route, failure in SCENARIOS:
        folder = batch / scenario
        folder.mkdir()
        print(f"\nСценарий {scenario}", flush=True)
        server = StdioServerParameters(command=sys.executable,
                                       args=[str(DIRECTORY / "server.py"), str(folder), failure])
        async with stdio_client(server) as streams, ClientSession(*streams) as session:
            await session.initialize()
            tools = (await session.list_tools()).tools
            agent = Pipeline(key, session, tools, route)
            question = f"Найди предложения по маршруту «{route}» и сохрани сводку цен в файл."
            try:
                await anyio.to_thread.run_sync(agent.run, question)
            except day6.AgentError as error:
                print("Диалог остановлен:", error, flush=True)
                if not agent.reason:
                    agent.reason = str(error)
            log("Выполненные MCP-вызовы", agent.executed)
            if agent.saved:
                print("Итог приложения: сохранён", agent.saved, flush=True)
            else:
                print("Итог приложения: отчёт не создан.",
                      agent.reason or f"Модель завершила диалог до {agent.next_tool}", flush=True)


if __name__ == "__main__":
    anyio.run(run)
