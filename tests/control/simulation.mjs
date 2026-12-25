import { createServer } from 'node:http'
import { generateKeyPairSync, randomUUID } from 'node:crypto'
import { createIsolationController, MODELS, signRequest } from '../../src/control/controller.mjs'

export async function startSimulation() {
  const device = 'simulation-operator'
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  let leased = null
  let state = { state: 'running', revision: randomUUID(), model: MODELS[0], active: 0, queued: 0,
    healthy: true, accepting: true, coverage: true }
  const adapter = {
    async read() { return { ...state, at: Date.now() } },
    async acquire(revision) {
      if (leased || state.revision !== revision || state.active || state.queued) return null
      leased = randomUUID()
      state = { ...state, accepting: false }
      return leased
    },
    async apply(lease, action, model) {
      if (lease !== leased || state.accepting) throw Error('invalid-lease')
      state = { ...state, model, state: action === 'stop' ? 'stopped' : 'running',
        healthy: action !== 'stop', revision: randomUUID() }
    },
    async restore(lease, previous) {
      if (lease !== leased) throw Error('invalid-lease')
      state = { ...previous, accepting: false, revision: randomUUID() }
    },
    async release(lease) {
      if (lease !== leased) throw Error('invalid-lease')
      leased = null
      state = { ...state, accepting: state.state === 'running', revision: randomUUID() }
    },
    async fence() { state = { ...state, accepting: false } },
  }
  const target = createIsolationController({ adapter,
    devices: new Map([[device,{ publicKey, read: true, actions: ['start','stop','switch'] }]]) })
  const server = createServer(async (req,res) => {
    const reply = value => res.writeHead(value.status, {'content-type':'application/json','cache-control':'no-store'}).end(JSON.stringify(value))
    if (req.method !== 'POST' || req.url !== '/v1/isolation/operation')
      return reply({ status: 404, code: 'isolated-route' })
    try {
      let size = 0
      const chunks = []
      for await (const data of req) {
        size += data.length
        if (size > 4096) return reply({ status: 413, code: 'invalid-request' })
        chunks.push(data)
      }
      reply(await target.dispatch(JSON.parse(Buffer.concat(chunks).toString('utf8'))))
    } catch { if (!res.headersSent) reply({ status: 400, code: 'invalid-request' }) }
  })
  server.requestTimeout = 3000
  server.headersTimeout = 3000
  await new Promise((resolve,reject) => {
    server.once('error',reject)
    server.listen(0,'127.0.0.1',resolve)
  })
  const endpoint = 'http://127.0.0.1:' + server.address().port + '/v1/isolation/operation'
  async function send(fields) {
    const now = Date.now()
    const signed = signRequest(privateKey, {
      epoch: target.epoch, device, requestId: randomUUID(), issuedAt: now, expiresAt: now + 12000,
      action: null, model: null, operationId: null, ticket: null, ...fields
    })
    const response = await fetch(endpoint, {method:'POST', redirect:'error', credentials:'omit',
      signal:AbortSignal.timeout(3000), body:JSON.stringify(signed), headers:{'content-type':'application/json'}})
    return response.json()
  }
  return {
    setBusy(active) {
      if (leased || state.state !== 'running') return false
      state = { ...state, active: active ? 1 : 0, revision: randomUUID() }
      return true
    },
    send,
    close() { server.closeAllConnections(); server.close() },
  }
}

export function registerControl(orca) {
  let lab = null
  let enabling = null
  let confirmation = null
  let receipt = null
  let disposed = false
  let generation = 0
  const current = async () => {
    if (!lab) return { mode: 'read-only', models: MODELS, confirmation: null, receipt: null }
    const status = await lab.send({ intent: 'status' }).catch(() => null)
    return { mode: 'simulation', models: MODELS, state: status?.state ?? null,
      confirmation: confirmation && confirmation.expires > Date.now() ? confirmation : null, receipt }
  }
  orca.panels.handle('lab.status', current)
  orca.panels.handle('lab.enable', async input => {
    if (input?.mode !== 'simulated-engine' || disposed) return current()
    if (!lab && !enabling) {
      const epoch = ++generation
      const pending = startSimulation().then(target => {
        if (disposed || epoch !== generation) target.close()
        else lab = target
      }).finally(() => { if (enabling === pending) enabling = null })
      enabling = pending
    }
    if (enabling) await enabling
    return current()
  })
  orca.panels.handle('lab.preview', async input => {
    if (!lab || !['start','stop','switch'].includes(input?.action) ||
        (input.action === 'switch' ? !MODELS.includes(input.model) : input.model !== null)) return current()
    confirmation = null
    const request = { action: input.action, model: input.model, operationId: randomUUID() }
    const response = await lab.send({ intent: 'preview', ...request }).catch(() => null)
    if (response?.code === 'confirm') confirmation = { ...request, ticket: response.ticket, expires: response.expires }
    receipt = response?.code ?? 'transport-unknown'
    return current()
  })
  orca.panels.handle('lab.confirm', async input => {
    if (!lab || !confirmation || confirmation.expires <= Date.now() || input?.operationId !== confirmation.operationId)
      return current()
    const { expires: _expires, ...request } = confirmation
    confirmation = null
    const response = await lab.send({ intent: 'commit', ...request }).catch(() => null)
    receipt = response?.code ?? 'transport-unknown'
    // A lost result is looked up with the original operation, without repeating the commit.
    if (!response) {
      const { ticket: _ticket, ...original } = request
      const lookup = await lab.send({ intent: 'result', ...original }).catch(() => null)
      if (lookup?.status && lookup.status !== 404) receipt = lookup.code
    }
    return current()
  })
  orca.panels.handle('lab.busy', async input => {
    if (lab && typeof input?.active === 'boolean') lab.setBusy(input.active)
    return current()
  })
  orca.panels.handle('lab.disable', () => {
    generation++
    enabling = null
    lab?.close()
    lab = null
    confirmation = null
    receipt = null
    return current()
  })
  return () => { disposed = true; generation++; lab?.close(); lab = null }
}
