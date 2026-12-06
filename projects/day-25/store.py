"""Полный диалог и рабочая память задачи Дня 15 в одной транзакции SQLite."""

import json
import sqlite3
import sys
from importlib import import_module
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))
Memory = import_module("projects.day-15.memory").Memory


class Store:
    def __init__(self, path):
        self.task_memory = Memory(path)
        self.db = sqlite3.connect(path, timeout=10)
        self.db.row_factory = sqlite3.Row
        with self.db:
            self.db.execute("""
                CREATE TABLE IF NOT EXISTS turns(
                    session TEXT NOT NULL, number INTEGER NOT NULL,
                    user TEXT NOT NULL, assistant TEXT NOT NULL, result TEXT NOT NULL,
                    PRIMARY KEY(session, number))
            """)

    def close(self):
        self.db.close()

    def _memory(self, session):
        snapshot = self.task_memory.snapshot(session, connection=self.db)
        memory = {"goal": "", "constraints": [], "clarified": []}
        for fact in snapshot["facts"]:
            if fact["kind"] == "working" and fact["key"] in memory and fact["value"] is not None:
                memory[fact["key"]] = json.loads(fact["value"])
        return memory

    def load(self, session):
        with self.db:
            self.db.execute("BEGIN")
            rows = self.db.execute(
                "SELECT number, user, assistant FROM turns WHERE session=? ORDER BY number DESC LIMIT 4",
                (session,),
            ).fetchall()
            history = [{"user": row["user"], "assistant": row["assistant"]} for row in reversed(rows)]
            return rows[0]["number"] if rows else 0, history, self._memory(session)

    def history(self, session):
        rows = self.db.execute(
            "SELECT number, user, assistant, result FROM turns WHERE session=? ORDER BY number",
            (session,),
        )
        return [{**dict(row), "result": json.loads(row["result"])} for row in rows]

    def save(self, session, version, user, assistant, memory, result):
        with self.db:
            self.db.execute("BEGIN IMMEDIATE")
            current = self.db.execute(
                "SELECT COALESCE(MAX(number), 0) FROM turns WHERE session=?", (session,)
            ).fetchone()[0]
            if current != version:
                raise ValueError("Другой процесс уже ответил в этой сессии. Повторите вопрос.")
            previous = self._memory(session)
            changes = [{"kind": "working", "key": key, "value": json.dumps(memory[key], ensure_ascii=False)}
                       for key in previous if previous[key] != memory[key]]
            if changes:
                stamp = self.task_memory.arrive(session, user, connection=self.db)
                events = self.task_memory.apply(session, changes, stamp, connection=self.db)
                if "IGNORE_STALE" in events:
                    raise ValueError("Системное время старше текущей записи памяти. Проверьте часы.")
            self.db.execute("INSERT INTO turns(session,number,user,assistant,result) VALUES (?,?,?,?,?)",
                            (session, version + 1, user, assistant, json.dumps(result, ensure_ascii=False)))
