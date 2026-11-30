import { WebSocket } from 'ws'
import { createClock } from './clock.js'
import { decodeCalibration, decodeCapabilities, decodeDiagnostics } from './monitor-protocol.js'
import {
  COMMAND_ID, DEFAULT_PERIOD_MS, MAX_PERIOD_MS, MIN_PERIOD_MS,
  decodeInit, decodeResult, decodeSample, encodeCommand, encodeInitAck, validCalibrationAction,
} from './protocol.js'

const HANDSHAKE_TIMEOUT_MS = 5000
const RESTART_TIMEOUT_MS = 15000
const NO_FEATURES = { capabilities: null, diagnostics: null, clockSync: null, calibration: null }
const UNIDENTIFIED = { deviceName: null, sensorModel: null, sensorBus: null, protocolVersion: null }

function parseRequest(frame, binary) {
  if (binary) return null
  try {
    const request = JSON.parse(frame)
    if (!request || !Number.isSafeInteger(request.requestId) || request.requestId < 1
      || !Object.hasOwn(COMMAND_ID, request.action)) return null
    const { action, requestId, periodMs, calibrationAction } = request
    if (action === 'setPeriod' && (!Number.isInteger(periodMs)
      || periodMs < MIN_PERIOD_MS || periodMs > MAX_PERIOD_MS)) return null
    if (action === 'calibrate' && !validCalibrationAction(calibrationAction)) return null
    return { action, requestId, periodMs, calibrationAction }
  } catch {
    return null
  }
}

export function createDevice({ publish, respond, commandTimeoutMs }) {
  let peer = null
  let pending = null
  let handshakeTimer
  let restartTimer
  let pairedId = null
  let nextSeq = 0
  let lastSampleSeq = null
  let receiverGaps = 0
  let state = {
    type: 'state', deviceState: 'disconnected', ...UNIDENTIFIED, ...NO_FEATURES, sessionId: 0, periodMs: null,
  }

  const clock = createClock(
    frame => {
      const socket = peer
      if (socket?.readyState === WebSocket.OPEN && socket.bufferedAmount < 8192) {
        socket.send(frame, error => { if (error && socket === peer) socket.terminate() })
      }
    },
    clockSync => update({ clockSync }),
  )

  function update(changes) {
    state = { ...state, ...changes }
    publish(state)
  }

  function finish(outcome) {
    if (!pending) return
    const { browser, requestId, action, timer } = pending
    clearTimeout(timer)
    pending = null
    respond(browser, { type: 'result', requestId, action, ...outcome })
  }

  function disconnect(socket, issue) {
    if (socket !== peer) return
    peer = null
    clearTimeout(handshakeTimer)
    handshakeTimer = undefined
    clock.stop()
    finish({ success: false, error: 'disconnected' })
    const deviceState = state.deviceState === 'restarting' ? 'restarting' : 'disconnected'
    update({ deviceState, ...UNIDENTIFIED, capabilities: null, clockSync: null, calibration: null,
      periodMs: null, issue })
  }

  function beginRestart() {
    update({ deviceState: 'restarting' })
    restartTimer = setTimeout(() => {
      const socket = peer
      clock.stop()
      update({ deviceState: 'disconnected', ...UNIDENTIFIED, ...NO_FEATURES,
        periodMs: null, issue: 'restartTimeout' })
      if (socket) {
        peer = null
        clearTimeout(handshakeTimer)
        socket.terminate()
      }
    }, RESTART_TIMEOUT_MS).unref()
  }

  function handleResult(result) {
    if (!pending || pending.id !== result.id || pending.seq !== result.seq) return
    const { action, periodMs } = pending
    const success = result.status === 0
    if (success) {
      if (action === 'start') update({ deviceState: 'streaming' })
      if (action === 'stop') update({ deviceState: 'idle' })
      if (action === 'setPeriod') update({ periodMs })
      if (action === 'reboot') beginRestart()
    }
    finish({ success, status: result.status })
  }

  function initialize(socket, frame, binary) {
    const metadata = binary ? decodeInit(frame) : null
    if (metadata === null) {
      disconnect(socket, 'invalidHandshake')
      socket.terminate()
      return
    }
    clearTimeout(handshakeTimer)
    clearTimeout(restartTimer)
    nextSeq = 0
    lastSampleSeq = null
    receiverGaps = 0
    socket.send(encodeInitAck(metadata.protocolVersion))
    update({
      deviceState: 'idle', ...metadata, ...NO_FEATURES, sessionId: state.sessionId + 1,
      periodMs: DEFAULT_PERIOD_MS, issue: null,
    })
  }

  function receiveTelemetry(frame) {
    const capabilities = decodeCapabilities(frame)
    if (capabilities && state.capabilities === null && state.protocolVersion === 2) {
      update({ capabilities })
      if (capabilities.includes('clockSync')) clock.start()
      return
    }
    if (state.capabilities?.includes('clockSync') && frame[0] === 0x22) {
      clock.receive(frame)
      return
    }
    if (state.capabilities?.includes('heartbeat') && state.capabilities.includes('diagnostics')) {
      const diagnostics = decodeDiagnostics(frame)
      if (diagnostics) {
        update({ diagnostics: { ...diagnostics, receiverGaps, receivedAtMs: Date.now() } })
        return
      }
    }
    if (state.capabilities?.includes('calibration')) {
      const calibration = decodeCalibration(frame)
      if (calibration) update({ calibration })
    }
  }

  function receiveSample(frame) {
    const sample = decodeSample(frame)
    if (!sample) return
    const step = lastSampleSeq === null ? 1 : (sample.sampleSeq - lastSampleSeq) >>> 0
    if (step > 0 && step < 0x80000000) {
      receiverGaps += step - 1
      lastSampleSeq = sample.sampleSeq
    }
    const hostTimeUs = clock.hostTime(sample.readTimeUs)
    publish({ type: 'sample', sessionId: state.sessionId, ...sample,
      ...(hostTimeUs !== null && { hostTimeUs }) })
  }

  function receive(socket, frame, binary) {
    if (socket !== peer) return
    if (state.deviceState === 'handshake' || (state.deviceState === 'restarting' && handshakeTimer)) {
      initialize(socket, frame, binary)
      handshakeTimer = undefined
      return
    }
    if (!binary) return
    const result = decodeResult(frame)
    if (result) {
      handleResult(result)
    } else if (state.deviceState === 'streaming' && frame[0] === 0x23) {
      receiveSample(frame)
    } else {
      receiveTelemetry(frame)
    }
  }

  function attach(socket, identity) {
    pairedId = identity?.id ?? null
    peer = socket
    if (state.deviceState !== 'restarting') update({ deviceState: 'handshake', issue: null })
    handshakeTimer = setTimeout(() => {
      handshakeTimer = undefined
      disconnect(socket, 'handshakeTimeout')
      socket.terminate()
    }, HANDSHAKE_TIMEOUT_MS).unref()
    socket.on('message', (frame, binary) => receive(socket, frame, binary))
    socket.on('error', () => socket.terminate())
    socket.on('close', () => disconnect(socket))
  }

  function command(browser, frame, binary) {
    const request = parseRequest(frame, binary)
    if (!request) {
      const requestId = binary ? null : readRequestId(frame)
      respond(browser, { type: 'result', requestId, success: false, error: 'invalidRequest' })
      return
    }
    const { action, requestId, periodMs, calibrationAction } = request
    const error = commandError(action)
    if (error) {
      respond(browser, { type: 'result', requestId, action, success: false, error })
      return
    }

    const socket = peer
    const seq = nextSeq
    nextSeq = (nextSeq + 1) & 0xff
    const timer = setTimeout(() => {
      finish({ success: false, error: 'ackTimeout' })
      disconnect(socket, 'commandUncertain')
      socket.terminate()
    }, commandTimeoutMs).unref()
    pending = { browser, requestId, action, periodMs, timer, seq, id: COMMAND_ID[action] }
    socket.send(encodeCommand(action, seq, periodMs, calibrationAction), sendError => {
      if (!sendError || socket !== peer) return
      finish({ success: false, error: 'sendFailed' })
      disconnect(socket, 'commandUncertain')
      socket.terminate()
    })
  }

  function commandError(action) {
    if (pending) return 'busy'
    if (peer?.readyState !== WebSocket.OPEN || !['idle', 'streaming'].includes(state.deviceState)) {
      return 'deviceUnavailable'
    }
    if (action === 'calibrate' && !state.capabilities?.includes('calibration')) return 'unsupported'
    if ((action === 'start' && state.deviceState !== 'idle')
      || (action === 'stop' && state.deviceState !== 'streaming')) return 'invalidState'
    return null
  }

  return {
    attach, command,
    report(id, diagnostics) {
      if (id !== pairedId) return
      if (peer !== null) {
        const interrupted = peer
        disconnect(interrupted, 'connectionInterrupted')
        interrupted.terminate()
      }
      update({ diagnostics: { ...diagnostics, receiverGaps, receivedAtMs: Date.now() } })
    },
    hasPeer: () => peer !== null,
    snapshot: () => state,
    close() {
      clearTimeout(handshakeTimer)
      clearTimeout(restartTimer)
      clearTimeout(pending?.timer)
      clock.stop()
      pending = null
    },
  }
}

function readRequestId(frame) {
  try {
    const { requestId } = JSON.parse(frame)
    return Number.isSafeInteger(requestId) && requestId >= 1 ? requestId : null
  } catch {
    return null
  }
}
