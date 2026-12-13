from concurrent.futures import ThreadPoolExecutor
from importlib import import_module
import json
from pathlib import Path
import sqlite3
import sys
import unittest
from unittest.mock import patch

import requests

sys.path[:0] = [str(Path(__file__).resolve().parents[2]),
                str(Path(__file__).resolve().parents[1] / "day-28")]

from experiment import dataset, row_for, summarize
from router import Cloud, Router, SYSTEM, messages, private_text

HIT = {"chunk_id": "a", "source": "a.md", "section": "Данные", "text": "Этап называется «Маяк»."}
CASE = {"id": "test", "group": "complex", "markers": ["Маяк"]}
GOOD = json.dumps({"status": "answered", "answer": "Маяк", "clarification": "",
                   "citations": [{"label": "S1", "claim": "Название", "quote": HIT["text"]}]})


class LocalStub:
    def __init__(self, text, order):
        self.text = text
        self.order = order

    def generate(self, items, schema, window):
        self.order.append("local")
        return {"text": self.text, "finish": "stop"}


class Response:
    def raise_for_status(self):
        pass

    def json(self):
        return {"choices": [{"message": {"content": GOOD}, "finish_reason": "stop"}],
                "usage": {"prompt_tokens": 100, "completion_tokens": 25, "cost_rub": "0.125"}}


class SessionStub:
    def __init__(self, order, failure=False):
        self.order = order
        self.failure = failure

    def post(self, *_args, **_kwargs):
        self.order.append("cloud")
        if self.failure:
            raise requests.ConnectionError
        return Response()


class RouterTest(unittest.TestCase):
    def make(self, *, text=GOOD, hits=None, offline=False, failure=False):
        order = []
        cloud = Cloud(SessionStub(order, failure), "https://cloud.invalid", "model", "server-only-token")
        router = Router(LocalStub(text, order), cloud, lambda _: [HIT] if hits is None else hits,
                        lambda items: sum(len(item["content"].split()) for item in items), offline=offline)
        return router, order

    def test_verified_answer_stays_local(self):
        router, order = self.make()
        result = router.handle("Как называется этап?", "", permitted=True, high_accuracy=False)
        self.assertEqual((order, result["route"], result["cloud"]["attempted"]), (["local"], "local", False))

    def test_invalid_local_escalates_after_local_and_grades_result(self):
        router, order = self.make(text="invalid")
        result = router.handle("Как называется этап?", "", permitted=True, high_accuracy=False)
        self.assertEqual((order, result["route"]), (["local", "cloud"], "cloud"))
        self.assertNotIn("server-only-token", json.dumps(result))
        row = row_for(CASE, result)
        self.assertTrue(row["correct"])
        self.assertEqual(summarize([row])["estimated_all_cloud_rub"], "0.125")

    def test_private_source_and_user_veto_block_cloud_even_on_invalid(self):
        private_hit = {**HIT, "text": HIT["text"] + " POLZA_API_KEY=fictional_key_123"}
        self.assertTrue(private_text(private_hit["text"]))
        for hits, permission in (([private_hit], True), ([HIT], False)):
            with self.subTest(permission=permission):
                router, order = self.make(text="invalid", hits=hits)
                result = router.handle("Как называется этап?", "", permitted=permission, high_accuracy=True)
                self.assertEqual(order, ["local"])
                self.assertEqual(result["kept_local_bytes"], result["data_bytes"])
                self.assertEqual(result["route"], "unanswered")

    def test_cloud_guard_checks_final_wire_content(self):
        router, order = self.make()
        hit = {**HIT, "text": "Почта user30@example.com."}
        reply = router.cloud.generate(messages(SYSTEM, "Вопрос?", [hit]), permitted=True,
                                      private=False, offline=False)
        self.assertEqual((order, reply["attempted"]), ([], False))

    def test_offline_and_transport_failure_keep_local_answer(self):
        for forced in (True, False):
            with self.subTest(forced=forced):
                router, order = self.make(offline=forced, failure=True)
                result = router.handle("Как называется этап?", "", permitted=True, high_accuracy=True)
                self.assertEqual(result["mode"], "offline" if forced else "cloud_unreachable")
                self.assertEqual(result["route"], "local")
                self.assertEqual(order, ["local"] if forced else ["local", "cloud"])
                self.assertEqual(result["kept_local_bytes"], result["data_bytes"] if forced else 0)

    def test_dataset_covers_twenty_requests_with_four_private(self):
        cases = dataset(import_module("projects.day-24.evaluation").CASES)
        self.assertEqual(len({case["id"] for case in cases}), 20)
        self.assertEqual(sum(case["group"] == "private" for case in cases), 4)

    def test_sqlite_index_created_used_and_closed_in_same_worker(self):
        main = import_module("projects.day-30.main")

        class Index:
            def __init__(self, *_):
                self.db = sqlite3.connect(":memory:")
                self.db.execute("CREATE VIRTUAL TABLE docs USING fts5(text)")
                self.db.execute("INSERT INTO docs VALUES ('Маяк')")

            def close(self):
                self.db.close()

        def lookup(index, question):
            return index.db.execute("SELECT text FROM docs WHERE docs MATCH ?", (question,)).fetchall()

        with patch.object(main.day28.day24, "Index", Index), patch.object(main.day28.day24, "retrieve", lookup):
            with main.local_retrieval("index.sqlite") as search, ThreadPoolExecutor(max_workers=2) as callers:
                calls = [callers.submit(search, "Маяк") for _ in range(2)]
                self.assertEqual([call.result() for call in calls], [[("Маяк",)], [("Маяк",)]])
