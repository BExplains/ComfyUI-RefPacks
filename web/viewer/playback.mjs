// Cached vision timestamps describe sampled frames, not the encoded frame rate.
export function frameTimes(record, count) {
  const saved = record.timestamps;
  if (Array.isArray(saved) && saved.length === count && saved.every((time, i) => Number.isFinite(time) && (!i || time >= saved[i - 1]))) {
    const start = saved[0];
    return saved.map(time => time - start);
  }
  const fps = Number.isFinite(record.fps) && record.fps > 0 ? record.fps : 2;
  const duration = Number.isFinite(record.frame_count) && record.frame_count > 0 ? record.frame_count / fps : count / fps;
  return Array.from({ length: count }, (_, i) => i * duration / count);
}

export function frameDelay(times, index, duration) {
  const gap = index + 1 < times.length ? times[index + 1] - times[index]
    : Number.isFinite(duration) && duration > times[index] ? duration - times[index]
    : times.length > 1 ? times.at(-1) - times.at(-2) : .5;
  return Math.max(.016, gap);
}
