/**
 * services/iscBookFigures.js — pictures for ISC science lessons, cut from the open (CC BY 4.0) OpenStax books.
 *
 * CBSE lessons show the NCERT book's own pictures in Learn and on Listen's "See It" board. ICSE has no such book, so
 * for ISC Class 11-12 Physics, Chemistry and Biology the figures come from the OpenStax chapters the lesson's book
 * view already shows (services/iscOpenBooks.js). scripts/isc-open-books.cjs finds each "Figure N.M" with the picture
 * above it, crops it to a JPEG and stores it in the public bucket `isc-books`, with one list per OpenStax chapter:
 *   figures/<book>/ch-NN.json  { book, chapter, credit, figures: [{ file, figure, caption, page }] }
 *   figures/<book>/ch-NN/<N-M>.jpg
 * A topic gets the figures whose captions are about it, each captioned with its CC BY credit.
 *
 * ICSE Class 6-10 (and the few ISC chapters the map leaves out) have no chapter of these books of their own, so a
 * Physics, Chemistry or Biology topic there looks through every figure of the matching book instead, with a stricter
 * test: two words of the topic or its chapter title, weighted by how rare they are in the book's captions.
 */
const path = require('path');
const { chapterBook, publicUrl, filesIn, _data } = require('./iscOpenBooks');

const CACHE_MS = 10 * 60 * 1000;
const manifests = new Map(); // storage path -> { at, value }
const pad = (n) => String(n).padStart(2, '0');

// ── storage layout ────────────────────────────────────────────────────────────

const figureFolder = (bookKey) => `figures/${bookKey}`;
const manifestPath = (bookKey, chapter) => `${figureFolder(bookKey)}/ch-${pad(chapter)}.json`;
const figureFile = (bookKey, chapter, figure) => `${figureFolder(bookKey)}/ch-${pad(chapter)}/${String(figure).replace(/\./g, '-')}.jpg`;

/** The CC BY credit printed under every figure from one book. */
function figureCredit(book) {
  return `${book.publisher} ${book.title}, ${book.licence}`;
}

// ── finding figures in pdftohtml -xml output (used by the script) ─────────────

const num = (s) => Number(s);
const decode = (s) => String(s)
  .replace(/<[^>]+>/g, '')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
  .replace(/&amp;/g, '&')
  .replace(/\s+/g, ' ')
  .trim();
const attr = (tag, name) => (new RegExp(`\\b${name}="([^"]*)"`).exec(tag) || [])[1];

/**
 * Pages of `pdftohtml -xml -zoom 1` output (positions in PDF points):
 * [{ number, width, height, images: [{ top, left, width, height }], texts: [{ top, left, width, height, text }] }]
 */
function parsePdfXml(xml) {
  const pages = [];
  const re = /<page\b([^>]*)>([\s\S]*?)<\/page>/g;
  let m;
  while ((m = re.exec(String(xml || '')))) {
    const head = m[1];
    const body = m[2];
    const page = { number: num(attr(head, 'number')), width: num(attr(head, 'width')), height: num(attr(head, 'height')), images: [], texts: [] };
    for (const im of body.match(/<image\b[^>]*>/g) || []) {
      page.images.push({ top: num(attr(im, 'top')), left: num(attr(im, 'left')), width: num(attr(im, 'width')), height: num(attr(im, 'height')) });
    }
    const tr = /<text\b([^>]*)>([\s\S]*?)<\/text>/g;
    let t;
    while ((t = tr.exec(body))) {
      const text = decode(t[2]);
      if (text) page.texts.push({ top: num(attr(t[1], 'top')), left: num(attr(t[1], 'left')), width: num(attr(t[1], 'width')), height: num(attr(t[1], 'height')), text });
    }
    if (Number.isInteger(page.number)) pages.push(page);
  }
  return pages;
}

const CAPTION = /^(?:figure|fig\.)\s*(\d{1,2})\.(\d{1,3})\b\s*[:.–—-]?\s*(.*)$/i;
const MIN_IMAGE = 40; // points; smaller images are icons and bullets
const MAX_GAP = 80; // the picture must end at most this far above its caption

// First sentence of a caption, at most `max` characters.
function shortCaption(text, max = 170) {
  const s = String(text || '').replace(/\s+/g, ' ').trim();
  const end = /^(.+?[.!?])(?:\s+[A-Z(]|$)/.exec(s);
  const first = end ? end[1] : s;
  return first.length > max ? `${first.slice(0, max - 1).replace(/\s+\S*$/, '')}…` : first;
}

/**
 * Figures on one parsed page: a "Figure N.M" caption line with pictures right above it in the same column.
 * The box is the union of those pictures (a figure may be several panels), padded and kept on the page.
 * @returns {{ figure: string, chapter: number, caption: string, page: number, box: { x, y, w, h } }[]}
 */
function figuresOnPage(page) {
  const out = [];
  const texts = [...(page.texts || [])].sort((a, b) => a.top - b.top || a.left - b.left);
  const images = (page.images || []).filter((i) => i.width >= MIN_IMAGE && i.height >= MIN_IMAGE);
  const captions = texts.filter((t) => CAPTION.test(t.text));
  let above = 0; // top of the area the next figure may use
  for (const c of captions) {
    const [, ch, n, rest] = CAPTION.exec(c.text);
    // The caption's own lines: the ones right below it that start in its column.
    // The rest of the caption's first line may be separate text to the right of the bold "Figure N.M".
    const sameLine = texts.filter((t) => t !== c && Math.abs(t.top - c.top) <= 3 && t.left > c.left && !CAPTION.test(t.text))
      .sort((a, b) => a.left - b.left);
    const lines = [[rest, ...sameLine.map((t) => t.text)].filter(Boolean).join(' ')];
    let last = c;
    let right = Math.max(c.left + c.width, ...sameLine.map((t) => t.left + t.width));
    for (const t of texts) {
      if (lines.length >= 4 || /[.!?]$/.test(lines.join(' ').trim())) break;
      if (t.top <= last.top || t.top > last.top + Math.max(last.height, 8) * 1.8) continue;
      if (t.left < c.left - 6 || t.left > c.left + Math.max(c.width, 120) || CAPTION.test(t.text)) continue;
      lines.push(t.text);
      right = Math.max(right, t.left + t.width);
      last = t;
    }
    const col = { from: c.left - 12, to: Math.max(right, c.left + 120) + 12 };
    const parts = images.filter((i) => i.top >= above - 2 && i.top + i.height <= c.top + 4
      && i.left < col.to && i.left + i.width > col.from);
    above = last.top + last.height;
    if (!parts.length || Math.max(...parts.map((i) => i.top + i.height)) < c.top - MAX_GAP) continue;
    const x0 = Math.max(0, Math.min(...parts.map((i) => i.left)) - 4);
    const y0 = Math.max(0, Math.min(...parts.map((i) => i.top)) - 4);
    const x1 = Math.min(page.width || Infinity, Math.max(...parts.map((i) => i.left + i.width)) + 4);
    const y1 = Math.min(page.height || Infinity, Math.max(...parts.map((i) => i.top + i.height)) + 4);
    if (x1 - x0 < 100 || y1 - y0 < 60) continue;
    const caption = shortCaption(lines.join(' '));
    out.push({ figure: `${Number(ch)}.${Number(n)}`, chapter: Number(ch), caption, page: page.number, box: { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } });
  }
  return out;
}

/** Every figure of one OpenStax chapter in its pages, numbered N.M with N = that chapter, each once. */
function chapterFigures(pages, chapter) {
  const seen = new Set();
  const out = [];
  for (const p of pages) {
    for (const f of figuresOnPage(p)) {
      if (f.chapter !== Number(chapter) || seen.has(f.figure)) continue;
      seen.add(f.figure);
      out.push(f);
    }
  }
  return out;
}

// ── choosing figures for a topic (used by the lesson route) ───────────────────

const STOP = new Set(('the and for with from this that these those into their there which what when where how its are was were has have '
  + 'been being than then them they you your our can will may also each such other some more most many much very only one two '
  + 'figure fig shows shown show image photo credit modification work part parts example examples using used use called '
  + 'structure main type types different common process notice note here see seen right left top bottom shape form forms simple basic '
  + 'study introduction lab preparation factor factors principle condition first second third four five six seven eight nine ten').split(' '));
// Plural, -ing, -ed and a final e are dropped, so "pipes", "pipe" and "piped" are one word.
const stem = (w) => w.replace(/ies$/, 'y').replace(/([^s])s$/, '$1').replace(/(?:ing|ed)$/, '').replace(/e$/, '');
function wordSet(...texts) {
  const out = new Set();
  for (const t of texts) {
    for (const w of String(t || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').split(' ')) {
      if (w.length > 2 && !STOP.has(w)) out.add(stem(w));
    }
  }
  return out;
}

// The lesson's own words: its introduction, what it teaches, its key terms, titles and explanations.
function lessonText(payload) {
  const parts = [payload?.intro, ...(Array.isArray(payload?.body) ? payload.body : []), ...(Array.isArray(payload?.whatYoullLearn) ? payload.whatYoullLearn : [])];
  for (const b of Array.isArray(payload?.blocks) ? payload.blocks : []) {
    if (!b || typeof b !== 'object') continue;
    parts.push(b.title, b.text);
    for (const i of Array.isArray(b.items) ? b.items : []) if (i && typeof i === 'object') parts.push(i.term, i.name);
  }
  return parts.filter((s) => typeof s === 'string').join(' ');
}

/**
 * The figures that fit a topic best, most relevant first: a topic-name word in the caption counts 3, a word of the
 * lesson counts 1; a figure needs 4 to be shown, so a picture is never just a guess.
 */
function pickFigures(figures, topic, payload, max = 3) {
  const topicWords = wordSet(topic);
  const lesson = wordSet(lessonText(payload));
  return (figures || [])
    .map((f, i) => {
      const words = wordSet(f.caption);
      let score = 0;
      for (const w of words) score += topicWords.has(w) ? 3 : lesson.has(w) ? 1 : 0;
      return { f, i, score };
    })
    .filter((x) => x.score >= 4)
    .sort((a, b) => b.score - a.score || a.i - b.i)
    .slice(0, max)
    .map((x) => x.f);
}

/**
 * Figures of a whole book for a topic that has no chapter of it: only a caption sharing at least two words with the
 * topic name or its chapter title counts, each word weighted by how rare it is among the book's captions (a topic
 * word 3, a chapter-title word 2, a lesson word 1), and the total must reach 12.
 */
function pickBookFigures(figures, topic, chapterTitle, payload, max = 3) {
  const list = (figures || []).filter((f) => f && f.caption);
  const df = new Map();
  for (const f of list) for (const w of wordSet(f.caption)) df.set(w, (df.get(w) || 0) + 1);
  const idf = (w) => Math.log(list.length / (1 + (df.get(w) || 0)));
  const topicWords = wordSet(topic);
  const chapterWords = wordSet(chapterTitle);
  const lesson = wordSet(lessonText(payload));
  return list
    .map((f, i) => {
      let score = 0;
      let keys = 0;
      for (const w of wordSet(f.caption)) {
        const k = topicWords.has(w) ? 3 : chapterWords.has(w) ? 2 : 0;
        if (k) keys += 1;
        score += (k || (lesson.has(w) ? 1 : 0)) * idf(w);
      }
      return { f, i, score, keys };
    })
    .filter((x) => x.keys >= 2 && x.score >= 12)
    .sort((a, b) => b.score - a.score || a.i - b.i)
    .slice(0, max)
    .map((x) => x.f);
}

// The open book for a school subject (Physics -> physics), or null.
function bookForSubject(subject) {
  const key = String(subject || '').trim().toLowerCase();
  const book = _data().books[key];
  return book ? { bookKey: key, book } : null;
}

async function manifestFor(bookKey, chapter) {
  const p = manifestPath(bookKey, chapter);
  const hit = manifests.get(p);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;
  let value = null;
  const names = await filesIn(figureFolder(bookKey));
  if (names.has(path.posix.basename(p))) {
    const supabase = require('./supabase');
    const { data: blob, error } = await supabase.storage.from(_data().bucket).download(p);
    if (!error && blob) {
      const parsed = JSON.parse(await blob.text());
      value = Array.isArray(parsed?.figures) ? parsed : null;
    }
  }
  manifests.set(p, { at: Date.now(), value });
  return value;
}

/**
 * Picture blocks for one ISC topic, as the Learn tab draws them ({ type: 'image', url, caption, alt_text }), with the
 * CC BY credit in each caption; [] when the chapter has no open book or no figure fits the topic.
 */
async function figureBlocksFor(grade, subject, chapter, topic, payload, max = 3, chapterTitle = '') {
  if (!publicUrl('x')) return [];
  const found = chapterBook(grade, subject, chapter);
  const whole = found ? null : bookForSubject(subject);
  const source = found || whole;
  if (!source) return [];
  // An ISC chapter reads its own OpenStax chapters; any other topic reads every chapter list stored for the book.
  const chapters = found
    ? found.openstaxChapters
    : [...(await filesIn(figureFolder(whole.bookKey)))].map((n) => /^ch-(\d+)\.json$/.exec(n)).filter(Boolean).map((m) => Number(m[1]));
  const lists = await Promise.all(chapters.map((n) => manifestFor(source.bookKey, n)));
  const all = lists.flatMap((m) => m?.figures || []).filter((f) => f && f.file && f.caption);
  const credit = figureCredit(source.book);
  const picked = found ? pickFigures(all, topic, payload, max) : pickBookFigures(all, topic, chapterTitle, payload, max);
  return picked.map((f) => ({
    type: 'image',
    url: publicUrl(f.file),
    caption: `Figure ${f.figure}: ${f.caption} (${credit})`,
    alt_text: f.caption,
  }));
}

module.exports = {
  figureFolder,
  manifestPath,
  figureFile,
  figureCredit,
  parsePdfXml,
  figuresOnPage,
  chapterFigures,
  shortCaption,
  pickFigures,
  pickBookFigures,
  lessonText,
  figureBlocksFor,
  _manifests: manifests,
};
