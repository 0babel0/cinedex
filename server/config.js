// Settings, read from the environment (see .env.example).

const env = (name, fallback = '') => (process.env[name] ?? '').trim() || fallback;
const base = (url) => url.replace(/\/+$/, '');

export function readConfig() {
  const appUrl = env('APP_URL', 'https://0babel0.github.io/cinedex/');
  const config = {
    port: Number(env('PORT', '8080')),
    dataDir: env('DATA_DIR', './data'),
    publicUrl: base(env('PUBLIC_URL')),
    appUrl,
    allowedOrigins: [new URL(appUrl).origin, ...env('ALLOWED_ORIGINS').split(',').map((o) => base(o.trim())).filter(Boolean)],
    inviteCode: env('INVITE_CODE'),
    tmdbToken: env('TMDB_TOKEN'),
    trustProxy: env('TRUST_PROXY') === 'true',
  };
  if (!/^https?:\/\/[^/]+/.test(config.publicUrl)) throw new Error('PUBLIC_URL is required, e.g. https://cinedex.example.com');
  return config;
}
