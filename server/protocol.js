const INIT = 0x01
const INIT_ACK = 0x02
const VERSION_LEGACY = 0x01
const VERSION_METADATA = 0x02
const COMMAND = 0x10
const RESULT = 0x11
const DATA = 0x23
const ABSENT_TIME = 0xffff_ffff_ffff_ffffn
const deviceNameDecoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

export const DEFAULT_PERIOD_MS = 100
export const MIN_PERIOD_MS = 50
export const MAX_PERIOD_MS = 1000
export const SAMPLE_BYTES = 57
export const encodeInitAck = version => Buffer.of(INIT_ACK, version)
export const COMMAND_ID = Object.freeze({ start: 0x05, stop: 0x06, setPeriod: 0x07, reboot: 0x0a, calibrate: 0x50 })
const commandIds = new Set(Object.values(COMMAND_ID))

export const validCalibrationAction = value => Number.isInteger(value) && value >= 0 && value <= 8

export function decodeInit(frame) {
  const [type, version, nameLength] = frame
  const nameEnd = 3 + nameLength
  if (type !== INIT || ![VERSION_LEGACY, VERSION_METADATA].includes(version)
    || nameLength < 1 || nameLength > 32 || frame.length < nameEnd) return null

  const metadata = { protocolVersion: version, deviceName: null, sensorBus: null, sensorModel: null }
  try {
    metadata.deviceName = deviceNameDecoder.decode(frame.subarray(3, nameEnd))
    if (version === VERSION_LEGACY) return frame.length === nameEnd ? metadata : null

    const bus = frame[nameEnd]
    const modelLength = frame[nameEnd + 1]
    const modelStart = nameEnd + 2
    if (bus > 2 || modelLength < 1 || modelLength > 16 || frame.length !== modelStart + modelLength) return null
    metadata.sensorBus = [null, 'SPI', 'I2C'][bus]
    metadata.sensorModel = deviceNameDecoder.decode(frame.subarray(modelStart))
    return metadata
  } catch {
    return null
  }
}

export function encodeCommand(action, seq, periodMs, calibrationAction) {
  const header = Buffer.from([COMMAND, COMMAND_ID[action], seq])
  if (action === 'calibrate') return Buffer.concat([header, Buffer.of(calibrationAction)])
  if (action !== 'setPeriod') return header

  const period = Buffer.alloc(2)
  period.writeUInt16LE(periodMs)
  return Buffer.concat([header, period])
}

export function decodeResult(frame) {
  const [type, id, seq, status] = frame
  if (frame.length !== 4 || type !== RESULT || !commandIds.has(id) || status > (id === COMMAND_ID.calibrate ? 5 : 4)) return null
  return { id, seq, status }
}

function drdyTime(frame, offset) {
  const value = frame.readBigUInt64LE(offset)
  return value === ABSENT_TIME ? null : value.toString()
}

function xyz(frame, offset) {
  return [frame.readFloatLE(offset), frame.readFloatLE(offset + 4), frame.readFloatLE(offset + 8)]
}

export function decodeSample(frame) {
  if (frame.length !== SAMPLE_BYTES || frame[0] !== DATA) return null

  const accG = xyz(frame, 33)
  const gyroDegS = xyz(frame, 45)
  if (!accG.every(Number.isFinite) || !gyroDegS.every(Number.isFinite)) return null

  // JSON carries the 64-bit counters as strings to preserve every microsecond.
  return {
    sampleSeq: frame.readUInt32LE(1),
    readTimeUs: frame.readBigUInt64LE(5).toString(),
    accDrdyUs: drdyTime(frame, 13),
    gyroDrdyUs: drdyTime(frame, 21),
    bmiTicks: frame.readUInt32LE(29),
    accG,
    gyroDegS,
  }
}
