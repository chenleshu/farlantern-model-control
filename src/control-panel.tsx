import { atom, Badge, Button, Card, Heading, plugin, read, Row, Select, set, Stack, Text, Textarea } from 'orca'
import type { Dashboard } from './worker'
import type { ControlView } from './control/worker'
import type { Action } from './control/client.mjs'

const emptyChoice='@none'
const chosen=atom('')
const value=atom<ControlView | null>(null)
const writing=atom(false)
const model=atom('')
const identity=atom<{publicKey?:string;fingerprint?:string;code:string} | null>(null)
let generation=0
let expiration: ReturnType<typeof setTimeout> | undefined
type Translate=(zh:string,en:string)=>string
const choices: Record<Action,[string,string]> = {start:['启动','Start'],stop:['停止','Stop'],switch:['切换模型','Switch model']}
const reason: Record<string,[string,string]> = {
  'read-only':['此主机默认只读。可在主机配置中登记兼容的控制目标。','This host is read-only by default. Configure a compatible control target in host settings.'],
  'target-unsupported':['该地址未提供匹配的签名控制协议。','This address does not provide the matching signed control protocol.'],
  'action-denied':['设备没有目标端动作授权。','This device has no target-side action grant.'],
  'device-unverified':['目标尚未登记此设备公钥。','The target has not enrolled this device key.'],
  'device-key-unavailable':['没有受系统钥匙串保护的设备密钥。','An OS-keyring-protected device key is required.'],
  'unknown-engine-state':['控制状态未知，目标无法确认引擎或完整的在途与排队数。','Control state unknown. The target could not verify the engine or complete running and queued counts.'],
  'admission-unverified':['目标无法证明全部入口受控。','The target could not verify admission coverage.'],
  'engine-busy':['有在途、排队或锁正被占用。','Work is active, queued, or the admission lock is held.'],
  'engine-unhealthy':['目标引擎未通过健康核对。','The engine did not pass its health check.'],
  'operation-in-progress':['目标正在执行。重新读取进度可查看结果。','The operation is in progress. Refresh to look up its result.'],
  'result-unknown':['结果未知。仅查询原操作及状态，等待机主核对。','The outcome is unknown. Refresh only queries the original operation and state.'],
  'manual-recovery-required':['目标需要机主核对后恢复。','The target requires operator recovery.'],
  'recovery-required':['目标处于保护状态。','The target is fenced for recovery.'],
  'operation-failed-restored':['操作失败，目标已回读确认恢复。','The operation failed and the target verified recovery.'],
  'completed':['目标已回读确认完成。','The target verified completion.'],
  'preview-invalid':['状态或确认窗口已变化。请先刷新。','The state or confirmation window changed. Refresh first.'],
  'control-unreachable':['无法读取目标。请检查连接和授权。','Could not read the control target. Check connectivity and grants.'],
  'unsupported-action':['目标当前不提供此动作。','The action is unavailable on this target.'],
  'confirmation-required':['目标未接受确认票据，请刷新并核对状态。','The target did not accept the confirmation ticket. Refresh and verify state.'],
  'confirmed-state-changed':['目标状态在确认后发生变化。','The target state changed after confirmation.'],
  'receipt-persistence-unknown':['回执无法可靠保存，请先核对目标状态。','The receipt could not be stored reliably. Check the target status.']
}
function description(code:string,tr:Translate) {
  const text=reason[code]
  return text ? tr(...text) : code
}

async function request(name:string,data:Record<string,string|boolean|null>) {
  const current=++generation
  set(writing,true)
  if (expiration) clearTimeout(expiration)
  try {
    const answer=await plugin.request(name,data) as ControlView
    if (current !== generation) return
    set(value,answer)
    const expires=answer.preview?.expires ?? (answer.code==='ready' && answer.state ? answer.state.at+5000 : undefined)
    if (expires) expiration=setTimeout(() => {
      if (current===generation) set(value,{code:'preview-invalid',state:answer.state,receipt:answer.receipt})
    },Math.max(0,expires-Date.now()))
  } catch { if (current===generation) set(value,{code:'control-unreachable'}) }
  finally { if (current===generation) set(writing,false) }
}
function pick(hostId:string) {
  set(chosen,hostId)
  set(value,null)
  set(identity,null)
  set(model,'')
  if (hostId) void request('control.status',{hostId})
}

export function openControl(hostId?:string) { if (hostId) pick(hostId) }
export function disposeControlPanel() {
  generation++
  if (expiration) clearTimeout(expiration)
  expiration=undefined
}

export function HostControl({data,tr}:{data:Dashboard;tr:Translate}) {
  const hostId=read(chosen)
  const host=data.hosts.find(item=>item.id===hostId)
  const status=read(value)
  const state=status?.state
  const draft=read(identity)
  const selected=read(model)
  const busy=read(writing)
  const preview=status?.preview
  const available=status?.code==='ready' && state ? status.actions ?? [] : []
  const models=status?.models ?? []
  return <Card title={tr('主机控制','Host control')}>
    <Stack gap="sm">
      <Select label={tr('选择主机','Select host')} value={host?.id ?? emptyChoice}
        options={[{value:emptyChoice,label:tr('请选择','Choose a host')},...data.hosts.map(h=>({value:h.id,label:h.name}))]}
        onChange={value=>pick(value===emptyChoice ? '' : value)} />
      {host && <>
        <Row gap="xs" wrap>
          <Button size="sm" disabled={busy} onPress={() => request('control.status',{hostId})}>{tr('刷新控制状态','Refresh control status')}</Button>
          {status && ['device-key-unavailable','device-unverified','action-denied','ready'].includes(status.code) &&
            <Button size="sm" variant="ghost" disabled={busy} onPress={async () => {
              try {
                const device=await plugin.request('control.device',{hostId,create:true}) as NonNullable<typeof draft>
                if (read(chosen)===hostId) set(identity,device)
              } catch { if (read(chosen)===hostId) set(identity,{code:'device-key-unavailable'}) }
            }}>{tr('查看或生成登记公钥','View or generate enrollment key')}</Button>}
        </Row>
        {status && status.code!=='ready' && status.code!=='confirm' && <Text>{description(status.code,tr)}</Text>}
        {status?.receipt && <Text weight="semibold">{tr('上次结果','Last result')} · {description(status.receipt,tr)}</Text>}
        {draft?.publicKey && <Stack gap="xs">
          <Text size="sm" muted>{tr('仅将公钥交给目标机管理员登记。','Give only this public key to the target administrator for enrollment.')}</Text>
          <Text size="xs">{draft.fingerprint}</Text>
          <Textarea label={tr('登记公钥（SPKI Base64）','Enrollment public key (SPKI Base64)')} rows={2} value={draft.publicKey} onChange={() => {}} />
        </Stack>}
        {draft && !draft.publicKey && <Text size="sm">{description(draft.code,tr)}</Text>}
        {state && <Row gap="xs" wrap>
          <Badge>{state.model}</Badge>
          <Badge>{state.phase==='running' ? tr('运行中','Running') : tr('已停止','Stopped')}</Badge>
          {!(state.model==='muse' && state.workloads?.length) &&
            <Text size="sm">{tr('在途 / 排队','Running / queued')} {state.active} / {state.queued}</Text>}
        </Row>}
        {state?.workloads?.map(reading => <Text size="sm" key={reading.source}>
          {reading.source==='muse-bridge' ? tr('Muse 转发','Muse bridge') : tr('Muse 原生','Muse native')}
          {' · '}{tr('在途 / 排队','Running / queued')} {reading.active} / {reading.queued}
          {reading.loading !== undefined && ' · '+tr('装载中','Loading')+' '+reading.loading}
        </Text>)}
        {available.includes('switch') && <Select label={tr('目标模型','Target model')} value={models.includes(selected) ? selected : emptyChoice}
          options={[{value:emptyChoice,label:tr('选择目标模型','Choose target model')},...models.map(value=>({value,label:value}))]}
          onChange={key=>set(model,key)} />}
        {available.length>0 && <Row gap="xs" wrap>
          {available.filter(action=>action!=='switch' || models.includes(selected)).map(action =>
            <Button size="sm" key={action} disabled={busy} onPress={() => request('control.preview',{hostId,action,model:action==='switch' ? selected : null})}>
              {tr(...choices[action])}
            </Button>)}
        </Row>}
        {preview && <Stack gap="xs">
          <Heading level={3}>{tr('确认控制操作','Confirm action')}</Heading>
          <Text>{host.name} · {tr(...choices[preview.action])}{preview.model && ' · '+preview.model}</Text>
          <Text size="sm" muted>{tr('目标将复核忙闲并按既有保护流程暂停接单。','The target rechecks activity and pauses admission under its existing safeguards.')}</Text>
          <Row gap="xs" wrap>
            <Button variant="solid" disabled={busy} onPress={() => request('control.confirm',{hostId,operationId:preview.operationId})}>
              {tr('确认提交一次','Confirm once')}
            </Button>
            <Button variant="ghost" onPress={() => request('control.status',{hostId})}>{tr('取消','Cancel')}</Button>
          </Row>
        </Stack>}
      </>}
    </Stack>
  </Card>
}
