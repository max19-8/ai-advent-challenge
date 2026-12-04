"""Векторный поиск, порог cosine и объединение с BM25 по рангам."""

import re
import sqlite3
import sys
from functools import lru_cache
from pathlib import Path

DAY22 = Path(__file__).resolve().parents[1] / "day-22"
sys.path.append(str(DAY22))
from retrieval import SearchIndex

RRF_K = 60
# Внутренние точки и дефисы сохраняют версии и коды; точка в конце фразы исчезает.
TOKEN = re.compile(r"\w+(?:[.-]\w+)*", re.UNICODE)


class Index:
    def __init__(self, path, strategy, *, encoder=None):
        self.vector = SearchIndex(path, strategy=strategy, encoder=encoder)
        self._rank_vector = lru_cache(maxsize=32)(self.vector.search)
        self.chunks = {c["chunk_id"]: c for c in self.vector.chunks}
        self.lexical = sqlite3.connect(":memory:")
        try:
            self.lexical.execute(
                """CREATE VIRTUAL TABLE docs USING fts5(
                       body, tokenize="unicode61 tokenchars '_-.'"
                   )"""
            )
            # rowid начинается с единицы и соответствует порядку self.vector.chunks.
            self.lexical.executemany("INSERT INTO docs(body) VALUES (?)", (
                (" ".join(TOKEN.findall(chunk["text"])),) for chunk in self.vector.chunks
            ))
        except sqlite3.Error:
            self.close()
            raise

    def close(self):
        self.lexical.close()

    def _rank_lexical(self, query, limit):
        terms = dict.fromkeys(TOKEN.findall(query.lower()))
        if not terms:
            return []
        expression = " OR ".join(f'"{term}"' for term in terms)
        rows = self.lexical.execute(
            "SELECT rowid, rank FROM docs WHERE docs MATCH ? ORDER BY rank, rowid LIMIT ?",
            (expression, limit),
        )
        # FTS5 rank по умолчанию равен bm25(): более низкое число означает лучшее совпадение.
        return [(self.vector.chunks[rowid - 1]["chunk_id"], score) for rowid, score in rows]

    def search(self, query, mode, before, after, threshold):
        if mode not in {"vector", "filter", "hybrid"}:
            raise ValueError(f"Неизвестный режим поиска: {mode}")
        if not 1 <= after <= before:
            raise ValueError("Нужно 1 ≤ top-K после отбора ≤ top-K кандидатов")
        if not -1 <= threshold <= 1:
            raise ValueError("Порог cosine должен быть в пределах [-1, 1]")
        vector = self._rank_vector(query, before)
        vector_ranks = {h["chunk_id"]: (rank, h["score"]) for rank, h in enumerate(vector, 1)}
        lexical = self._rank_lexical(query, before) if mode == "hybrid" else []
        lexical_ranks = {key: (rank, score) for rank, (key, score) in enumerate(lexical, 1)}

        candidates = []
        for key in dict.fromkeys([*vector_ranks, *lexical_ranks]):
            chunk = self.chunks[key]
            vrank, cosine = vector_ranks.get(key, (None, None))
            lrank, bm25 = lexical_ranks.get(key, (None, None))
            rrf = None
            if mode == "hybrid":
                rrf = sum(1 / (RRF_K + rank) for rank in (vrank, lrank) if rank is not None)
            candidates.append({"chunk_id": key, "source": chunk["source"], "section": chunk["section"],
                               "cosine": cosine, "vector_rank": vrank, "bm25": bm25,
                               "lexical_rank": lrank, "rrf": rrf})

        if mode == "hybrid":
            candidates.sort(key=lambda c: (-c["rrf"], c["chunk_id"]))
        hits = []
        for item in candidates:
            if mode == "filter" and item["cosine"] < threshold:
                item["decision"] = "below_threshold"
            elif len(hits) == after:
                item["decision"] = "outside_top_k"
            else:
                item["decision"] = "kept"
                score = item["rrf"] if mode == "hybrid" else item["cosine"]
                hits.append({**self.chunks[item["chunk_id"]], "score": score})
        return hits, candidates
