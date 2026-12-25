import { controlWorkloads, hasWork } from './workload.mjs'
import { randomUUID, sign, verify } from 'node:crypto'
import { validModel, validTarget } from './schema.mjs'
export { validModel, validTarget } from './schema.mjs'

export const TARGET = 'farlantern/simulator/isolation/v1'
export const MODELS = Object.freeze(['demo-model-a','demo-model-b'])
const ACTIONS = ['start','stop','switch']
const INTENTS = ['status','preview','commit','result']
const TTL = 15000
const uuid = (value) => typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value)
const deviceId = (value) => typeof value === 'string' && /^[a-z][a-z0-9-]{0,31}$/.test(value)

const result = (status, code, fields = {}) => ({status,code,...fields})

export function signingBytes(request) {
  return Buffer.from(JSON.stringify([
    request.target,request.epoch,request.device,request.intent,request.action,request.model,
    request.requestId,request.operationId,request.ticket,request.issuedAt,request.expiresAt
  ]))
}

function validRequest(r, now, target, models) {
  return r && Object.keys(r).length === 12 && r.target === target && uuid(r.epoch) && deviceId(r.device) &&
    INTENTS.includes(r.intent) && uuid(r.requestId) && Number.isSafeInteger(r.issuedAt) &&
    Number.isSafeInteger(r.expiresAt) && r.issuedAt <= now + 1000 && r.expiresAt > now &&
    r.expiresAt > r.issuedAt && r.expiresAt - r.issuedAt <= TTL && typeof r.signature === 'string' &&
    /^[A-Za-z0-9_-]{86}$/.test(r.signature) &&
    (r.intent === 'status' ? r.action === null && r.model === null && r.operationId === null && r.ticket === null
      : uuid(r.operationId) && ACTIONS.includes(r.action) &&
        (r.action === 'switch' ? models.includes(r.model) : r.model === null) &&
        (r.intent === 'commit' ? uuid(r.ticket) : r.ticket === null))
}

export function signRequest(privateKey, fields) {
  if (privateKey.asymmetricKeyType !== 'ed25519') throw new Error('device-key-type')
  const inner = {target:TARGET, ...fields}
  return {...inner,signature:sign(null,signingBytes(inner),privateKey).toString('base64url')}
}

function observation(value, now, models) {
  if (!value || !['running','stopped'].includes(value.state) ||
      !Number.isSafeInteger(value.at) || now - value.at > 3000 || value.at > now + 1000 ||
      !uuid(value.revision) || !models.includes(value.model) ||
      !Number.isSafeInteger(value.active) || value.active < 0 || !Number.isSafeInteger(value.queued) || value.queued < 0 ||
      typeof value.healthy !== 'boolean' || typeof value.accepting !== 'boolean' ||
      (value.state === 'stopped' && (value.accepting || value.active || value.queued))) return null
  const workloads = controlWorkloads(value.workloads)
  if (!workloads || (value.state === 'stopped' && hasWork({...value,workloads}))) return null
  return {
    state:value.state, at:value.at, revision:value.revision, model:value.model,
    active:value.active, queued:value.queued, healthy:value.healthy, accepting:value.accepting,
    coverage:value.coverage === true, ...(workloads.length ? {workloads} : {})
  }
}

function refusal(state, r) {
  if (!state) return 'unknown-engine-state'
  if (hasWork(state)) return 'engine-busy'
  if (!state.coverage) return 'admission-unverified'
  if (state.state === 'running' && !state.healthy) return 'engine-unhealthy'
  if (r.action === 'switch' && state.model === r.model) return 'model-already-active'
  if (r.action === 'start' ? state.state !== 'stopped' : state.state !== 'running') return 'invalid-engine-phase'
  return null
}

// The broker is usable only with an adapter that owns all admission paths and
// the supervisor. The adapter never accepts a launcher, file path or process API.
export function createTargetController({ adapter, devices, journal, target = TARGET, models = MODELS, now = Date.now }) {
  if (!validTarget(target) || !Array.isArray(models) || !models.length || models.length > 32 ||
      new Set(models).size !== models.length || !models.every(validModel)) throw new Error('invalid-controller-target')
  const epoch = randomUUID()
  const seen = new Map()
  const tickets = new Map()
  const operations = new Map(journal?.records ?? [])
  let executing = false
  let recoveryRequired = [...operations.values()].some(({outcome}) => outcome.status === 202 || outcome.recoveryRequired)
  for (const record of operations.values()) {
    if (record.outcome.status === 202) record.outcome = result(503,"interrupted-operation-unknown",{recoveryRequired:true})
  }
  const read = async () => observation(await adapter.read().catch(() => null),now(),models)
  const trim = () => {
    for (const [id,expires] of seen) if (expires <= now()) seen.delete(id)
    for (const [id,ticket] of tickets) if (ticket.expires <= now()) tickets.delete(id)
  }
  return {
    epoch,
    busy: () => executing,
    async dispatch(r) {
      trim()
      if (!validRequest(r,now(),target,models) || r.epoch !== epoch) return result(400,'invalid-or-expired-request')
      const device = devices.get(r.device)
      if (!device || device.publicKey.asymmetricKeyType !== 'ed25519' ||
          !verify(null,signingBytes(r),device.publicKey,Buffer.from(r.signature,'base64url'))) return result(403,'device-unverified')
      if (r.intent === 'status' ? !device.read : !device.actions.includes(r.action)) return result(403,'action-denied')
      const nonce = r.device + ':' + r.requestId
      if (seen.has(nonce)) return result(409,'signature-replay')
      if (seen.size >= 4096) return result(429,'request-capacity')
      seen.set(nonce,r.expiresAt)
      if (r.intent === 'status') {
        const state = await read()
        return result(200,'status',{state,recoveryRequired,executing,
          capabilities:{ actions:device.actions.filter(action => ACTIONS.includes(action)), models }})
      }
      const key = r.device + ':' + r.operationId
      const previous = operations.get(key)
      if (previous && (previous.action !== r.action || previous.model !== r.model)) return result(409,'idempotency-conflict')
      if (r.intent === 'result') return previous?.outcome ?? result(404,'operation-unknown')
      if (previous) return previous.outcome
      if (recoveryRequired) return result(423,'recovery-required')
      if (r.intent === 'preview') {
        const state = await read()
        const blocked = refusal(state,r)
        if (blocked) return result(409,blocked,{state})
        if (tickets.size >= 256) return result(429,'preview-capacity')
        const ticket = randomUUID()
        const expires = now() + TTL
        tickets.set(ticket,{key,action:r.action,model:r.model,revision:state.revision,expires})
        return result(200,'confirm',{ticket,expires,state,targetModel:r.model ?? state.model})
      }
      const confirmed = tickets.get(r.ticket)
      if (!confirmed || confirmed.key !== key || confirmed.action !== r.action ||
          confirmed.model !== r.model || confirmed.expires <= now()) return result(409,'confirmation-required')
      if (executing) return result(409,'operation-in-progress')
      if (operations.size >= 1024) return result(429,'operation-capacity')
      tickets.delete(r.ticket)
      executing = true
      const record = {action:r.action,model:r.model,outcome:result(202,'running')}
      operations.set(key,record)
      let lease = null, attemptedMutation = false, prior, outcome
      try {
        if (journal) await journal.save(operations)
        prior = await read()
        const blocked = refusal(prior,r) || (prior.revision !== confirmed.revision ? 'confirmed-state-changed' : null)
        if (blocked) {
          outcome = result(409,blocked,{state:prior})
        } else if (adapter.atomicTransition) {
          // The installed owner operation owns admission, drain and recovery.
          const applied = await adapter.atomicTransition(prior, r.action, r.model ?? prior.model, r.operationId)
          const observed = await read()
          if (applied === 'completed' && observed?.model === (r.model ?? prior.model) && observed.coverage &&
              (r.action === 'stop' ? observed.state === 'stopped' && !observed.accepting
                : observed.state === 'running' && observed.healthy && observed.accepting)) outcome = result(200,'completed')
          else if (applied === 'busy' && observed?.model === prior.model) outcome = result(409,'engine-busy')
          else if (applied === 'restored' && observed?.model === prior.model && observed.state === prior.state &&
              observed.healthy && observed.coverage) outcome = result(502,'operation-failed-restored')
          else {
            recoveryRequired = true
            outcome = result(503,'manual-recovery-required')
          }
        } else {
          // Atomic compare-and-close must fence arrivals before returning a lease.
          lease = await adapter.acquire(prior.revision)
          const latest = await read()
          if (!lease || !latest?.coverage || latest.accepting || hasWork(latest) ||
              latest.model !== prior.model || latest.state !== prior.state) {
            outcome = result(409,'drain-not-proven',{state:latest})
          } else {
            attemptedMutation = true
            const target = r.model ?? prior.model
            await adapter.apply(lease,r.action,target)
            const after = await read()
            if (!after?.coverage || after.accepting || hasWork(after) || after.model !== target ||
                (r.action === 'stop' ? after.state !== 'stopped' : after.state !== 'running' || !after.healthy)) {
              throw new Error('readback-mismatch')
            }
            outcome = result(200,'completed')
          }
        }
      } catch {
        if (attemptedMutation && lease) {
          try {
            await adapter.restore(lease,prior)
            const restored = await read()
            if (!restored?.coverage || restored.accepting || hasWork(restored) ||
                restored.model !== prior.model || restored.state !== prior.state || restored.healthy !== prior.healthy) {
              throw new Error('rollback-readback-mismatch')
            }
            outcome = result(502,'operation-failed-restored')
          } catch {
            recoveryRequired = true
            outcome = result(503,'manual-recovery-required')
          }
        } else {
          outcome = result(503,'admission-transition-unknown')
          recoveryRequired = true
        }
      } finally {
        if (lease && !recoveryRequired) {
          try {
            await adapter.release(lease)
          } catch {
            recoveryRequired = true
            outcome = result(503,'manual-recovery-required')
          }
        }
        const state = await read()
        if (!recoveryRequired && lease) {
          const model = r.model ?? prior.model
          const expected = r.action === 'stop' ? 'stopped' : 'running'
          const completed = outcome?.code === 'completed'
          const restored = outcome?.code === 'operation-failed-restored'
          const unverifiable = !state || !state.coverage ||
            (completed && (state.model !== model || state.state !== expected ||
              state.accepting !== (expected === 'running') || (expected === 'running' && !state.healthy))) ||
            (restored && (state.model !== prior.model || state.state !== prior.state ||
              state.accepting !== prior.accepting || state.healthy !== prior.healthy))
          if (unverifiable) {
            recoveryRequired = true
            await adapter.fence?.().catch(()=>{})
            outcome = result(503,'manual-recovery-required')
          }
        }
        record.outcome = {...outcome,state,recoveryRequired}
        if (journal) {
          try { await journal.save(operations) }
          catch {
            recoveryRequired = true
            await adapter.fence?.().catch(()=>{})
            record.outcome = result(503,"receipt-persistence-unknown",{recoveryRequired:true})
          }
        }
        executing = false
      }
      return record.outcome
    }
  }
}

export const createIsolationController = createTargetController
