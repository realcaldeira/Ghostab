const recordingFrameLimit = 50;
const recordingFrameWidth = 1280;
// A ponte aceita respostas de até 25 MB, e em base64 o GIF fica um terço maior.
const maxGifBytes = 18 * 1024 * 1024;
const recordingMinDelayCs = 50;
const recordingMaxDelayCs = 200;
const recordingLastDelayCs = 250;
const paletteSize = 256;
const histogramSampleStep = 3;
const decodedFrameBudget = 32 * 1024 * 1024;
const recordings = new Map();
const recordedActions = new Set([
  "open", "navigate", "back", "forward", "click", "hover", "drag", "type", "fill", "form-input",
  "key", "scroll", "select", "screenshot", "wait", "wait-for-network", "login", "upload"
]);

if (typeof chrome !== "undefined" && chrome.tabs && chrome.tabs.onRemoved) {
  chrome.tabs.onRemoved.addListener((tabId) => recordings.delete(tabId));
}

function isRecording(tabId) {
  return recordings.has(tabId);
}

async function captureRecordingFrame(tabId) {
  const recording = recordings.get(tabId);
  if (!recording || recording.frames.length >= recordingFrameLimit) return;
  const paint = await Promise.race([waitForPaint(tabId, true, false), sleep(60)]);
  const frame = await cdpScreencastFrame(tabId, {
    format: "jpeg",
    quality: 75,
    maxWidth: recordingFrameWidth,
    everyNthFrame: 1
  }, { settleMs: 700, quietMs: 150, stable: paint?.stable }).catch(() => "");
  if (frame) recording.frames.push({ data: frame, at: Date.now() });
}

async function startRecording(tabId) {
  await ensureCdp(tabId);
  recordings.set(tabId, { frames: [], startedAt: Date.now() });
  await captureRecordingFrame(tabId);
  return { ok: true, tabId, recording: true, frameLimit: recordingFrameLimit };
}

async function stopRecording(tabId) {
  if (!recordings.has(tabId)) return { error: "not-recording", tabId };
  await captureRecordingFrame(tabId);
  const recording = recordings.get(tabId);
  recordings.delete(tabId);
  if (!recording.frames.length) return { error: "no-frames", tabId };
  let scale = 1;
  let gif = await encodeGif(recording.frames, scale);
  while (gif.bytes.length > maxGifBytes) {
    scale /= 2;
    gif = await encodeGif(recording.frames, scale);
  }
  return {
    ok: true,
    tabId,
    format: "gif",
    frames: recording.frames.length,
    width: gif.width,
    height: gif.height,
    durationMs: Date.now() - recording.startedAt,
    imageBase64: bytesToBase64(gif.bytes)
  };
}

function coarseBin(r, g, b) {
  return ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
}

function fineBin(r, g, b) {
  return ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
}

function decodeFrame(data) {
  return createImageBitmap(new Blob([base64ToBytes(data)], { type: "image/jpeg" }));
}

function drawFrame(context2d, bitmap, width, height) {
  try {
    context2d.drawImage(bitmap, 0, 0, width, height);
  } finally {
    bitmap.close();
  }
  return context2d.getImageData(0, 0, width, height).data;
}

async function buildAdaptivePalette(frames, readFrame) {
  const counts = new Uint32Array(4096);
  const sums = new Float64Array(4096 * 3);
  const frequencies = new Map();
  for (const frame of frames) {
    frequencies.set(frame.data, (frequencies.get(frame.data) || 0) + 1);
  }
  for (const [data, weight] of frequencies) {
    const rgba = await readFrame(data);
    for (let offset = 0; offset < rgba.length; offset += 4 * histogramSampleStep) {
      const bin = coarseBin(rgba[offset], rgba[offset + 1], rgba[offset + 2]);
      counts[bin] += weight;
      sums[bin * 3] += rgba[offset] * weight;
      sums[bin * 3 + 1] += rgba[offset + 1] * weight;
      sums[bin * 3 + 2] += rgba[offset + 2] * weight;
    }
  }
  const usedBins = [];
  for (let bin = 0; bin < counts.length; bin += 1) {
    if (counts[bin]) usedBins.push(bin);
  }
  usedBins.sort((a, b) => counts[b] - counts[a]);
  const chosenBins = usedBins.slice(0, paletteSize);
  const palette = new Uint8Array(paletteSize * 3);
  chosenBins.forEach((bin, index) => {
    for (let channel = 0; channel < 3; channel += 1) {
      palette[index * 3 + channel] = Math.round(sums[bin * 3 + channel] / counts[bin]);
    }
  });
  return { palette, colorCount: Math.max(1, chosenBins.length) };
}

function createNearestColorLookup(palette, colorCount) {
  const cache = new Int16Array(32768).fill(-1);
  return (r, g, b) => {
    const bin = fineBin(r, g, b);
    if (cache[bin] >= 0) return cache[bin];
    let best = 0;
    let bestDistance = Infinity;
    for (let candidate = 0; candidate < colorCount; candidate += 1) {
      const dr = palette[candidate * 3] - r;
      const dg = palette[candidate * 3 + 1] - g;
      const db = palette[candidate * 3 + 2] - b;
      const distance = 2 * dr * dr + 4 * dg * dg + 3 * db * db;
      if (distance < bestDistance) {
        bestDistance = distance;
        best = candidate;
      }
    }
    cache[bin] = best;
    return best;
  };
}

function changedRegion(indices, previous, width, height) {
  const full = { left: 0, top: 0, width, height, indices };
  if (!previous) return full;
  let left = width;
  let right = -1;
  let top = height;
  let bottom = -1;
  if (indices !== previous) {
    for (let y = 0; y < height; y++) {
      const row = y * width;
      let start = 0;
      while (start < width && indices[row + start] === previous[row + start]) start++;
      if (start === width) continue;
      let end = width - 1;
      while (end > start && indices[row + end] === previous[row + end]) end--;
      left = Math.min(left, start);
      right = Math.max(right, end);
      top = Math.min(top, y);
      bottom = y;
    }
  }
  if (right < 0) return { left: 0, top: 0, width: 1, height: 1, indices: indices.subarray(0, 1) };
  const w = right - left + 1;
  const h = bottom - top + 1;
  if (w === width && h === height) return full;
  const pixels = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const start = (top + y) * width + left;
    pixels.set(indices.subarray(start, start + w), y * w);
  }
  return { left, top, width: w, height: h, indices: pixels };
}

function lzwEncode(indices, minCodeSize, codeTable, keys) {
  const clearCode = 1 << minCodeSize;
  const endCode = clearCode + 1;
  const bytes = [0];
  let block = 0;
  let bitBuffer = 0;
  let bitCount = 0;
  let codeSize = minCodeSize + 1;
  let nextCode = endCode + 1;
  const reset = () => {
    for (let code = endCode + 1; code < nextCode; code++) codeTable[keys[code]] = 0;
    nextCode = endCode + 1;
    codeSize = minCodeSize + 1;
  };
  const write = (byte) => {
    if (bytes.length - block === 256) {
      bytes[block] = 255;
      block = bytes.length;
      bytes.push(0);
    }
    bytes.push(byte);
  };
  const emit = (code) => {
    bitBuffer |= code << bitCount;
    bitCount += codeSize;
    while (bitCount >= 8) {
      write(bitBuffer & 0xff);
      bitBuffer >>>= 8;
      bitCount -= 8;
    }
  };
  emit(clearCode);
  let prefix = indices[0];
  for (let i = 1; i < indices.length; i += 1) {
    const pixel = indices[i];
    const key = (prefix << 8) | pixel;
    const known = codeTable[key];
    if (known) {
      prefix = known;
      continue;
    }
    emit(prefix);
    if (nextCode === 4096) {
      emit(clearCode);
      reset();
    } else {
      if (nextCode >= (1 << codeSize)) codeSize += 1;
      keys[nextCode] = key;
      codeTable[key] = nextCode;
      nextCode += 1;
    }
    prefix = pixel;
  }
  emit(prefix);
  if (nextCode === (1 << codeSize) && codeSize < 12) codeSize++;
  emit(endCode);
  if (bitCount > 0) write(bitBuffer & 0xff);
  bytes[block] = bytes.length - block - 1;
  bytes.push(0);
  reset();
  return new Uint8Array(bytes);
}

function littleEndian16(value) {
  return [value & 0xff, (value >> 8) & 0xff];
}

function frameDelaysCs(frames) {
  return frames.map((frame, index) => {
    const next = frames[index + 1];
    if (!next) return recordingLastDelayCs;
    const gapCs = Math.round((next.at - frame.at) / 10);
    return Math.max(recordingMinDelayCs, Math.min(recordingMaxDelayCs, gapCs));
  });
}

async function encodeGif(frames, scale) {
  let firstBitmap = await decodeFrame(frames[0].data);
  const width = Math.max(1, Math.round(firstBitmap.width * scale));
  const height = Math.max(1, Math.round(firstBitmap.height * scale));
  const canvas = new OffscreenCanvas(width, height);
  const context2d = canvas.getContext("2d", { willReadFrequently: true });
  const decoded = new Map();
  const cacheLimit = Math.floor(decodedFrameBudget / (width * height * 4));
  const readFrame = async (data) => {
    if (decoded.has(data)) return decoded.get(data);
    const bitmap = firstBitmap || await decodeFrame(data);
    firstBitmap = null;
    const rgba = drawFrame(context2d, bitmap, width, height);
    if (decoded.size < cacheLimit) decoded.set(data, rgba);
    return rgba;
  };
  const { palette, colorCount } = await buildAdaptivePalette(frames, readFrame);
  const nearestColor = createNearestColorLookup(palette, colorCount);
  const delays = frameDelaysCs(frames);
  const parts = [
    ...Array.from("GIF89a", (char) => char.charCodeAt(0)),
    ...littleEndian16(width),
    ...littleEndian16(height),
    0xf7, 0, 0,
    ...palette,
    0x21, 0xff, 0x0b,
    ...Array.from("NETSCAPE2.0", (char) => char.charCodeAt(0)),
    0x03, 0x01, 0, 0, 0
  ];
  const chunks = [new Uint8Array(parts)];
  const codeTable = new Uint16Array(4096 * 256);
  const keys = new Uint32Array(4096);
  let previous = null;
  for (let frameIndex = 0; frameIndex < frames.length; frameIndex += 1) {
    const frame = frames[frameIndex];
    let indices = previous;
    if (!previous || frame.data !== frames[frameIndex - 1].data) {
      const rgba = await readFrame(frame.data);
      indices = new Uint8Array(width * height);
      for (let pixel = 0, offset = 0; pixel < indices.length; pixel += 1, offset += 4) {
        indices[pixel] = nearestColor(rgba[offset], rgba[offset + 1], rgba[offset + 2]);
      }
    }
    const region = changedRegion(indices, previous, width, height);
    previous = indices;
    const frameHeader = [
      0x21, 0xf9, 0x04, 0x04, ...littleEndian16(delays[frameIndex]), 0, 0,
      0x2c, ...littleEndian16(region.left), ...littleEndian16(region.top),
      ...littleEndian16(region.width), ...littleEndian16(region.height), 0,
      8
    ];
    chunks.push(new Uint8Array(frameHeader));
    chunks.push(lzwEncode(region.indices, 8, codeTable, keys));
  }
  chunks.push(new Uint8Array([0x3b]));
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const bytes = new Uint8Array(total);
  let position = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, position);
    position += chunk.length;
  }
  return { bytes, width, height };
}
