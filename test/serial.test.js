import assert from 'node:assert/strict'
import { once } from 'node:events'
import test from 'node:test'
import { createSerialInput, createUartDecoder } from '../public/serial.js'

const first = 't_us=9007199254740995 | ACC [g] X=-0.082 Y=-0.336 Z=0.951 | GYRO [deg/s] X=0.34 Y=0.14 Z=-0.05 | bmi_ticks=1208577 acc_drdy_us=82244 gyro_drdy_us=NA'
const bytes = text => Buffer.from(text)

test('UART decoder joins chunks, ignores boot noise, and preserves hardware timestamps', () => {
  const decode = createUartDecoder()
  assert.deepEqual(decode(bytes('noise\r\nI (527) imu: BMI088 ready via SPI\r\n' + first.slice(0, 50))), [
    { type: 'identity', sensorModel: 'BMI088', sensorBus: 'SPI' },
  ])
  assert.deepEqual(decode(bytes(first.slice(50) + '\r\n')), [{
    type: 'sample', sampleSeq: 0, readTimeUs: '9007199254740995', accG: [-0.082, -0.336, 0.951],
    gyroDegS: [0.34, 0.14, -0.05], bmiTicks: 1208577, accDrdyUs: '82244', gyroDrdyUs: null,
  }])
  assert.deepEqual(decode(bytes(first.replace('bmi_ticks=1208577', 'bmi_ticks=16777216') + '\n')), [])
})

test('opening and disconnecting serial releases the port and preserves source selection', async () => {
  const signals = new EventTarget()
  const statuses = []
  const lines = []
  const bootError = 'E (1024) imu: BMI088 initialization failed: ESP_ERR_INVALID_RESPONSE'
  let closed = false
  let portOptions
  const port = {
    readable: new ReadableStream({ start(controller) { controller.enqueue(bytes(bootError + '\r\n' + first + '\n')) } }),
    async open(options) { portOptions = options },
    async close() {
      assert.equal(this.readable.locked, false)
      closed = true
    },
  }
  const serial = createSerialInput({ requestPort: async () => port }, {
    onStatus(status) { statuses.push(status) },
    onLine(line) { lines.push(line) },
    onSample(sample) { signals.dispatchEvent(new Event('sample')); assert.equal(sample.bmiTicks, 1208577) },
    onIdentity() {},
  })
  const received = once(signals, 'sample')
  const reading = serial.connect()
  await received
  await serial.disconnect()
  await reading
  assert.equal(portOptions.baudRate, 115200)
  assert.deepEqual(statuses, ['selecting', 'waiting', 'receiving', 'closing', 'idle'])
  assert.deepEqual(lines, [bootError, first])
  assert.equal(closed, true)
})

test('switching to wireless while the serial chooser is pending does not open that port', async () => {
  let selectPort
  const statuses = []
  const serial = createSerialInput({
    requestPort: () => new Promise(resolve => { selectPort = resolve }),
  }, { onStatus: status => statuses.push(status), onSample() {}, onIdentity() {} })
  const reading = serial.connect()
  const stopping = serial.disconnect()
  selectPort({ open() { assert.fail('cancelled chooser opened a port') } })
  await stopping
  await reading
  assert.deepEqual(statuses, ['selecting', 'closing', 'idle'])
})

