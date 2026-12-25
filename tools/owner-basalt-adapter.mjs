import { count, jsonAt, readOwnerPath, revision } from './control-read.mjs'

// Only the target host can use the existing owner-only loopback API.
export function basaltOwnerAdapter(config,{read=jsonAt}={}) {
  const models=config.models
  const seconds = config.timeoutSeconds ?? 20
  if (!Number.isInteger(seconds) || seconds<1 || seconds>30) throw Error('invalid-owner-timeout')
  if (!Array.isArray(models) || models.length !== 2) throw Error('owner-model-allowlist-required')
  let stopped=null
  let ownerSnapshot
  async function owner(action,model,id) {
    const value=JSON.parse(await readOwnerPath(config.ownerConfig,{privateFile:true}))
    if (!Number.isInteger(value.admin_port) || value.admin_port<1024 || value.admin_port>65535 ||
        typeof value.token!=='string' || !/^[A-Za-z0-9_-]{24,180}$/.test(value.token)) throw Error('invalid-owner-config')
    const body = {action,timeout:seconds,...(model && {model}),...(id && {id})}
    return read('http://127.0.0.1:'+value.admin_port+'/local/owner',
      {body,token:value.token,ms:action==='status' ? 3000 : 4*seconds*1000+6000})
  }
  async function readback() {
    const {status,value}=await owner('status')
    if (status!==200) return null
    const gate=value?.gate, native=value?.engine, quad=value?.quadQueued
    if (!gate || typeof gate.open!=='boolean' || !/^[a-f0-9]{32}$/.test(gate.epoch) ||
        !gate.connections || Array.isArray(gate.connections) || typeof gate.connections!=='object' ||
        !Object.values(gate.connections).every(count) || !count(quad)) return null
    const connections=Object.values(gate.connections).reduce((a,b)=>a+b,0)
    if (native===null && stopped?.epoch===gate.epoch && !gate.open && !connections && !quad) {
      ownerSnapshot={epoch:gate.epoch,identity:null,gateOpen:false}
      return {state:'stopped',model:stopped.model,at:Date.now(),healthy:false,active:0,queued:0,accepting:false,
        coverage:true,revision:revision([gate.epoch,stopped.model,'stopped'])}
    }
    if (!native || !/^[a-f0-9]{32}$/.test(native.identity) || !models.includes(native.model) ||
        !count(native.active) || !count(native.queued)) return null
    ownerSnapshot={epoch:gate.epoch,identity:native.identity,gateOpen:gate.open}
    const active=Math.max(native.active,connections)
    const queued=Math.max(native.queued,quad)
    return {state:'running',model:native.model,at:Date.now(),healthy:true,active,queued,
      accepting:gate.open,coverage:gate.open,revision:revision([gate.epoch,native.identity,gate.open,active,queued])}
  }
  return {
    read:readback,
    async atomicTransition(prior,action,model,operationId) {
      const state=await readback()
      if (!state || state.revision!==prior.revision || state.active || state.queued) return 'busy'
      const before=ownerSnapshot
      if ((action==='start' && state.state!=='stopped') || (action!=='start' && !state.accepting)) return 'busy'
      const result=await owner(action,action==='stop' ? null : model,operationId)
      if (result.status!==200) return 'unknown'
      const body=result.value
      if (body?.gate?.epoch!==before.epoch) return 'unknown'
      if (action==='stop') {
        if (body.code!=='completed' || body.engine!==null || body.gate.open ||
            !Object.values(body.gate.connections ?? {missing:1}).every(x=>x===0) || body.quadQueued!==0) return 'unknown'
        stopped={epoch:before.epoch,model:prior.model}
        return 'completed'
      }
      if (action==='switch') {
        if (body.code==='restored') return 'restored'
        return body.code==='switched' ? 'completed' : 'unknown'
      }
      if (body.code!=='completed' || body.engine?.model!==model || body.gate.open ||
          body.engine.active!==0 || body.engine.queued!==0 || body.quadQueued!==0) return 'unknown'
      const resume=await owner('resume',null,revision([operationId,'resume']))
      if (resume.status!==200 || resume.value?.gate?.epoch!==before.epoch ||
          resume.value?.engine?.identity!==body.engine.identity || resume.value?.gate?.open!==true) return 'unknown'
      stopped=null
      return 'completed'
    }
  }
}
