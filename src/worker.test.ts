import { assert, test, mockHost, mountWorker } from 'orca/testing'
import * as worker from './worker'
import { demoBatch } from './fixture'
import type { Dashboard } from './worker'

test('persists grouped hosts and usage across a worker restart', async () => {
  const host = mockHost({ capabilities: ['storage:own'] })
  let running = await mountWorker(worker, { host })
  try {
    assert.equal(typeof await running.request('fleet.id'), 'string')
    const data = { id: 'demo-studio', name: 'Demo Studio', engines: [], cloudUrl: 'http://127.0.0.1:1' }
    await running.request('fleet.saveHost', data)
    await running.request('fleet.setZone', { zone: 'Asia/Shanghai' })
    assert.equal((await running.request('fleet.snapshot') as Dashboard).hosts[0].name, 'Demo Studio')
    await assert.rejects(running.request('fleet.saveHost', { ...data, cloudUrl: 'http://fake:secret@127.0.0.1:1' }))
    await running.request('fleet.import', { text: JSON.stringify(demoBatch) })
    assert.equal((await running.request('fleet.snapshot') as Dashboard).cloud.length, 1)
    await running.deactivate()
    running = await mountWorker(worker, { host })
    assert.equal((await running.request('fleet.snapshot') as Dashboard).cloud.length, 1)
    await running.request('fleet.removeHost', { id: data.id })
    assert.equal((await running.request('fleet.snapshot') as Dashboard).cloud.length, 0)
    assert.deepEqual(running.refusals, [])
  } finally {
    await running.deactivate()
  }
})
