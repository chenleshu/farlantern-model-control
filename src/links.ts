import { label, number, only, record, STALE_MS, type HostLinks, type Signal, type SignalState } from './domain.ts'

const knownStates = new Set<SignalState>(['online', 'offline', 'unreachable', 'unknown', 'stale'])
const reasons = ['timeout', 'unavailable', 'unstamped', 'unconfigured', 'blocked']
const time = (raw: unknown, now: number): raw is number => Number.isSafeInteger(raw) && typeof raw === 'number' && raw > 0 && raw <= now + 5000
const percent = (value: unknown): value is number => number(value) && value <= 100
const unknown = (reason: Signal['reason'] = 'unavailable'): Signal => ({ state: 'unknown', reason })
export const unknownLinks = (reason?: Signal['reason']): HostLinks => ({ tailscale: unknown(reason), orca: unknown(reason) })

function signal(value: unknown, now: number): Signal {
  if (!record(value) || !only(value, 'state at reason') || !knownStates.has(value.state as SignalState)) return unknown()
  const state = value.state as SignalState
  const at = time(value.at, now) ? value.at : undefined
  const reason = reasons.includes(String(value.reason)) ? value.reason as Signal['reason'] : undefined
  if (state !== 'unknown' && !at) return unknown('unstamped')
  return { state: at && now - at > STALE_MS ? 'stale' : state, at, reason }
}
export function readLinks(value: unknown, now: number): HostLinks | null {
  if (!record(value) || value.version !== 1 || !only(value, 'version tailscale orca resources maintenance')) return null
  const result: HostLinks = { tailscale: signal(value.tailscale, now), orca: signal(value.orca, now) }
  const r = value.resources
  const m = value.maintenance
  if (record(m) && typeof m.from === 'number' && typeof m.to === 'number' &&
      Number.isSafeInteger(m.from) && Number.isSafeInteger(m.to) && m.from <= now && now < m.to &&
      m.to - m.from < 24 * 3600_000) result.maintenance = { from:m.from, to:m.to }
  if (record(r) && time(r.at, now) && now - r.at <= 86_400_000 && label(r.source)) {
    const s: HostLinks['resources'] = { at: r.at, source: r.source }
    for (const k of ['cpu', 'ram', 'gpu'] as const) if (percent(r[k])) s[k] = r[k]
    if (number(r.gpuMemory)) s.gpuMemory = r.gpuMemory
    if (Object.keys(s).length > 2) result.resources = { ...s, stale: now - r.at > STALE_MS }
  }
  return result
}
export function expireLinks(links: HostLinks, now: number): HostLinks {
  const at = links.resources?.at
  return { tailscale: signal(links.tailscale, now), orca: signal(links.orca, now),
    ...(links.maintenance && now < links.maintenance.to ? { maintenance:links.maintenance } : {}),
    ...(at && links.resources && now - at <= 86_400_000
      ? { resources: { ...links.resources, stale: now - at > STALE_MS } } : {}) }
}
export function linkState(links: HostLinks) {
  const states = [links.tailscale.state, links.orca.state]
  if (states.includes('online')) return 'online'
  if (states.every(s => s === 'offline')) return 'offline'
  return 'unavailable'
}
