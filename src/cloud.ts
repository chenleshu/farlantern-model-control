import { count, key, label, number, only, record } from './domain.ts'

export const kinds = ['measured', 'estimated', 'billed', 'quota'] as const
export type Kind = typeof kinds[number]
export type Speed = { ttftMs?: number; outputTps?: number; totalMs?: number }
type UsageRow = {
  id: string; provider: string; model: string; at: number; end?: number; kind: Kind
  value?: number; unit: string; requestId?: string; outcome?: 'ok' | 'error'; speed?: Speed
}
type Coverage = { from: number; to: number; completeness: 'partial' | 'complete' }
export type Batch = {
  version: 1; source: string; scope: 'host' | 'account'; scopeId: string; scopeLabel?: string; observedAt: number
  authority: 'primary' | 'secondary'; zone: string; coverage?: Coverage; rows: UsageRow[]
}
export type Period = 'today' | 'month'
export type Amount = { value?: number; partial: boolean; source: string; from?: number; to: number; syncedAt: number }
export type CloudSeries = {
  scope: 'host' | 'account'; scopeId: string; scopeLabel?: string; provider: string; model: string
  connection: 'ok' | 'error' | 'unknown'; callAt?: number
  speed?: Speed; speedAt?: number; speedSource?: string
  measures: { kind: Kind; unit: string; today?: Amount; month?: Amount; quota?: Amount }[]
}

export const zoneValid = (zone: unknown): zone is string => {
  if (typeof zone !== 'string' || zone.length > 60 || !/^[A-Za-z0-9_+\-/]+$/.test(zone)) return false
  try { new Intl.DateTimeFormat('en', { timeZone: zone }); return true } catch { return false }
}
export const defaultZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'

export function instant(value: unknown) {
  if (typeof value !== 'string' ||
      !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$/.test(value)) throw new Error('invalid-usage')
  const day = value.slice(0, 10)
  const midnight = new Date(day + 'T00:00:00Z')
  const time = Date.parse(value)
  if (!Number.isFinite(time) || !Number.isFinite(+midnight) || midnight.toISOString().slice(0, 10) !== day ||
      Number(value.slice(11, 13)) > 23) throw new Error('invalid-usage')
  return time
}

function metaSpeed(value: unknown): Speed {
  if (!record(value) || !only(value, 'ttftMs outputTps totalMs') || !Object.keys(value).length ||
      !Object.values(value).every(number)) throw new Error('invalid-usage')
  return {
    ...(number(value.ttftMs) && { ttftMs: value.ttftMs }),
    ...(number(value.outputTps) && { outputTps: value.outputTps }),
    ...(number(value.totalMs) && { totalMs: value.totalMs }),
  }
}

export function parseBatch(input: unknown, now = Date.now()): Batch {
  if (!record(input) || !only(input, 'version source scope scopeId scopeLabel observedAt authority zone coverage rows') ||
      input.version !== 1 || !label(input.source) || !key(input.scopeId) ||
      (input.scopeLabel !== undefined && !label(input.scopeLabel)) ||
      (input.scope !== 'host' && input.scope !== 'account') ||
      (input.authority !== 'primary' && input.authority !== 'secondary') ||
      (input.zone !== 'unknown' && !zoneValid(input.zone)) || !Array.isArray(input.rows) || input.rows.length > 600)
    throw new Error('invalid-usage')
  const observedAt = instant(input.observedAt)
  if (observedAt > now + 5000) throw new Error('invalid-usage')
  let coverage: Coverage | undefined
  if (input.coverage !== undefined) {
    const value = input.coverage
    if (!record(value) || !only(value, 'from to completeness') ||
      (value.completeness !== 'complete' && value.completeness !== 'partial') || input.zone === 'unknown') throw new Error('invalid-usage')
    coverage = { from: instant(value.from), to: instant(value.to), completeness: value.completeness }
    if (coverage.from >= coverage.to || coverage.to > observedAt) throw new Error('invalid-usage')
  }
  const rows = input.rows.map((row: unknown): UsageRow => {
    if (!record(row) || !only(row, 'id provider model at end kind value unit requestId outcome speed') ||
        !key(row.id) || !label(row.provider) || !label(row.model) || !label(row.unit) ||
        !kinds.includes(row.kind as Kind) || (row.requestId !== undefined && !key(row.requestId)) ||
        (row.outcome !== undefined && row.outcome !== 'ok' && row.outcome !== 'error')) throw new Error('invalid-usage')
    const kind = row.kind as Kind
    const at = instant(row.at)
    const end = row.end === undefined ? undefined : instant(row.end)
    if (at > observedAt || (end !== undefined && end <= at) ||
        (kind !== 'quota' && end !== undefined && end > observedAt) ||
        (kind === 'quota' && (row.value === undefined || row.requestId !== undefined)) ||
        (row.value !== undefined && !(kind === 'billed' ? typeof row.value === 'number' && Number.isFinite(row.value) : number(row.value))) ||
        (row.unit === 'tokens' && row.value !== undefined && !count(row.value)) ||
        ((row.speed !== undefined || row.outcome !== undefined) && (kind !== 'measured' || !row.requestId || input.scope !== 'host' || end !== undefined)) ||
        (row.speed !== undefined && row.outcome === 'error') ||
        (row.requestId !== undefined && (end !== undefined || input.scope !== 'host')) ||
        (coverage && kind !== 'quota' && (at < coverage.from || (end ?? at + 1) > coverage.to))) throw new Error('invalid-usage')
    return {
      id: row.id, provider: row.provider, model: row.model, at, end, kind,
      value: row.value as number | undefined, unit: row.unit, requestId: row.requestId,
      outcome: row.outcome, speed: row.speed === undefined ? undefined : metaSpeed(row.speed),
    }
  })
  if (!rows.length || new Set(rows.map(row => row.id)).size !== rows.length) throw new Error('invalid-usage')
  return { version: 1, source: input.source, scope: input.scope, scopeId: input.scopeId,
    scopeLabel: input.scopeLabel, observedAt, authority: input.authority, zone: input.zone, coverage, rows }
}

export const batchKey = (batch: Batch) => JSON.stringify([batch.scope, batch.scopeId, batch.source, batch.zone, batch.coverage?.from])
export const zoneFromDate = (time: number, zone: string) => new Intl.DateTimeFormat('en-CA', {
  timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
}).format(time)

export function periods(now: number, zone: string) {
  const formatter = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' })
  const day = formatter.format(now)
  const month = day.slice(0, 7) + '-01'
  function lowerBound(date: string) {
    const center = Date.parse(date + 'T00:00:00Z')
    let lo = center - 36 * 3_600_000
    let hi = center + 36 * 3_600_000
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2)
      if (formatter.format(mid) < date) lo = mid + 1
      else hi = mid
    }
    return lo
  }
  return { today: lowerBound(day), month: lowerBound(month), now }
}

type Entry = { batch: Batch; row: UsageRow }
const tuple = (...fields: unknown[]) => JSON.stringify(fields)
const identity = (entry: Entry) => tuple(entry.batch.scope, entry.batch.scopeId,
  entry.row.provider.toLowerCase(), entry.row.model.toLowerCase())
const requestKey = (entry: Entry) => entry.row.requestId && tuple(
  entry.row.provider.toLowerCase(), entry.row.requestId, entry.row.kind, entry.row.unit,
)
function priority(a: Entry, b: Entry) {
  return Number(b.batch.authority === 'primary') - Number(a.batch.authority === 'primary') ||
    b.batch.observedAt - a.batch.observedAt || a.batch.source.localeCompare(b.batch.source)
}

function amountFor(entries: Entry[], from: number, to: number): Amount | undefined {
  const period = entries.filter(({ row }) => row.at >= from && row.at < to && (row.end === undefined || row.end <= to))
  if (!period.length) return
  const sorted = [...period].sort(priority)
  const source = sorted[0].batch.source
  const authoritative = sorted.filter(entry => entry.batch.source === source).sort((a, b) => {
    const aSpan = (a.row.end ?? a.row.at) - a.row.at
    const bSpan = (b.row.end ?? b.row.at) - b.row.at
    return bSpan - aSpan || priority(a, b)
  })
  // Sources with the same metric may cover the same calls under unrelated IDs. Use one source
  // for each window. Within that source overlapping buckets are revisions and deduped as a unit.
  const accepted: Entry[] = []
  const identities = new Set<string>()
  for (const entry of authoritative) {
    const { row } = entry
    const k = row.requestId ?? row.id
    if (identities.has(k) || accepted.some(({ row: old }) => {
      if (old.end === undefined && row.end === undefined) return false
      return old.at < (row.end ?? row.at + 1) && row.at < (old.end ?? old.at + 1)
    })) continue
    identities.add(k)
    accepted.push(entry)
  }
  const complete = accepted.map(x => x.batch.coverage).filter((item): item is Coverage => item?.completeness === 'complete')
    .sort((a, b) => a.from - b.from)
  let covered = from
  for (const span of complete) if (span.from <= covered) covered = Math.max(covered, span.to)
  const partial = covered < to || accepted.some(x => x.row.value === undefined)
  const values = accepted.flatMap(({ row }) => row.value === undefined ? [] : [row.value])
  const total = values.reduce((sum, value) => sum + value, 0)
  return {
    value: values.length && Number.isFinite(total) ? total : undefined, partial, source,
    from: Math.min(...accepted.map(x => Math.max(from, x.batch.coverage?.from ?? x.row.at))),
    to: Math.max(...accepted.map(x => Math.min(to, x.batch.coverage?.to ?? x.row.end ?? x.row.at))),
    syncedAt: Math.max(...accepted.map(x => x.batch.observedAt)),
  }
}

export function report(batches: Batch[], zone: string, now: number): CloudSeries[] {
  const window = periods(now, zone)
  const groups = new Map<string, Entry[]>()
  const sightings = new Map<string, Set<string>>()
  const ambiguousCalls = new Map<string, Set<string>>()
  for (const batch of batches) {
    if (batch.zone === 'unknown') continue
    for (const row of batch.rows) {
      const entry = { batch, row }
      const group = identity(entry)
      const entries = groups.get(group) ?? []
      entries.push(entry)
      groups.set(group, entries)
      const id = requestKey(entry)
      if (id) {
        const owners = sightings.get(id) ?? new Set<string>()
        owners.add(group)
        sightings.set(id, owners)
        const call = tuple(row.provider.toLowerCase(), row.requestId)
        const callOwners = ambiguousCalls.get(call) ?? new Set<string>()
        callOwners.add(group)
        ambiguousCalls.set(call, callOwners)
      }
    }
  }
  const result: CloudSeries[] = []
  for (const entries of groups.values()) {
    const usable = entries.filter(entry => {
      const id = requestKey(entry)
      return !id || sightings.get(id)?.size === 1 &&
        ambiguousCalls.get(tuple(entry.row.provider.toLowerCase(), entry.row.requestId))?.size === 1
    })
    if (!usable.length) continue
    const [first] = [...usable].sort(priority)
    const lastCall = usable.filter(x => x.row.outcome && x.row.at <= now)
      .sort((a, b) => b.row.at - a.row.at || priority(a, b))[0]
    const lastSpeed = usable.filter(x => x.row.speed && x.row.at <= now)
      .sort((a, b) => b.row.at - a.row.at || priority(a, b))[0]
    const byMetric = new Map<string, Entry[]>()
    for (const entry of usable) {
      const key = tuple(entry.row.kind, entry.row.unit)
      const metric = byMetric.get(key) ?? []
      metric.push(entry)
      byMetric.set(key, metric)
    }
    const measures: CloudSeries['measures'] = []
    for (const metric of byMetric.values()) {
      const [{ row: { kind, unit } }] = metric
      if (kind === 'quota') {
        const latest = metric.filter(x => x.row.at <= now && (x.row.end === undefined || now < x.row.end))
          .sort((a, b) => b.row.at - a.row.at || priority(a, b))[0]
        if (latest) measures.push({ kind, unit, quota: {
          value: latest.row.value, partial: false, source: latest.batch.source,
          from: latest.row.at, to: latest.row.end ?? latest.row.at, syncedAt: latest.batch.observedAt,
        } })
      } else {
        measures.push({ kind, unit, today: amountFor(metric, window.today, now), month: amountFor(metric, window.month, now) })
      }
    }
    const { batch, row } = first
    result.push({ scope: batch.scope, scopeId: batch.scopeId, scopeLabel: batch.scopeLabel,
      provider: row.provider, model: row.model, connection: lastCall?.row.outcome ?? 'unknown',
      callAt: lastCall?.row.at, speed: lastSpeed?.row.speed, speedAt: lastSpeed?.row.at,
      speedSource: lastSpeed?.batch.source, measures })
  }
  return result.sort((a, b) => a.provider.localeCompare(b.provider) || a.model.localeCompare(b.model))
}
