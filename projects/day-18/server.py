"""Учебный источник цен и хранилище наблюдений для одного запуска."""

import sqlite3
import sys
from contextlib import closing
from datetime import datetime, timezone
from itertools import cycle

from mcp.server.fastmcp import FastMCP
from pydantic import BaseModel, PositiveInt

mcp = FastMCP("flight-prices")
prices = cycle([18400, 17900, 18200, 17600, 18100])


class Observation(BaseModel):
    observed_at: str
    price_rub: PositiveInt


class SavedObservation(Observation):
    id: int


@mcp.tool()
def get_price() -> Observation:
    """Получить очередную учебную цену билета Москва → Стамбул и время проверки."""
    return Observation(observed_at=datetime.now(timezone.utc).isoformat(), price_rub=next(prices))


@mcp.tool()
def save_price(observation: Observation) -> int:
    """Сохранить наблюдение в SQLite и вернуть номер строки."""
    with closing(sqlite3.connect(database)) as db, db:
        row = db.execute("INSERT INTO prices (observed_at, price_rub) VALUES (?, ?)",
                         (observation.observed_at, observation.price_rub))
        return row.lastrowid


@mcp.tool()
def read_prices(start: str, end: str) -> list[SavedObservation]:
    """Прочитать все наблюдения в интервале [start, end), время в UTC ISO 8601."""
    with closing(sqlite3.connect(database)) as db:
        rows = db.execute("SELECT id, observed_at, price_rub FROM prices "
                          "WHERE observed_at >= ? AND observed_at < ? ORDER BY id", (start, end))
        return [SavedObservation(id=i, observed_at=t, price_rub=p) for i, t, p in rows]


if __name__ == "__main__":
    database = sys.argv[1]
    with closing(sqlite3.connect(database)) as db, db:
        db.execute("CREATE TABLE IF NOT EXISTS prices "
                   "(id INTEGER PRIMARY KEY, observed_at TEXT NOT NULL, price_rub INTEGER NOT NULL)")
    mcp.run(transport="stdio")
