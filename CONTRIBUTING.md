# Contributing

Thanks for wanting to improve Arbitrage Gold.

## Local Development

1. Fork or clone the repo.
2. Create a virtual environment.
3. Install dependencies:

```powershell
python -m pip install -r requirements.txt
```

4. Copy `.env.example` to `.env`.
5. Edit `config.json` for your broker symbols.
6. Run:

```powershell
.\Start-ArbitrageGold.ps1
```

## What Not To Commit

Do not commit:

- `.env`
- `data/`
- Excel files
- MT5 cache CSV files
- logs
- broker login details
- account IDs

## Code Style

- Keep frontend changes scoped to `static/`.
- Keep backend calculations explicit and easy to audit.
- Prefer small functions over hidden magic.
- Add comments only when the calculation is not obvious.

## Pull Request Checklist

- The app starts locally.
- No credentials or private data are included.
- `python -m py_compile app.py` passes.
- `node --check static/app.js` passes if Node is available.
- README/docs are updated when behavior changes.

