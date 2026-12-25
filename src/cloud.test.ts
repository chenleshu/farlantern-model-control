import { assert, test } from 'orca/testing'
import { parseBatch, periods, report } from './cloud.ts'
import { anchor, demoAccountBatch, demoBatch } from './fixture'

test('accounts and measurements retain scope, one charge, and explicit speed definitions', () => {
  const host = parseBatch(demoBatch, anchor)
  const account = parseBatch(demoAccountBatch, anchor)
  const alternate = parseBatch({ ...demoBatch, source: 'Secondary log', authority: 'secondary',
    rows: [{ ...demoBatch.rows[0], value: 100 }] }, anchor)
  const result = report([host, host, alternate, account, account], 'Asia/Shanghai', anchor)
  assert.equal(result.length, 2)
  const h = result.find(item => item.scope === 'host')
  assert.equal(h?.speed?.ttftMs, 283)
  assert.equal(h?.speed?.outputTps, 54)
  assert.equal(h?.speed?.totalMs, 2845)
  assert.equal(h?.connection, 'ok')
  assert.equal(h?.measures.find(x => x.kind === 'measured')?.today?.value, 17462)
  assert.equal(h?.measures.find(x => x.kind === 'measured')?.month?.value, 339660)
  const a = result.find(item => item.scope === 'account')
  assert.equal(a?.measures.find(x => x.kind === 'billed')?.month?.value, 4.36)
  assert.equal(a?.measures.find(x => x.kind === 'quota')?.quota?.value, 85)
  assert.equal(a?.connection, 'unknown')
})

test('host conflicts, unknown time zones, and incomplete stream counters stay uncounted', () => {
  const request = { ...demoBatch.rows[0], value: undefined }
  const a = parseBatch({ ...demoBatch, rows: [request] }, anchor)
  assert.equal(report([a], 'Asia/Shanghai', anchor)[0].measures[0]?.today?.value, undefined)
  const b = parseBatch({ ...demoBatch, rows: [request], scopeId: 'demo-edge' }, anchor)
  assert.deepEqual(report([a, b], 'Asia/Shanghai', anchor), [])
  const unknown = parseBatch({ ...demoBatch, zone: 'unknown' }, anchor)
  assert.deepEqual(report([unknown], 'UTC', anchor), [])
})

test('window boundaries follow the configured local calendar through fractional offsets and DST', () => {
  const clock = Date.parse('2026-03-08T12:00:00Z')
  assert.equal(periods(clock, 'America/New_York').today, Date.parse('2026-03-08T05:00:00Z'))
  assert.equal(periods(clock + 86400000, 'America/New_York').today, Date.parse('2026-03-09T04:00:00Z'))
  assert.equal(periods(clock, 'Asia/Kathmandu').today, Date.parse('2026-03-07T18:15:00Z'))
  assert.equal(periods(clock, 'Asia/Kathmandu').month, Date.parse('2026-02-28T18:15:00Z'))
  assert.throws(() => parseBatch({ ...demoBatch, observedAt: '2026-02-30T12:00:00Z' }, anchor))
})

test('zero, auth-like payload fields, and cross-boundary billing remain distinct', () => {
  const zero = parseBatch({ ...demoBatch, rows: [{ ...demoBatch.rows[0], value: 0 }] }, anchor)
  assert.equal(report([zero], 'Asia/Shanghai', anchor)[0].measures[0].today?.value, 0)
  assert.throws(() => parseBatch({ ...demoBatch, rows: [{ ...demoBatch.rows[0], messages: [] }] }, anchor))
  const cross = parseBatch({ ...demoAccountBatch, rows: [{ ...demoAccountBatch.rows[0],
    at: '2026-06-23T15:00:00Z', end: '2026-06-23T17:00:00Z' }] }, anchor)
  assert.equal(report([cross], 'Asia/Shanghai', anchor)[0].measures[0].today, undefined)
  assert.equal(report([cross], 'Asia/Shanghai', anchor)[0].measures[0].month?.value, 4.36)
})

test('chooses the month snapshot with the widest coverage and avoids counting the overlapping day twice', () => {
  const one = { ...demoAccountBatch.rows[0], at: '2026-06-23T16:00:00Z' }
  const month = { ...one, id: 'month-bill', at: '2026-05-31T16:00:00Z', value: 100 }
  const dayReport = parseBatch({ ...demoAccountBatch, rows: [one] }, anchor)
  const monthReport = parseBatch({ ...demoAccountBatch, rows: [month] }, anchor)
  const [item] = report([dayReport, monthReport], 'Asia/Shanghai', anchor)
  assert.equal(item.measures[0].today?.value, 4.36)
  assert.equal(item.measures[0].month?.value, 100)
})
