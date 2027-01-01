import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { TelegramError } from '../src/main/telegram/api';
import { splitPlain, splitText, tailOf, toHtml } from '../src/main/telegram/text';
import { bound, settle } from './telegram-rig';

describe('Markdown в разметку Telegram (FR-23009)', () => {
  it('код, жирный, курсив, ссылки, заголовки, списки; прочее экранировано', () => {
    assert.equal(toHtml('# Итог\n- **a** и `x<y`\n[t](https://e.x/?a=1&b=2) 1 < 2'), '<b>Итог</b>\n• <b>a</b> и <code>x&lt;y</code>\n<a href="https://e.x/?a=1&amp;b=2">t</a> 1 &lt; 2');
    assert.equal(toHtml('```ts\nif (a < b) **c**\n```'), '<pre><code class="language-ts">if (a &lt; b) **c**</code></pre>');
    assert.equal(toHtml('> цитата\n> ещё'), '<blockquote>цитата\nещё</blockquote>');
    assert.match(toHtml('| a | b |\n|---|---|\n| 1 | 2 |'), /^<pre>\| a \| b \|/);
    assert.equal(toHtml('snake_case_name и 2*3*4'), 'snake_case_name и 2*3*4');
    assert.equal(toHtml('[x](javascript:alert(1))'), '[x](javascript:alert(1))');
  });
});

describe('разбиение (FR-23009)', () => {
  it('по абзацам; блок кода, который помещается, не рвётся', () => {
    const code = `\`\`\`js\n${'x = 1;\n'.repeat(20)}\`\`\``;
    const parts = splitText(`${'а'.repeat(150)}\n\n${code}\n\nконец`, 250);
    assert.ok(parts.every((p) => p.length <= 250));
    assert.ok(parts.some((p) => p.includes(code)));
    assert.deepEqual(splitText('раз\n\nдва', 100), ['раз\n\nдва']);
  });

  it('длинный блок кода делится с разметкой в каждой части, длинная строка - без разрыва символа', () => {
    const parts = splitText(`\`\`\`js\n${'строка кода\n'.repeat(50)}\`\`\``, 200);
    assert.ok(parts.length > 2);
    for (const p of parts) assert.ok(p.startsWith('```js\n') && p.endsWith('\n```') && p.length <= 200, p);
    assert.ok(splitText('😀'.repeat(100), 51).every((p) => !/\uFFFD/.test(Buffer.from(p).toString())));
  });

  it('ограда длиннее сообщения: деление конечно, текст не потерян', () => {
    const parts = splitText(`${'`'.repeat(5000)}\n${'я'.repeat(9000)}`);
    assert.ok(parts.every((p) => p.length <= 4096));
    assert.equal(parts.join('').match(/я/g)?.length, 9000);
  });

  it('без разметки: знаки и пустые строки на месте, символ не рвётся', () => {
    const text = `${'строка\n\n'.repeat(40)}\`\`\`sh скрытое\n${'😀'.repeat(200)}`;
    const parts = splitPlain(text, 101);
    assert.ok(parts.every((p) => p.length <= 101 && !/\uFFFD/.test(Buffer.from(p).toString())));
    assert.equal(parts.join('').replace(/\n/g, ''), text.replace(/\n/g, ''));
    assert.deepEqual(splitPlain('раз\n\nдва'), ['раз\n\nдва']);
    assert.deepEqual(splitPlain(''), []);
  });

  it('конец ответа: целиком, если короткий; внутри блока кода разметка восстановлена', () => {
    assert.deepEqual(tailOf('коротко'), { text: 'коротко', cut: false });
    const tail = tailOf(`текст\n\n\`\`\`\n${'код\n'.repeat(300)}\`\`\``, 100);
    assert.equal(tail.cut, true);
    assert.match(tail.text, /^…\n```\nкод/);
    assert.ok(!tailOf('```\na\n```\n\n' + 'слово '.repeat(50), 60).text.includes('```'));
  });
});

describe('доставка длинного текста', () => {
  const full = async (t: Parameters<typeof bound>[0], text: string) => {
    const rig = await bound(t);
    rig.sessions.add(1, { lastAnswer: text });
    rig.event('session:waiting', { id: 1, reason: 'Ход завершён' });
    await settle();
    rig.tg.messages.clear();
    const notice = { id: 0, thread: rig.tg.threadOf('CC1'), text: '', html: true, rows: [] };
    const data = rig.tg.calls.findLast((c) => c.method === 'sendMessage')?.params.reply_markup.inline_keyboard[0][0].callback_data;
    rig.tg.pressData(data, notice);
    await settle(200);
    return rig;
  };

  it('до пяти сообщений - подряд, больше - одним файлом', async (t) => {
    const some = await full(t, 'абзац текста\n\n'.repeat(800));
    assert.ok(some.tg.messages.size > 1 && some.tg.messages.size <= 5);
    const many = await full(t, 'абзац текста\n\n'.repeat(3000));
    assert.equal(many.tg.messages.size, 0);
    assert.deepEqual(many.tg.files.map((f) => f.name), ['CC1.md']);
  });

  it('разметку Telegram не принял - уходит простой текст', async (t) => {
    const rig = await bound(t);
    rig.tg.intercept = (method, params) => {
      if (method === 'sendMessage' && params.parse_mode) throw new TelegramError(400, "Bad Request: can't parse entities");
    };
    rig.sessions.add(1, { lastAnswer: 'ответ **жирный**' });
    rig.event('session:waiting', { id: 1, reason: 'Ход завершён' });
    await settle();
    assert.equal(rig.tg.all(), 'Ход завершён\n\nответ **жирный**');
  });
});
