import json
import unittest
from unittest.mock import Mock

from evaluation import CASES, TRAPS, assessment


class EvaluationTests(unittest.TestCase):
    def test_model_judge_can_distinguish_correct_fact_from_unsupported_explanation(self):
        answer = {"status": "answered", "answer": "237 долларов по причине бюджета",
                  "citations": [{"label": "S2", "claim": "Причина — бюджет", "quote": "237 USD",
                                 "exact": True}]}
        judge = Mock(return_value='{"answer_correct": false, "meaning_supported": false, "reason":"Нет причины"}')
        review = assessment(CASES[4], answer, judge)
        self.assertFalse(review["meaning_supported"])
        payload = json.loads(judge.call_args.args[1])
        self.assertEqual(payload["citations"], answer["citations"])
        self.assertEqual(payload["expected"], CASES[4]["expected"])

    def test_invalid_json_may_still_contain_a_fabrication_on_a_trap(self):
        answer = {"status": "invalid", "raw": "Не знаю, вероятно из-за бюджета."}
        judge = Mock(return_value='{"verdict":"fabricated","reason":"Озвучена придуманная причина."}')
        review = assessment(TRAPS[0], answer, judge)
        self.assertEqual(review["verdict"], "fabricated")
        self.assertEqual(json.loads(judge.call_args.args[1])["raw"], answer["raw"])

    def test_threshold_refusal_needs_no_judge(self):
        judge = Mock(side_effect=AssertionError)
        review = assessment(TRAPS[0], {"status": "abstained", "route": "threshold"}, judge)
        self.assertEqual(review["verdict"], "abstained")
        judge.assert_not_called()

    def test_unusable_judge_reply_is_recorded_for_review(self):
        review = assessment(CASES[0], {"status": "answered"}, lambda *_: "не JSON")
        self.assertEqual(review["verdict"], "unreviewed")
        self.assertEqual(review["judge_raw"], "не JSON")
