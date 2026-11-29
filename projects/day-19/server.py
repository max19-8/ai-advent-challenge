"""Три инструмента на одном MCP-сервере."""

import json
import sys
from pathlib import Path

from mcp.server.fastmcp import FastMCP
from pydantic import BaseModel, PositiveInt

mcp = FastMCP("flight-pipeline")


class Offer(BaseModel):
    id: str
    price_rub: PositiveInt


class SearchResult(BaseModel):
    offers: list[Offer]


class Summary(BaseModel):
    count: PositiveInt
    cheapest_id: str
    minimum_rub: PositiveInt


@mcp.tool()
def search_offers(route: str) -> SearchResult:
    """Найти учебные предложения по маршруту. Передай маршрут из вопроса дословно."""
    offers = []
    if route == "Москва → Стамбул":
        offers = [Offer(id="A", price_rub=18400), Offer(id="B", price_rub=17600),
                  Offer(id="C", price_rub=18100)]
    return SearchResult(offers=offers)


@mcp.tool()
def summarize_offers(offers: list[Offer]) -> Summary:
    """Посчитать сводку по всем предложениям, которые вернул поиск."""
    if fail_at == "summarize":
        raise ValueError("Контрольный сбой обработки предложений")
    if not offers:
        raise ValueError("Список предложений пуст")
    cheapest = min(offers, key=lambda offer: offer.price_rub)
    return Summary(count=len(offers), cheapest_id=cheapest.id, minimum_rub=cheapest.price_rub)


@mcp.tool()
def save_report(summary: Summary) -> dict[str, str]:
    """Сохранить полученную сводку в JSON и вернуть путь к файлу."""
    if fail_at == "save":
        raise OSError("Контрольный отказ записи отчёта")
    path = folder / "report.json"
    temp = folder / "report.tmp"
    temp.write_text(json.dumps(summary.model_dump(), indent=2) + "\n", encoding="utf-8")
    temp.replace(path)
    return {"path": str(path)}


if __name__ == "__main__":
    folder = Path(sys.argv[1])
    fail_at = sys.argv[2]
    mcp.run(transport="stdio")
