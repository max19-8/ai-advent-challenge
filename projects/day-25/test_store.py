import tempfile
import unittest
from pathlib import Path

from store import Store


class StoreTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.path = Path(folder.name) / "conversation.sqlite"
        self.db = Store(self.path)
        self.addCleanup(self.db.close)
        self.memory = {"goal": "Подготовить видео", "constraints": ["Три предложения"], "clarified": []}
        self.result = {"sources": [{"chunk_id": "structural:1"}]}

    def test_persists_full_transcript_and_shows_only_recent_turns(self):
        for number in range(6):
            self.db.save("A", number, str(number), "ответ", self.memory, self.result)
        reopened = Store(self.path)
        self.addCleanup(reopened.close)
        version, recent, memory = reopened.load("A")
        self.assertEqual(version, 6)
        self.assertEqual([turn["user"] for turn in recent], ["2", "3", "4", "5"])
        self.assertEqual(memory, self.memory)
        self.assertEqual(len(reopened.history("A")), 6)
        self.assertEqual(reopened.history("A")[0]["result"], self.result)
        self.assertEqual(reopened.load("B"), (0, [], {"goal": "", "constraints": [], "clarified": []}))

    def test_concurrent_writer_cannot_overwrite_turn_or_memory(self):
        other = Store(self.path)
        self.addCleanup(other.close)
        version = other.load("A")[0]
        self.db.save("A", 0, "первый", "ответ", self.memory, self.result)
        with self.assertRaisesRegex(ValueError, "Другой процесс"):
            other.save("A", version, "устаревший", "ответ", dict(self.memory, goal="другая"), {})
        self.assertEqual(other.load("A")[2], self.memory)
        self.assertEqual(len(other.history("A")), 1)

    def test_failed_turn_rolls_back_working_memory(self):
        with self.assertRaises(TypeError):
            self.db.save("A", 0, "начало", "ответ", self.memory, {"bad": {1, 2}})
        self.assertEqual(self.db.load("A")[0], 0)
        self.assertEqual(self.db.task_memory.snapshot("A")["facts"], [])
