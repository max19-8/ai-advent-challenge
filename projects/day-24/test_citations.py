import json
import unittest

from citations import respond

HITS = [
    {"source": "a.md", "section": "Среднее", "chunk_id": "a1", "text": "Среднее — 18040."},
    {"source": "b.md", "section": "Минимум", "chunk_id": "b1", "text": "Минимум — 17600."},
]


def evaluate(items):
    raw = json.dumps({"status": "answered", "answer": "Среднее — 18040.",
                      "clarification": "", "citations": items})
    return respond("Чему равно среднее?", HITS, lambda system, prompt: raw)


class CitationTests(unittest.TestCase):
    def test_one_resolved_source_for_two_verified_quotes(self):
        quote = {"label": "S1", "claim": "Среднее — 18040.", "quote": "Среднее — 18040."}
        result = evaluate([quote, quote])
        self.assertEqual(result["status"], "answered")
        self.assertEqual([s["chunk_id"] for s in result["sources"]], ["a1"])
        self.assertTrue(all(c["exact"] for c in result["citations"]))

    def test_wrong_label_wrong_chunk_or_changed_whitespace(self):
        for label, text in [("S9", "Среднее — 18040."), ("S2", "Среднее — 18040."),
                            ("S1", "Среднее  — 18040."), ("S1", "")]:
            with self.subTest(label=label, text=text):
                result = evaluate([{"label": label, "claim": "Среднее — 18040.", "quote": text}])
                self.assertEqual(result["status"], "invalid")
                self.assertEqual(result["citations"][0]["exact"], False)
                self.assertEqual(result["sources"], [])
                self.assertEqual(result["answer"], "")

    def test_abstention_requires_clarification(self):
        for clarification, status in [("Где описана причина?", "abstained"), ("", "invalid")]:
            raw = json.dumps({"status": "abstained", "answer": "Не знаю.",
                              "clarification": clarification, "citations": []})
            result = respond("Почему?", HITS, lambda system, prompt: raw)
            self.assertEqual(result["status"], status)

    def test_retains_invalid_json_for_audit(self):
        result = respond("Почему?", HITS, lambda system, prompt: "нет JSON")
        self.assertEqual(result["status"], "invalid")
        self.assertEqual(result["raw"], "нет JSON")


if __name__ == "__main__":
    unittest.main()
