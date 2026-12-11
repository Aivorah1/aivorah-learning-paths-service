/**
 * services/iscOpenBooks.js — open (CC BY 4.0) textbook chapters for ISC science.
 *
 * ICSE/ISC has no free official textbook. For ISC Class 11-12 Physics, Chemistry and Biology the lesson's book view
 * shows the matching chapters of the first-edition OpenStax books (CC BY 4.0, so they may be shown with credit), one
 * PDF per ISC chapter in the public Supabase Storage bucket `isc-books` (built by scripts/isc-open-books.cjs).
 * data/isc-open-books.json says which OpenStax chapters teach each ISC chapter. A chapter is offered only once its
 * PDF is actually in the bucket, so the app never links to a missing file.
 */
const fs = require('fs');
const path = require('path');

const FILE = path.resolve(__dirname, '..', 'data', 'isc-open-books.json');
const LIST_CACHE_MS = 10 * 60 * 1000;
let _data = null;
const listed = new Map(); // folder -> { at, names:Set }

function data() {
  if (!_data) _data = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  return _data;
}

const gradeKey = (grade) => String(String(grade || '').match(/(\d+)/)?.[1] || '');
const pad = (n) => String(n).padStart(2, '0');

/** Storage path of one ISC chapter's PDF: grade11/physics/chapter-05.pdf */
function chapterPath(grade, subject, chapter) {
  return `grade${gradeKey(grade)}/${String(subject).trim().toLowerCase().replace(/[^a-z0-9]+/g, '-')}/chapter-${pad(chapter)}.pdf`;
}

/**
 * The open book for one ISC chapter, from the map alone (no storage check):
 * { book, bookKey, openstaxChapters, path, title } or null when the subject/chapter has none.
 */
function chapterBook(grade, subject, chapter) {
  const d = data();
  const bySubject = d.isc[gradeKey(grade)] || {};
  const name = Object.keys(bySubject).find((s) => s.toLowerCase() === String(subject || '').trim().toLowerCase());
  const entry = name ? bySubject[name] : null;
  const nums = entry?.chapters?.[String(chapter)];
  if (!entry || !Array.isArray(nums) || !nums.length) return null;
  const book = d.books[entry.book];
  return {
    book,
    bookKey: entry.book,
    openstaxChapters: nums,
    path: chapterPath(grade, name, chapter),
    // Shown as the book's name in the app; it is also the credit CC BY asks for.
    title: `${book.publisher} ${book.title}, ch. ${nums.join(', ')} · ${book.licence} · free at openstax.org`,
    // The full credit CC BY asks for: who made it, the licence, and that it was changed (chapters cut out).
    credit: `Chapter${nums.length > 1 ? 's' : ''} ${nums.join(', ')} of ${book.title} by ${book.authors}, ${book.publisher}, `
      + `licensed under ${book.licence}. Excerpted and compressed by Aivorah. Free at openstax.org.`,
    creditUrl: book.sourceUrl,
    licenceUrl: book.licenceUrl,
  };
}

/** Every ISC chapter the map covers: [{ grade, subject, chapter, ...chapterBook }]. */
function allChapterBooks() {
  const out = [];
  for (const [g, subjects] of Object.entries(data().isc)) {
    for (const [subject, entry] of Object.entries(subjects)) {
      for (const chapter of Object.keys(entry.chapters)) {
        out.push({ grade: `Grade ${g}`, subject, chapter: Number(chapter), ...chapterBook(g, subject, chapter) });
      }
    }
  }
  return out;
}

function publicUrl(filePath) {
  const base = String(process.env.SUPABASE_URL || '').replace(/\s+/g, '').replace(/\/+$/, '');
  return base ? `${base}/storage/v1/object/public/${data().bucket}/${filePath}` : null;
}

// Names of the files already in one bucket folder, cached for a few minutes.
async function filesIn(folder) {
  const hit = listed.get(folder);
  if (hit && Date.now() - hit.at < LIST_CACHE_MS) return hit.names;
  const supabase = require('./supabase');
  const { data: rows, error } = await supabase.storage.from(data().bucket).list(folder, { limit: 1000 });
  const names = new Set(error ? [] : (rows || []).map((r) => r.name));
  listed.set(folder, { at: Date.now(), names });
  return names;
}

/**
 * The book view for one ICSE/ISC chapter: { bookUrl, bookTitle, bookCredit, bookCreditUrl, bookLicenceUrl } when its open-book PDF is in storage, else null
 * (the caller keeps the ICSE study book).
 */
async function openBookFor(grade, subject, chapter) {
  const found = chapterBook(grade, subject, chapter);
  if (!found) return null;
  const url = publicUrl(found.path);
  if (!url) return null;
  const folder = path.posix.dirname(found.path);
  const names = await filesIn(folder);
  if (!names.has(path.posix.basename(found.path))) return null;
  return { bookUrl: url, bookTitle: found.title, bookCredit: found.credit, bookCreditUrl: found.creditUrl, bookLicenceUrl: found.licenceUrl };
}

// ── PDF helpers for scripts/isc-open-books.cjs ────────────────────────────────

const norm = (s) => String(s || '').toLowerCase().replace(/[’']/g, "'").replace(/[^a-z0-9']+/g, ' ').trim();

/** Bookmarks in document order, with their depth: [{ title, page, depth }]. */
function flattenOutlines(outlines) {
  const flat = [];
  const walk = (items, depth) => {
    for (const o of Array.isArray(items) ? items : []) {
      const page = Number(o.destpageposfrom1);
      if (String(o.title || '').trim() && Number.isInteger(page) && page > 0) flat.push({ title: String(o.title).trim(), page, depth });
      walk(o.kids, depth + 1);
    }
  };
  walk(outlines, 0);
  return flat;
}

// "Chapter 1. Essential Ideas", "1 | Kinematics", "1 Essential Ideas" -> { number: 1, rest: 'Essential Ideas' };
// a section ("1.2 Atoms") -> { section: true }; no number -> { rest: title }.
function splitNumber(title) {
  if (/^(?:chapter\s+)?\d{1,2}\.\d/i.test(title)) return { section: true };
  const m = /^(?:chapter\s+)?(\d{1,2})(?:[\s.:|–-]+|$)(.*)$/i.exec(title);
  return m ? { number: Number(m[1]), rest: m[2].trim() } : { rest: title };
}

/**
 * Finds each expected chapter's pages in a PDF's bookmarks (qpdf --json=2 outlines), by its title: the shallowest
 * bookmark whose title (after any "Chapter N" / "N." prefix, which must then be N) starts with the expected title.
 * Sections ("1.2 …") and bare "Chapter N" entries (answer keys) never match. A chapter runs to the page before the
 * next bookmark at its own level or above (the next chapter, unit or appendix), else to the last page.
 * @param {Record<string,string>} expected chapter number -> start of its title
 * @returns {Map<number, { title: string, from: number, to: number }>} only the chapters found
 */
function findChapters(outlines, pageCount, expected) {
  const flat = flattenOutlines(outlines);
  const found = new Map();
  for (const [key, want] of Object.entries(expected || {})) {
    const n = Number(key);
    let best = -1;
    flat.forEach((o, i) => {
      const t = splitNumber(o.title);
      if (t.section || (t.number !== undefined && t.number !== n) || !titleMatches(t.rest, want)) return;
      if (best === -1 || o.depth < flat[best].depth) best = i;
    });
    if (best === -1) continue;
    const o = flat[best];
    const next = flat.slice(best + 1).find((t) => t.depth <= o.depth && t.page > o.page);
    found.set(n, { title: splitNumber(o.title).rest, from: o.page, to: next ? next.page - 1 : pageCount });
  }
  return found;
}

/** Problems with found chapters: missing ones, and chapters whose pages are out of order. */
function chapterProblems(found, expected) {
  const out = [];
  const nums = Object.keys(expected || {}).map(Number).sort((a, b) => a - b);
  for (const n of nums) if (!found.has(n)) out.push(`ch. ${n} "${expected[n]}" not found in the bookmarks`);
  const have = nums.filter((n) => found.has(n));
  have.forEach((n, i) => {
    const r = found.get(n);
    if (r.to < r.from) out.push(`ch. ${n}: empty page range ${r.from}-${r.to}`);
    if (i && found.get(have[i - 1]).from >= r.from) out.push(`ch. ${n} starts (page ${r.from}) before ch. ${have[i - 1]} ends`);
  });
  return out;
}

/** True when a bookmark title is the chapter we expect (the map's title is its start). */
function titleMatches(bookmarkTitle, expected) {
  const got = norm(bookmarkTitle);
  const want = norm(expected);
  return !!want && got.startsWith(want);
}

module.exports = {
  chapterPath, chapterBook, allChapterBooks, publicUrl, filesIn, openBookFor, findChapters, chapterProblems, flattenOutlines, titleMatches,
  _data: data, _listed: listed,
};
