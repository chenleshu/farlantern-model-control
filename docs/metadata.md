# Metadata endpoints and imports

Use the URL of an existing, authorized read-only service. The plugin sends only GET requests to documented routes and never follows redirects. All endpoint payloads are bounded. Unknown keys at the telemetry contract boundary cause rejection.

## Engine sample

`GET /engine-monitor/local/v1` returns protocol version 1. `observedAt` is Unix time in milliseconds. Allowed engine states are online, loading and offline. The allowed sample fields are shown below. Optional arrays represent distinct facts and an empty array can be authoritative. Unsupported and unavailable capabilities should be omitted. Counts are nonnegative integers, memory is in bytes, utilization is in percent, and throughput covers generation only.

```json
{
  "version": 1,
  "observedAt": 1782300000000,
  "engineVersion": "1.2.3",
  "state": "online",
  "installed": ["Demo Model"],
  "loaded": ["Demo Model"],
  "published": ["Demo Model"],
  "running": 1,
  "queued": 0,
  "outputTokensPerSecond": 52.1,
  "gpuMemoryBytes": 1073741824,
  "cpuPercent": 13,
  "ramPercent": 53,
  "gpuPercent": 65
}
```

## Cloud use

An account import appears under **Account totals** when the selected period includes its records. Add a host feed only when your source explicitly attributes measurements to that host. FarLantern does not infer host attribution from account totals. Setup does not require a particular billing tracker or collector.

`GET /engine-monitor/cloud/v1` returns `{"version":1,"batches":[...]}` with at most 10 normalized batches. The same batch, or an array of batches, can be pasted into Settings. A batch can contain up to 600 records and each manual import can contain up to 48,000 characters.

```json
{
  "version": 1,
  "source": "Demo usage export",
  "scope": "account",
  "scopeId": "demo-account",
  "scopeLabel": "Demo Shared Account",
  "observedAt": "2026-06-24T11:00:00Z",
  "authority": "primary",
  "zone": "Asia/Shanghai",
  "coverage": {
    "from": "2026-06-24T10:00:00Z",
    "to": "2026-06-24T11:00:00Z",
    "completeness": "partial"
  },
  "rows": [
    {
      "id": "event-42",
      "provider": "Demo Cloud",
      "model": "Demo Chat",
      "at": "2026-06-24T10:30:00Z",
      "kind": "measured",
      "unit": "tokens",
      "value": 38
    }
  ]
}
```

- `scopeId` must match the host ID displayed in the host editor for host batches. Give shared accounts a stable private alias, and keep it the same in all imports and feeds. For account batches, an optional `scopeLabel` supplies a display alias. Use a separate alias for each distinct billing boundary. A local alias is sufficient. FarLantern does not request real account identifiers.
- `source` names the producer. Mark the authoritative feed for a given provider/model/metric as `primary`; other copies are `secondary`. For a period and metric, one source is selected. Requests with the same provider and stable ID, but claimed by different hosts or models, are excluded from host attribution. A source that only supplies aggregated data must supply disjoint buckets or refreshed snapshots of the same counter.
- `at` and optional `end` form the start and exclusive end of an interval. The time must include a UTC offset. Local calendar days and months are measured through the current observation; overlapping buckets are not added together. Cross-boundary buckets are included only when the whole interval fits. A source with unknown zone is excluded and counted separately.
- Supported kinds are `measured`, `estimated`, `billed`, `quota`. Use `tokens` for integer combined token counts, an ISO currency for money, and a meaningful unit for quota. An omitted value means missing or incomplete measurement. A numeric zero means the source measured zero. An estimated price is never a billed charge. Billing adjustments may be negative. Quota is a latest snapshot and may supply its expiry as `end`.
- Connection and speed belong to measured host request events with a stable `requestId`. `speed` is optional and the three timings are independent. Supply total elapsed time only when measured end to end and generation speed only when the source measured generation separately.
- The cloud connector's last synchronization timestamp tracks the metadata feed. Request connection reflects the latest observed outcome and its own timestamp.

## Host reachability and resource sample

`GET /engine-monitor/links/v1` returns `version: 1` and separate `tailscale` and `orca` observations. Each observation contains a `state` of `online`, `offline`, `unreachable` or `unknown`, optionally `at` (Unix milliseconds) and `reason` (`unavailable` or `timeout`). The viewer marks old observations stale. Optional `resources` carries a source name, sample time `at`, and available `cpu`, `ram`, `gpu` percentages or `gpuMemory` in bytes. An optional `maintenance` interval has Unix millisecond `from` and `to` fields. For engine samples, optional `outputRateKind` can be `window`, `recent`, or `lifetime`. Omit missing facts to preserve uncertainty.
