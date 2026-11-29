"""Учебный MCP-сервер тарифов."""

from mcp.server.fastmcp import FastMCP
from pydantic import BaseModel, PositiveInt

mcp = FastMCP("fares")


class Offer(BaseModel):
    id: str
    price_rub: PositiveInt


@mcp.tool()
def search(route: str) -> dict[str, list[Offer]]:
    """Найти учебные билеты по точному маршруту из условий поездки."""
    offers = []
    if route == "Москва → Стамбул":
        offers = [Offer(id="A", price_rub=18400), Offer(id="B", price_rub=17600),
                  Offer(id="C", price_rub=17900)]
    return {"offers": offers}


@mcp.tool()
def summarize(offers: list[Offer], budget_rub: PositiveInt) -> dict[str, int | str]:
    """Выбрать самый дешёвый билет из полученных предложений в пределах бюджета."""
    eligible = [o for o in offers if o.price_rub <= budget_rub]
    if not eligible:
        raise ValueError("Нет предложений в пределах бюджета")
    best = min(eligible, key=lambda o: o.price_rub)
    return {"cheapest_id": best.id, "price_rub": best.price_rub, "eligible_count": len(eligible)}


if __name__ == "__main__":
    mcp.run()
