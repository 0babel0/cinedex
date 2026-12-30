// A real server on a free port with a temporary database.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server/app.js';

export const INVITE = 'invite-code';

export async function startServer(options = {}) {
  const dir = options.dir || fs.mkdtempSync(path.join(os.tmpdir(), 'cinedex-'));
  const { server, db } = createApp({
    dataDir: dir, publicUrl: 'https://cinedex.example.com', appUrl: 'https://app.example.com/',
    allowedOrigins: ['https://app.example.com'], inviteCode: INVITE, tmdbToken: 'tmdb-token', trustProxy: false, ...options,
  });
  await new Promise((resolve) => server.listen(options.port ?? 0, '127.0.0.1', resolve));
  const { port } = server.address();
  const url = `http://127.0.0.1:${port}`;
  return {
    url, port, dir, db,
    async call(method, route, data, token) {
      const res = await fetch(url + route, { method, headers: token ? { Authorization: `Bearer ${token}` } : {}, body: data === undefined ? undefined : JSON.stringify(data) });
      const text = await res.text();
      return { status: res.status, body: text ? JSON.parse(text) : null };
    },
    async stop({ keep = false } = {}) {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      db.close();
      if (!keep) fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}
