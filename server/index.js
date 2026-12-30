// Entry point: starts the server and the daily backup.

import { readConfig } from './config.js';
import { createApp } from './app.js';
import { backup } from './db.js';

const config = readConfig();
const { server, db } = createApp(config);

const runBackup = () => { try { backup(db, config.dataDir); } catch (err) { console.error('Backup failed:', err); } };
runBackup();
setInterval(runBackup, 3600e3).unref(); // does something once a day

server.listen(config.port, () => {
  console.log(`Cinedex server listening on port ${config.port}`);
  if (!config.inviteCode) console.log('INVITE_CODE is empty: nobody can create an account.');
  if (!config.tmdbToken) console.log('TMDB_TOKEN is empty: members need their own TMDB key.');
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    server.close(() => { db.close(); process.exit(0); });
    server.closeIdleConnections();
    setTimeout(() => process.exit(0), 5000).unref();
  });
}
