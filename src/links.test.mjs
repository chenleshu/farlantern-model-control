import assert from 'node:assert/strict'
import test from 'node:test'
import { expireLinks, linkState, readLinks } from './links.ts'

const now=Date.UTC(2027,0,2,12)
test('one reachable connection prevents a false offline state, with independently expiring samples',()=>{
  const links=readLinks({version:1,tailscale:{state:'offline',at:now-1000},orca:{state:'online',at:now-2000},
    resources:{at:now-15_000,source:'Demo resource source',cpu:8,ram:25}},now)
  assert.equal(linkState(links),'online')
  const stale=expireLinks(links,now+60_000)
  assert.equal(stale.orca.state,'stale')
  assert.equal(stale.resources.stale,true)
  assert.equal(stale.resources.cpu,8)
})
