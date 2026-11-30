import assert from 'node:assert/strict'
import test from 'node:test'
import { decodeInit, decodeResult, decodeSample, encodeCommand } from '../server/protocol.js'

test('validates the entire handshake and UTF-8 device name', () => {
  assert.deepEqual(decodeInit(Buffer.concat([Buffer.from([1, 1, 3]), Buffer.from('장')])), { protocolVersion: 1, deviceName: '장', sensorBus: null, sensorModel: null })
  for (const bytes of [[1, 1, 0], [1, 2, 1, 65], [1, 1, 1, 255], [1, 1, 2, 65], [1, 1, 1, 65, 66]]) {
    assert.equal(decodeInit(Buffer.from(bytes)), null)
  }
})

test('encodes command frames and accepts only known, exact-length results', () => {
  assert.deepEqual(encodeCommand('start', 42), Buffer.from([0x10, 5, 42]))
  assert.deepEqual(encodeCommand('stop', 43), Buffer.from([0x10, 6, 43]))
  assert.deepEqual(encodeCommand('setPeriod', 44, 1000), Buffer.from([0x10, 7, 44, 0xe8, 3]))
  assert.deepEqual(encodeCommand('reboot', 45), Buffer.from([0x10, 0x0a, 45]))
  assert.deepEqual(decodeResult(Buffer.from([0x11, 7, 44, 3])), { id: 7, seq: 44, status: 3 })
  assert.equal(decodeResult(Buffer.from([0x11, 7, 44])), null)
  assert.equal(decodeResult(Buffer.from([0x11, 7, 44, 0, 1])), null)
  assert.equal(decodeResult(Buffer.from([0x11, 8, 44, 0])), null)
  assert.equal(decodeResult(Buffer.from([0x11, 7, 44, 5])), null)
})

test('decodes exact-length sensor data without losing 64-bit timestamp precision', () => {
  const packet = Buffer.from('230100000003000000000020000100000000002000fffffffffffffffffeffff000000803f000020c00000803e0000484300000000000020c1', 'hex')
  assert.deepEqual(decodeSample(packet), {
    sampleSeq: 1, readTimeUs: '9007199254740995',
    accDrdyUs: '9007199254740993', gyroDrdyUs: null, bmiTicks: 16777214,
    accG: [1, -2.5, 0.25], gyroDegS: [200, 0, -10],
  })
  assert.equal(decodeSample(packet.subarray(0, 56)), null)
  assert.equal(decodeSample(Buffer.concat([packet, Buffer.of(0)])), null)
  const invalid = Buffer.from(packet)
  invalid.writeFloatLE(Infinity, 33)
  assert.equal(decodeSample(invalid), null)
})

test('reads the transport and sensor identity advertised in v2', () => {
  const header = Buffer.from([1, 2, 3, 73, 77, 85])
  const sensor = Buffer.from('BMI088')
  const frame = Buffer.concat([header, Buffer.from([2, sensor.length]), sensor])
  assert.deepEqual(decodeInit(frame), {
    protocolVersion: 2, deviceName: 'IMU', sensorBus: 'I2C', sensorModel: 'BMI088',
  })
  const unknownBus = Buffer.from(frame)
  unknownBus[6] = 9
  assert.equal(decodeInit(unknownBus), null)
  assert.equal(decodeInit(frame.subarray(0, -1)), null)
  assert.equal(decodeInit(Buffer.concat([frame, Buffer.of(0)])), null)
})
