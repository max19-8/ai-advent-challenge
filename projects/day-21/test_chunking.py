"""Проверки диапазонов и границ без скачивания языковой модели."""

import unittest

from chunking import chunks


def char_ranges(text):
    return [(i, i + 1) for i in range(len(text))]


def pieces(text, suffix, strategy, content_limit):
    # В этом тестовом токенизаторе каждому символу соответствует один токен.
    spans = list(chunks(text, suffix, strategy, content_limit + 3,
                        lambda s: len(s) + 3, char_ranges))
    return [text[start:end] for start, end in spans]


class ChunkingTests(unittest.TestCase):
    def test_fixed_covers_original_text_exactly(self):
        source = "  α Привет 😀!\n\nПример  \n"
        parts = pieces(source, ".md", "fixed", 7)
        self.assertEqual("".join(parts), source)
        self.assertTrue(all(len(p) == 7 for p in parts[:-1]))
        self.assertTrue(0 < len(parts[-1]) <= 7)

    def test_heading_and_paragraph_move_together(self):
        first = "Первый абзац.\n\n"
        section = "## Раздел\n\nПричина и следствие.\n"
        self.assertEqual(pieces(first + section, ".md", "structural", len(section)),
                         [first, section])

    def test_complete_functions_stay_intact(self):
        first = "def первая():\n    return 'один'\n\n"
        second = "async def вторая():\n    return 'два'\n"
        self.assertEqual(pieces(first + second, ".py", "structural", len(second)),
                         [first, second])

    def test_oversized_table_and_long_word_are_covered(self):
        source = "| Число |\n| --- |\n" + "| 12345 |\n" * 15 + "\n" + "я" * 100
        parts = pieces(source, ".md", "structural", 28)
        self.assertEqual("".join(parts), source)
        self.assertTrue(all(0 < len(p) <= 28 for p in parts))
        self.assertTrue(parts[0].endswith("\n"))


if __name__ == "__main__":
    unittest.main()
