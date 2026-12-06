import json
import unittest
from unittest.mock import Mock

from engine import plan_turn


class MemoryContractTest(unittest.TestCase):
    def test_query_only_response_cannot_silently_skip_memory_stage(self):
        generate = Mock(return_value='{"query":"some question"}')
        with self.assertRaisesRegex(ValueError, "updates"):
            plan_turn("Заказчик ждёт смету", [], {"goal":"","constraints":[],"clarified":[]}, generate)
        generate.assert_called_once()

    def test_restoration_uses_new_agreement_regardless_of_wording(self):
        memory = {"goal": "Составить смету", "constraints": [], "clarified": []}
        generate = Mock(side_effect=['{"updates":{"constraints":["В евро"]}}',
                                     '{"query":"Стоимость работ в евро"}'])
        query, _, updated, _, _ = plan_turn("В рублях её никто не примет, принимают евро.",
                                            [], memory, generate)
        self.assertEqual(query, "Стоимость работ в евро")
        self.assertEqual(updated, {**memory, "constraints": ["В евро"]})
        self.assertEqual(json.loads(generate.call_args.args[1])["task_memory"], updated)
