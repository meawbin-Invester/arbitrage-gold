# Setup

This project is intended to run locally on Windows because it depends on MetaTrader 5.

## 1. Install Python

Install Python 3.11 or newer.

Check:

```powershell
python --version
```

## 2. Create A Virtual Environment

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install --upgrade pip
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
```

## 3. Configure MT5

Copy the example environment file:

```powershell
Copy-Item .env.example .env
notepad .env
```

Set:

```text
MT5_LOGIN=...
MT5_PASSWORD=...
MT5_SERVER=...
MT5_PATH=...
```

The app can also use an already logged-in MT5 terminal when the broker terminal allows it.

## 4. Configure Symbols

Edit `config.json`.

The default setup uses:

- Spot: `APX.AUP100`
- Futures: `CMX.GCEQ6`, `CMX.GCEZ6`, `CMX.GCEG7`
- History timeframe: `H1`

When rolling to new futures contracts, update each contract's:

- `code`
- `label`
- `mt5_symbol`
- `expiration`
- `expiration_time`

The dashboard also supports symbol updates from the contract cards.

## 5. Run

```powershell
.\Start-ArbitrageGold.ps1
```

Open:

```text
http://127.0.0.1:8765
```

## 6. Common Issues

### MetaTrader5 package is not installed

Install dependencies in the same Python runtime used to run the app:

```powershell
python -m pip install -r requirements.txt
```

### MT5 init failed

Check:

- `MT5_PATH`
- `MT5_LOGIN`
- `MT5_PASSWORD`
- `MT5_SERVER`
- MT5 terminal is installed
- broker server name matches exactly

### Chart has gaps

Most charts intentionally preserve session gaps.

`Technical Moving Average` is the exception: it uses bar index spacing so weekend/holiday gaps are compressed.

