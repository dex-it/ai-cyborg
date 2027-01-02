/** Закреплённая загрузка: размер и отпечаток известны заранее, другое содержимое не принимается. */
export interface Asset {
  name: string;
  url: string;
  size: number;
  sha256: string;
}

const MODELS = 'https://huggingface.co/TelegramMessenger/TinyASR/resolve/92e3cd22052e233b2eec70f91f5fafb6ceda338b/models';

/** TinyASR в WebAssembly: одна сборка на все системы. */
export const ENGINE: Asset = {
  name: 'tinyasr-1aeee83.wasm',
  url: 'https://raw.githubusercontent.com/dkaraush/tinyasr/1aeee83863b9fd795a8b994965d379735dfdab67/web/tinyasr-relaxed.wasm',
  size: 1_082_719,
  sha256: '6e5703984f7df7751ee7a5e937fe02cfc422d8df75a2dde40fbc4f4ad2548e15',
};

export const MODEL: Asset = {
  name: 'en-ru-uk-92e3cd2.tzf.gz',
  url: `${MODELS}/en-ru-uk.tzf.gz`,
  size: 33_400_935,
  sha256: '5215d4e6c90b9c119f1267862d83833ba5b6ea9c28c5df4ebefe4265e26f2f53',
};

/** Отличает речь от тишины. */
export const SILENCE: Asset = {
  name: 'silero-vad-92e3cd2.onnx.gz',
  url: `${MODELS}/silero_vad.onnx.gz`,
  size: 1_936_861,
  sha256: '4f4fd094f7d05a852d037c5c190c91fd2c0b87047f4f788da63ad7322e7fbc13',
};
