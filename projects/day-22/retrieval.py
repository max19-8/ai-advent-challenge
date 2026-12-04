"""Поиск по SQLite-индексу Дня 21."""

import sqlite3
import sys
from contextlib import closing
from pathlib import Path

import numpy as np

DAY21 = Path(__file__).resolve().parent.parent / "day-21"
sys.path.append(str(DAY21))
from embeddings import DIM, MODEL, PREFIX, REVISION, Encoder

QUERY_PREFIX = "query: "


class SearchIndex:
    def __init__(self, path, *, strategy="structural", encoder=None):
        path = Path(path).resolve()
        if not path.is_file():
            raise FileNotFoundError(f"Не найден индекс Дня 21: {path}")
        with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)) as db:
            metadata = dict(db.execute("SELECT key, value FROM metadata"))
            required = {
                "strategy": strategy,
                "model": MODEL,
                "revision": REVISION,
                "dimensions": str(DIM),
                "dtype": "float32-le",
                "pooling": "masked mean, L2",
                "passage_prefix": PREFIX,
                "query_prefix": QUERY_PREFIX,
            }
            for key, value in required.items():
                if metadata.get(key) != value:
                    raise ValueError(f"Несовместимый индекс Дня 21: {key}, ожидалось {value!r}")
            db.row_factory = sqlite3.Row
            self.chunks = []
            vectors = []
            for row in db.execute(
                "SELECT chunk_id, source, section, text, embedding FROM chunks ORDER BY chunk_id"
            ):
                chunk = dict(row)
                blob = chunk.pop("embedding")
                if len(blob) != DIM * 4:
                    raise ValueError(f"Неверный размер вектора {chunk['chunk_id']}")
                vectors.append(np.frombuffer(blob, dtype="<f4"))
                self.chunks.append(chunk)
        if not vectors:
            raise ValueError("Индекс Дня 21 пуст")
        self.vectors = np.stack(vectors)
        if not np.allclose(np.linalg.norm(self.vectors, axis=1), 1, atol=1e-5):
            raise ValueError("Индекс содержит некорректные или ненормализованные векторы")
        self.encoder = Encoder() if encoder is None else encoder

    def search(self, question, k=3):
        if not question.strip() or k < 1:
            raise ValueError("Для поиска нужны непустой вопрос и положительный k")
        query = self.encoder.encode([question], prefix=QUERY_PREFIX)[0]
        # Для L2-нормализованных векторов скалярное произведение равно косинусному сходству.
        scores = self.vectors @ query
        indices = np.argsort(-scores, kind="stable")[:k]
        return [{**self.chunks[i], "score": float(scores[i])} for i in indices]
