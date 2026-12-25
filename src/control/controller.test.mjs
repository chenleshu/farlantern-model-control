import assert from 'node:assert/strict'
import { generateKeyPairSync, randomUUID } from 'node:crypto'
import test from 'node:test'
import { createIsolationController, signRequest, MODELS } from './controller.mjs'

function fixture({mode = 'normal', coverage = true, active = 0} = {}) {
  let at = Date.now()
  let s = {state:'running',model:MODELS[0],revision:randomUUID(),healthy:true,accepting:true,active,queued:0,coverage}
  let currentLease = null
  let applyCount = 0
  let acquireCount = 0
  let refuseTraffic = false
  const observe = () => ({...s,at})
  const alter = (patch) => {s = {...s,...patch,revision:randomUUID()}}
  const adapter = {
    async read() { return observe() },
    async acquire(revision) {
      if (currentLease || s.revision !== revision || !s.coverage || s.active || s.queued) return null
      acquireCount++
      currentLease = randomUUID()
      alter({accepting:false})
      refuseTraffic = true
      if (mode === 'arrival') alter({active:1})
      return currentLease
    },
    async apply(lease,action,model) {
      assert.equal(lease,currentLease)
      assert.equal(s.accepting,false)
      assert.equal(s.active,0)
      applyCount++
      alter({ model, state:action === 'stop' ? 'stopped' : 'running',healthy:action !== 'stop' })
      if (mode === 'failed' || mode === 'rollback-failed') throw Error('fixture-health-failed')
    },
    async restore(lease,prior) {
      assert.equal(lease,currentLease)
      if (mode === 'rollback-failed') throw Error('fixture-restore-failed')
      alter({...prior,accepting:false})
    },
    async release(lease) {
      assert.equal(lease,currentLease)
      currentLease = null
      refuseTraffic = s.state !== 'running'
      alter({accepting:!refuseTraffic})
    }
  }
  const operator = generateKeyPairSync('ed25519')
  const observer = generateKeyPairSync('ed25519')
  const unregistered = generateKeyPairSync('ed25519')
  const grants = new Map([
    ['operator',{publicKey:operator.publicKey,read:true,actions:['start','stop','switch']}],
    ['observer',{publicKey:observer.publicKey,read:true,actions:[]}]
  ])
  const supervisor = createIsolationController({adapter,devices:grants,now:() => at})
  function envelope(intent, extras = {}, signer = operator) {
    const status = intent === 'status'
    return signRequest(signer.privateKey,{
      intent,epoch:supervisor.epoch,device:'operator',requestId:randomUUID(), issuedAt:at,expiresAt:at+14999,
      action:status ? null : 'switch', model:status ? null : MODELS[1],operationId:status ? null : randomUUID(),
      ticket:null,...extras
    })
  }
  return {supervisor,operator,observer,unregistered,envelope,alter,counts:() => ({applyCount,acquireCount}),
    observe,refusesTraffic:() => refuseTraffic,advance:() => {at+=15001}}
}

async function execute(lab, fields = {}) {
  const request = lab.envelope('preview',fields)
  const preview = await lab.supervisor.dispatch(request)
  if (preview.status !== 200) return preview
  return lab.supervisor.dispatch(lab.envelope('commit',{
    action:request.action,model:request.model,operationId:request.operationId,ticket:preview.ticket
  }))
}

test('signed preview, explicit confirmation, switch, stop and start with state readback',async () => {
  const lab = fixture()
  const request = lab.envelope('preview')
  const preview = await lab.supervisor.dispatch(request)
  assert.equal(preview.code,'confirm')
  assert.equal(preview.targetModel,MODELS[1])
  assert.deepEqual(lab.counts(),{applyCount:0,acquireCount:0})
  const fake = await lab.supervisor.dispatch(lab.envelope('commit',{operationId:request.operationId,ticket:randomUUID()}))
  assert.equal(fake.code,'confirmation-required')
  const params = {operationId:request.operationId,ticket:preview.ticket}
  const commit = lab.envelope('commit',params)
  const complete = await lab.supervisor.dispatch(commit)
  assert.equal(complete.status,200)
  assert.equal(complete.state.model,MODELS[1])
  assert.equal((await lab.supervisor.dispatch(commit)).code,'signature-replay')
  assert.deepEqual(await lab.supervisor.dispatch(lab.envelope('commit',params)),complete)
  assert.deepEqual(await lab.supervisor.dispatch(lab.envelope('result',{operationId:request.operationId})),complete)
  assert.equal((await lab.supervisor.dispatch(lab.envelope('result',{action:'stop',model:null,operationId:request.operationId}))).code,'idempotency-conflict')
  assert.deepEqual(lab.counts(),{applyCount:1,acquireCount:1})
  assert.equal((await execute(lab,{action:'stop',model:null})).state.state,'stopped')
  assert.equal(lab.refusesTraffic(),true)
  assert.equal((await execute(lab,{action:'start',model:null})).state.state,'running')
  assert.equal(lab.refusesTraffic(),false)
  assert.equal((await execute(lab,{model:MODELS[0]})).state.model,MODELS[0])
})

test('unauthorized identity and action, stale tickets, target substitution and unlisted models cannot reach the adapter',async () => {
  const lab = fixture()
  assert.equal((await lab.supervisor.dispatch(lab.envelope('status',{device:'observer'},lab.observer))).status,200)
  assert.equal((await lab.supervisor.dispatch(lab.envelope('status',{},lab.unregistered))).code,'device-unverified')
  assert.equal((await lab.supervisor.dispatch(lab.envelope('preview',{device:'observer'},lab.observer))).code,'action-denied')
  assert.equal((await lab.supervisor.dispatch(lab.envelope('preview',{model:'unlisted/model'}))).status,400)
  assert.equal((await lab.supervisor.dispatch({...lab.envelope('preview'),target:'demo/other-target'})).status,400)
  const request = lab.envelope('preview')
  const ticket = (await lab.supervisor.dispatch(request)).ticket
  lab.advance()
  assert.equal((await lab.supervisor.dispatch(request)).code,'invalid-or-expired-request')
  assert.equal((await lab.supervisor.dispatch(lab.envelope('commit',{operationId:request.operationId,ticket}))).code,'confirmation-required')
  assert.deepEqual(lab.counts(),{applyCount:0,acquireCount:0})
})

test('busy, missing admission and post-confirmation changes fail closed',async () => {
  assert.equal((await execute(fixture({coverage:false}))).code,'admission-unverified')
  assert.equal((await execute(fixture({active:1}))).code,'engine-busy')
  assert.equal((await execute(fixture({mode:'arrival'}))).code,'drain-not-proven')
  const lab = fixture()
  const first = lab.envelope('preview')
  const ticket = (await lab.supervisor.dispatch(first)).ticket
  lab.alter({accepting:false})
  assert.equal((await lab.supervisor.dispatch(lab.envelope('commit',{operationId:first.operationId,ticket}))).code,'confirmed-state-changed')
  assert.deepEqual(lab.counts(),{applyCount:0,acquireCount:0})
})

test('rollback is read back before release, and failed rollback retains the fence',async () => {
  const lab = fixture({mode:'failed'})
  const receipt = await execute(lab)
  assert.equal(receipt.code,'operation-failed-restored')
  assert.equal(receipt.state.model,MODELS[0])
  assert.equal(receipt.state.accepting,true)
  const broken = fixture({mode:'rollback-failed'})
  assert.equal((await execute(broken)).code,'manual-recovery-required')
  assert.equal(broken.refusesTraffic(),true)
  assert.equal((await execute(broken,{model:MODELS[0]})).code,'recovery-required')
})
