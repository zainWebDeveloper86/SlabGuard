"""Offline holdout evaluation of the existing Prophet function on synthetic data."""

import argparse
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from datetime import date, timedelta
import math
from numbers import Real
from pathlib import Path
import random
import runpy
import sys
from typing import TextIO
from unittest.mock import patch


SEED = 42
START_DATE = date(2026, 9, 1)
TRAINING_DAYS = 20
HIDDEN_DAYS = 10
ROLLING_TRAINING_DAYS = (60, 70, 80)
ROLLING_DAYS = ROLLING_TRAINING_DAYS[-1] + HIDDEN_DAYS
ROLLING_START_DATE = START_DATE + timedelta(days=TRAINING_DAYS + HIDDEN_DAYS - ROLLING_DAYS)


@dataclass(frozen=True)
class DailyReading:
    day: date
    units: float


@dataclass(frozen=True)
class Scenario:
    name: str
    readings: tuple[DailyReading, ...]


@dataclass(frozen=True)
class Metrics:
    actual_total: float
    predicted_total: float
    mae: float
    total_absolute_error: float


@dataclass(frozen=True)
class ComparisonRow:
    day: date
    simulated_actual: float
    prophet: float
    simple_average: float


@dataclass(frozen=True)
class EvaluationResult:
    name: str
    rows: tuple[ComparisonRow, ...]
    model_version: str
    prophet: Metrics
    simple_average: Metrics


@dataclass(frozen=True)
class RollingEvaluationResult:
    name: str
    folds: tuple[EvaluationResult, ...]
    prophet: Metrics
    simple_average: Metrics


Forecaster = Callable[[list[dict], date, date], Mapping]


def round_units(value: float) -> float:
    # Match the simulator's Math.round for non-negative consumption.
    return math.floor(value * 100 + 0.5) / 100


def generate_scenarios(*, total_days: int = TRAINING_DAYS + HIDDEN_DAYS,
                       start_date: date = START_DATE, increase_start: int = TRAINING_DAYS) -> tuple[Scenario, ...]:
    """Same seeded hourly base in all cases, with explicit scenario factors."""
    rng = random.Random(SEED)
    normal, growing, unexpected = [], [], []
    for index in range(total_days):
        day = start_date + timedelta(days=index)
        hourly = []
        for hour in range(24):
            base = 0.3 + rng.random() * 0.3
            multiplier = 2.5 if 18 <= hour <= 22 else 1.3 if 9 <= hour <= 17 else 1
            noise = (rng.random() - 0.5) * 0.2
            hourly.append(max(0.1, round_units(base * multiplier + noise)))
        units = round_units(math.fsum(hourly))
        normal.append(DailyReading(day, units))
        growth = 1 + 0.01 * index  # Linear growth relative to the first day.
        weekend = 1.2 if day.weekday() >= 5 else 1
        growing.append(DailyReading(day, round_units(units * growth * weekend)))
        unexpected.append(DailyReading(day, round_units(units * (1.5 if index >= increase_start else 1))))
    return (
        Scenario("Normal usage", tuple(normal)),
        Scenario("Weekly/growing usage", tuple(growing)),
        Scenario("Unexpected increase", tuple(unexpected)),
    )


def validate_units(value: object) -> None:
    if isinstance(value, bool) or not isinstance(value, Real) or not math.isfinite(value) or value < 0:
        raise ValueError("Readings and predictions must be finite, non-negative numbers.")


def calculate_metrics(actual: Sequence[float], predicted: Sequence[float]) -> Metrics:
    if not actual or len(actual) != len(predicted):
        raise ValueError("Metrics require matching, non-empty actual and predicted readings.")
    for value in (*actual, *predicted):
        validate_units(value)
    actual_total, predicted_total = math.fsum(actual), math.fsum(predicted)
    return Metrics(
        actual_total=actual_total,
        predicted_total=predicted_total,
        mae=math.fsum(abs(a - p) for a, p in zip(actual, predicted)) / len(actual),
        total_absolute_error=abs(predicted_total - actual_total),
    )


def validate_forecast(response: Mapping, expected_dates: Sequence[date], training_days: int = TRAINING_DAYS) -> list[float]:
    if not isinstance(response, Mapping):
        raise ValueError("Prophet returned an invalid response.")
    points = response.get("forecast")
    if not isinstance(points, list) or len(points) != len(expected_dates):
        raise ValueError("Forecast must contain exactly one result for every hidden date.")
    if not isinstance(response.get("modelVersion"), str) or not response["modelVersion"].strip():
        raise ValueError("Forecast model version is missing.")
    if response.get("daysUsedForTraining") != training_days or response.get("usedTemperatureRegressor") is not False:
        raise ValueError(f"Expected {training_days} training days and no temperature regressor.")
    expected = {day.isoformat() for day in expected_dates}
    by_date = {}
    for point in points:
        if not isinstance(point, Mapping) or not isinstance(point.get("ds"), str):
            raise ValueError("Forecast contains an invalid daily result.")
        ds = point["ds"]
        if ds not in expected or ds in by_date:
            raise ValueError("Forecast contains a duplicate or unexpected date.")
        for field in ("yhat", "yhat_lower", "yhat_upper"):
            validate_units(point.get(field))
        if point["yhat_upper"] < point["yhat_lower"]:
            raise ValueError("Forecast contains an invalid uncertainty interval.")
        by_date[ds] = point["yhat"]
    return [by_date[day.isoformat()] for day in expected_dates]


def validate_readings(readings: Sequence[DailyReading], count: int, start_date: date) -> None:
    if len(readings) != count:
        raise ValueError(f"Scenario must contain exactly {count} consecutive daily readings.")
    for index, reading in enumerate(readings):
        if reading.day != start_date + timedelta(days=index):
            raise ValueError(f"Scenario dates must run consecutively from {start_date.isoformat()}.")
        validate_units(reading.units)


def evaluate_scenario(scenario: Scenario, forecaster: Forecaster, *,
                      training_days: int = TRAINING_DAYS, start_date: date = START_DATE) -> EvaluationResult:
    readings = scenario.readings
    validate_readings(readings, training_days + HIDDEN_DAYS, start_date)
    training, hidden = readings[:training_days], readings[training_days:]
    # Only these training rows cross the model boundary. Hidden usage is used
    # below for scoring; no future readings or temperatures enter the request.
    history = [
        {"ds": row.day.isoformat(), "y": row.units, "temp": None, "is_holiday": row.day.weekday() >= 5}
        for row in training
    ]
    baseline = round_units(math.fsum(row.units for row in training[-7:]) / 7)
    dates = [row.day for row in hidden]
    response = forecaster(history, dates[0], dates[-1])
    predicted = validate_forecast(response, dates, training_days)
    actual = [row.units for row in hidden]
    baseline_predictions = [baseline] * HIDDEN_DAYS
    return EvaluationResult(
        name=scenario.name,
        rows=tuple(ComparisonRow(day, y, p, baseline) for day, y, p in zip(dates, actual, predicted)),
        model_version=response["modelVersion"],
        prophet=calculate_metrics(actual, predicted),
        simple_average=calculate_metrics(actual, baseline_predictions),
    )


def evaluate_rolling_scenario(scenario: Scenario, forecaster: Forecaster) -> RollingEvaluationResult:
    """Expanding training history; each following ten-day block is scored once."""
    validate_readings(scenario.readings, ROLLING_DAYS, ROLLING_START_DATE)
    folds = tuple(
        evaluate_scenario(
            Scenario(scenario.name, scenario.readings[:training_days + HIDDEN_DAYS]), forecaster,
            training_days=training_days, start_date=ROLLING_START_DATE,
        )
        for training_days in ROLLING_TRAINING_DAYS
    )
    rows = [row for fold in folds for row in fold.rows]
    actual = [row.simulated_actual for row in rows]
    return RollingEvaluationResult(
        name=scenario.name, folds=folds,
        prophet=calculate_metrics(actual, [row.prophet for row in rows]),
        simple_average=calculate_metrics(actual, [row.simple_average for row in rows]),
    )


def load_production_forecaster() -> Forecaster:
    # Same credential-free loading approach as the existing smoke tests.
    # Do not import main directly: its normal startup reads .env.
    with patch("dotenv.load_dotenv", return_value=False):
        service = runpy.run_path(str(Path(__file__).with_name("main.py")))

    def predict(history: list[dict], start: date, end: date) -> Mapping:
        payload = service["ForecastRequest"](
            history=history, days_to_forecast=(end - start).days + 1,
            forecast_start=start, forecast_end=end,
        )
        return service["forecast"](payload).model_dump()

    return predict


def print_metrics(prophet: Metrics, simple_average: Metrics, output: TextIO) -> None:
    print("Method          Predicted total   Daily MAE   Total absolute error (kWh)", file=output)
    for name, metrics in (("Prophet", prophet), ("Simple average", simple_average)):
        print(f"{name:14}  {metrics.predicted_total:15.2f}  {metrics.mae:10.2f}  {metrics.total_absolute_error:19.2f}", file=output)


def print_result(result: EvaluationResult, output: TextIO) -> None:
    print("Date        Simulated actual  Prophet  Simple average (kWh)", file=output)
    for row in result.rows:
        print(f"{row.day.isoformat()}  {row.simulated_actual:16.2f}  {row.prophet:7.2f}  {row.simple_average:14.2f}", file=output)
    print(f"Model: {result.model_version}; temperature: not used", file=output)
    print(f"Hidden 10-day simulated total: {result.prophet.actual_total:.2f} kWh", file=output)
    print_metrics(result.prophet, result.simple_average, output)


def run_evaluation(forecaster: Forecaster, output: TextIO) -> list[EvaluationResult]:
    print("SlabGuard synthetic practice evaluation (not real household accuracy)", file=output)
    print(f"Seed: {SEED} | Training: 01-20 Sep 2026 | Hidden: 21-30 Sep 2026", file=output)
    print("Simple average: last 7 training days; separate from the monthly-history fallback.", file=output)
    print("MAE = average daily error in kWh. Lower error is better; no accuracy percentage is claimed.", file=output)
    results = []
    for scenario in generate_scenarios():
        print(f"\nScenario: {scenario.name} -- fitting the existing Prophet model...", file=output, flush=True)
        result = evaluate_scenario(scenario, forecaster)
        print_result(result, output)
        results.append(result)
    print("\nEvaluation complete. These simulated results do not establish real household accuracy.", file=output)
    return results


def run_rolling_evaluation(forecaster: Forecaster, output: TextIO) -> list[RollingEvaluationResult]:
    end_date = ROLLING_START_DATE + timedelta(days=ROLLING_DAYS - 1)
    print("SlabGuard rolling synthetic evaluation (not real household accuracy)", file=output)
    print(f"Seed: {SEED} | 90 days: {ROLLING_START_DATE} to {end_date}", file=output)
    print("Train on 60, 70, then 80 past days; predict the next 10 days each time.", file=output)
    print("Simple average: last 7 training days. Temperature: not used. Lower MAE is better.", file=output)
    results = []
    scenarios = generate_scenarios(total_days=ROLLING_DAYS, start_date=ROLLING_START_DATE,
                                   increase_start=ROLLING_TRAINING_DAYS[0])
    for scenario in scenarios:
        print(f"\nScenario: {scenario.name} -- fitting three expanding Prophet windows...", file=output, flush=True)
        result = evaluate_rolling_scenario(scenario, forecaster)
        for index, (training_days, fold) in enumerate(zip(ROLLING_TRAINING_DAYS, result.folds), 1):
            training_end = fold.rows[0].day - timedelta(days=1)
            print(f"\nFold {index}: training {ROLLING_START_DATE} to {training_end} ({training_days} days)", file=output)
            print(f"Hidden: {fold.rows[0].day} to {fold.rows[-1].day} | Model: {fold.model_version}", file=output)
            print(f"Simulated actual total: {fold.prophet.actual_total:.2f} kWh", file=output)
            print_metrics(fold.prophet, fold.simple_average, output)
        print("\nCombined results across 30 distinct hidden days:", file=output)
        print(f"Simulated actual total: {result.prophet.actual_total:.2f} kWh", file=output)
        print_metrics(result.prophet, result.simple_average, output)
        results.append(result)
    print("\nEvaluation complete. These simulated results do not establish real household accuracy.", file=output)
    return results


def main(output: TextIO | None = None, errors: TextIO | None = None, *, rolling: bool = False) -> int:
    output = sys.stdout if output is None else output
    errors = sys.stderr if errors is None else errors
    try:
        forecaster = load_production_forecaster()
        if rolling:
            run_rolling_evaluation(forecaster, output)
        else:
            run_evaluation(forecaster, output)
    except Exception as error:
        print(f"Evaluation failed: {error}", file=errors)
        print("Evaluation incomplete. Check the activated slabguard-ml environment; no fallback scores were substituted.", file=errors)
        return 1
    return 0


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Compare the existing Prophet model with a simple average on synthetic readings.")
    parser.add_argument("--rolling", action="store_true", help="Use 90 practice days with 60/70/80-day training windows instead of the original 20-day test.")
    options = parser.parse_args()
    raise SystemExit(main(rolling=options.rolling))
