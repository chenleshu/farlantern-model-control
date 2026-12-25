import { assert, mount, mockHost, test } from 'orca/testing'
import * as module from './panel'
import { demoDashboard } from './fixture'

test('navigates details and restores selected view for each host', async () => {
  const data = JSON.parse(JSON.stringify(demoDashboard()))
  const host = mockHost({ requests: { 'fleet.snapshot': () => data, 'fleet.config': () => ({ hosts: [], zone: 'UTC' }) } })
  const panel = await mount(module, { host, locale: 'en', persisted: { plugin: { 'fleet.view': 'combined' } } })
  try {
    assert.ok(panel.find({ text: 'Host overview' }), JSON.stringify({ refusals: panel.refusals, errors: panel.errors }))
    await panel.press({ text: 'Demo Studio' })
    assert.ok(panel.find({ text: 'Back to overview' }))
    assert.match(JSON.stringify(panel.tree()), /Demo GPU/)
    assert.equal(JSON.stringify(panel.tree()).includes('Demo Chat'), false)
    await panel.press({ text: 'Local' })
    assert.equal(JSON.stringify(panel.tree()).includes('Demo Chat'), false)
    await panel.press({ text: 'Back to overview' })
    assert.ok(panel.find({ text: 'Demo Edge' }))
    assert.equal(panel.persisted.plugin['fleet.view'], 'local')
    await panel.press({ text: 'Cloud' })
    assert.match(JSON.stringify(panel.tree()), /Account totals/)
    assert.equal(panel.findAll({ text: 'Demo Shared Account' }).length, 1)
    await panel.select({ label: 'Language' }, 'zh')
    assert.ok(panel.find({ text: '云端用量' }))
    assert.deepEqual(panel.errors, [])
    assert.deepEqual(panel.refusals, [])
  } finally {
    panel.unmount()
  }
})

test('adds a host and selects an adapter through the panel editor', async () => {
  let saved: unknown
  const panel = await mount(module, { locale: 'en', host: mockHost({ requests: {
    'fleet.snapshot': () => ({ hosts: [], cloud: [], now: Date.now(), unplaced: 0, zone: 'UTC' }),
    'fleet.config': () => ({ hosts: [], zone: 'UTC' }),
    'fleet.id': () => 'demo-new',
    'fleet.saveHost': (input: unknown) => {
      saved = input
      return { hosts: [{ id: 'demo-new', name: 'Demo New', engines: [], state: 'online', cloudSource: 'disabled' }],
        cloud: [], now: Date.now(), unplaced: 0, zone: 'UTC' }
    },
  } }) })
  try {
    await panel.press({ text: 'Add host' })
    await panel.type({ label: 'Host alias' }, 'Demo New')
    await panel.select({ label: 'Engine type' }, 'ollama')
    await panel.type({ label: 'Engine service URL' }, 'http://127.0.0.1:11434')
    await panel.press({ text: 'Save host' })
    assert.deepEqual(saved, { id: 'demo-new', name: 'Demo New',
      engines: [{ id: 'demo-new', name: 'Ollama', adapter: 'ollama', url: 'http://127.0.0.1:11434' }] })
    assert.ok(panel.find({ text: 'Back to overview' }))
    assert.deepEqual(panel.errors, [])
  } finally {
    panel.unmount()
  }
})

test('control panel exposes actions only for a fresh grant and target state', async () => {
  const data = JSON.parse(JSON.stringify(demoDashboard()))
  const calls: string[] = []
  const panel = await mount(module, { locale:'en', host:mockHost({requests:{
    'fleet.snapshot':()=>data,
    'control.status':()=> {
      calls.push('status')
      return calls.length === 1 ? {code:'action-denied'} : {
        code:'ready',actions:['switch'],models:['Demo Target'],
        state:{phase:'running',model:'Demo Active',at:Date.now(),active:0,queued:0,
          accepting:true,coverage:true,healthy:true}
      }
    },
  }}) })
  try {
    await panel.press({text:'Demo Studio'})
    await panel.press({text:'Control'})
    assert.ok(panel.find({text:'This device has no target-side action grant.'}))
    assert.ok(!panel.find({text:'Start'}))
    assert.ok(!panel.find({text:'Stop'}))
    assert.ok(!panel.find({text:'Switch model'}))
    await panel.press({text:'Refresh control status'})
    await panel.select({label:'Target model'},'Demo Target')
    assert.ok(panel.find({text:'Switch model'}))
    assert.ok(!panel.find({text:'Stop'}))
    assert.deepEqual(panel.errors,[])
  } finally { panel.unmount() }
})
