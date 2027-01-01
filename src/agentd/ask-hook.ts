import fs from 'node:fs';
import http from 'node:http';
import type { McpConfig } from '../main/mcp.ts';

/** Хук PermissionRequest локальной сессии: отдаёт запрос Cyborg и ждёт решения; null - решения нет, диалог остаётся терминалу. */
export function askHook(input: string, configFile: string): Promise<string | null> {
  return new Promise((resolve) => {
    const none = (): void => resolve(null);
    try {
      const { url, headers } = (JSON.parse(fs.readFileSync(configFile, 'utf8')) as McpConfig).mcpServers.cyborg;
      const req = http.request(new URL('/ask', url), { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' } }, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => resolve(res.statusCode === 200 ? Buffer.concat(chunks).toString('utf8') : null));
        res.on('error', none);
      });
      req.on('error', none);
      req.end(input);
    } catch {
      none();
    }
  });
}
