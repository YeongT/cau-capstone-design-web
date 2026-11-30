const VERSION = 1
const CAPABILITY_KEYS = ['heartbeat', 'diagnostics', 'clockSync', 'calibration']
const PHASES = ['waitingWifi', 'discovering', 'connecting', 'registering', 'connected', 'backoff']
const FAILURES = ['none', 'linkLost', 'connectTimeout', 'registrationTimeout', 'wifiLost', 'startFailed']

export function decodeCapabilities(frame) {
  if (frame.length !== 3 || frame[0] !== 0x28 || frame[1] !== VERSION) return null
  return CAPABILITY_KEYS.filter((_, bit) => frame[2] & (1 << bit))
}

export function decodeDiagnostics(frame) {
  if (frame.length !== 47 || frame[0] !== 0x20 || frame[1] !== VERSION
    || frame[2] >= PHASES.length || frame[42] >= FAILURES.length) return null
  const uptimeMs = Number(frame.readBigUInt64LE(14))
  if (!Number.isSafeInteger(uptimeMs)) return null
  return {
    phase: PHASES[frame[2]], rssiDbm: frame[3] === 0x80 ? null : frame.readInt8(3),
    wifiReason: frame.readUInt16LE(4), retryMs: frame.readUInt32LE(6),
    reconnects: frame.readUInt32LE(10), uptimeMs, freeHeap: frame.readUInt32LE(22),
    minFreeHeap: frame.readUInt32LE(26), commandDrops: frame.readUInt32LE(30),
    sampleDrops: frame.readUInt32LE(34), txFailures: frame.readUInt32LE(38),
    lastLinkError: FAILURES[frame[42]], lastBackoffMs: frame.readUInt32LE(43),
  }
}

export function decodeCalibration(frame) {
  if (frame.length !== 11 || frame[0] !== 0x29 || frame[1] !== VERSION
    || frame[2] > 3 || frame[3] > 8 || frame[4] > 0x3f || frame[5] > 3 || frame[10] > 4) return null
  const samples = frame.readUInt16LE(6)
  const targetSamples = frame.readUInt16LE(8)
  if (samples > targetSamples) return null
  return {
    state: frame[2], action: frame[3], facesMask: frame[4], flags: frame[5],
    samples, targetSamples, error: frame[10],
  }
}

export function encodeClockProbe(nonce) {
  const frame = Buffer.from([0x12, VERSION, 0, 0, 0, 0])
  frame.writeUInt32LE(nonce, 2)
  return frame
}

export function decodeClockReply(frame) {
  if (frame.length !== 22 || frame[0] !== 0x22 || frame[1] !== VERSION) return null
  const receivedUs = frame.readBigUInt64LE(6)
  const sentUs = frame.readBigUInt64LE(14)
  if (sentUs < receivedUs) return null
  return { nonce: frame.readUInt32LE(2), receivedUs, sentUs }
}
