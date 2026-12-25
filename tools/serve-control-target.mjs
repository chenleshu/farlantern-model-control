import { createPublicKey, randomUUID } from 'node:crypto'
import { lstat, mkdir, open, rename, unlink } from 'node:fs/promises'
import { dirname, isAbsolute, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { serveTarget } from '../src/control/server.mjs'
import { deviceName } from '../src/control/client.mjs'
import { validModel, validTarget } from '../src/control/controller.mjs'
import { readOwnerPath } from './control-read.mjs'
import { macModels, macSelectorAdapter } from './mac-selector-adapter.mjs'
import { basaltOwnerAdapter } from './owner-basalt-adapter.mjs'

function registrations(values, support, writes) {
  if (!Array.isArray(values) || !values.length || values.length>32) throw Error('registration-list-required')
  const entries = values.map(entry => {
    if (!deviceName(entry?.device) || entry.read !== true || typeof entry.publicKey !== 'string' ||
        !/^[A-Za-z0-9+/]{59}=$/.test(entry.publicKey) ||
        !Array.isArray(entry.actions) || entry.actions.some(action=>!support.includes(action)))
      throw Error('invalid-device-registration')
    const data=Buffer.from(entry.publicKey,'base64')
    const publicKey=createPublicKey({key:data,format:'der',type:'spki'})
    if (publicKey.asymmetricKeyType!=='ed25519' ||
        !publicKey.export({format:'der',type:'spki'}).equals(data)) throw Error('invalid-device-key')
    return [entry.device,{publicKey,read:true,actions:writes ? [...new Set(entry.actions)] : []}]
  })
  const map = new Map(entries)
  if (map.size!==entries.length) throw Error('duplicate-device')
  return map
}

function validJournal(entries, models) {
  return Array.isArray(entries) && entries.length<=1024 && entries.every(entry =>
    Array.isArray(entry) && entry.length===2 && typeof entry[0]==='string' &&
    /^[a-z][a-z0-9-]{0,31}:[a-f0-9-]{36}$/.test(entry[0]) &&
    ['start','stop','switch'].includes(entry[1]?.action) &&
    (entry[1].action==='switch' ? models.includes(entry[1].model) : entry[1].model===null) &&
    Number.isInteger(entry[1]?.outcome?.status) && /^[a-z][a-z0-9-]+$/.test(entry[1]?.outcome?.code ?? ''))
}

async function writeJournal(path, operations) {
  const temp = path+'.'+randomUUID()
  const file = await open(temp,'wx',0o600)
  try { await file.writeFile(JSON.stringify([...operations])); await file.sync() }
  finally { await file.close() }
  try {
    await rename(temp,path)
    if (process.platform!=='win32') {
      const folder=await open(dirname(path),'r')
      try { await folder.sync() } finally { await folder.close() }
    }
  } catch(error) { await unlink(temp).catch(()=>{}); throw error }
}

export async function startApprovedTarget(profile) {
  if (!isAbsolute(profile)) throw Error('absolute-target-profile-required')
  const config=JSON.parse(await readOwnerPath(profile,{privateFile:true,max:131_072}))
  if (!validTarget(config.target) || !Number.isInteger(config.port) || config.port<1024 || config.port>65535 ||
      !['mac-selector','basalt-owner'].includes(config.adapter) || !config.driver) throw Error('invalid-target-profile')
  if (config.adapter==='basalt-owner' && process.platform!=='win32') throw Error('windows-owner-host-required')
  const models=config.adapter==='mac-selector' ? macModels : config.driver.models
  if (!Array.isArray(models) || !models.every(validModel)) throw Error('invalid-model-list')
  const support=config.adapter==='mac-selector' ? ['switch'] : ['start','stop','switch']
  const devices=registrations(config.devices,support,config.enabled===true)
  const adapter=config.adapter==='mac-selector' ? macSelectorAdapter(config.driver) : basaltOwnerAdapter(config.driver)
  const state=join(dirname(profile),'control-state')
  await mkdir(state,{mode:0o700}).catch(error=>{if(error.code!=='EEXIST') throw error})
  const folder=await lstat(state)
  if (!folder.isDirectory() || (process.getuid && (folder.uid!==process.getuid() || (folder.mode&0o077))))
    throw Error('unsafe-target-state')
  const lock=join(state,'target.lock')
  const lease=await open(lock,'wx',0o600)
  try {
    await lease.writeFile(String(process.pid))
    const journalPath=join(state,'operations.json')
    const records=await readOwnerPath(journalPath,{privateFile:true,max:2_000_000}).then(JSON.parse,error=>{
      if(error.code==='ENOENT') return []
      throw error
    })
    if (!validJournal(records,models)) throw Error('invalid-operation-journal')
    const journal={records,save:operations=>writeJournal(journalPath,operations)}
    const endpoint=await serveTarget({target:config.target,models,devices,adapter,journal},{port:config.port})
    return { ...endpoint, async close() {
      // Stop accepting new clients first. Do not remove a recovery lock while a mutation is in flight.
      await endpoint.close()
      if (!endpoint.controller.busy()) {
        await lease.close()
        await unlink(lock)
      }
    }}
  } catch(error) {
    await lease.close()
    await unlink(lock).catch(()=>{})
    throw error
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) {
  try {
    const installed=await startApprovedTarget(process.argv[2] ?? '')
    const close=async()=>{ await installed.close(); process.exit(0) }
    process.once('SIGTERM',close)
    process.once('SIGINT',close)
    console.log('FarLantern signed target listening on loopback')
  } catch {
    console.error('FarLantern target refused the profile or private state')
    process.exitCode=1
  }
}
