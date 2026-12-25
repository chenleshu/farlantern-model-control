import type { JsonValue } from 'orca'
import type { OrcaWorkerApi } from 'orca/worker'
import { createProbe, get } from './adapters'
import { batchKey, defaultZone, parseBatch, report, zoneValid, type Batch, type CloudSeries } from './cloud'
import { expireLinks, linkState, readLinks, unknownLinks } from './links'
import { registerControl } from './control/worker'
import { hostConfig, key, record, severity, STALE_MS, type EngineConfig, type EngineView, type HostLinks,
  type Fault, type HostConfig, type HostView } from './domain'

const CONFIG_KEY = 'fleet.config.v1'
const CLOUD_KEY = 'cloud.import.v1'
const SAMPLES_KEY = 'fleet.lastSamples.v1'
const HOST_LIMIT = 12
const IMPORT_LIMIT = 95_000
const READ_MS = 12_000
const CLOUD_MS = 60_000

type Settings = { hosts: HostConfig[]; zone: string }
type EngineRuntime = {
  config: EngineConfig; probe: ReturnType<typeof createProbe>; signal: AbortController; view: EngineView
  pending?: Promise<void>
}
type CloudRuntime = {
  url: string; signal: AbortController; at?: number; batches: Batch[]; fault?: Fault
  lastAttempt?: number; pending?: Promise<void>; invalidZones: number
}
type LinkRuntime = { url: string; signal: AbortController; last: HostLinks; pending?: Promise<void> }
type RuntimeHost = { config: HostConfig; engines: Map<string, EngineRuntime>; cloud?: CloudRuntime; links?: LinkRuntime }
type LastSample = { hostId: string; engine: EngineConfig; sample: NonNullable<EngineView['sample']> }
export type Dashboard = { hosts: HostView[]; cloud: CloudSeries[]; zone: string; now: number; unplaced: number }

let dispose: (() => void) | undefined
const wire = (value: unknown): JsonValue => JSON.parse(JSON.stringify(value))

function configFrom(value: unknown): Settings {
  const zone = record(value) && zoneValid(value.zone) ? value.zone : defaultZone()
  if (!record(value) || !Array.isArray(value.hosts)) return { hosts: [], zone }
  return { zone, hosts: value.hosts.slice(0, HOST_LIMIT).map(hostConfig) }
}

export default async function activate(orca: OrcaWorkerApi) {
  const stored = await orca.storage.get(CONFIG_KEY)
  let config = configFrom(stored)
  const control = await registerControl(orca, id => config.hosts.find(host => host.id === id)?.control)
  const saved = await orca.storage.get(SAMPLES_KEY)
  const lastSamples = Array.isArray(saved) ? saved as unknown as LastSample[] : []
  let importState: unknown = await orca.storage.get(CLOUD_KEY) ?? []
  if (!Array.isArray(importState)) importState = []
  let imports = new Map<string, { raw: unknown; batch: Batch }>()
  for (const raw of importState as unknown[]) {
    try { const batch = parseBatch(raw); imports.set(batchKey(batch), { raw, batch }) } catch { /* invalid older import */ }
  }
  const fleet = new Map<string, RuntimeHost>()
  let closing = false
  let checkpointTimer: ReturnType<typeof setTimeout> | undefined
  let checkpointAt = 0
  let writes = Promise.resolve()
  function write<T>(operation: () => Promise<T>) {
    const next = writes.then(operation)
    writes = next.then(() => undefined, () => undefined)
    return next
  }

  function reconcile() {
    const wanted = new Set(config.hosts.map(host => host.id))
    for (const [id, host] of fleet) {
      if (wanted.has(id)) continue
      for (const engine of host.engines.values()) engine.signal.abort()
      host.cloud?.signal.abort()
      host.links?.signal.abort()
      fleet.delete(id)
    }
    for (const host of config.hosts) {
      const previous = fleet.get(host.id)
      const engines = new Map<string, EngineRuntime>()
      for (const engine of host.engines) {
        const old = previous?.engines.get(engine.id)
        if (old?.config.url === engine.url && old.config.adapter === engine.adapter) {
          old.config = engine
          old.view.name = engine.name
          engines.set(engine.id, old)
        } else {
          const cached = !previous && lastSamples.find(item => item?.hostId === host.id &&
            item.engine?.id === engine.id && item.engine.url === engine.url && item.engine.adapter === engine.adapter &&
            item.sample?.at > 0 && item.sample.at <= Date.now()) || undefined
          engines.set(engine.id, { config: engine, probe: createProbe(engine), signal: new AbortController(),
            view: { id: engine.id, name: engine.name, adapter: engine.adapter,
              state: cached ? 'stale' : 'pending', sample: cached?.sample } })
        }
      }
      for (const [id, old] of previous?.engines ?? []) if (engines.get(id) !== old) old.signal.abort()
      let cloud = previous?.cloud
      if (cloud?.url !== host.cloudUrl) {
        cloud?.signal.abort()
        cloud = host.cloudUrl ? { url: host.cloudUrl, signal: new AbortController(), batches: [], invalidZones: 0 } : undefined
      }
      let links = previous?.links
      if (links?.url !== host.connectivityUrl) {
        links?.signal.abort()
        links = host.connectivityUrl ? { url: host.connectivityUrl, signal: new AbortController(), last: unknownLinks('unstamped') } : undefined
      }
      fleet.set(host.id, { config: host, engines, cloud, links })
    }
  }

  function dashboard(): Dashboard {
    const now = Date.now()
    const hosts: HostView[] = []
    const validHostIds = new Set(config.hosts.map(host => host.id))
    const batches = [...imports.values()].map(x => x.batch).filter(batch => batch.scope === 'account' || validHostIds.has(batch.scopeId))
    let unplaced = batches.filter(batch => batch.zone === 'unknown').reduce((sum, b) => sum + b.rows.length, 0)
    for (const { config, engines, cloud, links } of fleet.values()) {
      const cloudSource = !cloud ? 'disabled' : cloud.fault ? cloud.at ? 'stale' : 'error' :
        cloud.at ? now - cloud.at > CLOUD_MS * 2 ? 'stale' : 'current' : 'loading'
      const views = [...engines.values()].map(({ view }): EngineView => {
        if (view.state !== 'offline' && view.sample && now - view.sample.at > STALE_MS) return { ...view, state: 'stale' }
        return { ...view }
      })
      const updatedAt = Math.max(0, ...views.map(view => view.sample?.at ?? 0))
      const signals = links ? expireLinks(links.last, now) : undefined
      hosts.push({
        id: config.id, name: config.name, engines: views, updatedAt: updatedAt || undefined,
        links: signals,
        state: signals ? (views.some(engine => engine.state === 'busy') && linkState(signals) === 'online' ? 'busy' : linkState(signals))
          : views.length ? views.reduce((a, b) => severity[a] <= severity[b.state] ? a : b.state, views[0].state) :
          cloudSource === 'error' ? 'unavailable' : cloudSource === 'stale' ? 'stale' :
            cloudSource === 'loading' ? 'pending' : 'online',
        cloudSource, cloudFault: cloud?.fault, cloudAt: cloud?.at,
      })
      batches.push(...(cloud?.batches ?? []))
      unplaced += cloud?.invalidZones ?? 0
    }
    hosts.sort((a, b) => severity[a.state] - severity[b.state] || a.name.localeCompare(b.name))
    return { hosts, cloud: report(batches, config.zone, now), zone: config.zone, now, unplaced }
  }

  function publish() {
    if (!closing) orca.panels.post('fleet.update', wire(dashboard()))
  }

  function checkpoint() {
    if (closing || checkpointTimer) return
    checkpointTimer = setTimeout(() => {
      checkpointTimer = undefined
      checkpointAt = Date.now()
      const latest: LastSample[] = []
      let bytes = 0
      for (const { config, engines } of fleet.values()) for (const runtime of engines.values()) {
        const sample = runtime.view.sample
        if (!sample || sample.reason) continue
        const entry = { hostId: config.id, engine: runtime.config, sample }
        bytes += new TextEncoder().encode(JSON.stringify(entry)).byteLength + 1
        if (bytes < 88_000) latest.push(entry)
      }
      void orca.storage.set(SAMPLES_KEY, wire(latest)).catch(() => {})
    }, Math.max(250, 30_000 - (Date.now() - checkpointAt)))
  }

  function pollEngine(runtime: EngineRuntime) {
    runtime.pending ??= (async () => {
      const signal = runtime.signal.signal
      const next = await runtime.probe(signal)
      if (signal.aborted || closing) return
      const old = runtime.view
      const good = next.state === 'online' || next.state === 'busy' || next.state === 'stale' && !next.reason ||
        (next.state === 'loading' && !next.reason) || (next.state === 'offline' && !next.reason)
      runtime.view = { ...old, state: next.state === 'stale' && !old.sample && next.reason ? 'unavailable' : next.state,
        reason: next.reason, attempt: next.checkedAt,
        sample: good || (!old.sample && next.state !== 'offline' && next.state !== 'stale') ? next : old.sample }
      if (!good && old.sample && next.state === 'unavailable' && next.reason !== 'auth') runtime.view.state = 'stale'
      if (good) checkpoint()
      publish()
    })().finally(() => { runtime.pending = undefined })
    return runtime.pending
  }

  function pollCloud(runtime: CloudRuntime, hostId: string, force: boolean) {
    if (!force && runtime.lastAttempt && Date.now() - runtime.lastAttempt < CLOUD_MS) return
    runtime.pending ??= (async () => {
      runtime.lastAttempt = Date.now()
      const reply = await get(runtime.url, '/engine-monitor/cloud/v1', runtime.signal.signal)
      if (runtime.signal.signal.aborted || closing) return
      if (!reply.ok) runtime.fault = reply.fault
      else {
        try {
          if (!record(reply.data) || reply.data.version !== 1 || !Array.isArray(reply.data.batches) ||
              reply.data.batches.length > 10 || Object.keys(reply.data).some(k => k !== 'version' && k !== 'batches')) throw new Error('invalid-usage')
          const parsed = reply.data.batches.map(raw => parseBatch(raw))
          if (parsed.some(batch => batch.scope === 'host' && batch.scopeId !== hostId)) throw new Error('invalid-usage')
          runtime.batches = parsed
          runtime.invalidZones = parsed.filter(batch => batch.zone === 'unknown').reduce((sum, b) => sum + b.rows.length, 0)
          runtime.at = reply.at
          runtime.fault = undefined
        } catch {
          runtime.fault = 'invalid'
        }
      }
      publish()
    })().finally(() => { runtime.pending = undefined })
    return runtime.pending
  }

  function pollLinks(runtime: LinkRuntime) {
    runtime.pending ??= (async () => {
      const reply = await get(runtime.url, '/engine-monitor/links/v1', runtime.signal.signal)
      if (runtime.signal.signal.aborted || closing) return
      const next = reply.ok ? readLinks(reply.data, reply.at) : null
      if (next) runtime.last = next
      else if (!runtime.last.orca.at && !runtime.last.tailscale.at)
        runtime.last = unknownLinks(!reply.ok && reply.fault === 'timeout' ? 'timeout' : 'unavailable')
      publish()
    })().finally(() => { runtime.pending = undefined })
    return runtime.pending
  }

  function refresh(force = false) {
    const pending: Promise<void>[] = []
    for (const host of fleet.values()) {
      if (host.links) pending.push(pollLinks(host.links))
      for (const runtime of host.engines.values()) pending.push(pollEngine(runtime))
      const cloud = host.cloud && pollCloud(host.cloud, host.config.id, force)
      if (cloud) pending.push(cloud)
    }
    return Promise.allSettled(pending)
  }

  async function updateConfig(next: Settings) {
    await orca.storage.set(CONFIG_KEY, wire(next))
    config = next
    reconcile()
    checkpoint()
    publish()
    void refresh()
  }

  orca.panels.handle('fleet.snapshot', () => wire(dashboard()))
  orca.panels.handle('fleet.refresh', () => {
    void refresh(true)
    return wire(dashboard())
  })
  orca.panels.handle('fleet.config', () => wire(config))
  orca.panels.handle('fleet.id', () => crypto.randomUUID())
  orca.panels.handle('fleet.saveHost', input => write(async () => {
    const host = hostConfig(input)
    const index = config.hosts.findIndex(item => item.id === host.id)
    if (control.blocked(host.id) && JSON.stringify(config.hosts[index]?.control) !== JSON.stringify(host.control))
      throw new Error('control-pending')
    if (index < 0 && config.hosts.length >= HOST_LIMIT) throw new Error('host-limit')
    const hosts = [...config.hosts]
    if (index < 0) hosts.push(host)
    else hosts[index] = host
    await updateConfig({ ...config, hosts })
    return wire(dashboard())
  }))
  orca.panels.handle('fleet.removeHost', input => write(async () => {
    if (!record(input) || !key(input.id)) throw new Error('invalid-config')
    const id = input.id
    if (control.blocked(id)) throw new Error('control-pending')
    await updateConfig({ ...config, hosts: config.hosts.filter(host => host.id !== id) })
    return wire(dashboard())
  }))
  orca.panels.handle('fleet.setZone', input => write(async () => {
    if (!record(input) || !zoneValid(input.zone)) throw new Error('invalid-zone')
    await updateConfig({ ...config, zone: input.zone })
    return wire(dashboard())
  }))
  orca.panels.handle('fleet.import', input => write(async () => {
    if (!record(input) || typeof input.text !== 'string' || input.text.length > 48_000) throw new Error('invalid-usage')
    const parsed: unknown = JSON.parse(input.text)
    const rawBatches = Array.isArray(parsed) ? parsed : [parsed]
    if (!rawBatches.length || rawBatches.length > 10) throw new Error('invalid-usage')
    const next = new Map(imports)
    for (const raw of rawBatches) {
      const batch = parseBatch(raw)
      if (batch.scope === 'host' && !fleet.has(batch.scopeId)) throw new Error('invalid-usage-host')
      const id = batchKey(batch)
      const existing = next.get(id)
      if (existing && (existing.batch.observedAt > batch.observedAt ||
          existing.batch.observedAt === batch.observedAt && batch.coverage)) continue
      // Incremental no-coverage events sharing a source retain previous stable IDs. Bounded
      // period snapshots use a coverage window, replacing older reports of the exact window.
      if (existing && !batch.coverage && record(raw) && record(existing.raw) && Array.isArray(existing.raw.rows)) {
        const byId = new Map(existing.raw.rows.map((row: { id: string }) => [row.id, row]))
        if (!Array.isArray(raw.rows)) throw new Error('invalid-usage')
        for (const row of raw.rows) byId.set(row.id, row)
        const merged = { ...raw, rows: [...byId.values()] }
        next.set(id, { raw: merged, batch: parseBatch(merged) })
      } else next.set(id, { raw, batch })
    }
    const serialized = [...next.values()].map(item => item.raw)
    if (new TextEncoder().encode(JSON.stringify(serialized)).byteLength > IMPORT_LIMIT) throw new Error('usage-limit')
    await orca.storage.set(CLOUD_KEY, serialized as JsonValue)
    imports = next
    publish()
    return wire(dashboard())
  }))
  orca.panels.handle('fleet.clearImports', () => write(async () => {
    await orca.storage.set(CLOUD_KEY, [])
    imports = new Map()
    publish()
    return wire(dashboard())
  }))

  reconcile()
  const timer = setInterval(() => void refresh(), READ_MS)
  if (typeof timer === 'object' && 'unref' in timer) (timer as { unref(): void }).unref()
  dispose = () => {
    control.dispose()
    closing = true
    clearInterval(timer)
    if (checkpointTimer) clearTimeout(checkpointTimer)
    for (const host of fleet.values()) {
      for (const runtime of host.engines.values()) runtime.signal.abort()
      host.cloud?.signal.abort()
      host.links?.signal.abort()
    }
  }
  void refresh()
}

export function deactivate() {
  dispose?.()
  dispose = undefined
}
