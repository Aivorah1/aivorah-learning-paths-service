// End-of-chapter textbook exercises: the shape stored in chapter_exercises.sections (aivorah-db 0035),
// cleaning of what the extraction model returns, the check against the book's own text, and lookups.
// Pure functions only, so the build script, the routes and the tests share them.

const QUESTION_TYPES = ['mcq', 'true_false', 'fill_blank', 'match', 'short', 'long', 'activity'];
// Whole-chapter copies of the new readers have many small question sets (two readings x several tasks).
const MAX_SECTIONS = 60;
const MAX_QUESTIONS = 80;
const MAX_ITEMS = 30;
const MAX_TEXT = 3000;
// Share of a question's consecutive word pairs that must appear in the book text for it to count as copied from
// the book. Pairs, not single words: a reworded question reuses the chapter's words but not its word order.
const COPY_MATCH = 0.75;
// Share of questions that must pass that check before a chapter is published without review.
const PUBLISH_MATCH = 0.9;

const str = (v, max = MAX_TEXT) => (typeof v === 'string' ? v.replace(/\r\n?/g, '\n').replace(/[ \t]+/g, ' ').trim().slice(0, max) : '');
const pageOf = (v) => (Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : null);

function labelled(list) {
  return (Array.isArray(list) ? list : []).slice(0, MAX_ITEMS)
    .map((x) => (typeof x === 'string' ? { label: '', text: str(x) } : { label: str(x?.label, 12), text: str(x?.text) }))
    .filter((x) => x.text);
}

function table(t) {
  if (!t || typeof t !== 'object') return null;
  const headers = (Array.isArray(t.headers) ? t.headers : []).slice(0, 8).map((h) => str(h, 200));
  const rows = (Array.isArray(t.rows) ? t.rows : []).slice(0, MAX_ITEMS)
    .filter(Array.isArray).map((r) => r.slice(0, 8).map((c) => str(c, 500)));
  return rows.length ? { headers, rows } : null;
}

function cleanQuestion(q, i) {
  const text = str(q?.text);
  const parts = labelled(q?.parts);
  if (!text && !parts.length) return null;
  const options = labelled(q?.options);
  let type = QUESTION_TYPES.includes(q?.type) ? q.type : 'short';
  if (type === 'mcq' && options.length < 2) type = 'short';
  const out = { number: str(q?.number, 12) || String(i + 1), text, type };
  if (options.length) out.options = options;
  if (parts.length) out.parts = parts;
  const tb = table(q?.table);
  if (tb) out.table = tb;
  const page = pageOf(q?.page);
  if (page) out.page = page;
  if (q?.hasFigure === true) out.hasFigure = true;
  return out;
}

const plainNo = (q) => (/^\d+$/.test(q?.number || '') ? Number(q.number) : null);

// A list split at a page break comes back as two sections (often headed by the page's running header, e.g.
// "Exploration|Grade 9"). When a section's numbering simply continues the previous one, it is the same list.
function joinContinued(out, s) {
  const prev = out[out.length - 1];
  const last = prev ? plainNo(prev.questions[prev.questions.length - 1]) : null;
  const first = plainNo(s.questions[0]);
  if (prev && last !== null && first === last + 1) prev.questions.push(...s.questions);
  else out.push(s);
  return out;
}

// Model output -> the stored shape. Drops empty sections and questions; never invents content.
function normalizeExercises(parsed) {
  const raw = Array.isArray(parsed?.sections) ? parsed.sections : [];
  const sections = raw.slice(0, MAX_SECTIONS).map((s) => {
    const questions = (Array.isArray(s?.questions) ? s.questions : []).slice(0, MAX_QUESTIONS).map(cleanQuestion).filter(Boolean);
    if (!questions.length) return null;
    const out = { heading: str(s?.heading, 200) || 'Exercises', questions };
    const instructions = str(s?.instructions, 1000);
    if (instructions) out.instructions = instructions;
    const page = pageOf(s?.page) || questions.find((q) => q.page)?.page;
    if (page) out.page = page;
    return out;
  }).filter(Boolean).reduce(joinContinued, []);
  const pages = sections.flatMap((s) => [s.page, ...s.questions.map((q) => q.page)]).filter(Boolean);
  return {
    sections,
    questionCount: sections.reduce((n, s) => n + s.questions.length, 0),
    pageFrom: pages.length ? Math.min(...pages) : null,
    pageTo: pages.length ? Math.max(...pages) : null,
  };
}

// Latin-script words of 3+ letters, lower case. Devanagari/Urdu books are not checked word by word (their
// PDF text layer is often in legacy font encodings), so for them the check reports script 'other'.
const words = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, ' ').split(' ').filter((w) => w.length > 2);

function isLatinBook(bookText) {
  const w = String(bookText || '').toLowerCase().split(/\s+/).filter(Boolean);
  return w.length > 50 && (String(bookText).match(/\b(the|and|of|is|to|in)\b/gi) || []).length / w.length > 0.02;
}

const pairs = (w) => w.slice(1).map((x, i) => `${w[i]} ${x}`);

function copiedFromBook(q, hay) {
  // Each printed piece separately, so pairs never span from the question into its options.
  const pieces = [q.text, ...(q.parts || []).map((p) => p.text), ...(q.options || []).map((o) => o.text)].map(words);
  const all = pieces.flatMap(pairs);
  if (!all.length) return pieces.flat().every((x) => hay.words.has(x)); // one-word pieces or symbols only
  return all.filter((x) => hay.pairs.has(x)).length / all.length >= COPY_MATCH;
}

function verifyAgainstBook(sections, bookText) {
  const total = sections.reduce((n, s) => n + s.questions.length, 0);
  if (!isLatinBook(bookText)) return { script: 'other', matched: null, total, unmatched: [] };
  const bw = words(bookText);
  const hay = { words: new Set(bw), pairs: new Set(pairs(bw)) };
  const unmatched = [];
  sections.forEach((s, si) => s.questions.forEach((q) => { if (!copiedFromBook(q, hay)) unmatched.push(questionKey(si, q.number)); }));
  return { script: 'latin', matched: total - unmatched.length, total, unmatched, numberingGaps: numberingGaps(sections) };
}

// Sections whose plain numbers (1, 2, 3 ...) do not start at 1 or skip a number: the copy probably left questions out.
// Unnumbered items and labels like "Q3" or "A" are ignored.
function numberingGaps(sections) {
  const gaps = [];
  sections.forEach((s, si) => {
    const nums = s.questions.map((q) => q.number).filter((n) => /^\d+$/.test(n)).map(Number);
    if (!nums.length) return;
    const ok = nums[0] === 1 && nums.every((n, i) => i === 0 || n === nums[i - 1] + 1);
    if (!ok) gaps.push(si);
  });
  return gaps;
}

// 'published' only when the copy was checked against the book text and (nearly) all of it was found there.
function decideStatus(verification, { draft = false } = {}) {
  if (draft) return 'draft';
  const { script, matched, total, numberingGaps: gaps = [] } = verification || {};
  if (script === 'latin' && total > 0 && matched / total >= PUBLISH_MATCH && !gaps.length) return 'published';
  return 'needs_review';
}

const questionKey = (sectionIndex, number, part) => `${sectionIndex}:${number}${part ? part.replace(/\s+/g, '') : ''}`;

// "0:3" -> question 3 of section 0; "0:3(b)" -> part (b) of it.
function findQuestion(sections, key) {
  const m = /^(\d+):(.+)$/.exec(String(key || ''));
  if (!m) return null;
  const section = (sections || [])[Number(m[1])];
  if (!section) return null;
  for (const q of section.questions) {
    if (questionKey(Number(m[1]), q.number) === key) return { section, question: q, part: null };
    const part = (q.parts || []).find((p) => p.label && questionKey(Number(m[1]), q.number, p.label) === key);
    if (part) return { section, question: q, part };
  }
  return null;
}

module.exports = {
  QUESTION_TYPES, COPY_MATCH, PUBLISH_MATCH,
  normalizeExercises, verifyAgainstBook, decideStatus, numberingGaps, questionKey, findQuestion, isLatinBook,
};
