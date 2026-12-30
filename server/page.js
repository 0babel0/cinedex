// Public page of a shared list: readable without an account, a TMDB key or Cinedex itself.

import { createHash } from 'node:crypto';

const STYLE = `
:root{color-scheme:dark light;--bg:#0f0d13;--card:#1a1720;--text:#f1edf5;--muted:#a39cae;--accent:#f4b740;--ink:#1a1306}
@media(prefers-color-scheme:light){:root{--bg:#f6f3ee;--card:#fff;--text:#1c1922;--muted:#6c6575;--accent:#b97a06;--ink:#fff}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:16px/1.5 system-ui,sans-serif}
main{max-width:720px;margin:0 auto;padding:32px 16px}h1{margin:0;font-size:1.7rem;line-height:1.2}
p{margin:8px 0}.muted{color:var(--muted)}a{color:inherit}
.open{display:inline-block;margin:16px 0 24px;padding:12px 20px;border-radius:12px;background:var(--accent);color:var(--ink);font-weight:700;text-decoration:none}
ul{list-style:none;margin:0;padding:0;display:grid;grid-template-columns:repeat(auto-fill,minmax(104px,1fr));gap:16px 12px}
li a{display:block;text-decoration:none}.p{display:block;width:100%;aspect-ratio:2/3;border-radius:10px;background:var(--card);object-fit:cover}
b{display:block;margin-top:4px;font-size:.88rem;line-height:1.25}small{color:var(--muted)}footer{margin-top:40px;font-size:.8rem;color:var(--muted)}`;

export const PAGE_CSP = `default-src 'none'; img-src https://image.tmdb.org; style-src 'sha256-${createHash('sha256').update(STYLE).digest('base64')}'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;

const TEXT = {
  fr: { by: 'Une liste de', titles: (n) => `${n} titre${n > 1 ? 's' : ''}`, open: 'Ouvrir dans Cinedex', gone: 'Cette liste n’est plus partagée.', movie: 'Film', tv: 'Série' },
  en: { by: 'A list by', titles: (n) => `${n} title${n > 1 ? 's' : ''}`, open: 'Open in Cinedex', gone: 'This list is no longer shared.', movie: 'Movie', tv: 'TV show' },
};
const pick = (accept) => (/^\s*en/i.test(accept || '') ? 'en' : 'fr');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const image = (path, size) => `https://image.tmdb.org/t/p/${size}${path}`;

function layout(lang, title, head, body) {
  return `<!doctype html>
<html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><meta name="referrer" content="no-referrer"><title>${esc(title)}</title>${head}<style>${STYLE}</style></head>
<body><main>${body}</main></body></html>
`;
}

/** openUrl: address of the list in the app. */
export function listPage(list, openUrl, acceptLanguage) {
  const lang = pick(acceptLanguage);
  const s = TEXT[lang];
  const summary = `${s.by} ${list.owner} · ${s.titles(list.items.length)}`;
  const poster = list.items.find((i) => i.posterPath)?.posterPath;
  const head = [['og:type', 'website'], ['og:site_name', 'Cinedex'], ['og:title', list.name], ['og:description', list.description || summary], poster && ['og:image', image(poster, 'w500')]]
    .filter(Boolean).map(([k, v]) => `<meta property="${k}" content="${esc(v)}">`).join('');
  const rows = list.items.map((i) => {
    const [type, id] = i.id.split(':');
    return `<li><a href="https://www.themoviedb.org/${type}/${id}" rel="noopener noreferrer">${i.posterPath
      ? `<img class="p" loading="lazy" alt="" src="${esc(image(i.posterPath, 'w342'))}">` : '<span class="p"></span>'}<b>${esc(i.title)}</b><small>${[s[type], i.year].filter(Boolean).join(' · ')}</small></a></li>`;
  }).join('');
  return layout(lang, `${list.name} · Cinedex`, head, `<h1>${esc(list.name)}</h1><p class="muted">${esc(summary)}</p>
${list.description ? `<p>${esc(list.description)}</p>` : ''}<a class="open" href="${esc(openUrl)}">${s.open}</a><ul>${rows}</ul>
<footer>This product uses the TMDB API but is not endorsed or certified by TMDB.</footer>`);
}

export function gonePage(acceptLanguage) {
  const lang = pick(acceptLanguage);
  return layout(lang, 'Cinedex', '', `<h1>Cinedex</h1><p class="muted">${TEXT[lang].gone}</p>`);
}
