"""Два разбиения исходника на непрерывные диапазоны символов [start, end)."""

from bisect import bisect_right
import re

from structure import analyze


def _token_window(text, start, token_cuts, capacity, fits):
    """Приблизить конец по смещениям токенов, проверить точный размер с префиксом."""
    first = bisect_right(token_cuts, start)
    index = min(first + capacity - 1, len(token_cuts) - 1)
    while index >= first and not fits(token_cuts[index]):
        index -= 1
    while index + 1 < len(token_cuts) and fits(token_cuts[index + 1]):
        index += 1
    if index >= first:
        return token_cuts[index]

    # Редкий случай: часть токена после структурной границы токенизируется иначе.
    # Проверяем префиксы до ближайшей границы и сохраняем исходные символы.
    for end in range(token_cuts[first] - 1, start, -1):
        if fits(end):
            return end
    raise ValueError(f"Токенный бюджет недостаточен для символа на позиции {start}")


def _structural_end(start, limit, levels, fits):
    for positions in levels:
        index = bisect_right(positions, limit) - 1
        while index >= 0 and positions[index] > start:
            candidate = positions[index]
            if fits(candidate):
                return candidate
            index -= 1
    return limit


def chunks(text, suffix, strategy, budget, measure, offsets, document=None):
    """Вернуть без перекрытия весь исходник. measure учитывает служебные токены."""
    if strategy not in ("fixed", "structural"):
        raise ValueError(f"Неизвестная стратегия {strategy}")
    capacity = budget - measure("")
    if capacity < 1:
        raise ValueError("Бюджет должен вмещать текст вместе с префиксом и служебными токенами")
    if not text:
        return

    # Межтокенные пробелы сохраняются в предыдущем куске. Одинаковые смещения
    # встречаются при нормализации Unicode и не должны порождать пустые чанки.
    tokens = offsets(text)
    token_cuts = sorted({a for a, b in tokens if 0 < a < b} | {len(text)})
    levels = []
    if strategy == "structural":
        doc = document if document is not None else analyze(text, suffix)
        blocks = sorted({end for _, end in doc.blocks} | {len(text)})
        functions = sorted({unit.start for unit in doc.units if unit.kind == "function"})
        lines = [match.end() for match in re.finditer(r"\n", text)]
        levels = [blocks, functions, sorted(doc.cuts), lines]

    start = 0
    while start < len(text):
        def fits(end):
            return measure(text[start:end]) <= budget

        end = _token_window(text, start, token_cuts, capacity, fits)
        if levels and end < len(text):
            end = _structural_end(start, end, levels, fits)
        yield start, end
        start = end
