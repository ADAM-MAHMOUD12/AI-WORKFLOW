import { readFile, writeFile } from "node:fs/promises";
const root = new URL("../node_modules/openfilm/", import.meta.url);

async function replaceOnce(path, before, after) {
  const file = new URL(path, root);
  const source = await readFile(file, "utf8");
  if (source.includes(after)) return;
  const occurrences = source.split(before).length - 1;
  if (occurrences !== 1) {
    throw new Error(`Expected one OpenFilm patch target in ${path}; found ${occurrences}.`);
  }
  await writeFile(file, source.replace(before, after), "utf8");
}

await replaceOnce(
  "studio/server/server.mjs",
  "editor.listen(port, '127.0.0.1',",
  "editor.listen(port, process.env.OPENFILM_HOST || '127.0.0.1',",
);
await replaceOnce(
  "studio/server/server.mjs",
  "origin = `http://127.0.0.1:${address.port}`;",
  "origin = `http://${process.env.OPENFILM_ADVERTISED_HOST || '127.0.0.1'}:${address.port}`;",
);
await replaceOnce(
  "studio/server/pages.mjs",
  "const names = ['127.0.0.1', 'localhost', '[::1]'];",
  "const advertised = process.env.OPENFILM_ADVERTISED_HOST?.toLowerCase();\n  const names = ['127.0.0.1', 'localhost', '[::1]', ...(advertised ? [advertised] : [])];",
);
await replaceOnce(
  "studio/server/pages.mjs",
  "server.listen(port, '127.0.0.1',",
  "server.listen(port, process.env.OPENFILM_HOST || '127.0.0.1',",
);
await replaceOnce(
  "studio/server/pages.mjs",
  "const origin = `http://localhost:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;",
  "const origin = `http://${process.env.OPENFILM_ADVERTISED_HOST || 'localhost'}:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;",
);
await replaceOnce(
  "src/timeline.mjs",
  "const ready = (a) => Promise.resolve(typeof a.ready === 'function' ? a.ready() : a.ready);",
  `const ready = async (film, doc) => {
  await Promise.resolve(typeof film.ready === 'function' ? film.ready() : film.ready);
  if (doc.readyState !== 'complete') {
    await new Promise((resolve) => doc.defaultView.addEventListener('load', resolve, { once: true }));
  }
};`,
);
await replaceOnce(
  "src/timeline.mjs",
  "await ready(win.film);",
  "await ready(win.film, win.document);",
);
await replaceOnce(
  "src/film-doc.mjs",
  "const TRACK_FLAGS = ['hidden', 'muted', 'locked'];",
  `const TRACK_FLAGS = ['hidden', 'muted', 'locked'];
/** Layout-only HTML wrappers often emitted around OpenFilm tracks by web-oriented generators. */
const TRANSPARENT_WRAPPERS = new Set(['div', 'main', 'article', 'figure', 'header', 'footer', 'nav', 'aside']);`,
);
await replaceOnce(
  "src/film-doc.mjs",
  `    if (m.type === 'comment') { pending.push(m); continue; }
    if (m.type === 'text') {`,
  `    if (m.type === 'comment') { pending.push(m); continue; }
    if ((m.type === 'open' || m.type === 'close') && TRANSPARENT_WRAPPERS.has(m.name)) continue;
    if (m.type === 'text') {`,
);
await replaceOnce(
  "src/host.mjs",
  "import { DEFAULT_STAGE, FILM_FILE, readFilmFile } from './film-doc.mjs';",
  "import { DEFAULT_STAGE, FILM_FILE, filmHtml, readFilmFile } from './film-doc.mjs';",
);
await replaceOnce(
  "src/host.mjs",
  `      const html = readFileSync(file, 'utf8');
      /* the film itself: played by the timeline, and the host's driving of it (\`timelineInject\`) put in */
      const film = rel === \`/\${FILM_FILE}\` || rel.endsWith(\`/\${FILM_FILE}\`);
      const start = film ? timelineInject + filmStart(readFilmFile(html).doc?.stage ?? DEFAULT_STAGE) : inject;
      res.writeHead(200, headers).end(injectFirst(film ? holdPages(html) : html, start));`,
  `      const html = readFileSync(file, 'utf8');
      /* the film itself: played by the timeline, and the host's driving of it (\`timelineInject\`) put in */
      const film = rel === \`/\${FILM_FILE}\` || rel.endsWith(\`/\${FILM_FILE}\`);
      const parsed = film ? readFilmFile(html) : null;
      const playable = parsed?.doc ? filmHtml(parsed.doc, html) : html;
      const start = film ? timelineInject + filmStart(parsed?.doc?.stage ?? DEFAULT_STAGE) : inject;
      res.writeHead(200, headers).end(injectFirst(film ? holdPages(playable) : html, start));`,
);

const productFile = new URL("product.json", root);
const product = JSON.parse(await readFile(productFile, "utf8"));
if (Object.hasOwn(product, "desktop")) {
  delete product.desktop;
  await writeFile(productFile, `${JSON.stringify(product, null, 2)}\n`, "utf8");
}

const htmlFile = new URL("studio/ui/dist/index.html", root);
let html = await readFile(htmlFile, "utf8");
html = html.replace("<title>OpenFilm Studio</title>", "<title>OPENFILM-AI TASKFLOW EDITION</title>");
html = html.replace('aria-label%3D%22OpenFilm%22', 'aria-label%3D%22OPENFILM-AI%20TASKFLOW%20EDITION%22');
html = html.replace("%3Ctitle%3EOpenFilm%3C%2Ftitle%3E", "%3Ctitle%3EOPENFILM-AI%20TASKFLOW%20EDITION%3C%2Ftitle%3E");
await writeFile(htmlFile, html, "utf8");

const { readFilmFile, filmHtml: normalizeFilmHtml } = await import(
  new URL("../node_modules/openfilm/src/film-doc.mjs", import.meta.url)
);
const compatibilityFixture = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=1920, height=1080"><style>body{display:flex}.film-container{width:1280px}iframe{transform:scale(.6)}</style></head><body><main><section><iframe src="scene-01.html#t=0,5"></iframe></section></main><div class="film-container"></div></body></html>`;
const parsedFixture = readFilmFile(compatibilityFixture);
if (!parsedFixture.doc) {
  throw new Error(`OpenFilm wrapper compatibility check failed: ${parsedFixture.problems.join("; ")}`);
}
const normalizedFixture = normalizeFilmHtml(parsedFixture.doc, compatibilityFixture);
if (/<(?:main|div)\b/i.test(normalizedFixture) || !/<section\b[^>]*>[\s\S]*?<iframe\b/i.test(normalizedFixture)) {
  throw new Error("OpenFilm wrapper compatibility check failed to preserve and normalize its timeline.");
}
