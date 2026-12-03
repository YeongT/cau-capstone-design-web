import { createChart } from './charts.js'
import { connectLive } from './connection.js'
import { createBrowserDemo } from './demo.js'
import { createSerialInput } from './serial.js'
import { createConnectionSettings } from './settings.js'
import { timelineAt } from './timeline.js'
import { createCalibrationControls, createDeviceDiagnostics, formatHostTime } from './device-tools.js'

const get = id => document.getElementById(id)
const DASH = '—'
const ACTION_LABEL = {
  start: '스트림 시작', stop: '스트림 정지', setPeriod: '주기 적용', reboot: '장치 재시작',
  setDemo: '데모 모드 전환', calibrate: '센서 보정',
}
const DEVICE_LABEL = {
  disconnected: ['연결 대기', 'waiting'],
  handshake: ['장치 확인 중', 'waiting'],
  idle: ['전송 대기', 'idle'],
  streaming: ['전송 중', 'live'],
  restarting: ['재시작 중', 'waiting'],
}
const ISSUE_MESSAGE = {
  invalidHandshake: '장치의 초기 메시지를 확인할 수 없습니다. 펌웨어를 확인하세요.',
  handshakeTimeout: '장치의 초기 응답이 늦어 연결을 종료했습니다.',
  commandUncertain: '장치의 상태를 다시 확인할 수 있도록 재연결을 기다립니다.',
  connectionInterrupted: '장치에서 연결 끊김을 알렸습니다. 다시 연결되기를 기다리는 중입니다.',
  restartTimeout: '재시작 후 장치를 찾지 못했습니다. 장치의 전원과 네트워크를 확인하세요.',
}
const RESULT_ERROR = {
  invalidRequest: '명령에 입력한 값을 확인하세요.',
  invalidState: '장치 상태가 바뀌어 이 명령을 실행할 수 없습니다.',
  unsupported: '장치에서 지원하지 않는 명령입니다.',
  busy: '다른 명령에 대한 장치 응답을 기다리고 있습니다.',
  deviceUnavailable: '장치가 연결되면 다시 시도하세요.',
  disconnected: '장치 연결이 끊겨 응답을 받지 못했습니다.',
  ackTimeout: '장치가 제시간에 응답하지 않았습니다. 장치가 다시 연결되면 상태를 확인하세요.',
  sendFailed: '장치에 명령을 보내지 못했습니다. 장치가 다시 연결되면 상태를 확인하세요.',
}
const DEVICE_ERROR = {
  1: '장치가 명령 값을 거부했습니다.',
  2: '장치에서 지원하지 않는 명령입니다.',
  3: '장치가 아직 명령을 처리할 준비가 되지 않았습니다.',
  4: '장치가 명령을 처리하는 중 오류가 발생했습니다.',
  5: '장치가 보정 요청을 처리하는 중입니다. 잠시 후 다시 시도하세요.',
}
const SUCCESS = {
  start: '스트림을 시작했습니다.',
  stop: '스트림을 정지했습니다.',
  setPeriod: '전송 주기를 적용했습니다.',
  reboot: '장치가 재시작 요청을 받았습니다.',
  calibrate: '장치가 보정 요청을 받았습니다.',
}
const OFFLINE = { deviceState: 'disconnected', deviceName: null, sessionId: 0, periodMs: null, demo: false }
const BROWSER_ACK_MS = 4000
const USB_DEVICE_LABEL = {
  idle: ['포트 선택 대기', 'waiting'],
  selecting: ['포트 선택 중', 'waiting'],
  waiting: ['첫 샘플 대기', 'waiting'],
  receiving: ['USB 수신 중', 'live'],
  closing: ['USB 연결 닫는 중', 'waiting'],
  disconnected: ['USB 연결 끊김', 'error'],
  openFailed: ['USB 연결 실패', 'error'],
}

const acceleration = createChart(get('acc-chart'), get('acc-empty'), {
  timeKey: 'accDrdyUs', valueKey: 'accG', axisControls: get('acc-axes').querySelectorAll('button'), minimum: 1,
})
const gyroscope = createChart(get('gyro-chart'), get('gyro-empty'), {
  timeKey: 'gyroDrdyUs', valueKey: 'gyroDegS', axisControls: get('gyro-axes').querySelectorAll('button'), minimum: 10,
})
const charts = [acceleration, gyroscope]
const numberFormat = new Intl.NumberFormat('ko-KR')
const periodInput = get('period')
const rebootDialog = get('reboot-dialog')
const confirmReboot = get('confirm-reboot')
const serialMonitorButton = get('open-serial-monitor')
const serialMonitor = get('serial-monitor')
const serialLog = get('serial-log')
const serialLines = []
let serialLogFrame = null
const renderDiagnostics = createDeviceDiagnostics()
const calibration = createCalibrationControls(calibrationAction => send('calibrate', { type: 'command', calibrationAction }))

const localHosts = new Set(['localhost', '127.0.0.1', '[::1]', '[::ffff:7f00:1]'])
const local = localHosts.has(window.location.hostname)

let state = OFFLINE
let serverStatus = local ? 'connecting' : 'online'
let pending
let feedback
let nextRequestId = 1
let previousPeriod = null
let timeline = null
let lastUsbReadTime = null
let physicalSource = local ? 'wireless' : 'usb'
let source = physicalSource
let usbStatus = 'idle'
let usbIdentity = null

if (!local) {
  get('mode-wireless').closest('label').hidden = true
  get('hosted-receiver-note').hidden = false
  get('server-status').hidden = true
}
const settings = createConnectionSettings({
  onSource: selectSource,
  onConnectUsb: () => serial.connect(),
  onDisconnectUsb: () => serial.disconnect(),
  onPairing: sendPairing,
})
const serial = createSerialInput(window.isSecureContext ? navigator.serial : null, {
  onStatus(status) {
    usbStatus = status
    settings.setUsb(status, serial.available)
    const connected = status === 'waiting' || status === 'receiving'
    get('serial-monitor-status').textContent = connected ? 'USB 연결됨' : USB_DEVICE_LABEL[status][0]
    if (status === 'waiting') {
      serialLines.length = 0
      renderSerialLog()
    }
    if (source === 'usb') {
      if (!['waiting', 'receiving'].includes(status)) {
        usbIdentity = null
        resetSamples()
      }
      renderState()
    }
  },
  onLine(line) {
    serialLines.push(line.replace(/\x1b\[[0-9;]*m/g, ''))
    if (serialLines.length > 300) serialLines.shift()
    if (serialMonitor.open && serialLogFrame === null) {
      serialLogFrame = requestAnimationFrame(() => {
        serialLogFrame = null
        renderSerialLog()
      })
    }
  },
  onSample(sample) {
    if (source !== 'usb') return
    const readTime = BigInt(sample.readTimeUs)
    if (lastUsbReadTime !== null && readTime < lastUsbReadTime) resetSamples()
    lastUsbReadTime = readTime
    drawSample(sample)
  },
  onIdentity(identity) {
    usbIdentity = identity
    if (source === 'usb') renderState()
  },
})
settings.setUsb(usbStatus, serial.available)
settings.setWireless(state)
settings.setSource(source)

function renderSerialLog(follow = false) {
  if (!serialMonitor.open) return
  const nearBottom = serialLog.scrollHeight - serialLog.clientHeight - serialLog.scrollTop <= 24
  serialLog.textContent = serialLines.length ? serialLines.join('\n') : 'USB로 받은 메시지가 여기에 표시됩니다.'
  if (follow || nearBottom) serialLog.scrollTop = serialLog.scrollHeight
}

serialMonitorButton.addEventListener('click', () => {
  serialMonitor.showModal()
  renderSerialLog(true)
})

function updateSource() {
  const next = state.demo ? 'demo' : physicalSource
  if (source === next) return false
  source = next
  settings.setSource(source)
  resetSamples()
  if (source === 'wireless') {
    serial.disconnect()
    periodInput.value = state.periodMs ?? 100
  }
  return true
}

function selectSource(next) {
  if (source === next || pending) return
  if (next === 'demo' || state.demo) {
    const enabled = next === 'demo'
    send('setDemo', { enabled }, enabled ? undefined : next)
    if (!pending) return
  } else {
    physicalSource = next
    if (updateSource()) renderState()
  }
  if (next === 'usb') {
    // The COM chooser needs the user activation from the Save click.
    const requestedUsb = Boolean(serial.connect())
    if (pending) pending.requestedUsb = requestedUsb
  }
}

function emptyChartMessage() {
  if (source === 'usb') {
    if (usbStatus === 'selecting') return 'USB 포트를 선택하세요.'
    return usbStatus === 'receiving' || usbStatus === 'waiting'
      ? 'USB 센서 샘플을 기다리는 중입니다.' : '연결 설정에서 USB 포트를 연결하세요.'
  }
  if (serverStatus === 'connecting') return '서버에 연결하는 중입니다.'
  if (serverStatus !== 'online') return '서버가 다시 연결되면 신호를 표시합니다.'
  if (state.deviceState === 'streaming') return '첫 샘플을 기다리는 중입니다.'
  if (state.deviceState === 'restarting') return '장치가 다시 연결되기를 기다리는 중입니다.'
  if (state.deviceState === 'idle') return '스트림을 시작하면 신호를 표시합니다.'
  return '장치 연결을 기다리는 중입니다.'
}

function guide() {
  if (source === 'usb') return '유선 모드에서 USB 센서 데이터를 표시합니다. 장치 제어는 무선 모드에서 사용할 수 있습니다.'
  if (serverStatus === 'connecting') return '서버에 연결하는 중입니다.'
  if (serverStatus !== 'online') return '서버에 다시 연결하는 중입니다.'
  if (ISSUE_MESSAGE[state.issue]) return ISSUE_MESSAGE[state.issue]
  if (state.deviceState === 'handshake') return '장치의 초기 응답을 기다리는 중입니다.'
  if (state.deviceState === 'restarting') return '장치가 다시 연결되기를 기다리는 중입니다.'
  if (state.deviceState === 'idle') return '센서 데이터를 받으려면 스트림을 시작하세요.'
  if (state.deviceState === 'streaming') return '센서 데이터를 받는 중입니다.'
  return 'ESP32가 연결되면 장치를 제어할 수 있습니다.'
}

function updateControls() {
  const wireless = source === 'wireless'
  const online = serverStatus === 'online'
  const ready = source !== 'usb' && online && ['idle', 'streaming'].includes(state.deviceState)
  const locked = !ready || Boolean(pending)
  renderDiagnostics(state, { wireless, ready, serverStatus })
  calibration.render(state, { wireless, ready, pending: Boolean(pending) })
  settings.setSaveState({
    online,
    busy: Boolean(pending),
    switching: pending?.action === 'setDemo',
    error: feedback?.action === 'setDemo' && feedback.tone === 'error' ? feedback.text : null,
  })
  for (const id of ['start', 'stop', 'apply-period', 'reboot', 'period']) {
    const control = get(id)
    const needsState = (id === 'start' && state.deviceState !== 'idle')
      || (id === 'stop' && state.deviceState !== 'streaming')
    control.disabled = locked || needsState
    control.title = locked ? (pending ? '장치 응답을 기다리는 중입니다.' : guide()) : ''
  }
  confirmReboot.disabled = locked
  get('reboot-unavailable').hidden = !locked

  const status = get('control-status')
  status.textContent = source === 'usb' ? guide() : pending ? ACTION_LABEL[pending.action] + ' 요청 응답을 기다리는 중입니다.'
    : feedback?.text || guide()
  status.dataset.tone = source === 'usb' ? 'waiting' : feedback?.tone || (state.issue ? 'error' : 'waiting')
}

function renderState() {
  const wired = source === 'usb'
  serialMonitorButton.hidden = !wired || !serial.available
  const [deviceLabel, deviceTone] = wired ? USB_DEVICE_LABEL[usbStatus] : DEVICE_LABEL[state.deviceState]
  const activeUsb = ['waiting', 'receiving'].includes(usbStatus)
  get('device-name').textContent = wired ? (activeUsb ? 'USB 시리얼' : DASH) : state.deviceName ?? DASH
  const deviceMeta = get('device-meta')
  const identity = wired ? usbIdentity : state
  const bus = identity?.sensorBus === 'I2C' ? 'I²C' : identity?.sensorBus
  const interfaceName = bus ?? (wired || state.demo ? null : '버스 미보고')
  deviceMeta.hidden = wired ? !identity : !state.protocolVersion
  deviceMeta.textContent = [identity?.sensorModel, interfaceName, identity?.protocolVersion && 'v' + identity.protocolVersion]
    .filter(Boolean).join(' · ')
  get('device-label').textContent = deviceLabel
  get('device-status').dataset.tone = deviceTone
  const period = wired ? (activeUsb ? 100 : null) : state.periodMs
  get('period-value').textContent = period === null ? DASH : period + ' ms'
  for (const chart of charts) chart.status(emptyChartMessage())
  updateControls()
}

function timestamp(value) {
  if (value === null) return '시각 없음'
  return numberFormat.format(BigInt(value)) + ' µs'
}

function renderSample(sample) {
  get('sample-seq').textContent = sample?.sampleSeq ?? DASH
  get('read-time').textContent = sample ? timestamp(sample.readTimeUs) : DASH
  get('acc-time').textContent = sample ? timestamp(sample.accDrdyUs) : DASH
  get('gyro-time').textContent = sample ? timestamp(sample.gyroDrdyUs) : DASH
  get('bmi-ticks').textContent = sample ? numberFormat.format(sample.bmiTicks) : DASH
  const hostTime = formatHostTime(sample?.hostTimeUs)
  get('host-time-row').hidden = hostTime === null
  get('host-time').textContent = hostTime ?? DASH
  for (const [key, values] of [['acc', sample?.accG], ['gyro', sample?.gyroDegS]]) {
    for (const [index, axis] of ['x', 'y', 'z'].entries()) {
      get(key + '-' + axis).textContent = values?.[index].toFixed(3) ?? DASH
    }
  }
}

function resetSamples() {
  timeline = null
  lastUsbReadTime = null
  renderSample()
  for (const chart of charts) chart.clear()
}

function setPeriodError(show) {
  periodInput.setAttribute('aria-invalid', String(show))
  get('period-error').hidden = !show
}

function applyState(message) {
  const newSession = state.sessionId !== message.sessionId || state.demo !== message.demo
  const starting = state.deviceState !== 'streaming' && message.deviceState === 'streaming'
  if (state.demo && !message.demo && pending?.physicalTarget) physicalSource = pending.physicalTarget
  state = message
  settings.setWireless(state)
  const sourceChanged = updateSource()
  if (source === 'usb') {
    if (sourceChanged) renderState()
    return
  }
  if (!sourceChanged && (newSession || starting || state.deviceState === 'restarting' || state.deviceState === 'disconnected')) {
    resetSamples()
  }
  if (newSession) {
    feedback = undefined
    setPeriodError(false)
  }
  if (newSession || state.periodMs !== previousPeriod) {
    periodInput.value = state.periodMs ?? 100
    previousPeriod = state.periodMs
  }
  renderState()
}

function finish(message) {
  if (!pending || pending.requestId !== message.requestId) return
  const { action, timer, requestedUsb } = pending
  clearTimeout(timer)
  pending = undefined
  if (!message.success && requestedUsb && source !== 'usb') serial.disconnect()
  const successText = action === 'setDemo' ? (state.demo ? '데모 모드가 켜졌습니다.' : '실제 장치 보기로 전환했습니다.') : SUCCESS[action]
  feedback = message.success ? { action, text: successText, tone: 'live' } : {
    action,
    text: RESULT_ERROR[message.error] || DEVICE_ERROR[message.status] || '장치 응답을 확인할 수 없습니다.',
    tone: 'error',
  }
  updateControls()
  if (action === 'calibrate') calibration.feedback(feedback.text, message.success)
}

function onConnection(online) {
  serverStatus = online ? 'online' : 'offline'
  settings.pairing.setOnline(online)
  get('server-label').textContent = online ? '웹 서버 연결됨' : '웹 서버 재연결 중'
  get('server-status').dataset.tone = online ? 'live' : 'waiting'
  if (!online) {
    if (pending) finish({ requestId: pending.requestId, error: 'disconnected' })
    else feedback = undefined
    state = OFFLINE
    settings.setWireless(state)
    periodInput.value = 100
    setPeriodError(false)
    if (!updateSource() && source !== 'usb') resetSamples()
  }
  renderState()
}

function drawSample(sample) {
  renderSample(sample)
  timeline = timelineAt(sample, timeline)
  for (const chart of charts) chart.sample(sample, timeline?.end ?? null)
}

function onMessage(message) {
  if (message.type === 'state') applyState(message)
  if (message.type === 'pairing') settings.pairing.setSnapshot(message)
  if (message.type === 'result' && !settings.pairing.finish(message)) finish(message)
  if (source !== 'usb' && message.type === 'sample' && state.deviceState === 'streaming' &&
    message.sessionId === state.sessionId && message.demo === state.demo) drawSample(message)
}

const connection = local ? connectLive(onConnection, onMessage) : createBrowserDemo(onMessage)

function sendPairing(action, payload) {
  const requestId = nextRequestId++
  return connection?.send({ action, requestId, ...payload }) ? requestId : null
}

function send(action, payload = {}, physicalTarget) {
  const requestId = nextRequestId++
  if (!connection?.send({ action, requestId, ...payload })) {
    onConnection(false)
    return
  }
  feedback = undefined
  const timer = setTimeout(() => finish({ requestId, error: 'ackTimeout' }), BROWSER_ACK_MS)
  pending = { requestId, action, timer, physicalTarget }
  updateControls()
}

get('start').addEventListener('click', () => send('start'))
get('stop').addEventListener('click', () => send('stop'))
periodInput.addEventListener('input', () => setPeriodError(false))
get('period-form').addEventListener('submit', event => {
  event.preventDefault()
  if (periodInput.disabled) return
  if (!periodInput.validity.valid) {
    setPeriodError(true)
    periodInput.focus()
    return
  }
  send('setPeriod', { periodMs: periodInput.valueAsNumber })
})
get('reboot').addEventListener('click', () => rebootDialog.showModal())
confirmReboot.addEventListener('click', () => {
  if (confirmReboot.disabled) return
  rebootDialog.close()
  send('reboot')
})
renderState()
