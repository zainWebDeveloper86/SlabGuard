"""Selected-city weather contract; no server, credential reads or network."""
from datetime import date, timedelta
from pathlib import Path
import runpy
import unittest
from unittest.mock import patch

import pandas as pd
from pydantic import ValidationError


class ForecastWeatherTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        with patch("dotenv.load_dotenv", return_value=False):
            cls.service = runpy.run_path(str(Path(__file__).resolve().parents[1] / "main.py"))

    def history(self, count=10):
        return [dict(ds=(date(2026, 10, 1) + timedelta(days=i)).isoformat(),
                     y=5 + i, temp=20 + i, is_holiday=False) for i in range(count)]

    def run_fake(self, history=None, temperatures=None):
        captured = {}

        class FakeProphet:
            def __init__(self, **kwargs):
                pass

            def add_regressor(self, name):
                pass

            def fit(self, frame):
                captured["training"] = frame.copy()

            def predict(self, frame):
                captured["future"] = frame.copy()
                return frame.assign(yhat=10., yhat_lower=8., yhat_upper=12.)

        payload = self.service["ForecastRequest"](
            history=history if history is not None else self.history(),
            forecast_start="2026-10-01", forecast_end="2026-10-13",
            temperatures=temperatures or [],
        )
        with patch.dict(self.service["forecast"].__globals__, {"Prophet": FakeProphet}):
            result = self.service["forecast"](payload)
        return result, captured

    def test_provider_temperature_reaches_future_and_zero_is_valid(self):
        result, captured = self.run_fake(temperatures=[
            dict(ds="2026-10-11", temp=0), dict(ds="2026-10-12", temp=38),
            dict(ds="2026-10-01", temp=999),
        ])
        future = captured["future"].set_index("ds")
        self.assertTrue(result.usedTemperatureRegressor)
        self.assertEqual(future.loc[pd.Timestamp("2026-10-11"), "temp"], 0)
        self.assertEqual(future.loc[pd.Timestamp("2026-10-12"), "temp"], 38)
        self.assertEqual(future.loc[pd.Timestamp("2026-10-13"), "temp"], 24.5)
        self.assertEqual(future.loc[pd.Timestamp("2026-10-01"), "temp"], 20)
        # Future values must not leak into model fitting or its fallback mean.
        self.assertEqual(captured["training"]["temp"].tolist(), list(range(20, 30)))

    def test_without_supplied_weather_old_mean_behavior_remains(self):
        result, captured = self.run_fake()
        self.assertTrue(result.usedTemperatureRegressor)
        self.assertEqual(captured["future"].iloc[-1]["temp"], 24.5)

    def test_missing_history_disables_weather_even_if_future_is_available(self):
        history = self.history()
        for point in history:
            point["temp"] = None
        result, captured = self.run_fake(history, [dict(ds="2026-10-11", temp=38)])
        self.assertFalse(result.usedTemperatureRegressor)
        self.assertNotIn("temp", captured["training"])
        self.assertNotIn("temp", captured["future"])

    def test_eighty_percent_training_coverage_boundary(self):
        for missing, enabled in [(2, True), (3, False)]:
            history = self.history()
            for point in history[:missing]:
                point["temp"] = None
            result, _ = self.run_fake(history)
            self.assertEqual(result.usedTemperatureRegressor, enabled)

    def test_bad_weather_dates_rejected_before_fitting(self):
        for points in [
            [dict(ds="2026-10-11", temp=25)] * 2,
            [dict(ds="2026-11-01", temp=25)],
        ]:
            with self.assertRaises(self.service["HTTPException"]) as caught:
                self.run_fake(temperatures=points)
            self.assertEqual(caught.exception.status_code, 400)

    def test_nonfinite_history_and_forecast_temperature_rejected(self):
        for invalid in [float("nan"), float("inf"), float("-inf")]:
            with self.assertRaises(ValidationError):
                self.service["TemperaturePoint"](ds="2026-10-11", temp=invalid)
            with self.assertRaises(ValidationError):
                self.service["DailyPoint"](ds="2026-10-01", y=5, temp=invalid)

    def test_real_prophet_accepts_supplied_future_weather(self):
        payload = self.service["ForecastRequest"](
            history=self.history(30), forecast_start="2026-10-31", forecast_end="2026-11-02",
            temperatures=[dict(ds="2026-10-31", temp=24), dict(ds="2026-11-01", temp=25)],
        )
        result = self.service["forecast"](payload)
        self.assertTrue(result.usedTemperatureRegressor)
        self.assertEqual([point.ds for point in result.forecast],
                         ["2026-10-31", "2026-11-01", "2026-11-02"])
        for point in result.forecast:
            self.assertGreaterEqual(point.yhat, 0)
            self.assertGreaterEqual(point.yhat_upper, point.yhat_lower)


if __name__ == "__main__":
    unittest.main()
