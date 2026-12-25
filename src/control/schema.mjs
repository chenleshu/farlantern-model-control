export const validModel = value => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,95}$/.test(value)
export const validTarget = value => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9/._:-]{0,159}$/.test(value)
export const deviceName = value => typeof value === 'string' && /^[a-z][a-z0-9-]{0,31}$/.test(value)
export function controlAddress(value) {
  if (typeof value !== 'string' || value.length > 300 || /[\x00-\x20\\]/.test(value)) throw Error('invalid-control-url')
  const url = new URL(value)
  const loopback = url.hostname === '127.0.0.1' || url.hostname === '[::1]'
  if (url.username || url.password || url.search || url.hash || url.pathname !== '/' ||
      !(url.protocol === 'https:' || (url.protocol === 'http:' && loopback))) throw Error('invalid-control-url')
  return url.origin
}
