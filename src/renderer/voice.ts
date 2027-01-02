import { VOICE_MAX_S } from '../shared/telegram';
import { opusSeconds } from './opus';
import { recognize } from './voice-engine';

export type VoiceResult = { text: string } | { problem: string };

const RATE = 16_000;

const load = async (name: string): Promise<Response> => {
  const response = await fetch(name);
  if (!response.ok) throw new Error(`${name}: ${response.status}`);
  return response;
};
const bytes = async (response: Response): Promise<Uint8Array<ArrayBuffer>> => new Uint8Array(await response.arrayBuffer());
const unpacked = async (name: string): Promise<Uint8Array> => {
  const packed = (await load(name)).body as ReadableStream<Uint8Array<ArrayBuffer>>;
  return bytes(new Response(packed.pipeThrough(new DecompressionStream('gzip'))));
};

function mono(sound: AudioBuffer): Float32Array {
  const mixed = sound.getChannelData(0);
  for (let channel = 1; channel < sound.numberOfChannels; channel++) sound.getChannelData(channel).forEach((value, i) => (mixed[i] += value));
  return sound.numberOfChannels > 1 ? mixed.map((value) => value / sound.numberOfChannels) : mixed;
}

/** Страница скрытого окна распознавания: главный процесс зовёт её один раз на запись. */
export async function hear({ names, words }: { names: string; words: string }): Promise<VoiceResult> {
  const audio = await (await load('audio')).arrayBuffer();
  const seconds = opusSeconds(new Uint8Array(audio));
  if (seconds !== null && seconds > VOICE_MAX_S + 5) return { problem: 'запись длиннее 5 минут' };
  const sound = seconds === null ? null : await new OfflineAudioContext(1, 1, RATE).decodeAudioData(audio).catch(() => null);
  if (!sound) return { problem: 'запись не читается' };
  if (sound.duration > VOICE_MAX_S + 5) return { problem: 'запись длиннее 5 минут' };
  const files = await Promise.all([load('engine').then(bytes), unpacked('model'), unpacked('silence')]).catch(() => null);
  if (!files) return { problem: 'файлы распознавания испорчены: удали его и установи заново в «Настройки → Telegram»' };
  const [engine, model, silence] = files;
  try {
    return { text: await recognize({ engine, model, silence, sound: mono(sound), names, words }) };
  } catch (error) {
    return { problem: `распознавание не сработало: ${(error as Error).message}` };
  }
}
