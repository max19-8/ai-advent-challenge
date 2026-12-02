"""Проверка формата индекса и связи текста с координатами без загрузки модели."""

from array import array
from contextlib import closing, redirect_stdout
from io import StringIO
from pathlib import Path
import sqlite3
import tempfile
import unittest

from main import corpus, write_index, example
from structure import analyze


class FixtureEncoder:
    # Only a fixture to exercise DB persistence, never used by the CLI.
    def measure(self, text):
        return 3 + (len(text) + 3) // 4

    def offsets(self, text):
        return [(i, min(i + 4, len(text))) for i in range(0, len(text), 4)]

    def encode(self, texts):
        return [array("f", [1.0, 0.0]) for _ in texts]


class StorageTest(unittest.TestCase):
    def test_build_and_reopen_both_indexes(self):
        docs = corpus()
        structures = {s: analyze(t, Path(s).suffix) for s, t in docs.items()}
        config = {"budget": 384, "dimensions": 2}
        with tempfile.TemporaryDirectory() as tmp, redirect_stdout(StringIO()):
            folder = Path(tmp)
            for strategy in ("fixed", "structural"):
                path = folder / f"{strategy}.sqlite"
                stats = write_index(path, strategy, docs, structures, FixtureEncoder(), config)
                self.assertGreater(stats["chunks"], len(docs))
                with closing(sqlite3.connect(path)) as db:
                    for source, text in docs.items():
                        records = db.execute("SELECT char_start, char_end, text, embedding FROM chunks "
                                             "WHERE source=? ORDER BY char_start", (source,))
                        parts = []
                        for start, end, part, blob in records:
                            self.assertEqual(text[start:end], part)
                            self.assertEqual(len(blob), 8)
                            parts.append(part)
                        self.assertEqual("".join(parts), text)
            src = "projects/day-20/hub.py"
            self.assertEqual(set(example(folder, src, docs[src])), {"fixed", "structural"})
