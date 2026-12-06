import unittest

from scenarios import FARES, SCENARIOS, goal_checks, hit


class ScenarioMetricsTests(unittest.TestCase):
    def test_total_duration_is_not_an_interval(self):
        probe = next(t["probe"] for t in SCENARIOS[0]["turns"] if t["text"] == "А с каким интервалом?")
        self.assertFalse(hit(probe, [{"source": FARES, "text": "Отчёт готов через 25 секунд."}]))
        self.assertTrue(hit(probe, [{"source": FARES, "text": "с интервалом\n5 секунд"}]))

    def test_labels_must_match_prices(self):
        scenario = SCENARIOS[0]
        memory = {"goal": "Видео о фоновом сборе цен", "constraints": ["Три предложения, учебные данные"]}
        result = {
            "status": "answered",
            "citations": [{"exact": True, "source": FARES, "quote": "минимум 17 600 ₽ и среднее 18 040 ₽"}],
            "answer": "В прогоне собирали учебные цены. Минимум — 17 600 ₽. В среднем билет стоил 18 040 ₽.",
        }
        self.assertTrue(goal_checks(scenario, memory, result)["answer_ok"])
        result["answer"] = "В прогоне собирали учебные цены. Минимум — 18 040 ₽. Среднее — 17 600 ₽."
        self.assertFalse(goal_checks(scenario, memory, result)["answer_ok"])
