# Roadmap

## Near Term

- Make Carry Fair manual inputs editable from the UI.
- Add persistence for carry assumptions through a save endpoint.
- Add clearer import/export for `config.json`.
- Add UI for rolling futures contracts by month code.
- Add a first-run setup checklist.

## Future Workspaces

### Gold - Silver

Goal:

- Compare gold and silver relative value.
- Add ratio charts and spread-normalized views.

Expected inputs:

- Gold spot/futures symbols
- Silver spot/futures symbols
- Contract sizes
- margin and commission assumptions

### US Oil - UK Oil

Goal:

- Compare WTI vs Brent / UK Oil.
- Track crack/spread style opportunities.

Expected inputs:

- US Oil symbol
- UK Oil symbol
- futures expirations
- FX/currency assumptions if needed

### C-Spread WTI

Goal:

- Calendar spread dashboard for WTI.
- Focus on curve shape, roll yield, and front/back spread dislocations.

Expected inputs:

- WTI futures chain
- expiration calendar
- contract size
- carry and storage assumptions

## Engineering

- Split `app.py` into modules.
- Add unit tests for fair value and cost calculations.
- Add a typed config schema.
- Add import/export tools for broker symbol mappings.
- Add sample data mode for contributors who do not have MT5 access.

