import json
from pathlib import Path
import sys
import unittest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from pipeline import SCHEMA, context_plan, generate_answer, grade

CASE = {"id": "day22-6", "question": "Какую сумму пересчитывали?",
        "facts": {"237 USD": ["237 долларов"]}, "sources": ["source.md"]}
HIT = {"chunk_id": "original", "source": "source.md", "section": "Прогон",
       "text": "Пересчитали 237 долларов."}


def count(messages):
    return sum(len(item["content"].split()) for item in messages)


class Backend:
    def __init__(self, *answers):
        self.answers = iter(answers)
        self.calls = []

    def generate(self, messages, schema, window):
        self.calls.append((messages, schema, window))
        return {"text": next(self.answers), "finish": "stop", "error": None}


def answer(quote):
    return json.dumps({"status": "answered", "answer": "237 долларов", "clarification": "",
                       "citations": [{"label": "S1", "claim": "Сумма в долларах", "quote": quote}]})


class PipelineTest(unittest.TestCase):
    def run_answer(self, backend, *, gate=False, strict=True, window=2048):
        return generate_answer(CASE, [HIT], gate=gate, strict=strict, window=window,
                               count=count, backend=backend)

    def test_strict_retries_with_error_and_same_context(self):
        backend = Backend(answer("Пересчитали 238 долларов."), answer(HIT["text"]))
        result = self.run_answer(backend)
        self.assertEqual(result["status"], "answered")
        self.assertEqual(result["retries"], 1)
        self.assertEqual(len(result["attempts"]), 2)
        first, second = backend.calls
        self.assertEqual(first[1], SCHEMA)
        self.assertEqual(first[0][1], second[0][1])
        self.assertIn("дословность цитаты", second[0][0]["content"])
        self.assertTrue(grade(CASE, result)["correct"])

    def test_plain_reports_invalid_without_repair(self):
        backend = Backend("это не JSON")
        result = self.run_answer(backend, strict=False)
        self.assertEqual(result["route"], "validation")
        self.assertEqual(result["retries"], 0)
        self.assertIsNone(backend.calls[0][1])

    def test_gate_and_budget_do_not_call_provider(self):
        backend = Backend()
        self.assertEqual(self.run_answer(backend, gate=True)["route"], "threshold")
        self.assertEqual(self.run_answer(backend, window=512)["route"], "context_overflow")
        self.assertEqual(backend.calls, [])

    def test_two_bad_answers_are_not_reported_as_refusal(self):
        backend = Backend("сломанный JSON", answer("не было в тексте"))
        result = self.run_answer(backend)
        self.assertEqual(result["status"], "invalid")
        self.assertEqual(result["answer"], "")
        self.assertEqual(result["retries"], 1)

    def test_compaction_keeps_real_substring_and_tracks_what_changed(self):
        noise = "детали " * 40
        full = {**HIT, "text": "\n".join([noise] * 20 + [HIT["text"]] + [noise] * 20)}
        plan = context_plan(CASE["question"], [full], count)
        self.assertLess(plan["compact_tokens"], plan["full_tokens"])
        self.assertIn(plan["compact"][0]["text"], full["text"])
        self.assertIn(HIT["text"], plan["compact"][0]["text"])
        self.assertEqual(plan["changes"], [{"chunk_id": "original", "action": "extract"}])

    def test_gate_refusal_and_rejected_response_count_separately_on_traps(self):
        trap = {"kind": "trap"}
        self.assertEqual(grade(trap, self.run_answer(Backend(), gate=True))["verdict"], "abstained")
        self.assertEqual(grade(trap, self.run_answer(Backend("broken", "broken")))["verdict"], "invalid")


if __name__ == "__main__":
    unittest.main()
