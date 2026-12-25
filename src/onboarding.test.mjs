import { once } from 'node:events'
import { createServer } from 'node:http'
import { setTimeout } from 'node:timers/promises'
import { assert, mount, mockHost, mountWorker, test } from 'orca/testing'
import * as panelModule from './panel.tsx'
import * as worker from './worker.ts'

test('first-run form reads Ollama models through the worker with no helper service', async () => {
  const fixtures = new Map([
    ['/api/tags', { models: [{ name: 'Demo Model' }] }],
    ['/api/ps', { models: [{ name: 'Demo Model', size_vram: 4096 }] }],
    ['/api/version', { version: '1.2.3' }],
  ])
  const calls = new Set()
  const service = createServer((request, response) => {
    calls.add(`${request.method} ${request.url}`)
    const body = fixtures.get(request.url ?? '')
    if (request.method !== 'GET' || !body) return response.writeHead(404).end()
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body))
  }).listen(0, '127.0.0.1')
  await once(service, 'listening')
  const address = service.address()
  assert.ok(address && typeof address === 'object')
  const runtime = await mountWorker(worker, { host: mockHost({ capabilities: ['storage:own'] }) })
  const request = (method) => (input) => runtime.request(method, input)
  try {
    const panel = await mount(panelModule, { locale: 'en', host: mockHost({ requests: {
      'fleet.snapshot': request('fleet.snapshot'),
      'fleet.config': request('fleet.config'),
      'fleet.id': request('fleet.id'),
      'fleet.saveHost': request('fleet.saveHost'),
    } }) })
    try {
      await panel.settled()
      assert.ok(panel.summary().some(line => line.includes('No hosts yet')), JSON.stringify({
        summary: panel.summary(), refusals: panel.refusals, errors: panel.errors,
      }))
      await panel.press({ text: 'Add host' })
      await panel.type({ label: 'Host alias' }, 'Demo Workstation')
      await panel.type({ label: 'Engine service URL' }, `http://127.0.0.1:${address.port}`)
      await panel.press({ text: 'Save host' })
      assert.ok(panel.find({ text: 'Back to overview' }))
      let data = await runtime.request('fleet.snapshot')
      for (let attempt = 0; attempt < 50 && data.hosts[0]?.engines[0].state !== 'online'; attempt++) {
        await setTimeout(10)
        data = await runtime.request('fleet.snapshot')
      }
      await panel.post('fleet.update', JSON.parse(JSON.stringify(data)))
      assert.match(JSON.stringify(panel.tree()), /Demo Model/)
      assert.equal(data.hosts.length, 1)
      assert.equal(data.hosts[0].cloudSource, 'disabled')
      assert.equal(data.hosts[0].engines[0].adapter, 'ollama')
      assert.equal(data.hosts[0].engines[0].state, 'online')
      assert.deepEqual(data.hosts[0].engines[0].sample?.loaded.state, 'known')
      assert.deepEqual(calls, new Set(['GET /api/tags', 'GET /api/ps', 'GET /api/version']))
      assert.deepEqual(panel.errors, [])
    } finally {
      panel.unmount()
    }
  } finally {
    await runtime.deactivate()
    await new Promise(resolve => service.close(() => resolve()))
  }
})
