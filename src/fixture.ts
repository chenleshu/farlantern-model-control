import { parseBatch, report } from './cloud'
import { known, missing, type EngineSample, type HostView } from './domain'
import type { Dashboard } from './worker'

export const anchor = Date.parse('2026-06-24T11:00:00Z')
const iso = (offset: number) => new Date(anchor + offset).toISOString()
export const demoBatch = {
  version: 1, source: 'Demo gateway', scope: 'host', scopeId: 'demo-studio',
  observedAt: iso(-3000), authority: 'primary', zone: 'Asia/Shanghai',
  rows: [
    { id: 'event-a', provider: 'Demo Cloud', model: 'Demo Chat', at: iso(-9000), kind: 'measured', unit: 'tokens',
      requestId: 'request-a', value: 17462, outcome: 'ok', speed: { ttftMs: 283, outputTps: 54, totalMs: 2845 } },
    { id: 'event-b', provider: 'Demo Cloud', model: 'Demo Chat', at: iso(-2 * 86400000), kind: 'measured', unit: 'tokens',
      requestId: 'request-b', value: 322198 },
    { id: 'estimate-a', provider: 'Demo Cloud', model: 'Demo Chat', at: iso(-9000), kind: 'estimated', unit: 'USD', value: 0.021 },
  ],
}
export const demoAccountBatch = {
  version: 1, source: 'Demo billing', scope: 'account', scopeId: 'demo-shared', scopeLabel: 'Demo Shared Account',
  observedAt: iso(-4000), authority: 'primary', zone: 'Asia/Shanghai',
  rows: [
    { id: 'bill-a', provider: 'Demo Cloud', model: 'Demo Chat', at: iso(-3600000), end: iso(-10000), kind: 'billed', unit: 'USD', value: 4.36 },
    { id: 'quota-a', provider: 'Demo Cloud', model: 'Demo Chat', at: iso(-3600000), end: iso(3600000), kind: 'quota', unit: 'credits', value: 85 },
  ],
}
export function sample(at: number): EngineSample {
  return { endpoint: '/engine-monitor/local/v1', at, checkedAt: at, state: 'busy',
    version: known('1.2.3', '/engine-monitor/local/v1', at),
    installed: known(['Demo Model 7B', 'Demo Embed'], '/engine-monitor/local/v1', at),
    loaded: known(['Demo Model 7B'], '/engine-monitor/local/v1', at),
    published: missing('', at, 'unsupported'),
    running: known(2, '/engine-monitor/local/v1', at), queued: known(1, '/engine-monitor/local/v1', at),
    throughput: known(117.4, '/engine-monitor/local/v1', at),
    gpuMemory: known(8 * 1024 ** 3, '/engine-monitor/local/v1', at),
    ram: known(54, '/engine-monitor/local/v1', at), cpu: known(37, '/engine-monitor/local/v1', at),
    gpu: known(68, '/engine-monitor/local/v1', at),
  }
}

export function demoDashboard(): Dashboard {
  const active = sample(anchor - 4000)
  const hosts: HostView[] = [
    { id: 'demo-offline', name: 'Demo Edge', state: 'offline', cloudSource: 'disabled', updatedAt: anchor - 250000,
      engines: [{ id: 'edge', name: 'LM Studio', adapter: 'lmstudio', state: 'offline', reason: 'unreachable',
        attempt: anchor - 4000, sample: sample(anchor - 250000) }] },
    { id: 'demo-stale', name: 'Demo Lab', state: 'stale', cloudSource: 'disabled', updatedAt: anchor - 87000,
      engines: [{ id: 'lab', name: 'llama.cpp', adapter: 'llama-cpp', state: 'stale', reason: 'timeout',
        attempt: anchor - 4000, sample: sample(anchor - 87000) }] },
    { id: 'demo-studio', name: 'Demo Studio', state: 'busy', cloudSource: 'disabled', updatedAt: active.at,
      engines: [
        { id: 'studio', name: 'Demo GPU', adapter: 'telemetry', state: 'busy', sample: active },
        { id: 'studio-cpu', name: 'Ollama', adapter: 'ollama', state: 'online', sample: {
          ...active, state: 'online', installed: known(['Demo Embed'], '/api/tags', active.at),
          loaded: known(['Demo Embed'], '/api/ps', active.at),
          running: missing('', active.at, 'unsupported'), queued: missing('', active.at, 'unsupported'),
          throughput: missing('', active.at, 'unsupported'), cpu: missing('', active.at, 'unsupported'),
          ram: missing('', active.at, 'unsupported'), gpu: missing('', active.at, 'unsupported'),
          gpuMemory: known(1024 ** 3, '/api/ps', active.at),
        } },
      ] },
    { id: 'demo-desk', name: 'Demo Desk', state: 'online', cloudSource: 'disabled', updatedAt: active.at,
      engines: [{ id: 'desk', name: 'Ollama', adapter: 'ollama', state: 'online', sample: {
        ...active, state: 'online', loaded: known([], '/api/ps', active.at),
        running: missing('', active.at, 'unsupported'), queued: missing('', active.at, 'unsupported'),
        throughput: missing('', active.at, 'unsupported'), cpu: missing('', active.at, 'unsupported'),
        ram: missing('', active.at, 'unsupported'), gpu: missing('', active.at, 'unsupported'),
        gpuMemory: known(0, '/api/ps', active.at),
      } }] },
  ]
  const usage = {
    ...demoAccountBatch, source: 'Demo usage export',
    rows: [
      { id: 'tokens-today', provider: 'Demo Cloud', model: 'Demo Chat', at: iso(-9000),
        kind: 'measured', unit: 'tokens', value: 17462 },
      { id: 'tokens-previous', provider: 'Demo Cloud', model: 'Demo Chat', at: iso(-2 * 86400000),
        kind: 'measured', unit: 'tokens', value: 322198 },
      { id: 'price-today', provider: 'Demo Cloud', model: 'Demo Chat', at: iso(-9000),
        kind: 'estimated', unit: 'USD', value: 0.32 },
      { id: 'price-previous', provider: 'Demo Cloud', model: 'Demo Chat', at: iso(-2 * 86400000),
        kind: 'estimated', unit: 'USD', value: 5.14 },
      { id: 'tokens-fast', provider: 'Demo Cloud', model: 'Demo Fast', at: iso(-62000),
        kind: 'measured', unit: 'tokens', value: 15208 },
      { id: 'price-fast', provider: 'Demo Cloud', model: 'Demo Fast', at: iso(-62000),
        kind: 'estimated', unit: 'USD', value: 0.13 },
      { id: 'tokens-embed', provider: 'Demo Cloud', model: 'Demo Embed', at: iso(-132000),
        kind: 'measured', unit: 'tokens', value: 9700 },
      { id: 'price-embed', provider: 'Demo Cloud', model: 'Demo Embed', at: iso(-132000),
        kind: 'estimated', unit: 'USD', value: 0.04 },
    ],
  }
  return { hosts, cloud: report([parseBatch(usage, anchor)], 'Asia/Shanghai', anchor),
    zone: 'Asia/Shanghai', now: anchor, unplaced: 0 }
}
