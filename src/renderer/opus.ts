const RATE = 48_000;
const PAGE = 27;
const HEADS = 2;
const CONTINUED = 1;
const FIRST = 2;
const FLAGS = 7;
const CRC = 22;

const TABLE = Uint32Array.from({ length: 256 }, (_, byte) => {
  let value = byte << 24;
  for (let bit = 0; bit < 8; bit++) value = (value << 1) ^ (value < 0 ? 0x04c11db7 : 0);
  return value;
});

export function oggCrc(page: Uint8Array): number {
  let crc = 0;
  for (let i = 0; i < page.length; i++) crc = (crc << 8) ^ TABLE[(crc >>> 24) ^ (i >= CRC && i < CRC + 4 ? 0 : page[i])];
  return crc >>> 0;
}

const samplesOf = (packet: Uint8Array): number => {
  const config = packet[0] >> 3;
  const frame = config < 12 ? [480, 960, 1920, 2880][config & 3] : config < 16 ? [480, 960][config & 1] : [120, 240, 480, 960][config & 3];
  const code = packet[0] & 3;
  return frame * (code === 0 ? 1 : code < 3 ? 2 : packet[1] & 63);
};

/** Длина записи в секундах до её разбора: сжатый файл в мегабайт разворачивается в гигабайты звука. null - не одиночная запись Opus. */
export function opusSeconds(data: Uint8Array): number | null {
  const view = new DataView(data.buffer, data.byteOffset, data.length);
  let samples = 0;
  let packets = 0;
  let serial: number | undefined;
  let head: number[] = [];
  let size = 0;
  let open = false;
  for (let at = 0; at < data.length; ) {
    if (at + PAGE > data.length || view.getUint32(at) !== 0x4f676753 || data[at + 4] !== 0 || data[at + 5] > FLAGS) return null;
    const first = at === 0;
    serial ??= view.getUint32(at + 14);
    if (view.getUint32(at + 14) !== serial || !!(data[at + 5] & FIRST) !== first || !!(data[at + 5] & CONTINUED) !== open) return null;
    const segments = data.subarray(at + PAGE, at + PAGE + data[at + 26]);
    let body = at + PAGE + segments.length;
    const end = segments.reduce((sum, length) => sum + length, body);
    // Страницу с неверной суммой декодер пропускает и ищет другие внутри неё: подсчёт разошёлся бы с разбором.
    if (end > data.length || oggCrc(data.subarray(at, end)) !== view.getUint32(at + CRC, true)) return null;
    for (const length of segments) {
      if (head.length < 10) head.push(...data.subarray(body, body + Math.min(length, 10)));
      size += length;
      body += length;
      open = length === 255;
      if (open) continue;
      const packet = Uint8Array.from(head);
      if (packets === 0 && (String.fromCharCode(...packet.subarray(0, 8)) !== 'OpusHead' || !(packet[9] === 1 || packet[9] === 2))) return null;
      if (packets >= HEADS) {
        if (!size || ((packet[0] & 3) === 3 && size < 2)) return null;
        samples += samplesOf(packet);
      }
      packets++;
      head = [];
      size = 0;
    }
    at = end;
  }
  return packets > HEADS ? samples / RATE : null;
}
