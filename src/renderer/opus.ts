const RATE = 48_000;
const PAGE = 27;
const HEADS = 2;
const FIRST = 2;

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
  for (let at = 0; at < data.length; ) {
    if (at + PAGE > data.length || view.getUint32(at) !== 0x4f676753) return null;
    const first = at === 0;
    serial ??= view.getUint32(at + 14);
    if (view.getUint32(at + 14) !== serial || !!(data[at + 5] & FIRST) !== first) return null;
    const segments = data.subarray(at + PAGE, at + PAGE + data[at + 26]);
    let body = at + PAGE + segments.length;
    for (const length of segments) {
      if (head.length < 10) head.push(...data.subarray(body, body + Math.min(length, 10)));
      size += length;
      body += length;
      if (length === 255) continue;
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
    if (body > data.length) return null;
    at = body;
  }
  return packets > HEADS ? samples / RATE : null;
}
