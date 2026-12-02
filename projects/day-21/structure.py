"""Source ranges for splitting and for measuring both strategies against the same text."""

import ast
import re
from dataclasses import dataclass, field
from itertools import accumulate

HEADING = re.compile(r"^ {0,3}(#{1,6})\s+(.+)")
FENCE = re.compile(r"^ {0,3}(`{3,}|~{3,})")
BULLET = re.compile(r"^\s*(?:[-*+]|\d+[.)])\s+")
TABLE_RULE = re.compile(r"^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)*\|?\s*$")
SENTENCE_END = re.compile(r"""[.!?…]+[»”"')\]]*(?=\s|$)""")


@dataclass(frozen=True)
class Unit:
    kind: str
    start: int
    end: int


@dataclass
class Document:
    text: str
    blocks: list = field(default_factory=list)
    cuts: set = field(default_factory=set)
    units: list = field(default_factory=list)
    sections: list = field(default_factory=list)
    # Each entry records the enclosing range and the first character of body/data.
    functions: list = field(default_factory=list)
    tables: list = field(default_factory=list)
    headings: list = field(default_factory=list)

    def section_at(self, offset):
        while offset < len(self.text) and self.text[offset].isspace():
            offset += 1
        matches = [(b - a, name) for a, b, name in self.sections if a <= offset < b]
        return min(matches)[1] if matches else "Документ"

    def defects(self, start, end):
        broken = {unit.kind for unit in self.units
                  if unit.start < start < unit.end or unit.start < end < unit.end}
        context = set()
        for signature, body, stop in self.functions:
            if start > signature and max(start, body) < min(end, stop):
                context.add("missing_signature")
        for header, data, stop in self.tables:
            if start > header and max(start, data) < min(end, stop):
                context.add("missing_table_header")
        for heading, stop, body in self.headings:
            if start <= heading and stop <= end <= body:
                context.add("orphan_heading")
        return broken, context

    def make_blocks(self, starts):
        bounds = sorted({0, *starts, len(self.text)})
        self.blocks = list(zip(bounds, bounds[1:]))


def annotate_python(doc, lines, offsets):
    module = ast.parse(doc.text)

    def pos(line, byte_column):
        # AST columns count UTF-8 bytes, tokenizer offsets count Unicode characters.
        return offsets[line - 1] + len(lines[line - 1].encode()[:byte_column].decode())

    def first_line(node):
        nodes = [node, *getattr(node, "decorator_list", [])]
        return offsets[min(item.lineno for item in nodes) - 1]

    def visit(node, path):
        if isinstance(node, ast.stmt):
            doc.cuts.add(first_line(node))
        if isinstance(node, (ast.ClassDef, ast.FunctionDef, ast.AsyncFunctionDef)):
            path = (*path, node.name)
            first = first_line(node)
            stop = pos(node.end_lineno, node.end_col_offset)
            doc.sections.append((first, stop, ".".join(path)))
            if not isinstance(node, ast.ClassDef):
                doc.units.append(Unit("function", first, stop))
                body = node.body[0]
                doc.functions.append((pos(node.lineno, node.col_offset),
                                      pos(body.lineno, body.col_offset), stop))
        for child in ast.iter_child_nodes(node):
            visit(child, path)

    visit(module, ())
    doc.make_blocks(first_line(node) for node in module.body)


def mark_sentences(doc, left, right):
    part = doc.text[left:right]
    # Preserve offsets while shielding punctuation inside inline code.
    masked = re.sub(r"(`+).*?\1", lambda m: "x" * len(m[0]), part, flags=re.S)
    ends = [m.end() for m in SENTENCE_END.finditer(masked)]
    previous = 0
    for end in [*ends, len(part)]:
        fragment = part[previous:end]
        if fragment.strip():
            start = left + previous + len(fragment) - len(fragment.lstrip())
            stop = left + previous + len(fragment.rstrip())
            doc.units.append(Unit("sentence", start, stop))
            doc.cuts.add(stop)
        previous = end


def annotate_markdown(doc, lines, offsets):
    def is_table(row):
        return (row + 1 < len(lines) and "|" in lines[row]
                and TABLE_RULE.fullmatch(lines[row + 1]))

    starts = []
    headings = []
    heading_path = []
    pending_heading = None
    i = 0
    while i < len(lines):
        row = i
        line = lines[row]
        i += 1
        if not line.strip():
            continue
        left = offsets[row]
        heading = HEADING.match(line)
        if heading:
            level = len(heading[1])
            heading_path = [(n, name) for n, name in heading_path if n < level]
            heading_path.append((level, heading[2].strip()))
            headings.append((left, " / ".join(name for _, name in heading_path)))
            if pending_heading is None:
                starts.append(left)
            pending_heading = (left, left + len(line.rstrip()))
            continue

        if pending_heading:
            doc.headings.append((*pending_heading, left + len(line) - len(line.lstrip())))
            pending_heading = None
        else:
            starts.append(left)

        fence = FENCE.match(line)
        if fence:
            closer = re.compile(r"^ {0,3}" + re.escape(fence[1][0]) + "{"
                                + str(len(fence[1])) + r",}\s*$")
            while i < len(lines):
                i += 1
                if closer.fullmatch(lines[i-1]):
                    break
        elif is_table(row):
            i += 1
            while i < len(lines) and "|" in lines[i] and not HEADING.match(lines[i]):
                i += 1
            stop = offsets[i-1] + len(lines[i-1].rstrip())
            doc.units.append(Unit("table", left, stop))
            if row + 2 < i:
                doc.tables.append((left, offsets[row + 2], stop))
        elif BULLET.match(line):
            item = left + BULLET.match(line).end()
            while i < len(lines):
                bullet = BULLET.match(lines[i])
                if bullet:
                    mark_sentences(doc, item, offsets[i])
                    item = offsets[i] + bullet.end()
                elif not lines[i].strip():
                    following = i + 1
                    while following < len(lines) and not lines[following].strip():
                        following += 1
                    if following == len(lines) or not (BULLET.match(lines[following])
                                                       or lines[following][:1].isspace()):
                        break
                elif not lines[i][:1].isspace():
                    break
                i += 1
            stop = offsets[i-1] + len(lines[i-1].rstrip())
            doc.units.append(Unit("list", left, stop))
            mark_sentences(doc, item, stop)
        else:
            while i < len(lines) and lines[i].strip() and not (
                HEADING.match(lines[i]) or FENCE.match(lines[i]) or BULLET.match(lines[i])
                or is_table(i)
            ):
                i += 1
            mark_sentences(doc, left, offsets[i])
    for j, (left, name) in enumerate(headings):
        stop = headings[j + 1][0] if j + 1 < len(headings) else len(doc.text)
        doc.sections.append((left, stop, name))
    doc.make_blocks(starts)


def analyze(text, suffix):
    lines = text.splitlines(keepends=True)
    offsets = [0, *accumulate(map(len, lines))]
    doc = Document(text)
    if suffix == ".py":
        annotate_python(doc, lines, offsets)
    elif suffix == ".md":
        annotate_markdown(doc, lines, offsets)
    else:
        raise ValueError(f"Unsupported source format: {suffix}")
    return doc
