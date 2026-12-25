import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstat, realpath } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { promisify } from 'node:util'
import { hasWork } from '../src/control/workload.mjs'
import { count, delay, jsonAt, localUrl, readOwnerPath, revision } from './control-read.mjs'

const exec = promisify(execFile)
export const macModels = ['muse','qwen4']
export function macSelectorAdapter(config,{platform=process.platform,execute=exec,read=jsonAt,wait=delay}={}) {
  if (platform!=='darwin' || !isAbsolute(config.python)) throw Error('mac-selector-host-required')
  const monitor = localUrl(config.monitorUrl)
  const guard = localUrl(config.guardUrl)
  const museStatus = localUrl(config.museStatusUrl)
  if (monitor.pathname !== '/local-engines/v1' || guard.pathname !== '/health' ||
      museStatus.pathname !== '/api/status') throw Error('invalid-selector-read-route')
  async function verified() {
    const current = JSON.parse(await readOwnerPath(config.monitorConfig,{privateFile:true,max:262_144}))
    const script = await readOwnerPath(config.selector,{max:262_144})
    const digest = createHash('sha256').update(script).digest('hex')
    if (current.sharedStartup?.localSelector !== config.selector ||
        current.qwen?.files?.[config.selector] !== digest || config.selectorSha256 !== digest)
      throw Error('selector-integrity-failed')
    const python = await realpath(config.python)
    const executable = await lstat(python)
    if (python !== config.pythonRealpath || !executable.isFile() ||
        ![0,process.getuid()].includes(executable.uid) || executable.mode & 0o022)
      throw Error('selector-interpreter-unverified')
  }
  async function observation() {
    await verified()
    const [fleet,bridge,native] = await Promise.all([
      read(monitor), read(guard),
      read(museStatus).catch(error => {
        if (error?.code !== 'ECONNREFUSED') throw error
        // An explicit loopback refusal is evidence of no listener, not a synthetic zero.
        return null
      })
    ])
    const packet=fleet.value, health=bridge.value
    const model=packet?.selectedEngine
    if (fleet.status !== 200 || bridge.status !== 200 || health?.status!=='ok' ||
        !macModels.includes(model) || health.selected!==model || typeof health.muse_running !== 'boolean') return null
    const sampled = health.request_counts
    const now = Date.now()
    const fresh = at => count(at) && now-at <= 3000 && at <= now+500
    if (!fresh(sampled?.sampled_at_ms) || !count(sampled.active) || !count(sampled.queued)) return null
    const workloads = [{source:'muse-bridge',active:sampled.active,queued:sampled.queued}]
    const row=Array.isArray(packet.sensors) && packet.sensors.find(item=>item?.id===model)
    if (!fresh(row?.at)) return null
    let active=row.active, queued=row.queued
    if (model === 'muse') {
      active=sampled.active
      queued=sampled.queued
    } else if (health.muse_running || !['idle','busy','online','parked'].includes(row.availability)) return null
    if (health.muse_running) {
      const bits = native?.value
      if (native?.status !== 200 || bits?.status !== 'ok' || !row.model || bits.default_model !== row.model ||
          !count(bits.active_requests) || !count(bits.waiting_requests) || !count(bits.models_loading)) return null
      workloads.push({source:'muse-native',active:bits.active_requests,queued:bits.waiting_requests,loading:bits.models_loading})
    } else if (native !== null) {
      // A native listener outside the bridge's own process observation is unverified.
      return null
    }
    if (!count(active) || !count(queued)) return null
    const at = Math.min(row.at, sampled.sampled_at_ms)
    return {state:'running',model,at,active,queued,workloads,healthy:true,accepting:true,coverage:true,
      revision:revision([model,active,queued,workloads,health.muse_running,row.model])}
  }
  return {
    read:observation,
    async atomicTransition(prior,action,model) {
      if (action!=='switch' || !macModels.includes(model) || model===prior.model) return 'unknown'
      const current=await observation()
      if (!current || !current.coverage || current.revision!==prior.revision || hasWork(current)) return 'busy'
      await verified()
      let failed = null
      try {
        const result=await execute(config.python,['-B',config.selector,model,'--expected',prior.model],
          {maxBuffer:8192,timeout:115_000,env:{PATH:'/usr/bin:/bin:/usr/sbin:/sbin',LANG:'C.UTF-8'}})
        if (JSON.parse(result.stdout).selected!==model) return 'unknown'
      } catch(error) { failed=error }
      // The existing selector owns rollback. Never invoke it again after an ambiguous result.
      const ended=Date.now()
      const limit=ended+7500
      do {
        const next=await observation().catch(()=>null)
        if (!failed && next?.model===model && next.at>=ended) return 'completed'
        if (failed && next?.model===prior.model && next.at>=ended) {
          const text=String(failed.stderr ?? '')
          if (/^(Selection changed|The other local engine is active or a switch is in progress|.*active or cannot be verified|.*starting\.)/i.test(text))
            return 'busy'
          if (!failed.killed && /did not reach ready/i.test(text) && model==='qwen4' && prior.model==='muse')
            return 'restored'
        }
        await wait(250)
      } while(Date.now()<limit)
      return 'unknown'
    }
  }
}
