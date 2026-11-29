"""Запустить пять фоновых проверок цены и опубликовать отчёт в папке запуска."""

import asyncio
import json
import subprocess
import sys
import tempfile
from datetime import datetime, timezone
from pathlib import Path
from statistics import mean

from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client

DIRECTORY = Path(__file__).resolve().parent
INTERVAL = 5
CHECKS = 5


async def call(session, name, **arguments):
    reply = await session.call_tool(name, arguments)
    if reply.isError:
        raise RuntimeError(f"{name}: {reply.content}")
    result = reply.structuredContent
    print(name, json.dumps(arguments, ensure_ascii=False), "→", result, flush=True)
    return result


async def monitor(folder):
    server = StdioServerParameters(command=sys.executable,
                                   args=[str(DIRECTORY / "server.py"), str(folder / "prices.sqlite3")])
    async with stdio_client(server) as streams, ClientSession(*streams) as session:
        await session.initialize()
        loop = asyncio.get_running_loop()
        started = loop.time()
        start = datetime.now(timezone.utc).isoformat()
        for tick in range(1, CHECKS + 1):
            # Отсчитываем от старта, чтобы длительность вызовов не сдвигала расписание.
            await asyncio.sleep(max(0, started + tick * INTERVAL - loop.time()))
            observation = await call(session, "get_price")
            await call(session, "save_price", observation=observation)

        # На последнем такте отчёт выполняется после фиксации пятого наблюдения.
        end = datetime.now(timezone.utc).isoformat()
        rows = (await call(session, "read_prices", start=start, end=end))["result"]
        if len(rows) != CHECKS:
            raise RuntimeError(f"За период получено {len(rows)} наблюдений, ожидалось {CHECKS}")
        prices = [row["price_rub"] for row in rows]
        lines = ["Москва → Стамбул · учебные цены", "", f"Проверок: {len(rows)}"]
        for row in rows:
            local = datetime.fromisoformat(row["observed_at"]).astimezone()
            lines.append(f'{row["id"]}. {local:%H:%M:%S %z}   {row["price_rub"]} ₽')
        lines.extend(["", f"Минимум: {min(prices)} ₽", f"Максимум: {max(prices)} ₽",
                      f"Среднее: {mean(prices):g} ₽"])
        temporary = folder / "report.tmp"
        temporary.write_text("\n".join(lines) + "\n", encoding="utf-8")
        temporary.replace(folder / "report.txt")


def launch():
    runs = DIRECTORY / "runs"
    runs.mkdir(exist_ok=True)
    folder = Path(tempfile.mkdtemp(prefix=datetime.now().strftime("%Y-%m-%d_%H-%M-%S_"), dir=runs))
    with (folder / "run.log").open("w") as log:
        process = subprocess.Popen([sys.executable, "-u", __file__, "--worker", str(folder)],
                                   start_new_session=True, stdin=subprocess.DEVNULL,
                                   stdout=log, stderr=subprocess.STDOUT)
    print(f"Фоновая задача запущена (PID {process.pid}). Москва → Стамбул.")
    print(f"{CHECKS} проверок с интервалом {INTERVAL} секунд. Отчёт: {folder / 'report.txt'}")
    if sys.platform == "darwin":
        subprocess.run(["open", str(folder)], check=False)


if __name__ == "__main__":
    if len(sys.argv) == 3 and sys.argv[1] == "--worker":
        asyncio.run(monitor(Path(sys.argv[2])))
    else:
        launch()
