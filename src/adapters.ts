import { count, known, label, missing, number, only, record, STALE_MS,
  type Adapter, type EngineConfig, type EngineSample, type Fault, type Reading } from './domain.ts'

export type Reply = { ok: true; data: unknown; path: string; at: number } |
  { ok: false; fault: Fault; status?: number; path: string; at: number }

function httpFault(status: number): Fault {
  if (status === 401 || status === 403) return 'auth'
  if (status === 404 || status === 405 || status === 501) return 'unsupported'
  return 'http'
}

export async function get(base: string, path: string, signal: AbortSignal, format: 'json' | 'text' | 'status' = 'json'): Promise<Reply> {
  const timeout = AbortSignal.timeout(3000)
  try {
    const response = await fetch(base + path, {
      method: 'GET', redirect: 'error', credentials: 'omit', signal: AbortSignal.any([signal, timeout]),
      headers: { Accept: format === 'text' ? 'text/plain' : 'application/json' },
    })
    const at = Date.now()
    if (!response.ok || format === 'status') {
      await response.body?.cancel()
      return response.ok ? { ok: true, path, at, data: null } : { ok: false, path, at, fault: httpFault(response.status), status: response.status }
    }
    const reader = response.body?.getReader()
    if (!reader) return { ok: false, path, at, fault: 'invalid' }
    const decoder = new TextDecoder()
    let body = ''
    let bytes = 0
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      bytes += value.byteLength
      if (bytes > 768_000) {
        await reader.cancel()
        return { ok: false, path, at, fault: 'invalid' }
      }
      body += decoder.decode(value, { stream: true })
    }
    body += decoder.decode()
    try {
      return { ok: true, path, at, data: format === 'text' ? body : JSON.parse(body) }
    } catch {
      return { ok: false, path, at, fault: 'invalid' }
    }
  } catch {
    return { ok: false, path, at: Date.now(), fault: timeout.aborted ? 'timeout' : 'unreachable' }
  }
}

function field<T>(reply: Reply, parse: (data: unknown) => T | undefined): Reading<T> {
  if (!reply.ok) return missing(reply.path, reply.at, reply.fault)
  const result = parse(reply.data)
  return result === undefined ? missing(reply.path, reply.at, 'invalid') : known(result, reply.path, reply.at)
}

function list(data: unknown, collection: string, column: string, filter?: (entry: Record<string, unknown>) => boolean) {
  if (!record(data)) return
  const items = data[collection]
  if (!Array.isArray(items) || !items.every(entry => record(entry) && label(entry[column]))) return
  return [...new Set(items.filter(entry => !filter || filter(entry)).map(entry => entry[column] as string))].slice(0, 150)
}

function selectedList(data: unknown, collection: string, column: string, selected: (entry: Record<string, unknown>) => unknown) {
  if (!record(data)) return
  const items = data[collection]
  if (!Array.isArray(items) || !items.every(entry => record(entry) && typeof selected(entry) === 'boolean')) return
  return list(data, collection, column, entry => selected(entry) === true)
}

const configs: Record<Exclude<Adapter, 'telemetry'>, { model: string; health?: string; version?: string; metrics?: string }> = {
  'openai-compatible': { model: '/v1/models' },
  'mlx-lm': { model: '/v1/models', health: '/health' },
  omlx: { model: '/v1/models/status', health: '/health' },
  ollama: { model: '/api/tags', version: '/api/version' },
  'llama-cpp': { model: '/v1/models', health: '/health', metrics: '/metrics' },
  vllm: { model: '/v1/models', health: '/health', metrics: '/metrics', version: '/version' },
  sglang: { model: '/v1/models', health: '/health', metrics: '/metrics' },
  lmstudio: { model: '/api/v1/models' },
}

const metricsByAdapter: Record<string, readonly [string, string, string]> = {
  'llama-cpp': ['llamacpp:requests_processing', 'llamacpp:requests_deferred', 'llamacpp:tokens_predicted_total'],
  vllm: ['vllm:num_requests_running', 'vllm:num_requests_waiting', 'vllm:generation_tokens_total'],
  sglang: ['sglang:num_running_reqs', 'sglang:num_queue_reqs', 'sglang:generation_tokens_total'],
}

export function prometheus(data: unknown, metric: string) {
  if (typeof data !== 'string') return
  const series = new Map<string, number>()
  for (const line of data.split('\n')) {
    if (!line.startsWith(metric) || !/^[{\s]/.test(line.slice(metric.length))) continue
    const match = /^(\{(?:[^"{}]|"(?:\\.|[^"\\])*")*\})?\s+([+\deE.-]+)(?:\s+\d+)?\s*$/.exec(line.slice(metric.length))
    if (!match || !number(Number(match[2])) || series.has(match[1] ?? '')) return
    series.set(match[1] ?? '', Number(match[2]))
  }
  return series.size ? series : undefined
}

function sumGauge(reply: Reply, metric: string): Reading<number> {
  return field(reply, data => {
    const series = prometheus(data, metric)
    if (!series || ![...series.values()].every(count)) return
    // A mixture of unlabelled and labelled values may describe the same work.
    if (series.size > 1 && series.has('')) return
    const total = [...series.values()].reduce((sum, value) => sum + value, 0)
    return count(total) ? total : undefined
  })
}
type Counter = { at: number; values: Map<string, number> }

function counterRate(now: Counter, previous?: Counter) {
  if (!previous || now.at <= previous.at || now.at - previous.at > STALE_MS ||
      now.values.size !== previous.values.size || (now.values.size > 1 && now.values.has(''))) return
  let delta = 0
  for (const [key, value] of now.values) {
    const past = previous.values.get(key)
    if (past === undefined || value < past) return
    delta += value - past
  }
  return delta * 1000 / (now.at - previous.at)
}

function empty(at: number, path: string): EngineSample {
  const absent = <T>() => missing<T>('', at, 'unsupported')
  return { at, checkedAt: at, state: 'online', endpoint: path, version: absent(),
    published: absent(), installed: absent(), loaded: absent(), running: absent(), queued: absent(),
    throughput: absent(), gpuMemory: absent(), cpu: absent(), ram: absent(), gpu: absent() }
}

function status(sample: EngineSample) {
  if (sample.state === 'online' && ((sample.running.state === 'known' && sample.running.value > 0) ||
      (sample.queued.state === 'known' && sample.queued.value > 0))) sample.state = 'busy'
}

function nativeTelemetry(reply: Reply): EngineSample {
  const sample = empty(reply.at, reply.path)
  if (!reply.ok) return failed(sample, reply)
  const data = reply.data
  if (!record(data) || !only(data, 'version observedAt engineVersion state installed loaded published running queued outputTokensPerSecond outputRateKind gpuMemoryBytes cpuPercent ramPercent gpuPercent') ||
      data.version !== 1 || !count(data.observedAt) || data.observedAt > reply.at + 5000 ||
      !['online', 'loading', 'offline'].includes(String(data.state))) return { ...sample, state: 'unavailable', reason: 'invalid' }
  sample.at = data.observedAt
  sample.state = reply.at - data.observedAt > STALE_MS ? 'stale' : data.state as EngineSample['state']
  const observed: Reply = { ...reply, at: sample.at }
  const withField = <T>(column: string, validate: (value: unknown) => value is T): Reading<T> =>
    field(observed, () => !Object.hasOwn(data, column) ? undefined : validate(data[column]) ? data[column] : undefined)
  const names = (value: unknown): value is string[] => Array.isArray(value) && value.length <= 150 && value.every(label)
  const percent = (value: unknown): value is number => number(value) && value <= 100
  sample.version = withField('engineVersion', label)
  sample.installed = withField('installed', names)
  sample.loaded = withField('loaded', names)
  sample.published = withField('published', names)
  if (data.state !== 'offline') {
    sample.running = withField('running', count)
    sample.queued = withField('queued', count)
    sample.throughput = withField('outputTokensPerSecond', number)
    if (data.outputRateKind === 'window' || data.outputRateKind === 'lifetime' || data.outputRateKind === 'recent')
      sample.rateKind = data.outputRateKind
  }
  sample.gpuMemory = withField('gpuMemoryBytes', count)
  sample.cpu = withField('cpuPercent', percent)
  sample.ram = withField('ramPercent', percent)
  sample.gpu = withField('gpuPercent', percent)
  status(sample)
  return sample
}

function failed(sample: EngineSample, reply: Extract<Reply, { ok: false }>): EngineSample {
  const state = reply.status === 503 && reply.path === '/health' ? 'loading' :
    reply.fault === 'unreachable' ? 'offline' : reply.fault === 'timeout' ? 'stale' : 'unavailable'
  return { ...sample, state, reason: reply.fault }
}

export function createProbe(config: EngineConfig) {
  let lastCounter: Counter | undefined
  return async (signal: AbortSignal): Promise<EngineSample> => {
    const read = (path: string, format?: 'json' | 'text' | 'status') => get(config.url, path, signal, format)
    if (config.adapter === 'telemetry') return nativeTelemetry(await read('/engine-monitor/local/v1'))
    const descriptor = configs[config.adapter]
    const [model, health, version, metrics, runningModels, fallback] = await Promise.all([
      read(descriptor.model), descriptor.health && read(descriptor.health, 'status'),
      descriptor.version && read(descriptor.version), descriptor.metrics && read(descriptor.metrics, 'text'),
      config.adapter === 'ollama' ? read('/api/ps') : undefined,
      config.adapter === 'omlx' ? read('/v1/models') : undefined,
    ])
    const sample = empty(model.at, descriptor.model)
    const validOpenAI = (data: unknown) => list(data, 'data', 'id')
    if (version) sample.version = field(version, data => record(data) && label(data.version) ? data.version : undefined)
    if (config.adapter === 'ollama') {
      sample.installed = field(model, data => list(data, 'models', 'name',
        item => !item.remote_host && !item.remote_model && !(item.name as string).endsWith(':cloud')))
      if (runningModels) {
        sample.loaded = field(runningModels, data => list(data, 'models', 'name'))
        sample.gpuMemory = field(runningModels, data => {
          if (!record(data) || !Array.isArray(data.models) || !data.models.every(item => record(item) && count(item.size_vram))) return
          const total = data.models.reduce((sum, item) => sum + item.size_vram, 0)
          return count(total) ? total : undefined
        })
      }
    } else if (config.adapter === 'omlx') {
      sample.installed = field(model, data => list(data, 'models', 'id'))
      sample.loaded = field(model, data => selectedList(data, 'models', 'id', item => item.loaded))
      if (fallback) sample.published = field(fallback, validOpenAI)
      if (model.ok && record(model.data) && Array.isArray(model.data.models) &&
          model.data.models.some(item => record(item) && item.is_loading === true)) sample.state = 'loading'
    } else if (config.adapter === 'lmstudio') {
      sample.installed = field(model, data => list(data, 'models', 'key'))
      sample.loaded = field(model, data => selectedList(data, 'models', 'key',
        item => Array.isArray(item.loaded_instances) ? item.loaded_instances.length > 0 : undefined))
    } else {
      sample.published = field(model, validOpenAI)
    }

    const primary = config.adapter === 'ollama' || config.adapter === 'lmstudio' || config.adapter === 'omlx' ? sample.installed : sample.published
    if (health && !health.ok && health.status === 503) {
      // A 503 on these engine-specific readiness probes can mean loading or an unhealthy worker;
      // only llama.cpp documents 503 as loading for its single-model readiness endpoint.
      if (config.adapter === 'llama-cpp') return failed(sample, health)
      return { ...sample, state: 'unavailable', reason: health.fault }
    }
    if (health && !health.ok && health.fault !== 'unsupported' && model.ok) {
      return { ...sample, state: 'unavailable', reason: health.fault }
    }
    if (primary.state !== 'known' && sample.published.state !== 'known') {
      if (!model.ok) {
        if (health && health.ok && (model.fault === 'unreachable' || model.fault === 'timeout')) {
          return { ...sample, state: 'unavailable', reason: model.fault }
        }
        return failed(sample, model)
      }
      return { ...sample, state: 'unavailable', reason: 'invalid' }
    }
    if (metrics) {
      const [running, queued, output] = metricsByAdapter[config.adapter]
      sample.running = sumGauge(metrics, running)
      sample.queued = sumGauge(metrics, queued)
      const values = metrics.ok ? prometheus(metrics.data, output) : undefined
      const nextCounter = values ? { at: metrics.at, values } : undefined
      const speed = nextCounter ? counterRate(nextCounter, lastCounter) : undefined
      lastCounter = nextCounter
      sample.throughput = speed === undefined ? missing(metrics.path, metrics.at, metrics.ok ? undefined : metrics.fault) :
        known(speed, metrics.path, metrics.at)
    }
    status(sample)
    return sample
  }
}
