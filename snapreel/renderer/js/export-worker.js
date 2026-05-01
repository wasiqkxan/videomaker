// export-worker.js — OffscreenCanvas JPEG encoder, runs in a dedicated Worker thread.
//
// Main thread transfers an ImageBitmap per frame (zero-copy via Transferable).
// Worker draws it onto an OffscreenCanvas, encodes asynchronously with
// convertToBlob(), converts the result to base64, and posts it back.
// JPEG encoding never touches the renderer main thread.

let _ctx = null

self.onmessage = async ({ data }) => {
  if (data.type === 'init') {
    // data.canvas is the transferred OffscreenCanvas at export resolution
    _ctx = data.canvas.getContext('2d')
    self.postMessage({ type: 'ready' })
    return
  }

  if (data.type === 'frame') {
    const { bitmap, seq } = data
    _ctx.drawImage(bitmap, 0, 0)
    bitmap.close()  // release GPU memory immediately

    const blob = await _ctx.canvas.convertToBlob({ type: 'image/jpeg', quality: 0.92 })
    const ab   = await blob.arrayBuffer()

    // Chunked String.fromCharCode avoids stack-overflow on large (>1 MB) frames
    const bytes = new Uint8Array(ab)
    let binary = ''
    for (let i = 0; i < bytes.length; i += 8192) {
      binary += String.fromCharCode(...bytes.subarray(i, i + 8192))
    }

    self.postMessage({ type: 'encoded', seq, base64: btoa(binary) })
  }
}
