"""Разметка фактов для Дня 23. Эталоны используются только после поиска."""

import json
from pathlib import Path

DATASET = json.loads(Path(__file__).with_name("questions.json").read_text(encoding="utf-8"))
CASES = DATASET["control"]
CALIBRATION = DATASET["calibration"]


def normalize(text):
    return " ".join(text.casefold().split())


def grade(case, hits):
    """Ранг полезного чанка и полнота покрытия фактов во всём контексте."""
    evidence_by_rank = []
    covered = set()
    for hit in hits:
        found = []
        if hit["source"] in case["sources"]:
            text = normalize(hit["text"])
            for fact, quotes in case["facts"].items():
                if any(normalize(quote) in text for quote in quotes):
                    found.append(fact)
        evidence_by_rank.append(found)
        covered.update(found)

    missing = [fact for fact in case["facts"] if fact not in covered]
    first_rank = next((rank for rank, facts in enumerate(evidence_by_rank, 1) if facts), None)
    return {"hit": not missing, "junk": evidence_by_rank.count([]), "first_rank": first_rank,
            "evidence_by_rank": evidence_by_rank, "missing": missing}
