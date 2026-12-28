const zlib = require("node:zlib");

const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const blockBytes = 1024 * 1024;
const maxRawBytes = 24 * blockBytes;
const maxWorkMs = 24;

function chunkCrc(bytes) {
  if (zlib.crc32) return zlib.crc32(bytes);
  const table = new Uint32Array(256);
  for (let i = 0; i < table.length; i++) {
    let value = i;
    for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0);
    table[i] = value;
  }
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) crc = table[(crc ^ bytes[i]) & 255] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function readScreenshot(png) {
  if (png.length < 64 || !png.subarray(0, 8).equals(signature)) return null;
  if (png.readUInt32BE(8) !== 13 || png.toString("ascii", 12, 16) !== "IHDR") return null;
  const channels = png[25] === 2 ? 3 : png[25] === 6 ? 4 : 0;
  if (!channels || png[24] !== 8 || png[26] || png[27] || png[28]) return null;
  const rawBytes = (1 + png.readUInt32BE(16) * channels) * png.readUInt32BE(20);
  if (rawBytes > maxRawBytes || png.length > rawBytes / 3) return null;
  const chunks = [];
  let offset = 33;
  while (offset + 12 <= png.length && png.toString("ascii", offset + 4, offset + 8) === "IDAT") {
    const length = png.readUInt32BE(offset);
    if (offset + length + 12 > png.length || chunks.length >= 4096) return null;
    chunks.push(png.subarray(offset + 8, offset + 8 + length));
    offset += length + 12;
  }
  if (offset !== png.length - 12 || png.toString("ascii", offset + 4, offset + 8) !== "IEND") return null;
  const data = Buffer.concat(chunks);
  if (data.length < 6 || data.readUInt16BE(0) !== 0x7801) return null;
  return { data, rawBytes };
}

function compressBlock(block, last) {
  const options = {
    level: 4,
    strategy: zlib.constants.Z_FILTERED,
    chunkSize: 256 * 1024,
    finishFlush: last ? zlib.constants.Z_FINISH : zlib.constants.Z_SYNC_FLUSH
  };
  return new Promise((resolve) => {
    zlib.deflateRaw(block, options, (error, bytes) => resolve(error ? null : bytes));
  });
}

async function repack(png, { data, rawBytes }, deadline) {
  const stream = zlib.createInflate({ chunkSize: blockBytes });
  stream.end(data);
  const parts = [];
  let size = 0;
  for await (const block of stream) {
    size += block.length;
    if (size > rawBytes || performance.now() >= deadline) return png;
    parts.push(compressBlock(block, size === rawBytes));
  }
  if (size !== rawBytes) return png;
  const blocks = await Promise.all(parts);
  if (blocks.includes(null) || performance.now() >= deadline) return png;
  const length = 6 + blocks.reduce((sum, block) => sum + block.length, 0);
  if (length + 57 >= png.length) return png;
  const result = Buffer.concat([
    png.subarray(0, 41), data.subarray(0, 2), ...blocks, data.subarray(-4), png.subarray(-16)
  ]);
  result.writeUInt32BE(length, 33);
  result.writeUInt32BE(chunkCrc(result.subarray(37, 41 + length)), 41 + length);
  return performance.now() < deadline ? result : png;
}

async function compactPng(png, budgetMs = maxWorkMs) {
  const deadline = performance.now() + budgetMs;
  let timer;
  try {
    const screenshot = readScreenshot(png);
    if (!screenshot) return png;
    return await Promise.race([
      repack(png, screenshot, deadline),
      new Promise((resolve) => { timer = setTimeout(() => resolve(png), budgetMs); })
    ]);
  } catch (error) {
    return png;
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { compactPng };
