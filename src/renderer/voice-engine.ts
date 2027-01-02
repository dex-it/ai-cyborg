/** Функции TinyASR в WebAssembly: указатели и длины - числа. */
interface Engine {
  memory: WebAssembly.Memory;
  tinyasr_alloc(size: number): number;
  tinyasr_load(model: number, modelSize: number, silence: number, silenceSize: number, error: number, errorSize: number): number;
  tinyasr_file_new(models: number, language: number, beam: number, error: number, errorSize: number): number;
  tinyasr_file_set_context(file: number, title: number, description: number, caption: number, score: number): void;
  tinyasr_file_push(file: number, sound: number, samples: number): void;
  tinyasr_file_finish(file: number): void;
  tinyasr_file_next(file: number): number;
}

export interface VoiceParts {
  engine: BufferSource;
  model: Uint8Array;
  silence: Uint8Array;
  /** Звук 16 кГц, моно. */
  sound: Float32Array;
  names: string;
  words: string;
}

interface Word {
  text: string;
  /** Слово пишется слитно с предыдущим. */
  join?: boolean;
}

const ERROR_SIZE = 512;
const DEFAULT = 0;

/** Память движка не освобождается: её забирает закрытие окна. */
export async function recognize({ engine, model, silence, sound, names, words }: VoiceParts): Promise<string> {
  const { instance } = await WebAssembly.instantiate(engine, { env: { now: () => performance.now() / 1000 } });
  const asr = instance.exports as unknown as Engine;
  const put = (bytes: Uint8Array): number => {
    const at = asr.tinyasr_alloc(bytes.length);
    new Uint8Array(asr.memory.buffer, at, bytes.length).set(bytes);
    return at;
  };
  const putText = (text: string): number => put(new TextEncoder().encode(`${text}\0`));
  const textAt = (at: number): string => {
    const memory = new Uint8Array(asr.memory.buffer);
    return new TextDecoder().decode(memory.subarray(at, memory.indexOf(0, at)));
  };
  const error = put(new Uint8Array(ERROR_SIZE));
  const made = (pointer: number): number => {
    if (!pointer) throw new Error(textAt(error));
    return pointer;
  };
  const models = made(asr.tinyasr_load(put(model), model.length, put(silence), silence.length, error, ERROR_SIZE));
  const file = made(asr.tinyasr_file_new(models, putText('ru'), DEFAULT, error, ERROR_SIZE));
  asr.tinyasr_file_set_context(file, putText(names), putText(words), 0, DEFAULT);
  asr.tinyasr_file_push(file, put(new Uint8Array(sound.buffer, sound.byteOffset, sound.byteLength)), sound.length);
  asr.tinyasr_file_finish(file);
  let text = '';
  for (let at = asr.tinyasr_file_next(file); at; at = asr.tinyasr_file_next(file)) {
    for (const word of JSON.parse(textAt(at)) as Word[]) text += (word.join || !text ? '' : ' ') + word.text;
  }
  // Многоточием движок отмечает мысль, оборванную на полуслове; в законченном голосовом это лишь резкий конец записи.
  return text.trim().replace(/\.{3}$/, '.');
}
