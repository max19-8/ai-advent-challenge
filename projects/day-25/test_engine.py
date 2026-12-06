import json
import unittest
from unittest.mock import Mock, patch

from engine import MEMORY, day24, turn


class DialogueTests(unittest.TestCase):
    def setUp(self):
        self.store = Mock()
        self.store.history.return_value = []
        self.memory = {"goal": "Подготовить видео", "constraints": ["Три предложения"], "clarified": []}
        history = [{"user": str(i), "assistant": str(i)} for i in range(7)]
        self.store.load.return_value = (7, history, self.memory)
        self.hit = {"chunk_id": "new", "source": "prices.md", "section": "Сводка",
                    "text": "Минимум составил 17 600 рублей.", "cosine": 0.99}

    def test_rewrite_comparison_window_and_traceable_answer(self):
        user = "А какой минимум?"
        query = "Какой минимум цены в планировщике Дня 18?"
        def generate(system, prompt):
            payload = json.loads(prompt)
            self.assertEqual([h["user"] for h in payload["recent_turns"]], ["3", "4", "5", "6"])
            self.assertEqual(payload["task_memory"]["goal"], self.memory["goal"])
            if system == MEMORY:
                return json.dumps({"updates": {}})
            if "chunks" not in payload:
                return '```json\n' + json.dumps({"query": query}) + '\n```'
            self.assertEqual((payload["question"], payload["search_query"]), (user, query))
            return json.dumps(dict(status="answered", answer="17 600 рублей.", clarification="",
                              citations=[{"label": "S1", "claim": "Минимум",
                                          "quote": self.hit["text"]}]))
        with patch.object(day24, "retrieve", side_effect=[[], [self.hit]]) as retrieve:
            row = turn(self.store, "s", user, None, 0.85, generate, compare=True)
        self.assertEqual([c.args[1] for c in retrieve.call_args_list], [user, query])
        self.assertEqual(row["result"]["sources"][0]["chunk_id"], "new")
        self.assertEqual(row["memory"], self.memory)
        self.assertEqual(row["raw_hits"], [])
        self.store.save.assert_called_once()

    def test_unresolved_reference_asks_and_persists_without_inventing_query(self):
        with patch.object(day24, "retrieve") as retrieve:
            row = turn(self.store, "s", "А там?", None, 0.8, lambda system, _: json.dumps(
                {"updates": {"clarified": ["День 16"]}} if system == MEMORY else
                {"query": "", "clarification": "Какой сервер?"}))
        retrieve.assert_not_called()
        self.assertEqual(row["result"]["sources"], [])
        self.assertEqual(row["memory"]["clarified"], ["День 16"])
        self.assertEqual(self.store.save.call_args.args[3], "Какой сервер?")

    def test_null_or_omitted_unused_field_is_accepted(self):
        from engine import parse_rewrite
        for raw in ('{"query":"Текст","clarification":null}', '{"query":"Текст"}'):
            self.assertEqual(parse_rewrite(raw), ("Текст", ""))
        self.assertEqual(parse_rewrite('{"clarification":"О каком проекте?"}'),
                         ("", "О каком проекте?"))

    def test_malformed_rewrite_retries_only_rewrite(self):
        generate = Mock(side_effect=['{"updates":{}}', '{"query":[]}', '{"clarification":"Что именно?"}'])
        row = turn(self.store, "s", "А там?", None, .8, generate)
        self.assertEqual(row["result"]["route"], "clarification")
        self.assertEqual(len(row["planner_attempts"]), 2)
        self.assertIn("validation_error", json.loads(generate.call_args.args[1]))

    def test_two_malformed_rewrites_record_failure_without_search(self):
        generate = Mock(side_effect=['{"updates":{"goal":"Обзор"}}', '{}', 'bad'])
        with patch.object(day24, "retrieve") as retrieve:
            row = turn(self.store, "s", "А там?", None, .8, generate)
        retrieve.assert_not_called()
        self.assertEqual(row["result"]["status"], "invalid")
        self.assertEqual(row["memory"]["goal"], "Обзор")
        self.assertEqual([a["raw"] for a in row["planner_attempts"]], ['{}','bad'])
        self.store.save.assert_called_once()


if __name__ == "__main__":
    unittest.main()
