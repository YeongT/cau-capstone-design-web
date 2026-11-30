import assert from 'node:assert/strict'
import test from 'node:test'
import { timelineAt } from '../public/timeline.js'

test('uses the shared DRDY clock and ages it with elapsed read time only', () => {
  const first = timelineAt({
    readTimeUs: '9100000033', accDrdyUs: '9000000', gyroDrdyUs: '8999998',
  })
  assert.equal(first.end, 9_000_000n)
  const missing = timelineAt({
    readTimeUs: '9100100033', accDrdyUs: null, gyroDrdyUs: '8999998',
  }, first)
  assert.equal(missing.end, 9_100_000n)
  const resumed = timelineAt({
    readTimeUs: '9100200033', accDrdyUs: null, gyroDrdyUs: '9200001',
  }, missing)
  assert.equal(resumed.end, 9_200_001n)
  assert.equal(timelineAt({ readTimeUs: '20', accDrdyUs: null, gyroDrdyUs: null }), null)
})
