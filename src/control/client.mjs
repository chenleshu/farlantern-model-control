import { controlWorkloads, hasWork } from './workload.mjs'
import { randomUUID } from 'node:crypto'
import { request as http } from 'node:http'
import { request as https } from 'node:https'
import { signRequest } from './controller.mjs'
import { controlAddress, deviceName, validTarget, validModel } from './schema.mjs'
export { controlAddress, deviceName } from './schema.mjs'

export const actions = ['start','stop','switch']
export const uuid = value => typeof value === 'string' &&
  /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value)
const codeName = value => typeof value === 'string' && /^[a-z][a-z0-9-]{0,78}$/.test(value)
const count = value => Number.isSafeInteger(value) && value >= 0
export const rejected = code => ({code})

function exchange(origin,path,body,ms) {
  return new Promise((resolve,reject) => {
    const url = new URL(path,origin)
    const send = url.protocol === 'https:' ? https : http
    const encoded = body === undefined ? undefined : JSON.stringify(body)
    const req = send(url,{agent:false,method:encoded ? 'POST' : 'GET',signal:AbortSignal.timeout(ms),
      headers:{accept:'application/json',...(encoded && {'content-type':'application/json','content-length':Buffer.byteLength(encoded)})}},async res => {
      try {
        if (res.statusCode < 200 || res.statusCode >= 600 || res.statusCode >= 300 && res.statusCode < 400)
          throw Error('invalid-target-response')
        let bytes = 0
        const chunks = []
        for await (const chunk of res) {
          bytes += chunk.length
          if (bytes > 8192) throw Error('invalid-target-response')
          chunks.push(chunk)
        }
        resolve({httpStatus:res.statusCode,value:JSON.parse(Buffer.concat(chunks).toString('utf8'))})
      } catch (error) { res.destroy(); reject(error) }
    })
    req.once('error',reject)
    req.end(encoded)
  })
}

export function createClient(config,key,{readMs = 3500, commitMs = 115_000} = {}) {
  const origin = controlAddress(config.url)
  if (!validTarget(config.target) || !deviceName(config.device)) throw Error('invalid-target')
  async function discover() {
    const {httpStatus,value} = await exchange(origin,'/v1/control/info',undefined,readMs)
    if (httpStatus !== 200 || value?.protocol !== 'farlantern-signed-control/v1' ||
        value.target !== config.target || !uuid(value.epoch)) throw Error('target-unsupported')
    return value.epoch
  }
  return {
    discover,
    async send(epoch,intent,operation = {}) {
      const at = Date.now()
      const input = signRequest(key,{
        target:config.target,epoch,device:config.device,intent,
        requestId:randomUUID(),issuedAt:at,expiresAt:at+12_000,
        action:operation.action ?? null,model:operation.model ?? null,
        operationId:operation.operationId ?? null,ticket:intent === 'commit' ? operation.ticket : null
      })
      const {httpStatus,value} = await exchange(origin,'/v1/control/operation',input,intent === 'commit' ? commitMs : readMs)
      if (httpStatus !== value?.status || !codeName(value.code)) throw Error('invalid-target-response')
      return value
    }
  }
}

export function stateOf(reply,now = Date.now()) {
  const state = reply?.state
  if (!state || !['running','stopped'].includes(state.state) ||
      !count(state.at) || now-state.at > 5000 || state.at > now+1000 ||
      !validModel(state.model) || !count(state.active) || !count(state.queued) ||
      !['healthy','accepting','coverage'].every(k => typeof state[k] === 'boolean')) return null
  const workloads = controlWorkloads(state.workloads)
  if (!workloads) return null
  return {phase:state.state,model:state.model,active:state.active,queued:state.queued,at:state.at,
    ...(workloads.length ? {workloads} : {}),
    healthy:state.healthy,accepting:state.accepting,coverage:state.coverage}
}

export function permissionOf(reply,state) {
  if (reply.code !== 'status') return rejected(reply.code)
  if (reply.recoveryRequired) return rejected('manual-recovery-required')
  if (reply.executing) return rejected('operation-in-progress')
  if (!state) return rejected('unknown-engine-state')
  if (hasWork(state)) return rejected('engine-busy')
  if (!state.coverage) return rejected('admission-unverified')
  if (state.phase === 'running' && !state.healthy) return rejected('engine-unhealthy')
  const grant = reply.capabilities
  if (!Array.isArray(grant?.actions) || !Array.isArray(grant?.models) || grant.models.length > 32 ||
      !grant.models.every(validModel)) return rejected('target-unsupported')
  if (!grant.actions.some(action => actions.includes(action))) return rejected('action-denied')
  return {code:'ready',actions:actions.filter(action => grant.actions.includes(action) &&
    (state.phase === 'stopped' ? action === 'start' : action !== 'start') &&
    (action !== 'switch' || grant.models.some(model => model !== state.model))),
    models:grant.models.filter(model => model !== state.model)}
}
