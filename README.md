# Arbitrage Gold

Arbitrage Gold is a local trading dashboard for monitoring gold spot-futures and calendar-spread opportunities.

The current implementation focuses on 100 oz COMEX gold futures from MT5 MTS and spot `APX.AUP100`. It stores hourly history, builds fair-value curves, and visualizes edge, deviation, SD bands, z-score, and technical EMA signals.

## What It Does

- Fetches spot and futures prices from MetaTrader 5.
- Syncs H1 history on startup so the dashboard can recover after the computer has been offline.
- Tracks 100 oz futures basis against `APX.AUP100`.
- Calculates old fair, dynamic fair, carry fair, separate 90D fits, edge, SD bands, and z-score views.
- Shows technical spread timing with EMA13 and EMA33.
- Estimates gross and net return after swap and commission assumptions.
- Provides empty top-level workspaces for future products:
  - Gold - Silver
  - US Oil - UK Oil
  - C-Spread WTI

## Screens

- Spot Futures Arbitrage
- Calendar Spread
- Technical Moving Average
- Return Forecast
- Net Return Forecast
- Excel Rows

## Quick Start

1. Install Python 3.11 or newer.
2. Install MetaTrader 5 and log in to the broker account that exposes the configured symbols.
3. Install dependencies:

```powershell
.\scripts\Install-ArbitrageGold.ps1
```

4. Copy `.env.example` to `.env` and set your MT5 values:

```powershell
Copy-Item .env.example .env
notepad .env
```

5. Run the app:

```powershell
.\Start-ArbitrageGold.ps1
```

6. Open:

```text
http://127.0.0.1:8765
```

## Configuration

The app reads `config.json` by default. Start from `config.example.json` when adapting the project for another broker or symbol set.

Important sections:

- `mt5` - terminal path, history timeframe, cache behavior, and credential environment variable names.
- `spot` - spot symbol used as the basis reference.
- `contracts` - futures contracts, MT5 symbols, expiration dates, and chart colors.
- `fair_value` - old fair curve.
- `fair_value_market_fit` - dynamic fit defaults.
- `fair_value_cost_of_carry` - carry fair assumptions.
- `trading_costs` - swap, commission, contract size, and margin assumptions.

## Data And Secrets

Do not commit real trading data or credentials.

Ignored by default:

- `data/`
- MT5 history cache
- Excel workbooks
- server logs
- `.env`

Credentials should be provided with environment variables or a local `.env` file:

```powershell
MT5_LOGIN=your_login
MT5_PASSWORD=your_password
MT5_SERVER=your_server
MT5_PATH=C:\Program Files\MTS Capital MetaTrader 5\terminal64.exe
```

## Project Structure

```text
app.py                    Backend server, MT5 access, calculations, Excel output
config.json               Active local configuration
config.example.json       Shareable configuration template
requirements.txt          Python dependencies
Start-ArbitrageGold.ps1   Windows launcher
scripts/                  Install and validation helpers
static/index.html         Dashboard HTML
static/app.js             Frontend state and chart logic
static/styles.css         Dashboard styles
docs/                     Setup, architecture, roadmap, and extension notes
```

## Validate

Run:

```powershell
.\scripts\Validate-ArbitrageGold.ps1
```

This checks:

- Python syntax
- JavaScript syntax when Node.js is available
- JSON validity

## More Documentation

- `docs/SETUP.md`
- `docs/ARCHITECTURE.md`
- `docs/ROADMAP.md`
- `CONTRIBUTING.md`
- `SECURITY.md`

## Development Notes

- The app is designed as a local dashboard, not a hosted web service.
- Plotly is used for interactive charts.
- Chart.js is used for compact bar charts.
- The current backend is intentionally simple: a Python HTTP server with JSON endpoints.
- Historical data is rebuilt from MT5/cache and saved into ignored local files.

## License

MIT. See `LICENSE`.
