import { createPublicKey, randomUUID } from 'node:crypto'
import { strict as assert } from 'node:assert'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { registerControl } from '../../src/control/worker'
import { serveTarget } from '../../src/control/server.mjs'

test('worker enrolls a device, never repeats a lost commit, and restores its authorization view',async t=>{
  const db=new Map()
  const secrets=new Map()
  const handlers=new Map()
  const orca:any={
    storage:{get:async(name:string)=>db.get(name),set:async(name:string,value:any)=>{db.set(name,value)}},
    secrets:{get:async(name:string)=>secrets.get(name),set:async(name:string,value:string)=>{secrets.set(name,value)}},
    host:{call:async()=>({status:'os-keyring'})},
    panels:{handle:(name:string,handler:any)=>handlers.set(name,handler)}
  }
  let which='model-a', applied=0
  let gateRevision=randomUUID()
  const registry=new Map()
  const target='fixture/worker'
  const endpoint=await serveTarget({target,models:['model-a','model-b'],devices:registry,adapter:{
    async read(){return {at:Date.now(),model:which,revision:gateRevision,state:'running',accepting:true,
      active:0,queued:0,healthy:true,coverage:true}},
    async atomicTransition(_prior:any,_action:any,model:string){
      assert.ok(db.has('control.operations.v1'))
      which=model
      applied++
      gateRevision=randomUUID()
      return 'completed'
    }
  }},{beforeReply:async (envelope:any,_reply:any,socket:any)=>{
    if(envelope.intent!=='commit') return false
    socket.destroy()
    return true
  }})
  t.after(()=>endpoint.close())
  let enabled=false
  const registered=await registerControl(orca,()=>enabled ? {url:endpoint.url,target,device:'operator'}:undefined)
  t.after(registered.dispose)
  const call=(method:string,fields:object={})=>handlers.get('control.'+method)({hostId:'fixture',...fields})
  assert.equal((await call('status')).code,'read-only')
  assert.equal(secrets.size,0)
  enabled=true
  assert.equal((await call('status')).code,'device-key-unavailable')
  const publicInfo=await call('device',{create:true})
  assert.equal(publicInfo.code,'device-ready')
  assert.equal((await call('status')).code,'device-unverified')
  registry.set('operator',{read:true,actions:['switch'],
    publicKey:createPublicKey({format:'der',type:'spki',key:Buffer.from(publicInfo.publicKey,'base64')})})
  const preview=await call('preview',{action:'switch',model:'model-b'})
  assert.equal(preview.code,'confirm')
  const operationId=preview.preview.operationId
  await Promise.all([call('confirm',{operationId}),call('confirm',{operationId})])
  let matched=false
  for (let i=0;i<20;i++) {
    const result=await call('status')
    if(result.receipt==='completed') {matched=true;break}
    await delay(20)
  }
  assert.ok(matched)
  assert.equal(applied,1)
  assert.equal((await call('status')).state.model,'model-b')
})
