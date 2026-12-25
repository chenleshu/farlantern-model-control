import { privateIdentity, newIdentity, identityInfo } from './identity.mjs'
import { record } from '../domain'
import type { OrcaWorkerApi } from 'orca/worker'
import type { JsonValue } from 'orca'
import { createClient, permissionOf, stateOf, actions, type Action, type Operation,
  type ControlState, type TargetConfig, type TargetReply } from './client.mjs'
import { validModel } from './controller.mjs'

type Preview = { operation: Operation; config: TargetConfig; epoch: string; expires: number }
type Pending = { operation: Operation; config: TargetConfig; terminal?: string }
export type ControlView = { code: string; state?: ControlState | null; actions?: Action[]; models?: string[];
  preview?: { action: Action; model: string | null; expires: number; operationId: string }; receipt?: string }
type Device = { code: string; publicKey?: string; fingerprint?: string }
const ledgerKey = 'control.operations.v1'
const same = (a: TargetConfig | undefined,b: TargetConfig | undefined) => !!a && !!b &&
  a.url === b.url && a.target === b.target && a.device === b.device
const boundedId = (raw: unknown): raw is string => typeof raw === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,119}$/.test(raw)
const wire = (value: unknown): JsonValue => JSON.parse(JSON.stringify(value))
const resultError = (error: unknown) => error instanceof Error && error.message === 'target-unsupported'
  ? 'target-unsupported' : 'control-unreachable'

export async function registerControl(orca: OrcaWorkerApi, targetFor: (id: string) => TargetConfig | undefined) {
  const saved = await orca.storage.get(ledgerKey)
  const ledger = new Map<string,Pending>(Array.isArray(saved) ? saved as unknown as [string,Pending][] : [])
  const previews = new Map<string,Preview>()
  const locks = new Set<string>()
  const generating = new Set<string>()
  let storageWrite = Promise.resolve()
  let disposed = false
  const blocked = (id: string) => locks.has(id) || Boolean(ledger.get(id) && !ledger.get(id)?.terminal)
  const secret = (id: string) => 'farlantern-control-ed25519:' + id
  async function store() {
    const data = wire([...ledger])
    const write = storageWrite.then(() => orca.storage.set(ledgerKey,data))
    storageWrite = write.then(() => undefined, () => undefined)
    await write
  }
  async function loadKey(id: string) {
    if ((await orca.host.call('secrets.protection',undefined)).status !== 'os-keyring') return null
    const pem = await orca.secrets.get(secret(id))
    if (!pem) return null
    return privateIdentity(pem)
  }
  async function link(id: string) {
    const conf = targetFor(id)
    if (!conf) return { code:'read-only' }
    if (disposed) return { code:'control-unreachable' }
    let key
    try { key = await loadKey(id) } catch { return { code:'device-key-unavailable' } }
    if (!key) return { code:'device-key-unavailable' }
    try {
      const client = createClient(conf,key)
      const epoch = await client.discover()
      return { conf,client,epoch }
    } catch (error) { return { code:resultError(error) } }
  }

  function settle(code: string) {
    if (['running','operation-unknown','invalid-or-expired-request','device-unverified','action-denied','operation-in-progress',
      'invalid-target-response','control-unreachable'].includes(code)) return undefined
    return code
  }
  async function recordResult(id:string, current:Pending, reply:TargetReply) {
    const terminal = settle(reply.code)
    if (!terminal || ledger.get(id) !== current) return
    current.terminal = terminal
    try { await store() } catch { delete current.terminal }
  }
  async function status(id: string): Promise<ControlView> {
    const pending = ledger.get(id)
    const target = await link(id)
    if (!target.client) return { code:pending && !pending.terminal ? 'result-unknown' : target.code ?? 'control-unreachable' }
    const { client,epoch,conf } = target
    try {
      if (pending && !pending.terminal && same(pending.config,conf) && !locks.has(id)) {
        const receipt = await client.send(epoch,'result',pending.operation).catch(() => null)
        if (receipt) await recordResult(id,pending,receipt)
      }
      const reply = await client.send(epoch,'status')
      const state = stateOf(reply)
      if (pending && !pending.terminal) return { code:locks.has(id) ? 'operation-in-progress' : 'result-unknown',state }
      const permission = permissionOf(reply,state)
      return { ...permission,state,...(pending?.terminal && {receipt:pending.terminal}) }
    } catch { return { code:pending && !pending.terminal ? 'result-unknown' : 'control-unreachable' } }
  }
  async function device(id: string, create: boolean): Promise<Device> {
    if (!targetFor(id)) return { code:'read-only' }
    try {
      if ((await orca.host.call('secrets.protection',undefined)).status !== 'os-keyring') return { code:'device-key-unavailable' }
      let key = await loadKey(id)
      if (!key && create && !generating.has(id) && !blocked(id)) {
        generating.add(id)
        try {
          key = await loadKey(id)
          if (!key) {
            const identity = newIdentity()
            key = identity.key
            await orca.secrets.set(secret(id),identity.pem)
          }
        } finally { generating.delete(id) }
      }
      if (!key) return { code:'device-key-unavailable' }
      return { code:'device-ready',...identityInfo(key) }
    } catch { return { code:'device-key-unavailable' } }
  }
  async function preview(id: string, action: Action, model: string | null): Promise<ControlView> {
    if (!actions.includes(action) || (action === 'switch' ? !validModel(model) : model !== null)) return {code:'invalid-action'}
    if (blocked(id)) return status(id)
    previews.delete(id)
    const target = await link(id)
    if (!target.client) return {code:target.code ?? 'control-unreachable'}
    try {
      const { client,epoch,conf } = target
      const stateReply = await client.send(epoch,'status')
      const state = stateOf(stateReply)
      const allowed = permissionOf(stateReply,state)
      if (allowed.code !== 'ready' || !allowed.actions?.includes(action) || (model && !allowed.models?.includes(model)))
        return {code:allowed.code === 'ready' ? 'unsupported-action' : allowed.code,state}
      const operation: Operation = {action,model,operationId:crypto.randomUUID()}
      const answer = await client.send(epoch,'preview',operation)
      if (answer.code !== 'confirm' || typeof answer.ticket !== 'string' ||
          typeof answer.expires !== 'number' || answer.expires <= Date.now() || answer.expires > Date.now()+16_000)
        return {code:answer.code === 'confirm' ? 'invalid-target-response' : answer.code,state:stateOf(answer)}
      if (blocked(id) || !same(conf,targetFor(id))) return {code:'preview-invalid'}
      previews.set(id,{operation:{...operation,ticket:answer.ticket},config:conf,epoch,expires:answer.expires})
      return {code:'confirm',state:stateOf(answer),preview:{action,model,expires:answer.expires,operationId:operation.operationId}}
    } catch { return {code:'control-unreachable'} }
  }
  async function confirm(id: string, operationId: unknown): Promise<ControlView> {
    if (blocked(id)) return status(id)
    const plan = previews.get(id)
    if (!plan || plan.operation.operationId !== operationId || plan.expires <= Date.now() ||
        !same(plan.config,targetFor(id))) return {code:'preview-invalid'}
    previews.delete(id)
    locks.add(id)
    let issued = false
    try {
      const target = await link(id)
      if (!target.client || target.epoch !== plan.epoch || !same(plan.config,target.conf) ||
          !same(plan.config,targetFor(id)) || plan.expires <= Date.now()) return {code:'preview-invalid'}
      const prior = ledger.get(id)
      const current = {operation:plan.operation,config:plan.config}
      ledger.set(id,current)
      try { await store() } catch {
        if (prior) ledger.set(id,prior)
        else ledger.delete(id)
        return {code:'receipt-persistence-unknown'}
      }
      if (disposed || !same(plan.config,targetFor(id)) || plan.expires <= Date.now()) {
        await recordResult(id,current,{status:409,code:'preview-invalid'})
        return {code:'preview-invalid'}
      }
      issued = true
      // The network operation continues independently of the panel. There is exactly one commit.
      void target.client.send(plan.epoch,'commit',plan.operation)
        .then(answer => recordResult(id,current,answer), () => {})
        .finally(() => locks.delete(id))
      return {code:'operation-in-progress'}
    } finally { if (!issued) locks.delete(id) }
  }
  orca.panels.handle('control.status', input => record(input) && boundedId(input.hostId) ? status(input.hostId).then(wire) : wire({code:'unknown-host'}))
  orca.panels.handle('control.device', input => record(input) && boundedId(input.hostId) ? device(input.hostId,input.create === true).then(wire) : wire({code:'unknown-host'}))
  orca.panels.handle('control.preview', input => record(input) && boundedId(input.hostId) && typeof input.action === 'string' &&
    (typeof input.model === 'string' || input.model === null) ?
    preview(input.hostId,input.action as Action,input.model).then(wire) : wire({code:'invalid-action'}))
  orca.panels.handle('control.confirm', input => record(input) && boundedId(input.hostId) ?
    confirm(input.hostId,input.operationId).then(wire) : wire({code:'unknown-host'}))
  return { blocked, dispose:() => { disposed = true; previews.clear() } }
}
