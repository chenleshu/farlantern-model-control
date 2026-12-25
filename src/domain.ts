import { controlAddress, deviceName, validTarget, type TargetConfig } from './control/schema.mjs'
export const adapters = {
  'openai-compatible': 'OpenAI-compatible', 'mlx-lm': 'MLX-LM server v2', omlx: 'oMLX',
  ollama: 'Ollama', 'llama-cpp': 'llama.cpp (single model)', vllm: 'vLLM', sglang: 'SGLang', lmstudio: 'LM Studio',
  telemetry: 'Host telemetry v1',
} as const

export type Adapter = keyof typeof adapters
export type EngineConfig = { id: string; name: string; adapter: Adapter; url: string }
export type HostConfig = { id: string; name: string; engines: EngineConfig[]; cloudUrl?: string; connectivityUrl?: string; control?: TargetConfig }
export type Fault = 'auth' | 'unsupported' | 'timeout' | 'unreachable' | 'invalid' | 'http'
export type Reading<T> = { state: 'known'; value: T; source: string; at: number } |
  { state: 'unsupported' | 'auth' | 'unknown'; source: string; at: number; reason?: Fault }
export type EngineState = 'online' | 'busy' | 'offline' | 'stale' | 'loading' | 'unavailable' | 'pending'
export type EngineSample = {
  at: number; checkedAt: number; state: EngineState; reason?: Fault; endpoint: string; version: Reading<string>
  published: Reading<string[]>; installed: Reading<string[]>; loaded: Reading<string[]>
  running: Reading<number>; queued: Reading<number>; throughput: Reading<number>; gpuMemory: Reading<number>
  cpu: Reading<number>; ram: Reading<number>; gpu: Reading<number>
  rateKind?: 'window' | 'lifetime' | 'recent'
}
export type SignalState = 'online' | 'offline' | 'unreachable' | 'unknown' | 'stale'
export type Signal = { state: SignalState; at?: number; reason?: 'timeout' | 'unavailable' | 'unstamped' | 'unconfigured' | 'blocked' }
export type HostLinks = { tailscale: Signal; orca: Signal; maintenance?: { from: number; to: number }; resources?: {
  at: number; source: string; stale?: boolean; cpu?: number; ram?: number; gpu?: number; gpuMemory?: number
} }
export type EngineView = { id: string; name: string; adapter: Adapter; sample?: EngineSample; state: EngineState; reason?: Fault; attempt?: number }
export type HostView = {
  id: string; name: string; engines: EngineView[]; state: EngineState; updatedAt?: number
  links?: HostLinks
  cloudSource: 'disabled' | 'loading' | 'current' | 'stale' | 'error'; cloudFault?: Fault; cloudAt?: number
}
export const STALE_MS = 45_000

export function known<T>(value: T, source: string, at: number): Reading<T> {
  return { state: 'known', value, source, at }
}
export function missing<T>(source: string, at: number, reason?: Fault): Reading<T> {
  const state = reason === 'auth' || reason === 'unsupported' ? reason : 'unknown'
  return { state, source, at, reason }
}
export const number = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0
export const count = (value: unknown): value is number => number(value) && Number.isSafeInteger(value)
export const label = (value: unknown): value is string => typeof value === 'string' &&
  /^[\p{L}\p{N} ._:+()/#-]{1,120}$/u.test(value) && value.trim().length > 0 &&
  !/^(?:\/|[A-Za-z]:\/)|(?:\/Users\/|\/home\/)|(?:^|\s)(?:sk-|bearer\s)/i.test(value)
export const key = (value: unknown): value is string => typeof value === 'string' &&
  /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,119}$/.test(value)
export const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
export const only = (value: Record<string, unknown>, keys: string) => Object.keys(value).every(k => keys.split(' ').includes(k))

export function endpoint(value: unknown) {
  if (typeof value !== 'string' || value.length > 300 || /[\x00-\x20\\]/.test(value)) throw new Error('invalid-config')
  const url = new URL(value)
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash ||
      !/^(?:\/[A-Za-z0-9_.-]*)*\/$|^(?:\/[A-Za-z0-9_.-]+)+$/.test(url.pathname)) throw new Error('invalid-config')
  return url.href.replace(/\/+$/, '')
}

export function hostConfig(value: unknown): HostConfig {
  if (!record(value) || !only(value, 'id name engines cloudUrl connectivityUrl control') || !key(value.id) || !label(value.name) ||
      !Array.isArray(value.engines) || value.engines.length > 6) throw new Error('invalid-config')
  const engines = value.engines.map((entry: unknown): EngineConfig => {
    if (!record(entry) || !only(entry, 'id name adapter url') || !key(entry.id) || !label(entry.name) ||
        typeof entry.adapter !== 'string' || !Object.hasOwn(adapters, entry.adapter)) throw new Error('invalid-config')
    return { id: entry.id, name: entry.name.trim(), adapter: entry.adapter as Adapter, url: endpoint(entry.url) }
  })
  if ((!engines.length && !value.cloudUrl && !value.connectivityUrl && !value.control) || new Set(engines.map(x => x.id)).size !== engines.length ||
      new Set(engines.map(x => x.url)).size !== engines.length) throw new Error('invalid-config')
  let control: TargetConfig | undefined
  if (value.control !== undefined) {
    if (!record(value.control) || !only(value.control,'url target device') ||
        !validTarget(value.control.target) || !deviceName(value.control.device)) throw new Error('invalid-config')
    control = {url:controlAddress(value.control.url),target:value.control.target,device:value.control.device}
  }
  return { id: value.id, name: value.name.trim(), engines, control, cloudUrl: value.cloudUrl ? endpoint(value.cloudUrl) : undefined,
    connectivityUrl: value.connectivityUrl ? endpoint(value.connectivityUrl) : undefined }
}

export const severity: Record<EngineState, number> = {
  offline: 0, stale: 1, unavailable: 2, loading: 3, busy: 4, pending: 5, online: 6,
}
