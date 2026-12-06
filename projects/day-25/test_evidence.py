import json
import unittest
from types import SimpleNamespace
from unittest.mock import Mock

from engine import original_quotes, previous_evidence


class EvidenceTests(unittest.TestCase):
    def test_only_whitespace_is_recovered_from_named_chunk(self):
        chunks = [{"label": "S1", "text": "Цена\n17 рублей."}]
        citations = [{"label": "S1", "quote": "Цена 17 рублей."},
                     {"label": "S1", "quote": "Цена 18 рублей."},
                     {"label": "S2", "quote": "Цена 17 рублей."}]
        saved = json.loads(original_quotes(json.dumps({"citations": citations}), chunks))
        self.assertEqual([c["quote"] for c in saved["citations"]],
                         ["Цена\n17 рублей.", "Цена 18 рублей.", "Цена 17 рублей."])

    def test_stale_evidence_is_not_reused(self):
        index = SimpleNamespace(chunks={"k": {"source": "doc", "text": "Новая версия"}}, vector=Mock())
        history = [{"result": {"status": "answered", "citations": [
            {"chunk_id": "k", "source": "doc", "exact": True, "quote": "Старая версия"}]}}]
        self.assertEqual(previous_evidence(index, history, "тема", [], 0.8), [])
        index.vector.search.assert_not_called()
