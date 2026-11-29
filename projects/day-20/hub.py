"""Каталог инструментов и независимые stdio-сессии одного прогона."""

import json
import os
import shutil
import sys
from contextlib import AsyncExitStack, asynccontextmanager
from pathlib import Path

import anyio
from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client

DIRECTORY = Path(__file__).resolve().parent
ALLOWED = {"files": {"read_text_file"}, "fares": {"search", "summarize"},
           "reports": {"search", "save_report"}}


def log(label, value):
    print(label, json.dumps(value, ensure_ascii=False), flush=True)


def commands(folder, scenario):
    executable = os.getenv("FILESYSTEM_MCP_BIN") or shutil.which("mcp-server-filesystem")
    data = DIRECTORY / "data"
    files = ([executable] if executable else ["npx", "--yes", "@modelcontextprotocol/server-filesystem"])
    reports = [sys.executable, str(DIRECTORY / "reports.py"), str(folder), scenario]
    if scenario == "offline":
        reports = [str(folder / "missing-reports-server")]
    return {"files": StdioServerParameters(command=files[0], args=[*files[1:], str(data)], cwd=data),
            "fares": StdioServerParameters(command=sys.executable, args=[str(DIRECTORY / "fares.py")]),
            "reports": StdioServerParameters(command=reports[0], args=reports[1:])}


class Hub:
    def __init__(self):
        self.sessions = {}
        self.routes = {}
        self.schemas = []
        self.down = {}
        self.trace = []
        self.results = {}

    async def connect(self, stack, owner, params):
        # Частично открытые ресурсы закрываются до перехода к следующему серверу.
        async with AsyncExitStack() as attempt:
            streams = await attempt.enter_async_context(stdio_client(params))
            session = await attempt.enter_async_context(ClientSession(*streams))
            with anyio.fail_after(30):
                await session.initialize()
                page = await session.list_tools()
                tools = list(page.tools)
                while page.nextCursor:
                    page = await session.list_tools(cursor=page.nextCursor)
                    tools.extend(page.tools)
            selected = [tool for tool in tools if tool.name in ALLOWED[owner]]
            if {t.name for t in selected} != ALLOWED[owner]:
                raise ValueError("Неполный каталог MCP-инструментов")
            stack.push_async_callback(attempt.pop_all().aclose)
        self.sessions[owner] = session
        for tool in selected:
            alias = f"{owner}__{tool.name}"
            self.routes[alias] = (owner, tool.name)
            self.schemas.append({"type": "function", "function": {
                "name": alias, "description": tool.description, "parameters": tool.inputSchema}})
        log("Подключён", owner)

    async def call(self, alias, args):
        if alias not in self.routes:
            return {"error": f"Инструмент {alias} отсутствует в каталоге"}
        owner, name = self.routes[alias]
        if owner in self.down:
            return {"error": self.down[owner]}
        log("Маршрут", {"alias": alias, "server": owner, "tool": name, "arguments": args})
        self.trace.append(alias)
        try:
            with anyio.fail_after(15):
                reply = await self.sessions[owner].call_tool(name, args)
        except Exception as exc:
            self.down[owner] = f"Сервер {owner} недоступен: {type(exc).__name__}: {exc}"
            result = {"error": self.down[owner]}
        else:
            result = reply.structuredContent
            if reply.isError or result is None:
                texts = [part.text for part in reply.content if part.type == "text"]
                result = {"error" if reply.isError else "text": "\n".join(texts)}
        self.results[alias] = result
        log("Ответ MCP", result)
        return result


@asynccontextmanager
async def connected(folder, scenario):
    hub = Hub()
    async with AsyncExitStack() as stack:
        for owner, params in commands(folder, scenario).items():
            try:
                await hub.connect(stack, owner, params)
            except Exception as exc:
                hub.down[owner] = f"{type(exc).__name__}: {exc}"
                log("Недоступен при старте", {owner: hub.down[owner]})
        log("Каталог модели", list(hub.routes))
        yield hub
    log("Соединения закрыты", list(hub.sessions))
