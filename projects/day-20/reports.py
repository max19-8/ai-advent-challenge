"""MCP-сервер локальных отчётов."""

import json
import os
import sys
from pathlib import Path

from mcp.server.fastmcp import FastMCP

mcp = FastMCP("reports")


@mcp.tool()
def search(route: str) -> dict[str, list[dict]]:
    """Найти ранее сохранённый отчёт по указанному маршруту."""
    records = [json.loads(path.read_text())] if path.exists() else []
    return {"reports": [record for record in records if record["route"] == route]}


@mcp.tool()
def save_report(route: str, summary: dict[str, int | str]) -> dict[str, str]:
    """Сохранить маршрут и точный результат расчёта тарифа в JSON."""
    if crash_on_save:
        print("Контрольный обрыв процесса reports до записи", file=sys.stderr, flush=True)
        os._exit(23)
    temp = path.with_suffix(".tmp")
    temp.write_text(json.dumps({"route": route, "summary": summary}, ensure_ascii=False,
                               indent=2) + "\n", encoding="utf-8")
    temp.replace(path)
    return {"path": str(path)}


if __name__ == "__main__":
    folder = Path(sys.argv[1])
    path = folder / "report.json"
    crash_on_save = sys.argv[2] == "crash"
    mcp.run()
