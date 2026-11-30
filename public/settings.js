const get = id => document.getElementById(id)
const USB_STATUS = {
  idle: ['포트 선택 대기', 'USB 연결을 누르고 ESP32의 COM 포트를 선택하세요.', 'waiting'],
  selecting: ['포트 선택 중', '브라우저에 열린 포트 목록을 확인하세요.', 'waiting'],
  waiting: ['USB 연결됨', '첫 센서 데이터를 기다리는 중입니다.', 'live'],
  receiving: ['USB 연결됨', '센서 데이터를 받는 중입니다.', 'live'],
  closing: ['USB 연결 해제 중', '', 'waiting'],
  disconnected: ['USB 연결이 끊겼습니다', '케이블을 확인하고 다시 연결하세요.', 'error'],
  openFailed: ['포트를 열 수 없습니다', '시리얼 모니터를 닫고 다시 연결하세요.', 'error'],
  unavailable: ['이 브라우저에서 USB를 연결할 수 없습니다', '대시보드를 실행한 PC의 데스크톱 Chrome에서 로컬 주소를 여세요.', 'waiting'],
}
const DISCOVERY_STATUS = {
  connecting: ['수신기 연결 대기', '수신기에 연결하면 ESP32를 자동으로 검색합니다.', 'waiting'],
  starting: ['ESP32 검색 중', '같은 Wi-Fi에서 연결 요청을 기다리는 중입니다.', 'waiting'],
  listening: ['ESP32 검색 중', 'ESP32의 전원을 켜고 이 PC와 같은 Wi-Fi에 연결하세요.', 'waiting'],
  unavailable: ['자동 검색을 시작할 수 없습니다', '수신기와 Wi-Fi 설정을 확인하세요.', 'error'],
  offline: ['수신기 연결이 끊겼습니다', '수신기가 다시 연결되면 검색을 이어갑니다.', 'error'],
}
const DEVICE_STATUS = {
  pending: '승인 대기',
  approving: '장치 연결 대기',
  failed: '장치가 연결되지 않았습니다.',
}
const PAIRING_ERROR = {
  invalidRequest: '장치와 페어링 키를 확인하고 다시 시도하세요.',
  deviceUnavailable: '장치를 찾을 수 없습니다. ESP32가 다시 검색되면 시도하세요.',
  busy: '다른 ESP32가 연결되어 있습니다. 기존 연결이 종료되면 다시 시도하세요.',
  disconnected: '수신기 연결이 끊겼습니다. 다시 연결되면 시도하세요.',
  ackTimeout: '수신기의 응답을 받지 못했습니다. 연결 상태를 확인하세요.',
}
const PAIRING_ACK_MS = 4000

function validIpv4(address) {
  const octets = address.split('.')
  return octets.length === 4 && octets.every(octet => /^(0|[1-9][0-9]{0,2})$/.test(octet) && Number(octet) <= 255)
    && !['0.0.0.0', '255.255.255.255'].includes(address) && octets[0] !== '127'
}

function isActionable(device) {
  return device.status === 'pending' || device.status === 'failed'
}

function deviceRow(device, locked) {
  const item = document.createElement('li')
  item.dataset.state = device.status
  const identity = document.createElement('div')
  const name = document.createElement('strong')
  name.textContent = device.name
  const address = document.createElement('span')
  address.className = 'pairing-address'
  address.textContent = device.address
  const status = document.createElement('span')
  status.className = 'pairing-device-status'
  status.textContent = DEVICE_STATUS[device.status]
  identity.append(name, address, status)
  item.append(identity)

  if (isActionable(device)) {
    const actions = document.createElement('div')
    actions.className = 'pairing-actions'
    const approve = device.status === 'failed' ? '다시 승인' : '수락'
    for (const [action, label] of [['approvePairing', approve], ['denyPairing', '거절']]) {
      const button = document.createElement('button')
      button.className = action === 'approvePairing' ? 'button primary' : 'button'
      button.type = 'button'
      button.textContent = label
      button.dataset.action = action
      button.dataset.deviceId = device.id
      button.setAttribute('aria-label', label + ' (' + device.name + ')')
      button.disabled = locked
      actions.append(button)
    }
    item.append(actions)
  }
  return item
}

function createPairingControls(dialog, send) {
  const title = get('pairing-title')
  const badge = get('pairing-count')
  const modeBadge = get('wireless-request-count')
  const state = get('wireless-connection-state')
  const list = get('pairing-devices')
  const form = get('pairing-form')
  const keyInput = get('pairing-key')
  const status = get('pairing-status')
  const notice = get('pairing-feedback')
  let snapshot = { status: 'connecting', devices: [] }
  let selection = null
  let pending = null
  let feedback = null
  let listSignature = ''
  let linked = false
  let wirelessMode = true

  function keyError(show) {
    keyInput.setAttribute('aria-invalid', String(show))
    get('pairing-key-error').hidden = !show
  }

  function select(device) {
    selection = device?.id ?? null
    keyInput.value = ''
    keyError(false)
    form.hidden = !device
    get('pairing-target').textContent = device ? device.name + ' · ' + device.address : ''
    if (device) keyInput.focus()
  }

  function renderList(devices) {
    const signature = JSON.stringify([devices, Boolean(pending)])
    if (signature === listSignature) return
    listSignature = signature
    const focused = list.contains(document.activeElement) ? document.activeElement.dataset : null
    list.replaceChildren(...devices.map(device => deviceRow(device, Boolean(pending))))
    list.hidden = devices.length === 0
    if (focused && dialog.open) {
      const matching = Array.from(list.querySelectorAll('button:enabled')).find(button =>
        button.dataset.deviceId === focused.deviceId && button.dataset.action === focused.action)
      const destination = matching ?? title
      destination.focus()
    }
  }

  function render() {
    const devices = snapshot.devices
    const count = devices.filter(isActionable).length
    badge.textContent = count ? '연결 요청 ' + count + '건' : ''
    badge.hidden = !wirelessMode || count === 0
    modeBadge.textContent = count ? String(count) : ''
    modeBadge.title = badge.textContent
    modeBadge.hidden = badge.hidden

    let [heading, detail, tone] = DISCOVERY_STATUS[snapshot.status] ?? DISCOVERY_STATUS.connecting
    if (linked) {
      heading = 'Wi-Fi 연결됨'
      detail = ''
      tone = 'live'
    } else if (snapshot.status === 'listening' && devices.length > 0) {
      heading = count ? '무선 연결 요청' : '장치 연결 대기'
      detail = count ? '목록에서 연결할 ESP32를 수락하세요.' : 'ESP32가 수신기에 접속하는 중입니다.'
    }
    if (title.textContent !== heading) title.textContent = heading
    if (status.textContent !== detail) status.textContent = detail
    state.dataset.tone = tone
    status.hidden = !detail
    renderList(devices)
    if (selection && !devices.some(device => device.id === selection && isActionable(device))) {
      const restoreFocus = form.contains(document.activeElement)
      select(null)
      if (restoreFocus && dialog.open) title.focus()
    }
    notice.textContent = pending ? '수신기 응답을 기다리는 중입니다.' : feedback?.text ?? ''
    notice.dataset.tone = feedback?.tone ?? 'waiting'
    notice.hidden = !notice.textContent
  }

  function finish({ requestId, success, error }) {
    if (!pending || pending.requestId !== requestId) return false
    const { action, timer } = pending
    clearTimeout(timer)
    pending = null
    const message = action === 'approvePairing' ? '승인 요청을 보냈습니다.' : '연결 요청을 거절했습니다.'
    feedback = success ? { text: message, tone: 'live' } : {
      text: PAIRING_ERROR[error] ?? '연결 요청을 처리할 수 없습니다. 다시 시도하세요.',
      tone: 'error',
    }
    render()
    return true
  }

  function request(action, payload) {
    feedback = null
    const requestId = send(action, payload)
    if (requestId === null) {
      feedback = { text: PAIRING_ERROR.disconnected, tone: 'error' }
    } else {
      const timer = setTimeout(() => finish({ requestId, error: 'ackTimeout' }), PAIRING_ACK_MS)
      pending = { action, requestId, timer }
    }
    render()
  }

  list.addEventListener('click', event => {
    const button = event.target.closest('button[data-action]')
    if (!button || pending) return
    const device = snapshot.devices.find(item => item.id === button.dataset.deviceId)
    if (!device || !isActionable(device)) return
    if (button.dataset.action === 'approvePairing') {
      feedback = null
      select(device)
      render()
    } else {
      if (selection === device.id) select(null)
      request('denyPairing', { deviceId: device.id })
    }
  })
  keyInput.addEventListener('input', () => keyError(false))
  form.addEventListener('submit', event => {
    event.preventDefault()
    if (!selection || pending) return
    const key = keyInput.value.trim()
    if (!/^[0-9a-f]{64}$/.test(key)) {
      keyError(true)
      keyInput.focus()
      return
    }
    const deviceId = selection
    select(null)
    if (dialog.open) title.focus()
    request('approvePairing', { deviceId, key })
  })
  get('pairing-cancel').addEventListener('click', () => {
    const matching = Array.from(list.querySelectorAll('button[data-action="approvePairing"]')).find(
      button => button.dataset.deviceId === selection)
    select(null)
    const destination = matching ?? title
    destination.focus()
  })
  dialog.addEventListener('close', () => select(null))

  return {
    focusIfRequested() {
      if (get('mode-wireless').checked && !badge.hidden) title.focus()
    },
    setMode(enabled) {
      if (wirelessMode === enabled) return
      wirelessMode = enabled
      if (!enabled) select(null)
      render()
    },
    setLinked(connected) {
      if (linked === connected) return
      linked = connected
      render()
    },
    setOnline(online) {
      snapshot = { status: online ? 'starting' : 'offline', devices: [] }
      if (!online && pending) finish({ requestId: pending.requestId, error: 'disconnected' })
      else {
        feedback = null
        render()
      }
    },
    setSnapshot(message) {
      snapshot = message
      render()
    },
    finish,
  }
}

export function createConnectionSettings({ onSource, onConnectUsb, onDisconnectUsb, onPairing }) {
  const dialog = get('connection-dialog')
  const pairing = createPairingControls(dialog, onPairing)
  const modes = [...dialog.querySelectorAll('input[name="connection-source"]')]
  const demoToggle = get('demo-toggle')
  const feedback = get('connection-mode-feedback')
  const save = get('save-connection-settings')
  const usbPanel = get('connection-usb')
  const wirelessPanel = get('connection-wireless')
  let appliedSource = 'wireless'
  let lastPhysical = appliedSource
  let draftSource = appliedSource
  let draftPhysical = lastPhysical
  let saveState = { online: false, busy: false, switching: false, error: null }
  const ip = get('receiver-ip')
  const endpoints = get('receiver-addresses')
  const endpoint = get('receiver-uri')
  const copy = get('copy-uri')
  const networkHint = get('wireless-status')
  const manual = get('receiver-manual')
  let network = null
  let edited = false
  let wirelessState

  function renderAddress() {
    const address = ip.value.trim()
    const valid = validIpv4(address)
    const available = network?.addresses?.length > 0
    ip.setAttribute('aria-invalid', String(address !== '' && !valid))
    endpoint.value = valid && available ? 'ws://' + address + ':' + network.port + '/imu' : ''
    copy.disabled = !endpoint.value
    networkHint.textContent = address && !valid
      ? 'ESP32가 접속할 PC의 IPv4 주소를 입력하세요.'
      : !network ? '수신기 설정을 가져오는 중입니다.'
        : !available ? '수신기가 로컬 주소에서만 열려 있습니다.'
          : 'ESP32는 펌웨어의 IMU_WEBSOCKET_URI에 지정한 주소로 접속합니다.'
  }

  function renderDraft() {
    const changed = draftSource !== appliedSource
    const needsServer = draftSource === 'demo' || appliedSource === 'demo'
    const offline = needsServer && !saveState.online
    save.disabled = !changed || saveState.busy || offline
    demoToggle.disabled = saveState.switching
    demoToggle.setAttribute('aria-checked', String(draftSource === 'demo'))
    for (const mode of modes) {
      mode.checked = mode.value === draftSource
      mode.disabled = saveState.switching
    }
    usbPanel.inert = changed
    wirelessPanel.inert = changed
    const detail = offline ? '웹 서버가 연결되면 저장할 수 있습니다.' : '저장하면 선택한 연결 방식이 적용됩니다.'
    const message = saveState.switching ? '연결 방식을 바꾸는 중입니다.'
      : changed ? saveState.error ?? detail : ''
    if (feedback.textContent !== message) feedback.textContent = message
    feedback.hidden = !message
    feedback.dataset.tone = saveState.error && !saveState.switching ? 'error' : 'waiting'
  }

  function resetDraft() {
    draftSource = appliedSource
    draftPhysical = lastPhysical
    renderDraft()
  }

  get('connection-settings').addEventListener('click', () => {
    resetDraft()
    dialog.showModal()
    pairing.focusIfRequested()
  })
  dialog.addEventListener('close', resetDraft)
  for (const mode of modes) {
    mode.addEventListener('change', () => {
      if (!mode.checked) return
      draftPhysical = draftSource = mode.value
      renderDraft()
    })
  }
  demoToggle.addEventListener('click', () => {
    draftSource = draftSource === 'demo' ? draftPhysical : 'demo'
    renderDraft()
  })
  save.addEventListener('click', () => {
    if (!save.disabled) onSource(draftSource)
  })
  ip.addEventListener('input', () => {
    edited = ip.value !== ''
    renderAddress()
  })
  copy.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(endpoint.value)
      networkHint.textContent = '수신 주소를 복사했습니다.'
    } catch {
      endpoint.select()
      networkHint.textContent = '수신 주소를 선택했습니다. Ctrl+C로 복사하세요.'
    }
  })
  get('usb-connect').addEventListener('click', onConnectUsb)
  get('usb-disconnect').addEventListener('click', onDisconnectUsb)

  return {
    pairing,
    setSource(source) {
      const syncDraft = !dialog.open || draftSource === appliedSource || draftSource === source
      appliedSource = source
      if (source !== 'demo') lastPhysical = source
      const wired = source === 'usb'
      const wireless = source === 'wireless'
      get('connection-mode-label').textContent = wired ? '유선 USB' : wireless ? '무선 Wi-Fi' : '데모 모드'
      usbPanel.hidden = !wired
      wirelessPanel.hidden = !wireless
      pairing.setMode(wireless)
      if (syncDraft) resetDraft()
      else renderDraft()
    },
    setSaveState(state) {
      saveState = state
      renderDraft()
    },
    setUsb(status, available) {
      const [heading, detail, tone] = available ? USB_STATUS[status] : USB_STATUS.unavailable
      const connected = ['waiting', 'receiving', 'closing'].includes(status)
      const connect = get('usb-connect')
      const disconnect = get('usb-disconnect')
      const label = get('usb-status')
      const restoreFocus = document.activeElement === (connected ? connect : disconnect)
      connect.hidden = !available || connected
      connect.disabled = status === 'selecting'
      disconnect.hidden = !available || !connected
      disconnect.disabled = status === 'closing'
      get('usb-rate').hidden = !available
      get('usb-title').textContent = heading
      label.textContent = detail
      label.hidden = !detail
      get('usb-connection-state').dataset.tone = tone
      if (restoreFocus && available && dialog.open && status !== 'selecting') {
        (connected ? disconnect : connect).focus()
      }
    },
    setWireless(state) {
      if (wirelessState === state) return
      wirelessState = state
      network = state.receiver ?? null
      manual.hidden = network?.manual !== true
      const connected = Boolean(state.deviceAddress) && !state.demo && ['idle', 'streaming'].includes(state.deviceState)
      get('receiver-peer').hidden = !connected
      get('receiver-device-name').textContent = connected ? state.deviceName ?? 'ESP32' : ''
      get('receiver-device').textContent = connected ? state.deviceAddress : ''
      pairing.setLinked(connected)
      if (manual.hidden) {
        manual.open = false
        return
      }
      const addresses = network.addresses ?? []
      endpoints.replaceChildren(...addresses.map(address => {
        const option = document.createElement('option')
        option.value = address
        return option
      }))
      if (!edited) ip.value = addresses[0] ?? ''
      get('receiver-port').value = network.port
      renderAddress()
    },
  }
}
