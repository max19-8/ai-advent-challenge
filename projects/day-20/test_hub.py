"""Проверка реальных stdio-соединений, маршрутизации, обрыва и файлов без LLM."""

import json
import tempfile
import unittest
from pathlib import Path

from hub import connected


class TestHub(unittest.IsolatedAsyncioTestCase):
    async def exercise(self, scenario):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            async with connected(folder, scenario) as hub:
                catalog = {s["function"]["name"] for s in hub.schemas}
                self.assertIn("fares__search", catalog)
                self.assertEqual("reports__search" in catalog, scenario != "offline")
                trip = await hub.call("files__read_text_file", {"path": "trip.txt"})
                self.assertIn("18000", str(trip))
                route = {"route": "Москва → Стамбул"}
                if scenario != "offline":
                    self.assertEqual(await hub.call("reports__search", route), {"reports": []})
                offers = await hub.call("fares__search", route)
                summary = await hub.call("fares__summarize", {**offers, "budget_rub": 18000})
                self.assertEqual(summary, {"cheapest_id": "B", "price_rub": 17600, "eligible_count": 2})
                report = folder / "report.json"
                if scenario != "offline":
                    result = await hub.call("reports__save_report", {**route, "summary": summary})
                    if scenario == "success":
                        self.assertEqual(result["path"], str(report))
                        self.assertEqual(json.loads(report.read_text()), {**route, "summary": summary})
                    else:
                        self.assertIn("error", result)
                        self.assertEqual(await hub.call("fares__search", route), offers)
                self.assertEqual(set(hub.down), set() if scenario == "success" else {"reports"})
                self.assertEqual(report.exists(), scenario == "success")

    async def test_success(self):
        await self.exercise("success")

    async def test_unavailable_at_start(self):
        await self.exercise("offline")

    async def test_disconnect_at_save(self):
        await self.exercise("crash")


if __name__ == "__main__":
    unittest.main()
