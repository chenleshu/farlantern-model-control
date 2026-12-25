import assert from 'node:assert/strict'
import { generateKeyPairSync, randomUUID } from 'node:crypto'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { createClient, permissionOf, stateOf } from '../../src/control/client.mjs'
import { serveTarget } from '../../src/control/server.mjs'

const target='demo/fleet/test'
const models=['model-a','model-b']
const makeOperation=(action='switch',model='model-b')=>({action,model,operationId:randomUUID()})
function simulatedEngine({failure=false}={}) {
  let s={state:'running',model:models[0],revision:randomUUID(),active:0,queued:0,healthy:true,accepting:true,coverage:true}
  let current, applied=0, acquired=0, restored=0
  const set=patch=>{s={...s,...patch,revision:randomUUID()}}
  return {set, counts:()=>({applied,acquired,restored}),adapter:{
    async read(){return {...s,at:Date.now()}},
    async acquire(revision){
      if(current || revision!==s.revision || s.active || s.queued) return null
      acquired++
      current=randomUUID();set({accepting:false})
      return current
    },
    async apply(lease,action,model){
      assert.equal(lease,current)
      assert.equal(s.accepting,false)
      applied++
      set({model,state:action==='stop'?'stopped':'running',healthy:action!=='stop'})
      if(failure && action==='switch') throw Error('mock startup failed')
    },
    async restore(lease,prior){
      assert.equal(lease,current)
      assert.equal(s.accepting,false)
      restored++
      if(failure==='unrecoverable') throw Error('mock old engine unavailable')
      set({...prior,accepting:false})
    },
    async release(lease){
      assert.equal(lease,current)
      current=null;set({accepting:s.state==='running'})
    }
  }}
}

async function setup(t,{options={},fault}={}) {
  const engine=simulatedEngine(options)
  const operator=generateKeyPairSync('ed25519')
  const monitor=generateKeyPairSync('ed25519')
  const server=await serveTarget({target,models,adapter:engine.adapter,
    devices:new Map([['operator',{publicKey:operator.publicKey,read:true,actions:['start','stop','switch']}],
      ['monitor',{publicKey:monitor.publicKey,read:true,actions:[]}]])},{beforeReply:fault})
  t.after(()=>server.close())
  const config={url:server.url,target,device:'operator'}
  const client=createClient(config,operator.privateKey,{readMs:1000,commitMs:80})
  const epoch=await client.discover()
  return {engine,client,epoch,monitor:createClient({...config,device:'monitor'},monitor.privateKey),
    unauthorized:createClient(config,generateKeyPairSync('ed25519').privateKey)}
}
async function plan(client,epoch,op) {
  const preview=await client.send(epoch,'preview',op)
  assert.equal(preview.code,'confirm')
  return {...op,ticket:preview.ticket}
}

test('real HTTP and signed bytes enforce per-device authorization and busy checks',async t=>{
  const {engine,client,epoch,monitor,unauthorized}=await setup(t)
  let current=await monitor.send(epoch,'status')
  assert.equal(permissionOf(current,stateOf(current)).code,'action-denied')
  assert.equal((await unauthorized.send(epoch,'status')).code,'device-unverified')
  assert.equal((await monitor.send(epoch,'preview',makeOperation())).code,'action-denied')
  engine.set({active:2,queued:1})
  current=await client.send(epoch,'status')
  assert.equal(permissionOf(current,stateOf(current)).code,'engine-busy')
  assert.equal((await client.send(epoch,'preview',makeOperation())).code,'engine-busy')
  engine.set({active:0,queued:0})
  const op=await plan(client,epoch,makeOperation())
  engine.set({queued:1})
  assert.equal((await client.send(epoch,'commit',op)).code,'engine-busy')
  assert.equal(engine.counts().applied,0)
})

test('real HTTP runs switch, stop and start, and duplicate commit is only a receipt',async t=>{
  const {engine,client,epoch}=await setup(t)
  for(const action of ['switch','stop','start']){
    const confirmed=await plan(client,epoch,makeOperation(action,action==='switch'?'model-b':null))
    const answer=await client.send(epoch,'commit',confirmed)
    assert.equal(answer.code,'completed')
    assert.equal(answer.state.model,'model-b')
    assert.equal(answer.state.accepting,action!=='stop')
    const duplicate=await client.send(epoch,'commit',confirmed)
    assert.deepEqual(duplicate,answer)
  }
  assert.deepEqual(engine.counts(),{applied:3,acquired:3,restored:0})
})

test('HTTP timeout and a mid-flight connection loss recover by operation lookup only',async t=>{
  let failures=0
  const {engine,client,epoch}=await setup(t,{fault:async (envelope,_result,socket)=>{
    if(envelope.intent!=='commit') return false
    failures++
    if(failures===1) await delay(130)
    else socket.destroy()
    return true
  }})
  const change=await plan(client,epoch,makeOperation())
  await assert.rejects(()=>client.send(epoch,'commit',change))
  const saved=await client.send(epoch,'result',change)
  assert.equal(saved.code,'completed')
  const changeBack=await plan(client,epoch,makeOperation('switch','model-a'))
  await assert.rejects(()=>client.send(epoch,'commit',changeBack))
  assert.equal((await client.send(epoch,'result',changeBack)).state.model,'model-a')
  assert.equal(engine.counts().applied,2)
})

test('failed switch over real HTTP restores old health; unproven rollback keeps the target blocked',async t=>{
  const restored=await setup(t,{options:{failure:true}})
  const op=await plan(restored.client,restored.epoch,makeOperation())
  const report=await restored.client.send(restored.epoch,'commit',op)
  assert.equal(report.code,'operation-failed-restored')
  assert.equal(report.state.model,'model-a')
  assert.equal(report.state.accepting,true)
  assert.equal(restored.engine.counts().restored,1)
  const broken=await setup(t,{options:{failure:'unrecoverable'}})
  const brokenOp=await plan(broken.client,broken.epoch,makeOperation())
  assert.equal((await broken.client.send(broken.epoch,'commit',brokenOp)).code,'manual-recovery-required')
  assert.equal((await broken.client.send(broken.epoch,'status')).state.accepting,false)
  assert.equal((await broken.client.send(broken.epoch,'preview',makeOperation())).code,'recovery-required')
})
