/**
 * video-cache.js — Pool of HTMLVideoElements keyed by src URL.
 *
 * Problem: canvas-manager creates a new <video> element for every clip add,
 * undo/redo restore, and split. Each fresh element must re-decode metadata
 * and re-buffer the source — expensive for large files.
 *
 * Solution: when a video element is no longer needed by a clip, return it here
 * instead of destroying it. The next clip that needs the same src gets the
 * already-loaded element back immediately (readyState >= 1 on reuse).
 *
 * Pool cap: max 4 idle elements per src to avoid unbounded memory growth.
 */

const _pool = new Map()   // src → HTMLVideoElement[]
const MAX_IDLE = 4

/**
 * Try to get a cached, already-loaded element for this src.
 * Returns null on cache miss — caller must create a fresh element.
 */
export function acquire(src) {
  const pool = _pool.get(src)
  if (!pool || pool.length === 0) return null
  return pool.pop()
}

/**
 * Return a video element to the pool so the next acquire() can reuse it.
 * The element is paused but its src is kept intact so it stays warm.
 */
export function release(src, el) {
  if (!el) return
  try { el.pause() } catch {}

  const pool = _pool.get(src) || []
  if (pool.length < MAX_IDLE) {
    pool.push(el)
    _pool.set(src, pool)
  } else {
    // Pool is full — destroy to free memory
    try { el.src = '' } catch {}
  }
}

/**
 * Destroy all cached elements. Call when loading a new project or on app exit.
 */
export function clear() {
  for (const [, pool] of _pool) {
    for (const el of pool) {
      try { el.src = '' } catch {}
    }
  }
  _pool.clear()
}

/** Diagnostic: total number of idle elements across all src pools. */
export function size() {
  let n = 0
  for (const [, pool] of _pool) n += pool.length
  return n
}
