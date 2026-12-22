const recordingFrameLimit = 50;
const recordingFrameWidth = 1280;
// A ponte aceita respostas de até 25 MB, e em base64 o GIF fica um terço maior.
const maxGifBytes = 18 * 1024 * 1024;
const recordingMinDelayCs = 50;
const recordingMaxDelayCs = 200;
const recordingLastDelayCs = 250;
const paletteSize = 256;
const histogramSampleStep = 3;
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
  const frame = await cdpScreencastFrame(tabId, {
    format: "jpeg",
    quality: 75,
    maxWidth: recordingFrameWidth,
    everyNthFrame: 1
  }, { settleMs: 700, quietMs: 150 }).catch(() => "");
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

async function drawFrame(context2d, frame, width, height) {
  const bitmap = await createImageBitmap(new Blob([base64ToBytes(frame.data)], { type: "image/jpeg" }));
  context2d.fillStyle = "#ffffff";
  context2d.fillRect(0, 0, width, height);
  context2d.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();
  return context2d.getImageData(0, 0, width, height).data;
}

async function buildAdaptivePalette(frames, context2d, width, height) {
  const counts = new Uint32Array(4096);
  const sums = new Float64Array(4096 * 3);
  for (const frame of frames) {
    const rgba = await drawFrame(context2d, frame, width, height);
    for (let offset = 0; offset < rgba.length; offset += 4 * histogramSampleStep) {
      const bin = coarseBin(rgba[offset], rgba[offset + 1], rgba[offset + 2]);
      counts[bin] += 1;
      sums[bin * 3] += rgba[offset];
      sums[bin * 3 + 1] += rgba[offset + 1];
      sums[bin * 3 + 2] += rgba[offset + 2];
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

function lzwEncode(indices, minCodeSize) {
  const clearCode = 1 << minCodeSize;
  const endCode = clearCode + 1;
  const bytes = [];
  let bitBuffer = 0;
  let bitCount = 0;
  let codeSize = minCodeSize + 1;
  let nextCode = endCode + 1;
  let codeTable = new Map();
  const emit = (code) => {
    bitBuffer |= code << bitCount;
    bitCount += codeSize;
    while (bitCount >= 8) {
      bytes.push(bitBuffer & 0xff);
      bitBuffer >>>= 8;
      bitCount -= 8;
    }
  };
  emit(clearCode);
  let prefix = indices[0];
  for (let i = 1; i < indices.length; i += 1) {
    const pixel = indices[i];
    const key = (prefix << 8) | pixel;
    const known = codeTable.get(key);
    if (known !== undefined) {
      prefix = known;
      continue;
    }
    emit(prefix);
    if (nextCode === 4096) {
      emit(clearCode);
      nextCode = endCode + 1;
      codeSize = minCodeSize + 1;
      codeTable = new Map();
    } else {
      if (nextCode >= (1 << codeSize)) codeSize += 1;
      codeTable.set(key, nextCode);
      nextCode += 1;
    }
    prefix = pixel;
  }
  emit(prefix);
  emit(endCode);
  if (bitCount > 0) bytes.push(bitBuffer & 0xff);
  return bytes;
}

function toSubBlocks(bytes) {
  const blocks = [];
  for (let i = 0; i < bytes.length; i += 255) {
    const chunk = bytes.slice(i, i + 255);
    blocks.push(chunk.length, ...chunk);
  }
  blocks.push(0);
  return blocks;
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
  const firstBitmap = await createImageBitmap(new Blob([base64ToBytes(frames[0].data)], { type: "image/jpeg" }));
  const width = Math.max(1, Math.round(firstBitmap.width * scale));
  const height = Math.max(1, Math.round(firstBitmap.height * scale));
  firstBitmap.close();
  const canvas = new OffscreenCanvas(width, height);
  const context2d = canvas.getContext("2d", { willReadFrequently: true });
  const { palette, colorCount } = await buildAdaptivePalette(frames, context2d, width, height);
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
  for (let frameIndex = 0; frameIndex < frames.length; frameIndex += 1) {
    const rgba = await drawFrame(context2d, frames[frameIndex], width, height);
    const indices = new Uint8Array(width * height);
    for (let pixel = 0, offset = 0; pixel < indices.length; pixel += 1, offset += 4) {
      indices[pixel] = nearestColor(rgba[offset], rgba[offset + 1], rgba[offset + 2]);
    }
    const frameHeader = [
      0x21, 0xf9, 0x04, 0x04, ...littleEndian16(delays[frameIndex]), 0, 0,
      0x2c, 0, 0, 0, 0, ...littleEndian16(width), ...littleEndian16(height), 0,
      8
    ];
    chunks.push(new Uint8Array(frameHeader));
    chunks.push(new Uint8Array(toSubBlocks(lzwEncode(indices, 8))));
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
