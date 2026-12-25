import {
  atom, Badge, Box, Button, Callout, Card, Collapsible, EmptyState, env, Grid, Heading, Input,
  plugin, read, Row, Select, Separator, set, Skeleton, Stack, Text, Textarea, type PanelContext, type Tone,
} from 'orca'
import { adapters, type Adapter, type EngineSample, type EngineState, type EngineView, type Fault, type HostConfig, type HostView, type Reading, type Signal } from './domain'
import type { Amount, CloudSeries } from './cloud'
import type { Dashboard } from './worker'
import { product } from './product'
import { HostControl, openControl, disposeControlPanel } from './control-panel'

type View = 'combined' | 'local' | 'cloud'
type Language = 'auto' | 'zh' | 'en'
const view = atom<View>('fleet.view', 'combined', { persist: 'plugin' })
const language = atom<Language>('fleet.language', 'auto', { persist: 'plugin' })
const selection = atom<string | null>('fleet.selected', null, { persist: 'plugin' })
const snapshot = atom<Dashboard | null>(null)
const failure = atom<'load' | 'save' | 'import' | 'read' | null>(null)
const submitting = atom(false)
const settings = atom(false)
const controlPage = atom(false)
const draft = atom<HostConfig | null>(null)
const zoneDraft = atom('')
const importText = atom('')
const confirmation = atom<'remove' | 'clear' | null>(null)
const chinese = () => read(language) === 'zh' || read(language) === 'auto' && env.locale.startsWith('zh')
const tr = (zh: string, en: string) => chinese() ? zh : en

const stateText = (state: EngineState) => ({
  online: tr('在线', 'Online'), busy: tr('繁忙', 'Busy'), offline: tr('离线', 'Offline'),
  stale: tr('数据陈旧', 'Stale'), unavailable: tr('指标不可用', 'Unavailable'),
  loading: tr('引擎加载中', 'Engine loading'), pending: tr('正在采样', 'Sampling'),
})[state]
const tones: Record<EngineState, Tone> = {
  online: 'success', busy: 'accent', offline: 'danger', stale: 'warning',
  unavailable: 'warning', loading: 'accent', pending: 'neutral',
}
const faultText = (reason?: Fault) => reason ? ({
  auth: tr('需授权', 'Authorization required'), unsupported: tr('接口不支持', 'Endpoint unsupported'),
  timeout: tr('请求超时', 'Request timed out'), unreachable: tr('无法连接引擎', 'Endpoint unreachable'),
  invalid: tr('响应格式不符合约定', 'Unexpected response schema'), http: tr('服务返回错误', 'Service returned an error'),
})[reason] : undefined

function time(at?: number, zone?: string) {
  if (!at) return tr('尚无记录', 'No observation yet')
  return new Intl.DateTimeFormat(chinese() ? 'zh-CN' : 'en-GB', {
    dateStyle: 'short', timeStyle: 'medium', timeZone: zone,
  }).format(at)
}

function display<T>(value: Reading<T> | undefined, format: (value: T) => string = String) {
  if (!value) return tr('未知', 'Unknown')
  if (value.state === 'known') return format(value.value)
  if (value.state === 'unsupported') return tr('不支持', 'Unsupported')
  if (value.state === 'auth') return tr('需授权', 'Authorization required')
  return tr('未知', 'Unknown')
}

const fmt = (value: number) => Intl.NumberFormat(chinese() ? 'zh-CN' : 'en', { maximumFractionDigits: 2 }).format(value)
const pct = (value: number) => fmt(value) + '%'
const adapterName = (adapter: Adapter) => adapter === 'telemetry' ? tr('主机遥测 v1', 'Host telemetry v1') : adapters[adapter]
const rate = (value: number) => fmt(value) + ' tok/s'
const milliseconds = (value: number) => fmt(value) + ' ms'
const size = (value: number) => fmt(value / 1024 ** 3) + ' GiB'
const names = (models: string[]) => models.length ? models.join(' · ') : tr('无', 'None')

function onDashboard(data: Dashboard) {
  set(snapshot, data)
}

async function run(kind: 'load' | 'save' | 'import' | 'read', job: () => Promise<void>) {
  if (read(submitting)) return
  set(submitting, true)
  set(failure, null)
  try { await job() } catch { set(failure, kind) } finally { set(submitting, false) }
}
function readFailure() { return read(failure) }

async function refresh() {
  await run('load', async () => onDashboard(await plugin.request('fleet.refresh') as Dashboard))
}

export function setup(ctx: PanelContext) {
  ctx.signal.addEventListener('abort', disposeControlPanel, { once: true })
  ctx.subscriptions.push(plugin.on('fleet.update', data => {
    if (!ctx.signal.aborted) {
      onDashboard(data as Dashboard)
      if (read(failure) === 'load') set(failure, null)
    }
  }))
  void plugin.request('fleet.snapshot', undefined, { signal: ctx.signal }).then(data => {
    if (!ctx.signal.aborted && (!read(snapshot) || (data as Dashboard).now >= read(snapshot)!.now)) onDashboard(data as Dashboard)
  }, () => { if (!ctx.signal.aborted) set(failure, 'load') })
}

function EngineLine({ engine }: { engine: EngineView }) {
  const sample = engine.sample
  const model = sample?.loaded.state === 'known' ? sample.loaded : sample?.published
  const okay = engine.state === 'online' || engine.state === 'busy'
  const idle = engine.state === 'online' && sample?.running.state === 'known' && sample.running.value === 0 &&
    sample.queued.state === 'known' && sample.queued.value === 0
  const label = engine.name === adapters[engine.adapter] ? adapterName(engine.adapter) : engine.name + ' · ' + adapterName(engine.adapter)
  return <Stack gap="xs">
    <Row wrap gap="xs" align="center">
      <Text size="sm" weight="semibold">{label}</Text>
      <Badge tone={tones[engine.state]}>{stateText(engine.state)}</Badge>
      {idle && <Badge tone="neutral">{tr('空闲', 'Idle')}</Badge>}
    </Row>
    <Text size="xs" muted>{sample?.loaded.state === 'known' ? tr('已装载 ', 'Loaded ') : tr('已公布 ', 'Advertised ')}{display(model, names)} · {tr('在途 / 排队', 'Running / queued')} {display(okay ? sample?.running : undefined)} / {display(okay ? sample?.queued : undefined)}</Text>
    {sample?.installed.state === 'known' && sample.installed.value.length > 0 && model?.state === 'known' && model.value.length === 0 &&
      <Text size="xs" muted>{tr('已安装 ', 'Installed ')}{names(sample.installed.value)}</Text>}
    <Text size="xs" muted>{outputLabel(sample?.rateKind)} {display(okay ? sample?.throughput : undefined, rate)} · {tr('模型显存', 'Model VRAM')} {display(okay ? sample?.gpuMemory : undefined, size)}</Text>
    {(engine.reason || engine.state === 'stale') && <Text size="xs" tone="warning">
      {faultText(engine.reason) ?? tr('采样未更新', 'Sample has expired')} · {tr('上次有效样本', 'Last valid sample')} {time(sample?.at && !sample.reason ? sample.at : undefined)}
    </Text>}
  </Stack>
}

function outputLabel(kind?: EngineSample['rateKind']) {
  if (kind === 'lifetime') return tr('引擎累计均速', 'Lifetime output average')
  if (kind === 'recent') return tr('最近生成速率', 'Recent decode rate')
  return tr('输出速率', 'Output rate')
}

function connectionLabel(signal: Signal) {
  return ({ online: tr('可达', 'Reachable'), offline: tr('离线', 'Offline'), unreachable: tr('不可达', 'Unreachable'),
    unknown: tr('未知', 'Unknown'), stale: tr('陈旧', 'Stale') })[signal.state]
}
function Links({ host, detail = false }: { host: HostView; detail?: boolean }) {
  if (!host.links) return null
  const r = host.links.resources
  return <Stack gap="xs">
    <Row gap="xs" wrap>
      {([['Tailscale', host.links.tailscale], [tr('Orca 配对', 'Orca pairing'), host.links.orca]] as const).map(([label, signal]) =>
        <Badge key={label} tone={signal.state === 'online' ? 'success' : signal.state === 'stale' ? 'warning' : 'neutral'}>
          {label} · {connectionLabel(signal)}
        </Badge>)}
      {host.links.maintenance && <Badge tone="neutral">{tr('维护窗口', 'Maintenance window')}</Badge>}
    </Row>
    {detail && <Text size="xs" muted>Tailscale {time(host.links.tailscale.at)} · Orca {time(host.links.orca.at)}</Text>}
    {r?.stale && <Text size="xs" tone="warning">{tr('资源历史样本', 'Previous resource sample')} · {time(r.at)}</Text>}
    <Text size="xs" muted>
      CPU {r?.cpu == null ? tr('未知', 'Unknown') : pct(r.cpu)} · {tr('内存', 'RAM')} {r?.ram == null ? tr('未知', 'Unknown') : pct(r.ram)} · GPU {r?.gpu == null ? tr('未知', 'Unknown') : pct(r.gpu)}
      {r?.gpuMemory == null ? '' : ' · ' + tr('显存', 'VRAM') + ' ' + size(r.gpuMemory)}
    </Text>
    {detail && r && <Text size="xs" muted>{r.source} · {time(r.at)}</Text>}
    {detail && host.links.maintenance && <Text size="xs" muted>
      {tr('已知维护期间的现场读数，仅作观察。', 'Measurements are observational during known maintenance.')}
    </Text>}
  </Stack>
}

function Connector({ host }: { host: HostView }) {
  if (host.cloudSource === 'disabled') return null
  const caption = {
    loading: tr('用量来源连接中', 'Connecting to usage source'),
    current: tr('用量来源已同步', 'Usage source synced'),
    stale: tr('用量来源陈旧', 'Usage source stale'),
    error: tr('用量来源不可用', 'Usage source unavailable'),
  }[host.cloudSource]
  return <Text size="xs" tone={host.cloudFault ? 'warning' : 'neutral'}>{caption}{host.cloudAt ? ' · ' + time(host.cloudAt) : ''}{host.cloudFault ? ' · ' + faultText(host.cloudFault) : ''}</Text>
}

function connection(item: CloudSeries) {
  return item.connection === 'unknown' ? tr('云模型连接未知', 'Model connection unknown') :
    (item.connection === 'ok' ? tr('上次调用成功', 'Last call succeeded') : tr('上次调用异常', 'Last call failed')) + ' · ' + time(item.callAt)
}

function kindName(kind: CloudSeries['measures'][number]['kind']) {
  return ({ measured: tr('实测', 'Measured'), estimated: tr('估算', 'Estimate'),
    billed: tr('账单', 'Billed'), quota: tr('额度', 'Quota') })[kind]
}

function speed(item: CloudSeries) {
  const observed = item.speed
  if (!observed) return tr('速度未知', 'Speed unknown')
  return [
    observed.ttftMs === undefined ? null : tr('首 token ', 'First token ') + milliseconds(observed.ttftMs),
    observed.outputTps === undefined ? null : tr('生成 ', 'Generation ') + rate(observed.outputTps),
    observed.totalMs === undefined ? null : tr('端到端 ', 'End to end ') + milliseconds(observed.totalMs),
  ].filter(Boolean).join(' · ')
}
function amount(value: Amount | undefined, unit: string) {
  if (value?.value === undefined) return tr('未知', 'Unknown')
  return fmt(value.value) + ' ' + unit + (value.partial ? tr('（部分）', ' (partial)') : '')
}
function moneyLine(item: CloudSeries['measures'][number]) {
  if (item.kind === 'quota') return kindName(item.kind) + ' · ' + amount(item.quota, item.unit)
  return kindName(item.kind) + ' · ' + tr('今日 ', 'Today ') + amount(item.today, item.unit) +
    ' · ' + tr('本月 ', 'Month ') + amount(item.month, item.unit)
}

function UsageDetail({ item, zone }: { item: CloudSeries; zone: string }) {
  return <Card title={item.model} description={item.provider}>
    <Stack gap="sm">
      {item.scope === 'host' && <Text size="sm">{connection(item)}</Text>}
      {item.scope === 'host' && <Text size="sm">{speed(item)}</Text>}
      {item.speedAt && <Text size="xs" muted>{item.speedSource} · {time(item.speedAt, zone)}</Text>}
      {item.measures.map(metric => <Stack key={metric.kind + metric.unit} gap="xs">
        <Text size="sm" weight="semibold">{moneyLine(metric)}</Text>
        {([
          [tr('今日', 'Today'), metric.today], [tr('本月', 'Month'), metric.month],
          [tr('额度', 'Quota'), metric.quota],
        ] as [string, Amount | undefined][]).map(([period, value]) => value &&
          <Stack key={period} gap="xs">
            <Text size="xs" muted>{period} · {value.source} · {time(value.from, zone)} → {time(value.to, zone)}</Text>
            <Text size="xs" muted>{tr('来源更新', 'Source updated')} {time(value.syncedAt, zone)}</Text>
          </Stack>)}
      </Stack>)}
    </Stack>
  </Card>
}

function HostCard({ host, items, mode }: { host: HostView; items: CloudSeries[]; mode: View }) {
  return <Card>
    <Stack gap="sm">
      <Row justify="between" wrap align="center">
        <Button variant="ghost" size="sm" onPress={() => set(selection, host.id)}>{host.name}</Button>
        {mode !== 'cloud' && !host.links && host.engines.length > 0 && <Badge tone={tones[host.state]}>{stateText(host.state)}</Badge>}
      </Row>
      {mode !== 'cloud' && <Stack gap="sm">
        <Links host={host} />
        {host.engines.length ? host.engines.map(engine => <EngineLine key={engine.id} engine={engine} />) :
          <Text size="sm" muted>{tr('引擎、模型、忙闲和速度未知', 'Engine, model, activity and rate unknown')}</Text>}
        {host.updatedAt && !host.engines.some(engine => engine.reason || engine.state === 'stale') &&
          <Text size="xs" muted>{tr('本地采样', 'Local sample')} {time(host.updatedAt)}</Text>}
      </Stack>}
      {mode === 'combined' && <Separator />}
      {mode !== 'local' && <Stack gap="xs">
        <Connector host={host} />
        {items.length ? items.slice(0, 3).map(item => <Stack key={item.provider + item.model} gap="xs">
          <Text size="sm" weight="semibold">{item.provider} · {item.model}</Text>
          <Text size="xs" muted>{connection(item)} · {speed(item)}</Text>
          {item.measures.slice(0, 4).map(metric => <Text key={metric.kind + metric.unit} size="xs">{moneyLine(metric)}</Text>)}
        </Stack>) : <Text size="xs" muted>{tr('暂无可归属的云模型用量', 'No attributable cloud usage')}</Text>}
        {items.length > 3 && <Text size="xs" muted>{tr('打开主机查看其他模型', 'Open the host to see more models')}</Text>}
      </Stack>}
    </Stack>
  </Card>
}

function Details({ engine }: { engine: EngineView }) {
  const s = engine.sample
  const idle = s?.running.state === 'known' && s.running.value === 0 &&
    s?.queued.state === 'known' && s.queued.value === 0 && engine.state === 'online'
  const stale = engine.reason && !!s && !s.reason || engine.state === 'stale'
  const readingNote = (value?: Reading<unknown>) => value?.source ? value.source + ' · ' + time(value.at) : undefined
  const rows = [
    { label: tr('有效采样', 'Valid sample'), value: time(s?.reason ? undefined : s?.at) },
    { label: tr('版本', 'Version'), value: display(s?.version), reading: s?.version },
    { label: tr('已公布', 'Advertised'), value: display(s?.published, names), reading: s?.published },
    { label: tr('已安装 / 已发现', 'Installed / discovered'), value: display(s?.installed, names), reading: s?.installed },
    { label: tr('已装载', 'Loaded'), value: display(s?.loaded, names), reading: s?.loaded },
    { label: tr('在途', 'Running'), value: display(s?.running), reading: s?.running },
    { label: tr('排队', 'Queued'), value: display(s?.queued), reading: s?.queued },
    { label: outputLabel(s?.rateKind), value: display(s?.throughput, rate), reading: s?.throughput },
    { label: tr('模型显存占用', 'Model VRAM'), value: display(s?.gpuMemory, size), reading: s?.gpuMemory },
    { label: tr('主机 CPU', 'Host CPU'), value: display(s?.cpu, pct), reading: s?.cpu },
    { label: tr('主机内存', 'Host RAM'), value: display(s?.ram, pct), reading: s?.ram },
    { label: tr('主机 GPU', 'Host GPU'), value: display(s?.gpu, pct), reading: s?.gpu },
  ]
  return <Card title={engine.name} description={engine.name === adapterName(engine.adapter) ? undefined : adapterName(engine.adapter)}>
    <Stack gap="sm">
      <Row wrap align="center" gap="xs">
        <Badge tone={tones[engine.state]}>{stateText(engine.state)}</Badge>
        {idle && <Badge tone="neutral">{tr('引擎空闲', 'Engine idle')}</Badge>}
      </Row>
      {engine.reason && <Callout tone="warning" title={faultText(engine.reason)}>{tr('最近探测', 'Last probe')} {time(engine.attempt)}</Callout>}
      {stale && <Text size="xs" tone="warning">{tr('下方为历史样本', 'Values below are from a previous sample')}</Text>}
      <Grid minItemWidth="sm" gap="md">{rows.map(row => <Stack key={row.label} gap="xs">
        <Text size="xs" muted>{row.label}</Text>
        <Text size="sm">{row.value}</Text>
      </Stack>)}</Grid>
      {rows.some(row => row.reading?.source) && <Collapsible title={tr('指标来源与采样时间', 'Metric sources and sample times')}>
        <Stack gap="xs">{rows.map(row => row.reading?.source &&
          <Text size="xs" key={row.label} muted>{row.label} · {readingNote(row.reading)}</Text>)}</Stack>
      </Collapsible>}
    </Stack>
  </Card>
}

async function configure(id?: string) {
  await run('read', async () => {
    const current = await plugin.request('fleet.config') as { zone: string; hosts: HostConfig[] }
    set(zoneDraft, current.zone)
    set(confirmation, null)
    set(draft, id ? current.hosts.find(host => host.id === id) ?? null : null)
    set(settings, true)
  })
}
async function addHost() {
  await run('save', async () => {
    const id = await plugin.request('fleet.id') as string
    set(draft, { id, name: '', engines: [{ id, name: 'Ollama', adapter: 'ollama', url: '' }] })
  })
}
async function addEngine() {
  await run('save', async () => {
    const id = await plugin.request('fleet.id') as string
    const current = read(draft)
    if (current && current.engines.length < 6) set(draft, {
      ...current, engines: [...current.engines, { id, name: 'OpenAI-compatible', adapter: 'openai-compatible', url: '' }],
    })
  })
}
function changeEngine(id: string, change: Partial<HostConfig['engines'][number]>) {
  const host = read(draft)
  if (host) set(draft, { ...host, engines: host.engines.map(engine => engine.id === id ? { ...engine, ...change } : engine) })
}

function Configuration({ data }: { data: Dashboard }) {
  const current = read(draft)
  const busy = read(submitting)
  return <Stack gap="md">
    <Row justify="between" wrap align="center">
      <Heading level={2}>{tr(product.name, product.nameEn)}</Heading>
      <Button variant="ghost" onPress={() => { set(settings, false); set(draft, null); set(importText, ''); set(failure, null) }}>{tr('返回监控', 'Back to monitor')}</Button>
    </Row>
    <Grid minItemWidth="md" gap="md">
      <Card title={tr('主机与引擎', 'Hosts and engines')}>
        <Stack gap="sm">
          <Row wrap gap="xs">
            <Button disabled={busy || data.hosts.length >= 12} onPress={addHost}>{tr('添加主机', 'Add host')}</Button>
            {data.hosts.map(host => <Button key={host.id} size="sm" variant="ghost" disabled={busy} onPress={() => configure(host.id)}>{host.name}</Button>)}
          </Row>
          {current && <Stack gap="sm">
            <Input label={tr('主机别名', 'Host alias')} value={current.name} maxLength={120} onChange={name => set(draft, { ...current, name })} />
            <Text size="xs" muted>{tr('云来源归属 ID', 'Cloud source host ID')} {current.id}</Text>
            <Input label={tr('云用量元数据服务地址（可选）', 'Cloud metadata service URL (optional)')}
              placeholder="https://example.invalid" value={current.cloudUrl ?? ''} onChange={cloudUrl => set(draft, { ...current, cloudUrl })} />
            <Input label={tr('连接和主机资源地址', 'Connectivity and host resources URL')}
              placeholder="https://metrics.example.invalid" value={current.connectivityUrl ?? ''}
              onChange={connectivityUrl => set(draft, { ...current, connectivityUrl })} />
            <Select label={tr('控制权限','Control profile')} value={current.control ? 'signed' : 'read-only'}
              options={[{value:'read-only',label:tr('只读','Read-only')},{value:'signed',label:tr('签名控制目标','Signed control target')}]}
              onChange={mode=>set(draft,{...current,control:mode==='signed'
                ? current.control ?? {url:'',target:'',device:''} : undefined})} />
            {current.control && <Stack gap="xs">
              <Text size="xs" muted>{tr('填写目标管理员提供的地址、目标 ID 和登记设备名。','Enter the origin, target ID, and device name supplied by the target administrator.')}</Text>
              <Input label={tr('控制目标地址','Control target origin')} value={current.control.url}
                onChange={url=>set(draft,{...current,control:{...current.control!,url}})} />
              <Input label={tr('控制目标 ID','Control target ID')} value={current.control.target}
                onChange={target=>set(draft,{...current,control:{...current.control!,target}})} />
              <Input label={tr('目标登记设备名','Enrolled device name')} value={current.control.device}
                onChange={device=>set(draft,{...current,control:{...current.control!,device}})} />
            </Stack>}
            {current.engines.map(engine => <Card key={engine.id}>
              <Stack gap="sm">
                <Select label={tr('引擎类型', 'Engine type')} value={engine.adapter} options={Object.entries(adapters)
                  .map(([value, label]) => ({ value, label: value === 'telemetry' ? tr('主机遥测 v1', 'Host telemetry v1') : label }))}
                  onChange={value => {
                    const adapter = value as Adapter
                    changeEngine(engine.id, { adapter, name: engine.name === adapters[engine.adapter] ? adapters[adapter] : engine.name })
                  }} />
                <Input label={tr('引擎别名', 'Engine alias')} value={engine.name} onChange={name => changeEngine(engine.id, { name })} />
                <Input label={tr('引擎服务地址', 'Engine service URL')} value={engine.url} placeholder="http://127.0.0.1:11434"
                  onChange={url => changeEngine(engine.id, { url })} />
                <Button size="sm" variant="ghost" onPress={() => set(draft, { ...current, engines: current.engines.filter(item => item.id !== engine.id) })}>{tr('移除引擎', 'Remove engine')}</Button>
              </Stack>
            </Card>)}
            <Row wrap gap="xs">
              <Button size="sm" disabled={busy || current.engines.length >= 6} variant="ghost" onPress={addEngine}>{tr('添加引擎', 'Add engine')}</Button>
              <Button disabled={busy} onPress={() => run('save', async () => {
                const result = await plugin.request('fleet.saveHost', current as unknown as Parameters<typeof plugin.request>[1])
                onDashboard(result as Dashboard)
                set(selection, current.id)
                set(settings, false)
                set(draft, null)
              })}>{tr('保存主机', 'Save host')}</Button>
              {data.hosts.some(host => host.id === current.id) &&
                <Button tone="danger" variant="ghost" disabled={busy} onPress={() => set(confirmation, 'remove')}>{tr('移除主机', 'Remove host')}</Button>}
            </Row>
          </Stack>}
        </Stack>
      </Card>
      <Card title={tr('云端用量', 'Cloud usage')}>
        <Stack gap="sm">
          <Input label={tr('日/月统计时区', 'Reporting time zone')} value={read(zoneDraft)} onChange={value => set(zoneDraft, value)} placeholder="Asia/Shanghai" />
          <Button disabled={busy} size="sm" onPress={() => run('save', async () => {
            onDashboard(await plugin.request('fleet.setZone', { zone: read(zoneDraft) }) as Dashboard)
          })}>{tr('保存时区', 'Save time zone')}</Button>
          <Separator />
          <Textarea label={tr('导入用量元数据 JSON', 'Import usage metadata JSON')} value={read(importText)} rows={5} maxLength={48000}
            onChange={value => set(importText, value)} />
          <Row wrap gap="xs">
            <Button disabled={busy || !read(importText)} onPress={() => run('import', async () => {
              onDashboard(await plugin.request('fleet.import', { text: read(importText) }) as Dashboard)
              set(importText, '')
            })}>{tr('导入', 'Import')}</Button>
            <Button disabled={busy} variant="ghost" tone="danger" onPress={() => set(confirmation, 'clear')}>{tr('清除手动导入', 'Clear manual imports')}</Button>
          </Row>
        </Stack>
      </Card>
    </Grid>
    {read(confirmation) && <Callout tone="warning" title={read(confirmation) === 'remove' ?
      tr('确认移除主机配置', 'Confirm host removal') : tr('确认清除所有手动导入', 'Confirm clearing all manual imports')}>
      <Row gap="xs" wrap>
        <Button disabled={busy} tone="danger" onPress={() => run('save', async () => {
          if (read(confirmation) === 'clear') onDashboard(await plugin.request('fleet.clearImports') as Dashboard)
          else if (current) {
            onDashboard(await plugin.request('fleet.removeHost', { id: current.id }) as Dashboard)
            set(selection, null)
            set(draft, null)
          }
          set(confirmation, null)
        })}>{tr('确认', 'Confirm')}</Button>
        <Button disabled={busy} variant="ghost" onPress={() => set(confirmation, null)}>{tr('取消', 'Cancel')}</Button>
      </Row>
    </Callout>}
  </Stack>
}

export default function Panel() {
  const data = read(snapshot)
  const error = readFailure()
  const mode = read(view)
  const host = data?.hosts.find(item => item.id === read(selection))
  const account = data?.cloud.filter(item => item.scope === 'account') ?? []
  const models = (id: string) => data?.cloud.filter(item => item.scope === 'host' && item.scopeId === id) ?? []
  const cloudHosts = data?.hosts.filter(host => host.cloudSource !== 'disabled' || models(host.id).length) ?? []
  const overviewHosts = mode === 'cloud' ? cloudHosts : data?.hosts ?? []
  return <Box padding="md"><Stack gap="md">
    <Row wrap justify="between" align="center">
      <Heading level={1}>{tr(product.shortName, product.shortNameEn)}</Heading>
      <Row gap="xs" wrap>
        <Button size="sm" variant="ghost" disabled={read(submitting)} onPress={refresh}>{tr('刷新', 'Refresh')}</Button>
        <Button size="sm" variant="ghost" onPress={async () => { set(controlPage, !read(controlPage)); if (read(controlPage)) openControl(read(selection) ?? undefined) }}>
          {read(controlPage) ? tr('监控', 'Monitor') : tr('控制', 'Control')}
        </Button>
        <Button size="sm" variant="ghost" disabled={!data || read(submitting)} onPress={() => { set(controlPage, false); return configure() }}>{tr('配置', 'Settings')}</Button>
      </Row>
    </Row>
    {error && <Callout tone="danger" title={({
      load: tr('无法载入监控数据', 'Could not load monitoring data'),
      read: tr('无法读取配置', 'Could not read settings'),
      save: tr('无法保存，请检查字段和长度', 'Could not save. Check field values and limits.'),
      import: tr('导入失败，请检查归属、时间及字段', 'Import failed. Check ownership, dates and fields.'),
    })[error]} />}
    {!data && !error && <Skeleton label={tr('正在加载主机', 'Loading hosts')} lines={4} />}
    {read(controlPage) ? data && <HostControl data={data} tr={tr} /> : data && (read(settings) ? <Configuration data={data} /> : <Stack gap="md">
      <Row justify="between" align="center" wrap gap="xs">
        <Row wrap gap="xs">
          {([
            ['combined', tr('合并', 'Combined')], ['local', tr('本地', 'Local')], ['cloud', tr('云端', 'Cloud')],
          ] as [View, string][]).map(([value, label]) => <Button key={value} size="sm" variant={mode === value ? 'solid' : 'ghost'}
            onPress={() => set(view, value)}>{label}</Button>)}
        </Row>
        <Select label={tr('界面语言', 'Language')} labelHidden value={read(language)}
          options={[{ value: 'auto', label: tr('跟随 Orca', 'Orca language') }, { value: 'zh', label: '中文' }, { value: 'en', label: 'English' }]}
          onChange={value => set(language, value as Language)} />
      </Row>
      {host ? <Stack gap="md">
        <Row wrap gap="sm" align="center" justify="between">
          <Button variant="ghost" size="sm" onPress={() => set(selection, null)}>{tr('返回总览', 'Back to overview')}</Button>
          <Button size="sm" variant="ghost" disabled={read(submitting)} onPress={() => configure(host.id)}>{tr('编辑主机', 'Edit host')}</Button>
        </Row>
        <Heading level={2}>{host.name}</Heading>
        {mode !== 'cloud' && <Links host={host} detail />}
        {mode !== 'cloud' && (host.engines.length ?
          <Stack gap="md">{host.engines.map(engine => <Details key={engine.id} engine={engine} />)}</Stack> :
          <EmptyState title={tr('未配置本地引擎', 'No local engine configured')} />)}
        {mode !== 'local' && <Stack gap="md">
          <Connector host={host} />
          <Text size="xs" muted>{tr('统计时区', 'Reporting time zone')} {data.zone}</Text>
          {models(host.id).length ? <Grid minItemWidth="md" gap="md">{models(host.id).map(item =>
            <UsageDetail key={item.provider + item.model} item={item} zone={data.zone} />)}</Grid> :
            <EmptyState title={tr('暂无可归属的云模型用量', 'No attributable cloud usage')} />}
        </Stack>}
      </Stack> : <Stack gap="md">
        <Row wrap justify="between" align="center">
          <Heading level={2}>{mode === 'cloud' ? tr('云端用量', 'Cloud usage') : tr('主机总览', 'Host overview')}</Heading>
          {mode !== 'local' && <Text size="xs" muted>{tr('统计时区', 'Reporting time zone')} {data.zone}</Text>}
        </Row>
        {mode !== 'cloud' && !overviewHosts.length && <EmptyState title={tr('还没有主机', 'No hosts yet')}
          description={tr('先启动 Ollama 或其他受支持的引擎。添加主机后，选择引擎并填写服务地址；本机 Ollama 通常使用 http://127.0.0.1:11434。', 'Start Ollama or another supported engine. Add a host, select the engine, and enter its URL. For local Ollama, try http://127.0.0.1:11434.')}>
          <Button onPress={async () => { await configure(); if (read(settings)) await addHost() }}>{tr('添加主机', 'Add host')}</Button>
        </EmptyState>}
        {overviewHosts.length > 0 && <Grid minItemWidth="lg" gap="sm">{overviewHosts.map(host =>
          <HostCard key={host.id} host={host} items={models(host.id)} mode={mode} />)}</Grid>}
        {mode !== 'local' && account.length > 0 && <Collapsible title={tr('账户汇总', 'Account totals')}
          description={tr('共享用量按账户统计', 'Shared usage is grouped by account')} defaultOpen>
          <Stack gap="sm">
          {[...new Set(account.map(item => item.scopeId))].map(id => {
            const items = account.filter(item => item.scopeId === id)
            return <Stack key={id} gap="sm">
              <Heading level={3}>{items[0].scopeLabel ?? tr('已配置账户', 'Configured account')}</Heading>
                <Grid minItemWidth="lg" gap="sm">{items.map(item =>
                <UsageDetail key={item.provider + item.model} item={item} zone={data.zone} />)}</Grid>
            </Stack>
          })}</Stack>
        </Collapsible>}
        {mode === 'cloud' && !account.length && !overviewHosts.length && <EmptyState
          title={tr('还没有云端用量', 'No cloud usage yet')}
          description={tr('在配置中导入用量元数据，或为主机连接已明确归属的来源。', 'Import usage metadata in Settings or connect a source that identifies a host.')} />}
        {mode !== 'local' && data.unplaced > 0 &&
          <Text size="xs" tone="warning">{tr('因来源时区未核实而排除的记录', 'Records excluded due to unverified source time zone')} {data.unplaced}</Text>}
      </Stack>}
    </Stack>)}
  </Stack></Box>
}
