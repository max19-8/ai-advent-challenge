"""Проверки границы между предложенным моделью вызовом и реальным исполнением MCP."""

import json
import sys
import tempfile
import unittest
from pathlib import Path

import anyio
from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client

from main import DIRECTORY, Pipeline, SCENARIOS, day6


class TestPipeline(unittest.IsolatedAsyncioTestCase):
    async def exercise(self, label, route, failure, tamper=False):
        with tempfile.TemporaryDirectory() as tmp:
            server = StdioServerParameters(command=sys.executable,
                                           args=[str(DIRECTORY / "server.py"), tmp, failure])
            async with stdio_client(server) as streams, ClientSession(*streams) as session:
                await session.initialize()
                tools = (await session.list_tools()).tools
                agent = Pipeline("offline", session, tools, route)

                async def call(name, **args):
                    return await anyio.to_thread.run_sync(agent.execute_tool, name, json.dumps(args))

                data = await call("search_offers", route=route)
                if data["offers"]:
                    if tamper:
                        data = {"offers": data["offers"][:-1]}
                    summary = await call("summarize_offers", **data)
                    if not agent.reason:
                        self.assertEqual(summary, {"count": 3, "cheapest_id": "B", "minimum_rub": 17600})
                        await call("save_report", summary=summary)
                file = Path(tmp) / "report.json"
                if label == "success":
                    self.assertEqual(json.loads(file.read_text()), summary)
                    self.assertEqual(agent.saved, str(file))
                else:
                    self.assertTrue(agent.reason)
                    with self.assertRaises(day6.AgentError):
                        await call("save_report", summary={})
                    self.assertFalse(file.exists())
                expected_calls = {"empty": 1, "tampered": 1, "summary-error": 2,
                                  "success": 3, "save-error": 3}
                self.assertEqual(agent.executed, ["search_offers", "summarize_offers", "save_report"]
                                 [:expected_calls[label]])

    async def test_four_scenarios(self):
        for scenario in SCENARIOS:
            with self.subTest(scenario=scenario[0]):
                await self.exercise(*scenario)

    async def test_changed_input_is_blocked_before_mcp(self):
        await self.exercise("tampered", "Москва → Стамбул", "none", tamper=True)


if __name__ == "__main__":
    unittest.main()
