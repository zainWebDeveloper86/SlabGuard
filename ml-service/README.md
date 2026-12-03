# SlabGuard forecasting service

## Existing working Windows environment

Open an Anaconda/Miniconda Prompt:

```bat
cd /d "D:\University Data\slabguard\ml-service"
conda activate slabguard-ml
python -m uvicorn main:app --reload --port 8000
```

Change the checkout path if needed. Leave this terminal running while using
predictions in the frontend. Stop this service with Ctrl+C before starting
another copy on port 8000.

PowerShell works when Conda activation is configured there. Activating the
environment selects Python and sets paths for native libraries used by Stan.
Calling the environment's Python executable directly without activation can
still fail to load those libraries. The project's local `venv` is a separate
environment and is not the setup verified here.

## Observed versions

These versions were read from the existing `slabguard-ml` environment on
2026-10-20. They are a diagnostic snapshot, not a complete environment lockfile
or a validated fresh-install recipe.

| Component | Version |
| --- | --- |
| Python | 3.11.16 |
| Prophet | 1.4.0 |
| CmdStanPy | 1.3.0 |
| NumPy | 2.4.6 |
| pandas | 3.0.5 |
| FastAPI | 0.141.1 |
| Uvicorn | 0.52.4 |
| Pydantic | 2.13.5 |
| python-dotenv | 1.2.3 |

`requirements.txt` currently pins older packages, including Prophet 1.1.6.
Installing it into this environment can replace working packages. Reconciling
the dependency manifest and testing a fresh environment is a separate task.

Confirm the selected Python and key versions without opening credential files:

```bat
python -c "import sys; from importlib.metadata import version; print(sys.executable); print('Prophet:', version('prophet')); print('CmdStanPy:', version('cmdstanpy'))"
```

## Forecast smoke tests

In a separate activated prompt, from the project root:

```bat
conda activate slabguard-ml
cd /d "D:\University Data\slabguard"
python -B -m unittest discover -s ml-service/tests -p test_forecast_smoke.py -v
```

These tests run the application's forecasting function with synthetic daily
readings, including actual Prophet fitting with and without temperature. They
also check the health function and insufficient-history response. Environment
file loading is disabled during the tests; they do not access the database,
read credentials, or require the web server to be running. Stan may create
temporary model-output files. No additional test packages are required.

The tests also cover explicit forecast ranges, missing dates, duplicate history
and preserving temperatures on known dates. These are function-level smoke tests, not an HTTP integration or forecasting
accuracy evaluation. Check the running service at `http://localhost:8000/health`;
then generate a prediction through the frontend and confirm `POST /forecast`
returns `200 OK` and the frontend identifies Prophet as the model.

## Synthetic forecast evaluation (terminal only)

From the project root, in the existing activated environment:

```bat
conda activate slabguard-ml
python -B ml-service/evaluate_forecast.py
```

This runs the existing Prophet function directly, without starting a server.
It creates 30 synthetic days in memory (1-30 September 2026, random seed 42).
Only the first 20 days enter training. The last 10 days are hidden from the
model and used to compare predictions with simulated consumption.

The three scenarios share the same simulated hourly base: normal usage;
weekly/growing usage (20% more on weekends and linear growth of 1% of the
initial base per day); and an unexpected 50% increase during the hidden days.
The hourly curve follows `backend/scripts/simulateIotData.js`; the uploader
itself is never executed. Temperature is unset in every training row.

Each scenario prints ten daily comparisons and two summaries: real Prophet
versus a simple average of the last seven training days. That average is an
evaluation benchmark, not the application's monthly-history fallback.

- **Daily MAE:** average absolute difference per day, in kWh (units).
- **Total absolute error:** difference between predicted and simulated
  consumption totals for the hidden ten days, in kWh.
- Values display two decimal places. Lower error is better; daily errors can
  cancel in a total, so examine both measures.

These are synthetic practice results, not measured household accuracy. The
report does not invent an accuracy percentage or require Prophet to beat the
simple average. Real hardware data must be evaluated separately. Fixed seeds
reproduce the inputs; model outputs can vary with native-engine/package versions.
The command exits unsuccessfully on model or response errors rather than
substituting successful-looking fallback scores.

No database, API uploads, credential files or report files are used. Production
forecasting code and settings stay unchanged. `.env` loading is disabled while loading the
existing service, as in the smoke tests. Prophet/Stan may use ordinary temporary
model-output files; `-B` prevents Python bytecode cache writes.

Run the fast evaluator tests without fitting Prophet:

```bat
python -B -m unittest discover -s ml-service/tests -p test_forecast_evaluation.py -v
```

Keep the real Prophet smoke-test command above as a separate regression check.
No new dependencies are needed.

### Repeated comparison with 90 practice days

In the activated `slabguard-ml` environment, from the project root:

```bat
python -B ml-service/evaluate_forecast.py --rolling
```

If your terminal is already inside `ml-service`, use:

```bat
python -B evaluate_forecast.py --rolling
```

The original command without `--rolling` still runs the 20-day training test.
Rolling mode uses 90 fixed synthetic days (3 July to 30 September 2026), seed 42,
and repeats the comparison for each of the same three scenarios:

| Round | Training days | Hidden days |
| --- | --- | --- |
| 1 | 3 July-31 August (60 days) | 1-10 September |
| 2 | 3 July-10 September (70 days) | 11-20 September |
| 3 | 3 July-20 September (80 days) | 21-30 September |

Each round fits the existing Prophet model afresh using only readings before
that round's hidden period. Earlier hidden readings become available as past
observations in later rounds. Its simple-average benchmark also uses only the
last seven training days for that round. No future temperature is supplied.

The unexpected-increase scenario rises by 50% after the first 60 days. The
first round cannot see this change in training; later rounds can learn from
the observations already received. No model settings are tuned for these cases.

Terminal output shows each round's dates and error summaries, followed by one
combined summary per scenario over 30 distinct hidden days. Combined MAE uses
all 30 daily errors, rather than counting any date twice. Total error still
allows positive and negative errors to cancel, so examine MAE too. No overall
accuracy percentage or automatic winner is declared. This remains a synthetic
practice test; production prediction behavior, database and UI stay unchanged.

## Selected-city weather in production predictions

The dashboard's saved Pakistani city now also supplies forecast temperatures.
On Generate/Refresh Prediction, Node fetches that city's daily mean temperature
for training dates and the requested prediction dates, using Pakistan time.
Historical reanalysis is used for older dates; the latest five past days use
archived forecast data. These are provider weather estimates, not household
temperature sensor measurements. Today's weather forecast extends at most
15 more days (16 dates including today).

Each location/date range is cached for ten minutes, with a five-second upstream
timeout. Missing values, unavailable ranges and dates beyond the weather horizon
remain missing. If at least 80% of training dates have temperatures, Prophet
uses temperature as a regressor and substitutes the training mean for missing
temperatures. Otherwise it predicts consumption without temperature. No selected
city means no temperature regressor; the monthly-history fallback is unchanged.

The optional Python request `temperatures` contains `{ ds, temp }` objects for
target dates. Future values never enter model fitting. Known training-date
temperatures take priority, followed by supplied target-date temperatures, then
the training mean. Non-finite temperatures and duplicate/out-of-range weather
dates are rejected. Old callers may omit this field.

Legacy `DailyUsage.avgTemp` values do not identify a city, so the prediction
engine deliberately ignores them and fetches selected-city weather in memory.
Nightly aggregation and existing stored records are unchanged; no migration,
backfill or report-file generation is needed. The forecast context stores the
selected location and supplied weather coverage. Changing/clearing the city
invalidates a saved daily forecast on retrieval; generate it again. The dashboard
also reloads its summary after a city change, without automatically fitting a model.

Restart both backend and Python service after this update. Select a city on the
dashboard, then use Refresh Prediction. Weather integration is a functionality
change, not proof of improved accuracy. The existing synthetic evaluations still
use `temp=None`; they do not measure this feature or real household accuracy.

Provider contracts: [Forecast API](https://open-meteo.com/en/docs) and
[Historical Weather API](https://open-meteo.com/en/docs/historical-weather-api).

## Calendar-month projection contract

The backend now sends `forecast_start` and `forecast_end` as Pakistan calendar
dates. Both must be present together. Python returns one forecast point for
every date in that inclusive range, even when history ends earlier or contains
gaps. The original `days_to_forecast`-only request still forecasts days after
the latest historical date for older clients.

For the calendar-month projection, the backend trains on at least ten complete
past days (`hoursLogged == 24`). Today's data and incomplete days are excluded
from training and measured daily totals. The backend uses complete recorded
days as actuals and estimates all other dates, including today, without adding
the same day twice. The prediction screen shows the target range and recorded
versus estimated coverage. The current day's partial consumption is not yet
used to adjust its full-day estimate.

This remains a calendar-month estimate, not the consumer's actual utility
reading cycle. Temperature is retained on known dates; unknown temperatures
use supplied selected-city weather when available, then the historical mean. The displayed
model score is a heuristic and must not be reported as measured accuracy.

## Interpreting terminal messages

- `Importing plotly failed` concerns optional interactive plots. This service
  returns forecast data and does not use those plots.
- `stan_backend` errors can hide the underlying native-engine initialization
  failure. Confirm the activated environment before changing packages.
- Successful model processing and `POST /forecast ... 200 OK` confirm that
  request completed. They do not establish prediction accuracy.
