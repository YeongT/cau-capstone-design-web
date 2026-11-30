import assert from 'node:assert/strict'
import test from 'node:test'
import { createClock } from '../server/clock.js'

test('projects new sync to the current PC wall clock after a wall-clock step', t => {
  let probe
  let result
  const clock = createClock(frame => { probe = frame }, state => { result = state })
  t.after(() => clock.stop())
  const realNow = Date.now
  clock.start()
  t.mock.method(Date, 'now', () => realNow() + 120_000)

  const response = Buffer.alloc(22)
  response.set([0x22, 1])
  response.writeUInt32LE(probe.readUInt32LE(2), 2)
  response.writeBigUInt64LE(10n, 6)
  response.writeBigUInt64LE(10n, 14)
  clock.receive(response)

  assert.ok(result)
  assert.ok(Math.abs(result.syncedAtMs - Date.now()) < 1000)
  assert.ok(Math.abs(Number(clock.hostTime('10')) - Date.now() * 1000) < 300_000)
})
