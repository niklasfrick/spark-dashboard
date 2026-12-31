# Per-model retention

The token totals, request totals, latency means and percentiles, SLO goodput and average
tok/s of an engine are kept per model, so they outlast a restart of the engine and a
restart of the dashboard. They are stored at `<state-dir>/retention.json`, beside the
[dashboard configuration](./configuration-api.md), and written every ten seconds while
they change. Gauges and the current tok/s are live readings and are not kept.

## What belongs together

A model's figures are kept under its engine type, endpoint and model name together:

- The same model on two endpoints has two sets of figures.
- A model that returns to an endpoint after another one ran there picks its figures up
  again.
- Requests that an engine serves while the dashboard is down are counted when the
  dashboard returns, as long as the engine did not restart in between.

Each engine in the metrics snapshot carries `retained_since`, the moment its model's
figures began.

## Resetting

The **Requests** panel shows since when its model's figures count (*Since …*). Click it
to reset them. The same reset over HTTP:

```
DELETE /api/retention?engine_type=<type>&endpoint=<url>&model=<name>
```

`engine_type`, `endpoint` and `model` are the engine's own `engine_type`, `endpoint` and
`model.name` from the metrics snapshot, URL-encoded. Leave `model` out for an engine
that reports no model name. The answer is `204`, also when nothing was kept for that
model. A read-only instance answers `503`.

```bash
curl -X DELETE -G localhost:3000/api/retention \
  --data-urlencode engine_type=Vllm \
  --data-urlencode endpoint=http://127.0.0.1:8000 \
  --data-urlencode model=my-org/my-model
```

`retention.json` is the server's own versioned format. Deleting it while the dashboard
is stopped resets every model. `--demo` never writes it.
[ADR-0005](./adr/0005-cumulative-figures-are-retained-per-model.md) says what is and is
not counted.
