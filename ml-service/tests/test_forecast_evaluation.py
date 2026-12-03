"""Fast evaluator checks: fake model responses, no credentials or server."""

from copy import deepcopy
from datetime import date, timedelta
import importlib.util
import io
import math
from pathlib import Path
import random
import sys
from types import SimpleNamespace
import unittest
from unittest.mock import patch


module_path = Path(__file__).resolve().parents[1] / "evaluate_forecast.py"
spec = importlib.util.spec_from_file_location("slabguard_forecast_evaluation", module_path)
evaluation = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = evaluation
spec.loader.exec_module(evaluation)


def fake_response(start=date(2026, 9, 21), end=date(2026, 9, 30), value=8.0, training_days=20):
    return {
        "forecast": [
            {"ds": (start + timedelta(days=i)).isoformat(), "yhat": value,
             "yhat_lower": 0.0, "yhat_upper": value + 2}
            for i in range((end - start).days + 1)
        ],
        "modelVersion": "prophet-v1", "daysUsedForTraining": training_days,
        "usedTemperatureRegressor": False,
    }


class ForecastEvaluationTests(unittest.TestCase):
    def test_seeded_scenarios_are_repeatable_and_do_not_reseed_global_random(self):
        state = random.getstate()
        scenarios = evaluation.generate_scenarios()
        self.assertEqual(scenarios, evaluation.generate_scenarios())
        self.assertEqual(random.getstate(), state)
        self.assertEqual([s.name for s in scenarios], ["Normal usage", "Weekly/growing usage", "Unexpected increase"])
        for scenario in scenarios:
            self.assertEqual(len(scenario.readings), 30)
            self.assertEqual(scenario.readings[0].day, date(2026, 9, 1))
            self.assertEqual(scenario.readings[-1].day, date(2026, 9, 30))
            self.assertTrue(all(math.isfinite(row.units) and row.units >= 0 for row in scenario.readings))

    def test_scenario_factors_and_unexpected_increase_start_only_in_hidden_days(self):
        normal, growing, unexpected = evaluation.generate_scenarios()
        self.assertEqual(normal.readings[:20], unexpected.readings[:20])
        for index in (0, 5, 19, 20, 29):
            base = normal.readings[index]
            factor = (1 + 0.01 * index) * (1.2 if base.day.weekday() >= 5 else 1)
            self.assertEqual(growing.readings[index].units, evaluation.round_units(base.units * factor))
        for original, raised in zip(normal.readings[20:], unexpected.readings[20:]):
            self.assertEqual(raised.units, evaluation.round_units(original.units * 1.5))

    def test_hidden_readings_never_enter_training_and_baseline_uses_only_last_seven_training_days(self):
        captured = []

        def forecaster(history, start, end):
            captured.append(deepcopy(history))
            self.assertEqual(len(history), 20)
            self.assertEqual(history[0]["ds"], "2026-09-01")
            self.assertEqual(history[-1]["ds"], "2026-09-20")
            self.assertEqual((start, end), (date(2026, 9, 21), date(2026, 9, 30)))
            self.assertTrue(all(point["temp"] is None for point in history))
            self.assertTrue(all(point["is_holiday"] == (date.fromisoformat(point["ds"]).weekday() >= 5) for point in history))
            return fake_response(start, end)

        for hidden_units in (100.0, 1000.0):
            readings = tuple(evaluation.DailyReading(date(2026, 9, 1) + timedelta(days=i),
                float(i + 1) if i < 20 else hidden_units) for i in range(30))
            result = evaluation.evaluate_scenario(evaluation.Scenario("Leak check", readings), forecaster)
            # Last seven training readings are 14..20, whose average is 17.
            self.assertTrue(all(row.simple_average == 17.0 for row in result.rows))
            self.assertEqual(result.simple_average.mae, hidden_units - 17.0)
            self.assertEqual(result.prophet.mae, hidden_units - 8.0)
        self.assertEqual(captured[0], captured[1])

    def test_metrics_use_absolute_daily_errors_and_separate_total_error(self):
        result = evaluation.calculate_metrics([10, 20], [8, 24])
        self.assertEqual(result.actual_total, 30)
        self.assertEqual(result.predicted_total, 32)
        self.assertEqual(result.mae, 3)
        self.assertEqual(result.total_absolute_error, 2)
        zero = evaluation.calculate_metrics([0, 0], [0, 0])
        self.assertEqual(zero.mae, 0)
        self.assertEqual(zero.total_absolute_error, 0)
        self.assertEqual(evaluation.calculate_metrics([0, 0], [1, 2]).mae, 1.5)

    def test_invalid_metric_inputs_are_rejected(self):
        for actual, predicted in [([], []), ([1], []), ([1], [float("nan")]),
                ([1], [float("inf")]), ([1], [-1]), ([1], [True]), ([1], ["1"]), ([-1], [1])]:
            with self.subTest(actual=actual, predicted=predicted):
                with self.assertRaises(ValueError):
                    evaluation.calculate_metrics(actual, predicted)

    def test_forecast_points_are_matched_by_date_even_if_provider_order_changes(self):
        response = fake_response()
        for index, point in enumerate(response["forecast"]):
            point["yhat"] = float(index)
        response["forecast"].reverse()
        dates = [date(2026, 9, 21) + timedelta(days=i) for i in range(10)]
        self.assertEqual(evaluation.validate_forecast(response, dates), list(range(10)))

    def test_invalid_forecast_shapes_dates_values_and_metadata_are_rejected(self):
        dates = [date(2026, 9, 21) + timedelta(days=i) for i in range(10)]
        bad = [None, [], {}, {**fake_response(), "forecast": None}]
        for change in [
            lambda r: r["forecast"].pop(),
            lambda r: r["forecast"].append(deepcopy(r["forecast"][0])),
            lambda r: r["forecast"].__setitem__(0, None),
            lambda r: r["forecast"].__setitem__(0, []),
            lambda r: r["forecast"][0].update(ds="2026-09-22"),
            lambda r: r["forecast"][0].update(ds="2026-10-01"),
            lambda r: r["forecast"][0].update(ds=None),
            lambda r: r["forecast"][0].update(yhat=float("nan")),
            lambda r: r["forecast"][0].update(yhat=float("inf")),
            lambda r: r["forecast"][0].update(yhat=-1),
            lambda r: r["forecast"][0].update(yhat="8"),
            lambda r: r["forecast"][0].update(yhat_lower=20),
            lambda r: r.update(modelVersion=""),
            lambda r: r.update(daysUsedForTraining=30),
            lambda r: r.update(usedTemperatureRegressor=True),
        ]:
            response = fake_response()
            change(response)
            bad.append(response)
        for response in bad:
            with self.subTest(response=response):
                with self.assertRaises(ValueError):
                    evaluation.validate_forecast(response, dates)

    def test_invalid_scenarios_do_not_call_the_model(self):
        normal = evaluation.generate_scenarios()[0]
        missing = evaluation.Scenario("Missing day", normal.readings[:-1])
        duplicate = evaluation.Scenario("Duplicate day", (normal.readings[0],) + normal.readings[:-1])
        invalid = evaluation.Scenario("Invalid units", (evaluation.DailyReading(date(2026, 9, 1), float("nan")),) + normal.readings[1:])
        for scenario in (missing, duplicate, invalid):
            with self.subTest(name=scenario.name):
                with self.assertRaises(ValueError):
                    evaluation.evaluate_scenario(scenario, lambda *_: self.fail("Must not call model"))

    def test_loader_disables_dotenv_and_passes_the_explicit_request_to_existing_function(self):
        captured = {}

        def request(**kwargs):
            captured.update(kwargs)
            return SimpleNamespace(**kwargs)

        def load(path):
            from dotenv import load_dotenv
            self.assertFalse(load_dotenv())
            self.assertEqual(Path(path), module_path.with_name("main.py"))
            return {"ForecastRequest": request, "forecast": lambda payload: SimpleNamespace(model_dump=lambda: fake_response(payload.forecast_start, payload.forecast_end))}

        with patch("dotenv.load_dotenv", side_effect=AssertionError("Real .env loader must never run")) as real_loader:
            with patch.object(evaluation.runpy, "run_path", side_effect=load):
                forecaster = evaluation.load_production_forecaster()
            real_loader.assert_not_called()
        history = [{"ds": "2026-09-20", "y": 2, "temp": None}]
        response = forecaster(history, date(2026, 9, 21), date(2026, 9, 30))
        self.assertIs(captured["history"], history)
        self.assertEqual(captured["days_to_forecast"], 10)
        self.assertEqual(response["modelVersion"], "prophet-v1")

    def test_report_contains_daily_comparisons_and_honest_units_based_summaries(self):
        output = io.StringIO()
        results = evaluation.run_evaluation(lambda history, start, end: fake_response(start, end), output)
        self.assertEqual(len(results), 3)
        report = output.getvalue()
        self.assertIn("not real household accuracy", report)
        self.assertIn("Seed: 42", report)
        self.assertEqual(report.count("2026-09-21"), 3)
        self.assertEqual(report.count("2026-09-30"), 3)
        self.assertEqual(report.count("Hidden 10-day simulated total:"), 3)
        self.assertIn("Daily MAE", report)
        self.assertIn("Total absolute error", report)
        self.assertRegex(report, r"2026-09-21\s+\d+\.\d{2}\s+8\.00\s+\d+\.\d{2}")
        self.assertNotRegex(report, r"\d+(?:\.\d+)?%")
        self.assertNotIn("winner", report.lower())

    def test_model_unavailable_returns_failure_without_success_or_substituted_scores(self):
        output, errors = io.StringIO(), io.StringIO()
        with patch.object(evaluation, "load_production_forecaster", side_effect=RuntimeError("Model unavailable")):
            self.assertEqual(evaluation.main(output, errors), 1)
        self.assertIn("Model unavailable", errors.getvalue())
        self.assertIn("Evaluation incomplete", errors.getvalue())
        self.assertNotIn("Evaluation complete.", output.getvalue())
        self.assertNotIn("Daily MAE", output.getvalue())

    def test_partial_run_failure_is_not_reported_as_complete(self):
        output, errors = io.StringIO(), io.StringIO()
        calls = 0

        def forecaster(history, start, end):
            nonlocal calls
            calls += 1
            if calls == 2:
                raise RuntimeError("Mock fitting failure")
            return fake_response(start, end)

        with patch.object(evaluation, "load_production_forecaster", return_value=forecaster):
            self.assertEqual(evaluation.main(output, errors), 1)
        self.assertEqual(calls, 2)
        self.assertIn("Evaluation incomplete", errors.getvalue())
        self.assertNotIn("Evaluation complete.", output.getvalue())

    def test_invalid_model_output_fails_instead_of_scoring_bad_predictions(self):
        output, errors = io.StringIO(), io.StringIO()
        with patch.object(evaluation, "load_production_forecaster", return_value=lambda *_: fake_response(value=float("nan"))):
            self.assertEqual(evaluation.main(output, errors), 1)
        self.assertIn("finite, non-negative", errors.getvalue())
        self.assertNotIn("Hidden 10-day simulated total:", output.getvalue())


class RollingForecastEvaluationTests(unittest.TestCase):
    def scenarios(self):
        return evaluation.generate_scenarios(total_days=evaluation.ROLLING_DAYS,
            start_date=evaluation.ROLLING_START_DATE, increase_start=60)

    def test_rolling_inputs_are_repeatable_and_increase_starts_after_first_training_window(self):
        normal, growing, unexpected = self.scenarios()
        self.assertEqual(self.scenarios(), self.scenarios())
        for scenario in (normal, growing, unexpected):
            self.assertEqual(len(scenario.readings), 90)
            self.assertEqual(scenario.readings[0].day, date(2026, 7, 3))
            self.assertEqual(scenario.readings[-1].day, date(2026, 9, 30))
        self.assertEqual(normal.readings[:60], unexpected.readings[:60])
        for base, changed in zip(normal.readings[60:], unexpected.readings[60:]):
            self.assertEqual(changed.units, evaluation.round_units(base.units * 1.5))

    def test_expanding_windows_train_only_on_past_and_score_each_hidden_day_once(self):
        start = evaluation.ROLLING_START_DATE
        readings = tuple(evaluation.DailyReading(start + timedelta(days=i), float(i + 1)) for i in range(90))
        requests = []

        def forecaster(history, first, last):
            requests.append(deepcopy(history))
            count = len(history)
            self.assertEqual(count, (60, 70, 80)[len(requests) - 1])
            self.assertEqual(first, start + timedelta(days=count))
            self.assertEqual(last, first + timedelta(days=9))
            self.assertTrue(all(date.fromisoformat(point["ds"]) < first for point in history))
            self.assertTrue(all(point["temp"] is None for point in history))
            return fake_response(first, last, value=history[-1]["y"], training_days=count)

        result = evaluation.evaluate_rolling_scenario(evaluation.Scenario("Known sequence", readings), forecaster)
        self.assertEqual(len(result.folds), 3)
        rows = [row for fold in result.folds for row in fold.rows]
        self.assertEqual([row.day for row in rows], [date(2026, 9, 1) + timedelta(days=i) for i in range(30)])
        self.assertEqual(len({row.day for row in rows}), 30)
        self.assertEqual([fold.rows[0].simple_average for fold in result.folds], [57, 67, 77])
        self.assertEqual(result.prophet.actual_total, 2265)
        self.assertEqual(result.prophet.predicted_total, 2100)
        self.assertEqual(result.prophet.mae, 5.5)
        self.assertEqual(result.prophet.total_absolute_error, 165)
        self.assertEqual(result.simple_average.mae, 8.5)
        self.assertEqual(result.simple_average.total_absolute_error, 255)
        # Previous hidden readings become past observations only in later folds.
        self.assertEqual([point["y"] for point in requests[1][60:70]], list(range(61, 71)))
        self.assertEqual([point["y"] for point in requests[2][70:80]], list(range(71, 81)))

    def test_changing_unseen_final_block_cannot_change_training_or_any_baseline(self):
        scenario = self.scenarios()[0]
        altered = evaluation.Scenario(scenario.name, scenario.readings[:80] + tuple(
            evaluation.DailyReading(row.day, row.units + 1000) for row in scenario.readings[80:]))
        requests = []

        def forecaster(history, first, last):
            requests.append(deepcopy(history))
            return fake_response(first, last, training_days=len(history))

        before = evaluation.evaluate_rolling_scenario(scenario, forecaster)
        after = evaluation.evaluate_rolling_scenario(altered, forecaster)
        self.assertEqual(requests[:3], requests[3:])
        self.assertEqual([row.simple_average for fold in before.folds for row in fold.rows],
                         [row.simple_average for fold in after.folds for row in fold.rows])
        self.assertEqual(before.folds[:2], after.folds[:2])
        self.assertGreater(after.folds[2].prophet.mae, before.folds[2].prophet.mae)

    def test_zero_usage_works_across_all_windows(self):
        readings = tuple(evaluation.DailyReading(evaluation.ROLLING_START_DATE + timedelta(days=i), 0) for i in range(90))
        result = evaluation.evaluate_rolling_scenario(evaluation.Scenario("Zero usage", readings),
            lambda history, first, last: fake_response(first, last, value=0, training_days=len(history)))
        self.assertEqual(result.prophet.mae, 0)
        self.assertEqual(result.simple_average.mae, 0)
        self.assertEqual(result.prophet.total_absolute_error, 0)

    def test_incomplete_or_duplicate_rolling_data_is_rejected_before_fitting(self):
        scenario = self.scenarios()[0]
        for readings in (scenario.readings[:-1], (scenario.readings[0],) + scenario.readings[:-1]):
            with self.subTest(length=len(readings)):
                with self.assertRaises(ValueError):
                    evaluation.evaluate_rolling_scenario(evaluation.Scenario("Invalid", readings),
                        lambda *_: self.fail("Must not fit invalid data"))

    def test_response_must_report_the_actual_training_window_length(self):
        with self.assertRaisesRegex(ValueError, "Expected 60 training days"):
            evaluation.evaluate_rolling_scenario(self.scenarios()[0],
                lambda history, first, last: fake_response(first, last))

    def test_rolling_report_has_nine_fits_and_separate_pooled_results_per_scenario(self):
        output = io.StringIO()
        lengths = []

        def forecaster(history, first, last):
            lengths.append(len(history))
            return fake_response(first, last, training_days=len(history))

        results = evaluation.run_rolling_evaluation(forecaster, output)
        self.assertEqual(lengths, [60, 70, 80] * 3)
        self.assertEqual(len(results), 3)
        report = output.getvalue()
        self.assertIn("90 days: 2026-07-03 to 2026-09-30", report)
        self.assertEqual(report.count("Combined results across 30 distinct hidden days:"), 3)
        for number, length in enumerate((60, 70, 80), 1):
            self.assertEqual(report.count(f"Fold {number}: training"), 3)
            self.assertEqual(report.count(f"({length} days)"), 3)
        self.assertIn("not real household accuracy", report)
        self.assertNotRegex(report, r"\d+(?:\.\d+)?%")
        self.assertNotIn("winner", report.lower())

    def test_main_selects_rolling_mode_and_preserves_default_mode(self):
        def forecaster(history, first, last):
            return fake_response(first, last, training_days=len(history))

        with patch.object(evaluation, "load_production_forecaster", return_value=forecaster):
            for rolling, count in ((False, 0), (True, 3)):
                output, errors = io.StringIO(), io.StringIO()
                self.assertEqual(evaluation.main(output, errors, rolling=rolling), 0)
                self.assertEqual(output.getvalue().count("Combined results across 30 distinct hidden days:"), count)
                self.assertEqual(errors.getvalue(), "")

    def test_rolling_fit_failure_does_not_claim_completion_or_substitute_fallback_scores(self):
        output, errors = io.StringIO(), io.StringIO()
        calls = 0

        def forecaster(history, first, last):
            nonlocal calls
            calls += 1
            if calls == 2:
                raise RuntimeError("Mock rolling fit failed")
            return fake_response(first, last, training_days=len(history))

        with patch.object(evaluation, "load_production_forecaster", return_value=forecaster):
            self.assertEqual(evaluation.main(output, errors, rolling=True), 1)
        self.assertEqual(calls, 2)
        self.assertIn("Evaluation incomplete", errors.getvalue())
        self.assertNotIn("Evaluation complete.", output.getvalue())
        self.assertNotIn("Combined results", output.getvalue())


if __name__ == "__main__":
    unittest.main()
