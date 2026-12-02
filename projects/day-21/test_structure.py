"""Regression checks for source-offset based structural comparison."""

import unittest

from structure import analyze


class SourceMetricsTest(unittest.TestCase):
    def test_python_offsets_and_nested_scope(self):
        text = "@decorator\nclass Пример:\n    async def считать(self):\n        return 'данные'\n"
        doc = analyze(text, ".py")
        body = text.index("return")
        self.assertEqual(doc.section_at(body), "Пример.считать")
        self.assertEqual(doc.defects(body, len(text)), ({"function"}, {"missing_signature"}))
        self.assertEqual(doc.defects(0, len(text)), (set(), set()))
        [unit] = doc.units
        self.assertEqual(text[unit.end - 1], "'")

    def test_markdown_structure_counts_and_fence(self):
        text = ("# Глава\n\n## Таблица\n\n| Имя | Цена |\n| --- | --- |\n| А | 10 |\n\n"
                "- Первый пункт.\n  Продолжение.\n- Ещё пункт.\n\n"
                "```python\n# Not a heading\nx = [1, 2]\n```\n")
        doc = analyze(text, ".md")
        self.assertEqual(doc.section_at(text.index("| А")), "Глава / Таблица")
        self.assertEqual(doc.defects(0, text.index("| Имя")), (set(), {"orphan_heading"}))
        self.assertEqual(doc.defects(text.index("| А"), len(text)), ({"table"}, {"missing_table_header"}))
        self.assertEqual(doc.defects(text.index("Первый") + 2, len(text))[0], {"list", "sentence"})
        self.assertNotIn("Not a heading", doc.section_at(text.index("x =")))
        self.assertEqual(doc.defects(0, len(text)), (set(), set()))
        self.assertEqual("".join(text[a:b] for a, b in doc.blocks), text)

    def test_whitespace_between_sentences_is_not_break(self):
        text = "Фраза один.\nФраза два! Код `obj. field` остаётся цел.\n"
        doc = analyze(text, ".md")
        between = text.index("\n")
        self.assertEqual(doc.defects(0, between)[0], set())
        self.assertEqual(doc.defects(between, len(text))[0], set())
        self.assertIn("sentence", doc.defects(0, text.index("field"))[0])

    def test_single_chunk_per_list_not_per_list_item(self):
        text = "1. первая строка\n   вторая строка\n\n2. второй пункт\n\nСледующий абзац\n"
        doc = analyze(text, ".md")
        self.assertEqual(len(doc.blocks), 2)
        self.assertEqual(doc.defects(0, text.index("2. "))[0], {"list"})


if __name__ == "__main__":
    unittest.main()
