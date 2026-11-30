export function timelineAt(sample, previous = null) {
  const readTime = BigInt(sample.readTimeUs)
  let drdy = previous?.drdy ?? null
  for (const timestamp of [sample.accDrdyUs, sample.gyroDrdyUs]) {
    if (timestamp === null) continue
    const value = BigInt(timestamp)
    if (drdy === null || value > drdy) drdy = value
  }
  if (drdy === null) return null
  if (drdy !== previous?.drdy) return { drdy, readTime, end: drdy }

  // The ESP read clock and capture clock have different origins. Compare only elapsed read time.
  return { ...previous, end: drdy + (readTime - previous.readTime) }
}
