const get = id => document.getElementById(id)
const DASH = '—'
const HEARTBEAT_FRESH_MS = 4000
const CLOCK_FRESH_MS = 30000
const integer = new Intl.NumberFormat('ko-KR')
const decimal = new Intl.NumberFormat('ko-KR', { maximumFractionDigits: 2 })
const localDateTime = new Intl.DateTimeFormat('ko-KR', {
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  second: '2-digit', fractionalSecondDigits: 3, hourCycle: 'h23',
})
const CAPABILITY = {
  calibration: '센서 보정',
  heartbeat: '하트비트',
  clockSync: '시간 동기화',
  diagnostics: '진단',
}
const PHASE = {
  waitingWifi: 'Wi-Fi 연결 대기',
  discovering: '수신기 검색 중',
  connecting: '수신기에 접속 중',
  registering: '장치 등록 중',
  connected: '연결됨',
  backoff: '재연결 대기',
}
const LINK_ERROR = {
  linkLost: '수신기 연결 종료',
  connectTimeout: '수신기 접속 시간 초과',
  registrationTimeout: '장치 등록 시간 초과',
  wifiLost: 'Wi-Fi 연결 끊김',
  startFailed: '연결 시작 실패',
}
const WIFI_REASON = {
  2: '인증 만료',
  15: '인증 응답 시간 초과',
  200: '공유기 신호 끊김',
  201: '공유기를 찾지 못함',
  202: 'Wi-Fi 인증 실패',
  203: '공유기 접속 실패',
  204: '인증 응답 시간 초과',
}
const FACE_NAMES = ['+X', '−X', '+Y', '−Y', '+Z', '−Z']
const GYRO = 0
const CANCEL = 7
const RESET = 8
const COLLECTING = 1
const COMPLETE = 2
const FAILED = 3
const MOTION = 1
const WRONG_FACE = 2
const CALIBRATION_ERROR = {
  1: '센서 값이 안정되지 않아 측정을 마치지 못했습니다. 잠시 기다린 뒤 다시 측정하세요.',
  2: '아래 안내에 맞춰 기판을 놓고 다시 측정하세요.',
  3: '보정값을 저장하지 못했습니다. 다시 시도하세요.',
  4: '필요한 측정값을 모으지 못했습니다. 장치를 고정한 뒤 다시 측정하세요.',
}

export function formatHostTime(microseconds) {
  if (typeof microseconds !== 'string' || !/^\d{1,19}$/.test(microseconds)) return null
  const milliseconds = Number(BigInt(microseconds) / 1000n)
  return milliseconds <= 8.64e15 ? localDateTime.format(milliseconds) : null
}

function withUnit(value, unit, format = integer) {
  return Number.isFinite(value) ? format.format(value) + ' ' + unit : DASH
}

function kib(bytes) {
  return withUnit(Number.isFinite(bytes) ? bytes / 1024 : null, 'KiB', decimal)
}

function duration(milliseconds) {
  if (!Number.isFinite(milliseconds) || milliseconds < 0) return DASH
  if (milliseconds < 1000) return withUnit(milliseconds, 'ms')
  if (milliseconds < 60000) return withUnit(milliseconds / 1000, '초', decimal)
  const minutes = Math.floor(milliseconds / 60000)
  const hours = Math.floor(minutes / 60)
  return (hours ? integer.format(hours) + '시간 ' : '') + integer.format(minutes % 60) + '분'
}

function wifiReason(reason) {
  if (!Number.isInteger(reason) || reason <= 0) return DASH
  return (WIFI_REASON[reason] ?? '연결 종료') + ' (' + reason + ')'
}

function formatOffset(offset) {
  const value = typeof offset === 'string' && /^-?\d{1,19}$/.test(offset) ? Number(offset) : offset
  return Number.isFinite(value) && Math.abs(value) >= 1e6
    ? withUnit(value / 1e6, '초', decimal) : withUnit(value, 'µs')
}

function connectionPhase({ online, linked, deviceState, phase, age, fresh }) {
  if (!online) return ['상태 확인 대기', 'waiting']
  if (deviceState === 'restarting') return ['장치 재시작 중', 'waiting']
  if (fresh && PHASE[phase] && (linked || phase !== 'connected')) {
    return [PHASE[phase], phase === 'connected' ? 'live' : 'waiting']
  }
  if (deviceState === 'handshake') return ['장치 등록 중', 'waiting']
  if (!linked) return [age === null ? '장치 연결 대기' : '장치 끊김 · 재연결 대기', 'waiting']
  return age === null || fresh ? ['연결됨', 'live'] : ['하트비트 지연', 'warning']
}

function renderValues(values) {
  for (const [id, value] of Object.entries(values)) {
    const element = get(id)
    if (element.textContent !== value) element.textContent = value
  }
}

export function createDeviceDiagnostics() {
  const section = get('diagnostics')
  const details = section.querySelector('details')
  let latest = null
  let sessionId = null
  let receivedAt = null
  let retryAt = null
  let linked = false
  let online = false
  let deviceState = 'disconnected'
  let phase = null
  let clockSync = null

  function renderAge() {
    if (section.hidden) return
    const now = Date.now()
    const age = Number.isFinite(receivedAt) ? Math.max(0, now - receivedAt) : null
    const fresh = online && age !== null && age <= HEARTBEAT_FRESH_MS
    const syncAge = Number.isFinite(clockSync?.syncedAtMs) ? Math.max(0, now - clockSync.syncedAtMs) : null
    const offset = syncAge !== null && syncAge <= CLOCK_FRESH_MS ? clockSync.offsetUs : null
    const [label, tone] = connectionPhase({ online, linked, deviceState, phase, age, fresh })
    get('diagnostic-phase').dataset.tone = tone
    get('diagnostic-heartbeat').dataset.tone = age !== null && !fresh ? 'warning' : ''
    renderValues({
      'diagnostic-phase': label,
      'diagnostic-heartbeat': age === null ? DASH : duration(age) + ' 전',
      'diagnostic-retry': fresh && retryAt !== null && retryAt > now ? duration(retryAt - now) : DASH,
      'diagnostic-offset': formatOffset(offset),
      'diagnostic-rtt': withUnit(offset !== null ? clockSync.rttUs : null, 'µs'),
      'diagnostic-sync-age': syncAge !== null ? duration(syncAge) + ' 전' : DASH,
    })
  }

  setInterval(renderAge, 1000)
  return function renderDiagnostics(state, { wireless, ready, serverStatus }) {
    if (state.demo || (!linked && ready) || (state.sessionId !== 0 && state.sessionId !== sessionId)) {
      latest = null
      sessionId = state.sessionId
    }
    linked = ready
    online = serverStatus === 'online'
    const serverLabel = { connecting: '연결 중', online: '연결됨', offline: '재연결 중', localOnly: '로컬 주소 필요' }[serverStatus]
    deviceState = state.deviceState
    phase = state.diagnostics?.phase ?? null
    const capabilities = state.capabilities ?? []
    if (state.diagnostics && !state.demo) latest = state.diagnostics
    const diagnostics = latest ?? {}
    clockSync = ready ? state.clockSync : null
    const reported = Boolean(latest) || capabilities.some(name => ['diagnostics', 'heartbeat', 'clockSync'].includes(name))
    section.hidden = !wireless || state.demo
    details.hidden = !reported
    if (section.hidden) return

    receivedAt = diagnostics.receivedAtMs
    retryAt = phase === 'backoff' && diagnostics.retryMs > 0 && Number.isFinite(receivedAt)
      ? receivedAt + diagnostics.retryMs : null
    get('diagnostic-server').dataset.tone = online ? 'live' : serverStatus === 'offline' ? 'warning' : 'waiting'
    renderValues({
      'diagnostic-server': serverLabel,
      'diagnostic-capabilities': capabilities.map(name => CAPABILITY[name]).filter(Boolean).join(', ') || DASH,
      'diagnostic-link-error': LINK_ERROR[diagnostics.lastLinkError] ?? DASH,
      'diagnostic-wifi-reason': wifiReason(diagnostics.wifiReason),
      'diagnostic-backoff': diagnostics.lastBackoffMs > 0 ? duration(diagnostics.lastBackoffMs) : DASH,
      'diagnostic-reconnects': withUnit(diagnostics.reconnects, '회'),
      'diagnostic-rssi': withUnit(diagnostics.rssiDbm, 'dBm'),
      'diagnostic-uptime': duration(diagnostics.uptimeMs),
      'diagnostic-heap': kib(diagnostics.freeHeap),
      'diagnostic-lowest-heap': kib(diagnostics.minFreeHeap),
      'diagnostic-command-drops': withUnit(diagnostics.commandDrops, '건'),
      'diagnostic-sample-drops': withUnit(diagnostics.sampleDrops, '건'),
      'diagnostic-tx-failures': withUnit(diagnostics.txFailures, '건'),
      'diagnostic-receiver-gaps': withUnit(diagnostics.receiverGaps, '건'),
    })
    get('diagnostic-clock').hidden = !capabilities.includes('clockSync') && !clockSync
    renderAge()
  }
}

function calibrationMessage(calibration) {
  if (!calibration) return '장치의 보정 상태를 기다리는 중입니다.'
  const { state, action, error, facesMask } = calibration
  const face = FACE_NAMES[action - 1]
  if (state === FAILED) return CALIBRATION_ERROR[error] ?? '보정에 실패했습니다. 다시 시도하세요.'
  if (state === COLLECTING) {
    if (action === RESET) return '보정값을 초기화하는 중입니다.'
    if (error === MOTION) return '센서 값이 흔들려 측정을 잠시 멈췄습니다. 값이 안정되면 이어서 측정합니다.'
    if (error === WRONG_FACE && face) return '아래 안내에 맞춰 기판을 ' + face + ' 자세로 놓으면 측정을 이어갑니다.'
    return (face ? face + '면' : '자이로') + ' 측정 중입니다. 장치를 움직이지 마세요.'
  }
  if (state === COMPLETE) {
    if (action === RESET) return '저장된 보정값을 초기화했습니다.'
    if (action === CANCEL) return '측정을 취소했습니다.'
    if (action === GYRO) return '자이로 보정값을 저장했습니다.'
    if (face && facesMask === 0x3f) return '가속도 보정값을 저장했습니다.'
    if (face) return face + '면 측정을 마쳤습니다. 남은 면을 측정하세요.'
  }
  if (action === CANCEL) return '측정을 취소했습니다.'
  return '보정할 항목을 선택하세요.'
}

export function createCalibrationControls(onAction) {
  const trigger = get('open-calibration')
  const dialog = get('calibration-dialog')
  const status = get('calibration-status')
  const progress = get('calibration-progress')
  const confirm = get('calibration-reset-confirm')
  const actionButtons = [...dialog.querySelectorAll('button[data-calibration-action]')]
  let ready = false
  let supported = false
  let pending = false
  let calibration = null

  function confirmReset(open) {
    confirm.hidden = !open
    get('ask-calibration-reset').setAttribute('aria-expanded', String(open))
    if (open) get('cancel-calibration-reset').focus()
  }

  function renderButtons() {
    const collecting = calibration?.state === COLLECTING
    const hasFaces = (calibration?.facesMask ?? 0) !== 0 && calibration?.facesMask !== 0x3f
    const unavailable = !ready || !supported || calibration === null
    const blocked = unavailable || pending
    for (const button of actionButtons) {
      const action = Number(button.dataset.calibrationAction)
      const cancel = action === CANCEL
      const allowed = cancel ? collecting || hasFaces : !collecting
      button.disabled = blocked || !allowed
      button.title = pending ? '장치 응답을 기다리는 중입니다.'
        : unavailable ? '보정 상태를 받을 때까지 기다리세요.'
        : collecting && !cancel ? '진행 중인 측정을 먼저 마치거나 취소하세요.' : ''
    }
    get('ask-calibration-reset').disabled = blocked || collecting
    if (blocked || collecting) confirmReset(false)
  }

  trigger.addEventListener('click', () => {
    if (!trigger.disabled) dialog.showModal()
  })
  dialog.addEventListener('close', () => confirmReset(false))
  get('ask-calibration-reset').addEventListener('click', () => confirmReset(true))
  get('cancel-calibration-reset').addEventListener('click', () => {
    confirmReset(false)
    get('ask-calibration-reset').focus()
  })
  for (const button of actionButtons) {
    button.addEventListener('click', () => {
      if (button.disabled) return
      const action = Number(button.dataset.calibrationAction)
      if (action === RESET && confirm.hidden) return
      get('calibration-feedback').hidden = true
      if (action === RESET) {
        confirmReset(false)
        get('calibration-title').focus()
      }
      onAction(action)
    })
  }

  return {
    render(state, options) {
      supported = options.wireless && !state.demo && state.capabilities?.includes('calibration')
      const newCalibration = supported ? state.calibration ?? null : null
      if (calibration?.state !== newCalibration?.state || calibration?.action !== newCalibration?.action) {
        get('calibration-feedback').hidden = true
      }
      calibration = newCalibration
      ready = options.ready
      pending = options.pending
      trigger.hidden = !supported
      trigger.disabled = !ready || pending
      const text = ready && supported ? calibrationMessage(calibration) : '장치가 연결되면 보정을 진행할 수 있습니다.'
      if (status.textContent !== text) status.textContent = text
      const collecting = ready && calibration?.state === COLLECTING
      const paused = collecting && (calibration.error === MOTION || calibration.error === WRONG_FACE)
      status.dataset.tone = calibration?.state === FAILED ? 'error'
        : calibration?.state === COMPLETE ? 'live' : paused ? 'paused' : 'waiting'

      const target = calibration?.targetSamples ?? 0
      const showProgress = collecting && target > 0
      progress.hidden = !showProgress
      if (showProgress) {
        progress.max = target
        progress.value = calibration.samples
      } else {
        progress.removeAttribute('value')
      }
      const mask = calibration?.facesMask ?? 0
      const flags = calibration?.flags ?? 0
      const faceLabels = FACE_NAMES.filter((_, face) => mask & (1 << face))
      renderValues({
        'calibration-count': showProgress ? integer.format(calibration.samples) + ' / ' + integer.format(target) : '',
        'calibration-gyro-result': flags & 1 ? '자이로 보정 적용 중' : '자이로 보정 전',
        'calibration-accel-result': flags & 2 ? '가속도 보정 적용 중' : '가속도 보정 전',
        'calibration-faces': '측정한 면 ' + faceLabels.length + ' / 6' + (faceLabels.length ? ' · ' + faceLabels.join(', ') : ''),
      })
      for (const button of actionButtons) {
        const face = Number(button.dataset.calibrationAction) - 1
        if (face < 0 || face >= FACE_NAMES.length) continue
        const captured = Boolean(mask & (1 << face))
        button.dataset.captured = String(captured)
        button.setAttribute('aria-label', FACE_NAMES[face] + '면 측정' + (captured ? ', 측정 완료' : ''))
      }
      renderButtons()
    },
    feedback(text, success) {
      const message = get('calibration-feedback')
      message.textContent = text
      message.dataset.tone = success ? 'live' : 'error'
      message.hidden = false
    },
  }
}
