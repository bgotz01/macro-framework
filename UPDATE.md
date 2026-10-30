# Data Update

```bash
bash scripts/import-data.sh            # yfinance → CSVs → databases
bash scripts/calculate-all-metrics.sh  # all derived metrics
```

Run from the repo root, in that order.

---

### After entering CPI / M2 / EPS on `/data-input`

Only the monthly half is affected, and it needs `--force` — a revised CPI or M2
value changes `Real-10Y`, `Real-3M` and `Real-Earnings-Yield-*` for every month
it touches, which the incremental default will not pick up:

```bash
bash scripts/calculate-monthly-metrics.sh --force
```

### Push to production (Neon)

```bash
python3 scripts/push-to-neon.py
```

---

### The two calculation sets

`calculate-all-metrics.sh` just runs these in order. Either is fine alone.

| Script | Computes | Depends on |
|--------|----------|------------|
| `calculate-market-metrics.sh` | Cyclical returns, volatility, SP500 + NDX moving averages, MA divergence / slope / streaks, MA percentiles | Yahoo Finance prices only |
| `calculate-monthly-metrics.sh` | Month-end bond yields, rolling EPS, PE ratios, real yields, yield curves, EYP, REY, percentiles, regime timeline | CPI, M2, EPS (hand-entered) + month-end prices |

Market metrics can't go stale from a `/data-input` entry, and no step in them
has a force mode — they recompute from the daily series every run. All four
force-capable steps are in the monthly set, which is why the gaps you see after
importing CPI and M2 are always on that side.

`calculate-monthly-metrics.sh` re-derives month-end bond yields as its first
step, so it is correct on its own without running the market script first.

### Flags

| Script | Flag | Effect |
|--------|------|--------|
| `import-data.sh` | `--skip-fetch` | Import CSVs already on disk, no download |
| `calculate-monthly-metrics.sh` | `--force` | Recalculate all history, not just recent months |
| any calculate script | `"postgresql://..."` | Target a specific DB (defaults to `DATABASE_URL` from `.env`) |

`--force` on `calculate-all-metrics.sh` is passed to the monthly half only.

Also: `bash scripts/calculate-stockdata-db.sh` for the secondary `stockdata`
DB, and `bash scripts/update-all.sh` to run everything against both DBs.

Details: `scripts/pg/PIPELINE.md`.
