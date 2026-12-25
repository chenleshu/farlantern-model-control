import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { startSimulation, registerControl } from './simulation.mjs'
import { MODELS } from '../../src/control/controller.mjs'

test('signed isolated loopback target refuses busy operations and verifies a confirmed state change', async () => {
  const lab = await startSimulation()
  try {
    const preview = fields => lab.send({intent:'preview',operationId:randomUUID(), ...fields})
    assert.equal(lab.setBusy(true),true)
    const blocked = await preview({action:'switch',model:MODELS[1]})
    assert.equal(blocked.code,'engine-busy')
    assert.equal(lab.setBusy(false),true)
    for (const action of ['switch','stop','start']) {
      const operationId=randomUUID()
      const model=action==='switch' ? MODELS[1] : null
      const allowed=await lab.send({intent:'preview',operationId,action,model})
      assert.equal(allowed.code,'confirm')
      const receipt=await lab.send({intent:'commit',operationId,action,model,ticket:allowed.ticket})
      assert.equal(receipt.code,'completed')
      assert.equal(receipt.state.state,action==='stop'?'stopped':'running')
      assert.equal(receipt.state.model,MODELS[1])
      assert.deepEqual(await lab.send({intent:'result',operationId,action,model}),receipt)
    }
  } finally {lab.close()}
})
test('application starts read-only and production availability cannot enable simulation', async () => {
  const routes = new Map()
  const dispose = registerControl({panels:{handle:(name,fn)=>routes.set(name,fn)}})
  try {
    assert.equal((await routes.get('lab.status')()).mode,'read-only')
    assert.equal((await routes.get('lab.enable')({mode:'production',target:'https://example.invalid'})).mode,'read-only')
    assert.equal((await routes.get('lab.preview')({action:'start',model:null})).mode,'read-only')
    assert.equal((await routes.get('lab.enable')({mode:'simulated-engine'})).mode,'simulation')
    assert.equal((await routes.get('lab.disable')()).mode,'read-only')
  } finally {dispose()}
})
