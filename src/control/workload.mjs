// A forwarded request can also appear in native scheduler counts. Keep each reading separate.
export function controlWorkloads(value) {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > 2) return null
  const sources = new Set()
  const validCount = count => Number.isSafeInteger(count) && count >= 0
  for (const item of value) {
    if (!item || !['muse-bridge','muse-native'].includes(item.source) || sources.has(item.source) ||
        !validCount(item.active) || !validCount(item.queued) ||
        (item.source === 'muse-native' && !validCount(item.loading))) return null
    sources.add(item.source)
  }
  return value.map(({source,active,queued,loading}) => ({source,active,queued,
    ...(source === 'muse-native' ? {loading} : {})}))
}

export function hasWork({active,queued,workloads = []}) {
  return Boolean(active || queued || workloads.some(reading => reading.active || reading.queued || reading.loading))
}
