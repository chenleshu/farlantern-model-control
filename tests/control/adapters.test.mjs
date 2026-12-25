import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createClient, permissionOf, stateOf } from '../../src/control/client.mjs'
import { serveTarget } from '../../src/control/server.mjs'
import { macSelectorAdapter, macModels } from '../../tools/mac-selector-adapter.mjs'
import { basaltOwnerAdapter } from '../../tools/owner-basalt-adapter.mjs'

function museHealth(selected,active=0,queued=0) {
  return {status:'ok',selected,muse_running:false,request_counts:{active,queued,sampled_at_ms:Date.now()}}
}
function refused() {
  throw Object.assign(new Error('fixture native listener not present'),{code:'ECONNREFUSED'})
}

async function cleanDirectory(t) {
  const path=await mkdtemp(join(tmpdir(),'farlantern-control-test-'))
  t.after(()=>rm(path,{recursive:true,force:true}))
  return path
}
async function wire(t,models,adapter,actions) {
  const keys=generateKeyPairSync('ed25519')
  const target='fixture/target/v1'
  const host=await serveTarget({target,models,adapter,
    devices:new Map([['operator',{publicKey:keys.publicKey,read:true,actions}]])})
  t.after(()=>host.close())
  const client=createClient({target,url:host.url,device:'operator'},keys.privateKey)
  const epoch=await client.discover()
  return {client,epoch,async apply(action,model) {
    const request={action,model,operationId:randomUUID()}
    const pending=await client.send(epoch,'preview',request)
    assert.equal(pending.code,'confirm')
    return client.send(epoch,'commit',{...request,ticket:pending.ticket})
  }}
}

test('signed Mac target pins the selector and delegates compare-and-switch to its fixed entry',async t=>{
  const root=await cleanDirectory(t)
  const selector=join(root,'selection.py')
  const monitorConfig=join(root,'monitor.json')
  await writeFile(selector,'# fixture selector\n',{mode:0o600})
  const digest=createHash('sha256').update(await readFile(selector)).digest('hex')
  await writeFile(monitorConfig,JSON.stringify({sharedStartup:{localSelector:selector},qwen:{files:{[selector]:digest}}}),{mode:0o600})
  let selected='muse',calls=0,fail=false
  const adapter=macSelectorAdapter({python:process.execPath,pythonRealpath:await realpath(process.execPath),
    selector,selectorSha256:digest,monitorConfig,
    monitorUrl:'http://127.0.0.1:14792/local-engines/v1',
    guardUrl:'http://127.0.0.1:14793/health',
    museStatusUrl:'http://127.0.0.1:14794/api/status'},{
    platform:'darwin',
    read:async url=>{
      if (url.pathname==='/api/status') return refused()
      return {status:200,value:url.pathname==='/health' ? museHealth(selected)
        : {selectedEngine:selected,sensors:[{id:selected,active:0,queued:0,availability:'parked',at:Date.now(),model:selected}]}}
    },
    execute:async (_python,args)=>{
      calls++
      assert.deepEqual(args,['-B',selector,selected==='muse'?'qwen4':'muse','--expected',selected])
      if(fail) throw Object.assign(Error('failure'),{stderr:'Spellbreaker did not reach ready. Review the server log.'})
      selected=args[2]
      return {stdout:JSON.stringify({selected})}
    }
  })
  const lab=await wire(t,macModels,adapter,['switch'])
  assert.equal((await lab.apply('switch','qwen4')).state.model,'qwen4')
  assert.equal((await lab.apply('switch','muse')).state.model,'muse')
  fail=true
  const restored=await lab.apply('switch','qwen4')
  assert.equal(restored.code,'operation-failed-restored')
  assert.equal(restored.state.model,'muse')
  await writeFile(selector,'# fixture changed\n')
  assert.equal((await lab.client.send(lab.epoch,'status')).state,null)
  assert.equal(calls,3)
})

test('signed Basalt bridge delegates to owner lifecycle and only starts from a proven stop',async t=>{
  const root=await cleanDirectory(t)
  const config=join(root,'owner.json')
  const token=randomBytes(32).toString('base64url')
  let model='model-a', open=true, identity=randomBytes(16).toString('hex')
  let failed=false
  const epoch=randomBytes(16).toString('hex')
  const journal=[]
  const owner = createServer(async(req,res)=>{
    assert.equal(req.url,'/local/owner')
    assert.equal(req.headers.authorization,'Bearer '+token)
    let body=''
    for await(const chunk of req) body+=chunk
    const input=JSON.parse(body)
    let code='completed'
    if(input.action!=='status') {
      assert.match(input.id,/^[a-f0-9-]{36}$/)
      journal.push(input.action)
      if(input.action==='stop') {open=false;identity=null}
      if(input.action==='start') {assert.equal(open,false);model=input.model;identity=randomBytes(16).toString('hex')}
      if(input.action==='resume') {assert.ok(identity);open=true}
      if(input.action==='switch') {
        assert.equal(open,true)
        if(failed) code='restored'
        else { model=input.model;identity=randomBytes(16).toString('hex');code='switched' }
      }
    }
    res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({
      code, gate:{open,epoch,connections:{}},engine:identity ? {identity,model,active:0,queued:0}:null,quadQueued:0
    }))
  })
  await new Promise(resolve=>owner.listen(0,'127.0.0.1',resolve))
  t.after(()=>new Promise(resolve=>owner.close(resolve)))
  await writeFile(config,JSON.stringify({admin_port:owner.address().port,token}),{mode:0o600})
  const adapter=basaltOwnerAdapter({ownerConfig:config,models:['model-a','model-b'],timeoutSeconds:2})
  const lab=await wire(t,['model-a','model-b'],adapter,['start','stop','switch'])
  assert.equal((await lab.apply('switch','model-b')).state.model,'model-b')
  failed=true
  assert.equal((await lab.apply('switch','model-a')).code,'operation-failed-restored')
  assert.equal((await lab.apply('stop',null)).state.state,'stopped')
  assert.equal((await lab.apply('start',null)).state.accepting,true)
  assert.deepEqual(journal,['switch','switch','stop','start','resume'])
})

test('owner target bootstrap keeps configured devices read-only until target opt-in',
  {skip:process.platform!=='darwin'},async t=>{
    const { startApprovedTarget } = await import('../../tools/serve-control-target.mjs')
    const root=await cleanDirectory(t)
    const selector=join(root,'selection.py')
    const monitorConfig=join(root,'monitor.json')
    const profile=join(root,'target.json')
    await writeFile(selector,'# unexecuted fixture\n',{mode:0o600})
    const digest=createHash('sha256').update(await readFile(selector)).digest('hex')
    await writeFile(monitorConfig,JSON.stringify({sharedStartup:{localSelector:selector},qwen:{files:{[selector]:digest}}}),{mode:0o600})
    const monitor=createServer((req,res)=>{
      const value=req.url==='/health' ? museHealth('muse')
        : {selectedEngine:'muse',sensors:[{id:'muse',at:Date.now(),availability:'parked',model:'muse'}]}
      res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify(value))
    })
    await new Promise(resolve=>monitor.listen(0,'127.0.0.1',resolve))
    t.after(()=>new Promise(resolve=>monitor.close(resolve)))
    const origin='http://127.0.0.1:'+monitor.address().port
    const temporary=createServer()
    await new Promise(resolve=>temporary.listen(0,'127.0.0.1',resolve))
    const port=temporary.address().port
    const nativeProbe=createServer()
    await new Promise(resolve=>nativeProbe.listen(0,'127.0.0.1',resolve))
    const nativePort=nativeProbe.address().port
    await Promise.all([new Promise(resolve=>temporary.close(resolve)),new Promise(resolve=>nativeProbe.close(resolve))])
    const key=generateKeyPairSync('ed25519')
    const target='fixture/bootstrap'
    await writeFile(profile,JSON.stringify({target,port,adapter:'mac-selector',enabled:false,
      devices:[{device:'operator',actions:['switch'],read:true,publicKey:key.publicKey.export({format:'der',type:'spki'}).toString('base64')}],
      driver:{python:process.execPath,pythonRealpath:await realpath(process.execPath),selector,selectorSha256:digest,monitorConfig,
        monitorUrl:origin+'/local-engines/v1',guardUrl:origin+'/health',museStatusUrl:'http://127.0.0.1:'+nativePort+'/api/status'}
    }),{mode:0o600})
    const hosted=await startApprovedTarget(profile)
    try {
      const client=createClient({target,url:hosted.url,device:'operator'},key.privateKey)
      const epoch=await client.discover()
      const status=await client.send(epoch,'status')
      assert.equal(status.state.model,'muse')
      assert.deepEqual(status.capabilities.actions,[])
      assert.equal((await client.send(epoch,'preview',{action:'switch',model:'qwen4',operationId:randomUUID()})).code,'action-denied')
    } finally {await hosted.close()}
  })

async function observationFixture(t) {
  const root=await cleanDirectory(t)
  const selector=join(root,'selection.py')
  const monitorConfig=join(root,'monitor.json')
  await writeFile(selector,'# isolated selector\n',{mode:0o600})
  const digest=createHash('sha256').update(await readFile(selector)).digest('hex')
  await writeFile(monitorConfig,JSON.stringify({sharedStartup:{localSelector:selector},qwen:{files:{[selector]:digest}}}),{mode:0o600})
  const values={selected:'muse',running:false,native:null,counts:{active:0,queued:0}}
  const adapter=macSelectorAdapter({python:process.execPath,pythonRealpath:await realpath(process.execPath),
    selector,selectorSha256:digest,monitorConfig,
    monitorUrl:'http://127.0.0.1:14792/local-engines/v1',guardUrl:'http://127.0.0.1:14793/health',
    museStatusUrl:'http://127.0.0.1:14794/api/status'},{
    platform:'darwin',
    execute:async()=>assert.fail('selector must not be executed during observation'),
    read:async url=>{
      if (url.pathname==='/health') return {status:200,value:{
        ...museHealth(values.selected),muse_running:values.running,
        request_counts:values.counts && {sampled_at_ms:Date.now(),...values.counts}
      }}
      if (url.pathname==='/api/status') {
        if (values.native===null) return refused()
        if (values.native instanceof Error) throw values.native
        return {status:200,value:values.native}
      }
      return {status:200,value:{selectedEngine:values.selected,sensors:[{
        id:values.selected,active:values.selected==='qwen4' ? 0:null,queued:values.selected==='qwen4' ? 0:null,
        availability:'parked',at:Date.now(),model:values.selected
      }]}}
    }
  })
  return {...await wire(t,macModels,adapter,['switch']),values}
}

test('parked Muse requires actual fresh bridge counts; waiting also blocks an outgoing switch from Qwen',async t=>{
  const {client,epoch,values}=await observationFixture(t)
  const status=()=>client.send(epoch,'status')
  const preview=()=>client.send(epoch,'preview',{action:'switch',model:values.selected==='muse'?'qwen4':'muse',operationId:randomUUID()})
  const ready=await status()
  assert.equal(permissionOf(ready,stateOf(ready)).code,'ready')
  for (const invalid of [null,{active:0},{active:0,queued:0,sampled_at_ms:Date.now()-20_000}]) {
    values.counts=invalid
    const reading=await status()
    assert.equal(stateOf(reading),null)
    assert.equal(permissionOf(reading,stateOf(reading)).code,'unknown-engine-state')
    assert.equal((await preview()).code,'unknown-engine-state')
  }
  values.selected='qwen4'
  values.counts={active:0,queued:1}
  const busy=await status()
  assert.deepEqual(stateOf(busy).workloads,[{source:'muse-bridge',active:0,queued:1}])
  assert.equal(permissionOf(busy,stateOf(busy)).code,'engine-busy')
  assert.equal((await preview()).code,'engine-busy')
})

test('native Muse retains separate scheduler counts and rejects unexpected listeners, missing or timed out observations',async t=>{
  const {client,epoch,values}=await observationFixture(t)
  const status=()=>client.send(epoch,'status')
  const preview=()=>client.send(epoch,'preview',{action:'switch',model:'qwen4',operationId:randomUUID()})
  const native={status:'ok',default_model:'muse',active_requests:0,waiting_requests:0,models_loading:0}
  values.native=native
  assert.equal((await preview()).code,'unknown-engine-state')
  values.running=true
  values.native={...native,active_requests:2,waiting_requests:3,models_loading:1}
  let reply=await status()
  assert.deepEqual(stateOf(reply).workloads,[
    {source:'muse-bridge',active:0,queued:0},
    {source:'muse-native',active:2,queued:3,loading:1}
  ])
  assert.equal(permissionOf(reply,stateOf(reply)).code,'engine-busy')
  assert.equal((await preview()).code,'engine-busy')
  values.native={...native,models_loading:1}
  assert.equal((await preview()).code,'engine-busy')
  for (const invalid of [null,{...native,waiting_requests:null},
    Object.assign(new Error('fixture read timed out'),{code:'ETIMEDOUT'})]) {
    values.native=invalid
    assert.equal((await preview()).code,'unknown-engine-state')
  }
  values.native=native
  reply=await status()
  assert.equal(permissionOf(reply,stateOf(reply)).code,'ready')
  assert.equal((await preview()).code,'confirm')
})
