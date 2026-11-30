const WINDOW_US = 10_000_000n
const MAX_POINTS = 220
const XRULER = ['−10초', '−8초', '−6초', '−4초', '−2초', '0초']
const MARGIN = { left: 49, right: 25, top: 12, bottom: 28 }
const TICK_COUNT = 5

function normalize(sample, timeKey, valueKey) {
  const timestamp = sample[timeKey]
  return {
    time: BigInt(sample.readTimeUs),
    timestamp: timestamp === null ? null : BigInt(timestamp),
    values: sample[valueKey],
  }
}

function yRange(points, minimum, visibleAxes) {
  const values = points.flatMap(point => point?.values.filter((_, axis) => visibleAxes[axis]) ?? [])
  if (values.length === 0) return [-minimum, minimum]
  const min = Math.min(...values)
  const max = Math.max(...values)
  const mid = (max + min) / 2
  const halfRange = Math.max((max - min) * 0.58, minimum / 2)
  return [mid - halfRange, mid + halfRange]
}

function axisLabel(value) {
  if (Math.abs(value) < 0.005) return '0'
  return Math.abs(value) >= 10_000 ? value.toExponential(1) : Number(value.toFixed(2)).toString()
}

function renderGrid(ctx, width, height, range) {
  const left = MARGIN.left
  const top = MARGIN.top
  const plotWidth = width - MARGIN.left - MARGIN.right
  const plotHeight = height - MARGIN.top - MARGIN.bottom
  ctx.font = '11px "Cascadia Mono", Consolas, monospace'
  ctx.lineWidth = 1
  ctx.strokeStyle = '#2d4052'
  ctx.fillStyle = '#aabac9'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.beginPath()
  const xLabels = width < 250 ? [0, 2, 5] : width < 350 ? [0, 2, 4, 5] : [0, 1, 2, 3, 4, 5]
  for (const i of xLabels) {
    const x = Math.round(left + plotWidth * i / (XRULER.length - 1)) + 0.5
    ctx.moveTo(x, top)
    ctx.lineTo(x, top + plotHeight)
    ctx.fillText(XRULER[i], x, top + plotHeight + 16)
  }
  ctx.textAlign = 'right'
  for (let i = 0; i < TICK_COUNT; i++) {
    const fraction = i / (TICK_COUNT - 1)
    const y = Math.round(top + plotHeight * fraction) + 0.5
    ctx.moveTo(left, y)
    ctx.lineTo(left + plotWidth, y)
    ctx.fillText(axisLabel(range[1] - (range[1] - range[0]) * fraction), left - 7, y)
  }
  ctx.stroke()
  return { left, top, plotWidth, plotHeight }
}

function renderLines(ctx, points, colors, visibleAxes, area, [low, high]) {
  const { left, top, plotWidth, plotHeight } = area
  ctx.save()
  ctx.beginPath()
  ctx.rect(left, top, plotWidth, plotHeight)
  ctx.clip()
  colors.forEach((color, axis) => {
    if (!visibleAxes[axis]) return
    ctx.strokeStyle = color
    ctx.fillStyle = color
    ctx.lineWidth = 1.6
    ctx.beginPath()
    let previous = false
    for (const point of points) {
      if (point === null) {
        previous = false
        continue
      }
      const x = left + point.fraction * plotWidth
      const y = top + (high - point.values[axis]) * plotHeight / (high - low)
      if (previous) {
        ctx.lineTo(x, y)
      } else {
        ctx.moveTo(x, y)
        ctx.fillRect(x - 1.5, y - 1.5, 3, 3)
      }
      previous = true
    }
    ctx.stroke()
  })
  ctx.restore()
}

export function createChart(canvas, notice, { timeKey, valueKey, minimum, axisControls }) {
  const ctx = canvas.getContext('2d')
  const css = getComputedStyle(canvas)
  const colors = ['--teal', '--amber', '--lilac'].map(name => css.getPropertyValue(name).trim())
  const visibleAxes = colors.map(() => true)
  let history = []
  let windowEnd = null
  let emptyMessage = ''
  let frame

  function render() {
    frame = undefined
    const { clientWidth: width, clientHeight: height } = canvas
    if (width <= MARGIN.left + MARGIN.right || height <= MARGIN.top + MARGIN.bottom) return
    const pixelRatio = window.devicePixelRatio || 1
    const pixelWidth = Math.round(width * pixelRatio)
    const pixelHeight = Math.round(height * pixelRatio)
    if (canvas.width !== pixelWidth) canvas.width = pixelWidth
    if (canvas.height !== pixelHeight) canvas.height = pixelHeight
    ctx.setTransform(pixelWidth / width, 0, 0, pixelHeight / height, 0, 0)
    ctx.clearRect(0, 0, width, height)

    const points = history.map(({ timestamp, values }) => {
      if (windowEnd === null || timestamp === null || timestamp < windowEnd - WINDOW_US || timestamp > windowEnd) {
        return null
      }
      return { fraction: 1 - Number(windowEnd - timestamp) / Number(WINDOW_US), values }
    })
    const range = yRange(points, minimum, visibleAxes)
    const area = renderGrid(ctx, width, height, range)
    const hasAxes = visibleAxes.some(Boolean)
    const hasPoints = hasAxes && points.some(Boolean)
    if (hasPoints) renderLines(ctx, points, colors, visibleAxes, area, range)

    const text = !hasAxes ? '표시할 축을 선택하세요.'
      : history.length === 0 ? emptyMessage : '최근 10초에 표시할 DRDY 시각이 없습니다.'
    if (notice.textContent !== text) notice.textContent = text
    notice.hidden = hasPoints || !text
  }

  function scheduleRender() {
    if (frame === undefined) frame = requestAnimationFrame(render)
  }

  axisControls.forEach((button, axis) => {
    button.addEventListener('click', () => {
      visibleAxes[axis] = !visibleAxes[axis]
      button.setAttribute('aria-pressed', String(visibleAxes[axis]))
      scheduleRender()
    })
  })
  new ResizeObserver(scheduleRender).observe(canvas)
  return {
    sample(sample, end) {
      windowEnd = end
      const point = normalize(sample, timeKey, valueKey)
      history = history.filter(entry => entry.time >= point.time - WINDOW_US).slice(-(MAX_POINTS - 1))
      history.push(point)
      scheduleRender()
    },
    clear() {
      windowEnd = null
      history = []
      scheduleRender()
    },
    status(message) {
      emptyMessage = message
      scheduleRender()
    },
  }
}
