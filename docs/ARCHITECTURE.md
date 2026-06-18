# Architecture

Arbitrage Gold is a local single-process app:

```text
Browser
  |
  | HTTP + JSON
  v
Python ThreadingHTTPServer
  |
  | MT5 Python package
  v
MetaTrader 5 terminal
```

## Backend

`app.py` provides:

- static file serving
- JSON API endpoints
- MT5 spot/futures fetch
- MT5 history sync
- Excel workbook persistence
- fair value calculations
- trading cost calculations
- config updates

Important runtime files:

- `config.json`
- `data/*.xlsx`
- `data/mt5_h1_cache/*.csv`

The `data/` folder is ignored by Git.

## Frontend

`static/index.html` defines the dashboard layout.

`static/app.js` handles:

- state management
- API calls
- chart rendering
- contract symbol controls
- technical EMA controls
- workspace tabs

`static/styles.css` handles the dashboard theme.

## Charts

Plotly:

- Basis/Spread vs Fair Spread Curve
- Separate 90D Fit charts
- Technical Moving Average
- Calendar Spread - Theory Fair
- Calendar Spread SD Bands
- Calendar Spread Z-Score

Chart.js:

- edge bar charts

## Data Flow

1. `Sync H1` or startup sync fetches MT5 history.
2. History is cached under `data/mt5_h1_cache`.
3. The backend aligns spot and futures timestamps.
4. Rows are saved to the Excel workbook.
5. The frontend requests `/api/history`, `/api/config`, and analysis endpoints.
6. Charts are rendered from the returned rows and model values.

## Extension Points

Future workspaces are intentionally present but blank:

- Gold - Silver
- US Oil - UK Oil
- C-Spread WTI

The current recommended path is to reuse:

- config-driven symbols
- MT5 history cache
- common chart helpers
- return/edge calculation patterns

