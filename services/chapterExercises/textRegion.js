// Text mode for scripts/build-chapter-exercises.cjs (--text): instead of sending the whole chapter PDF to a vision
// model, pick the pages of the PDF's text layer that hold the chapter's exercises and ask a text model (e.g. Groq)
// to copy them. Only for books whose text layer is readable (English-script books); Hindi/Urdu books in legacy fonts
// still need the PDF mode.
const { buildExtractPrompt } = require('./extract');

// Headings that start an end-of-chapter exercise block in NCERT books (old and new editions). "QUESTIONS" alone is
// weak: Science books also print short in-text "Questions" boxes between sections, so it is only a fallback.
const END_HEADING = /^\s*(EXERCISES?|Exercises?|Questions and Exercises|Let us reflect|Let us discuss|Think and answer|Think about it|Keep the curiosity alive|Let(?:'|’)s (?:reflect|discuss|recall)|Figure it Out|Let us write|Reading is fun|Working with the (?:text|poem)|Thinking about the (?:text|poem)|Talking about the (?:text|poem)|Projects? and Activities|Let us do|Revise, Reflect,? Refine|Let us enhance our learning|Points to ponder|Check your progress|Test yourself)\b/m;
const WEAK_HEADING = /^\s*(QUESTIONS|Questions)\s*$/m;
// Numbered exercise sets placed after sections (Maths): "EXERCISE 1.1", "Exercise 2.3".
const NUMBERED_SET = /^\s*EXERCISE\s+\d+\.\d+\s*$/im;
// Kept small: free-tier text models allow ~8k tokens a minute for prompt + answer together.
const MAX_CHARS = 12000;
const TAIL_PAGES = 3;

const pagesOf = (bookText) => {
  const pages = String(bookText || '').split('\f');
  if (pages.length > 1 && !pages[pages.length - 1].trim()) pages.pop();
  return pages;
};

// The first page in the second half of the chapter with an end-of-chapter heading, and where on the page it starts
// (text before it is the end of the chapter's last section).
function endBlockStart(pages) {
  const half = Math.floor(pages.length / 2);
  for (const re of [END_HEADING, WEAK_HEADING]) {
    const i = pages.findIndex((p, k) => k >= half && re.test(p));
    if (i > -1) return { page: i, offset: pages[i].search(re) };
  }
  return null;
}

// Indices (0-based) of the pages to send: every page with a numbered exercise set (and the page after it), and from
// the end-of-chapter heading to the end. Without any heading: the last pages.
function exercisePages(pages) {
  const n = pages.length;
  const keep = new Set();
  pages.forEach((p, i) => { if (NUMBERED_SET.test(p)) { keep.add(i); if (i + 1 < n) keep.add(i + 1); } });
  const start = endBlockStart(pages);
  if (start) for (let i = start.page; i < n; i += 1) keep.add(i);
  if (!keep.size) for (let i = Math.max(0, n - TAIL_PAGES); i < n; i += 1) keep.add(i);
  return [...keep].sort((a, b) => a - b);
}

// The selected pages with their PDF page numbers, trimmed to MAX_CHARS from the end of the chapter backwards.
function regionText(bookText) {
  const pages = pagesOf(bookText);
  const idx = exercisePages(pages);
  const start = endBlockStart(pages);
  const pageText = (i) => (start && i === start.page && !NUMBERED_SET.test(pages[i]) ? pages[i].slice(start.offset) : pages[i]);
  const parts = idx.map((i) => `[Page ${i + 1}]\n${pageText(i).replace(/\n{3,}/g, '\n\n').trim()}`);
  let text = parts.join('\n\n');
  let truncated = false;
  while (text.length > MAX_CHARS && parts.length > 1) { parts.shift(); text = parts.join('\n\n'); truncated = true; }
  if (text.length > MAX_CHARS) { text = text.slice(-MAX_CHARS); truncated = true; }
  return { text, pages: idx.map((i) => i + 1), truncated };
}

// Whole-chapter mode: the chapter's pages in order, grouped into parts of at most maxChars (a page longer than that
// is its own part). Each part is copied on its own and the results joined.
function chapterParts(bookText, maxChars = MAX_CHARS) {
  const pages = pagesOf(bookText);
  const parts = [];
  let cur = { pages: [], text: '' };
  pages.forEach((p, i) => {
    const block = `[Page ${i + 1}]\n${p.replace(/\n{3,}/g, '\n\n').trim()}`;
    if (cur.pages.length && cur.text.length + block.length + 2 > maxChars) { parts.push(cur); cur = { pages: [], text: '' }; }
    cur.pages.push(i + 1);
    cur.text = cur.text ? `${cur.text}\n\n${block}` : block;
  });
  if (cur.pages.length) parts.push(cur);
  return parts.map((x) => ({ text: x.text.slice(0, maxChars * 1.5), pages: x.pages, truncated: false }));
}

function buildTextPrompt(u, totalPages, region, { scope = 'end' } = {}) {
  const pdfPrompt = buildExtractPrompt(u, totalPages, { scope })
    .replace(/^The attached PDF is/, 'Below is the text layer of')
    .replace('"page": the PDF page the question is on (first attached page = 1).', '"page": the number in the [Page N] marker above the question.');
  return `${pdfPrompt}

The text was extracted from the PDF, so lines may be run together or broken, and running headers/footers (book name, chapter name, page numbers, "Reprint 2026-27") appear between pages: leave those out, and rebuild each question exactly as printed. Only these pages are included: ${region.pages.join(', ')}.

TEXT:
${region.text}`;
}

// Highest question number printed in the text ("12. Write ..."), to tell whether a copy stopped early.
function lastQuestionNumber(text) {
  let max = 0;
  for (const m of String(text || '').matchAll(/(?:^|[\s.?)])(\d{1,2})\.\s+(?=[A-Z(‘'"“])/g)) {
    const n = Number(m[1]);
    if (n <= max + 3) max = Math.max(max, n); // ignore stray numbers far ahead (page numbers, years)
  }
  return max;
}

function buildContinuePrompt(basePrompt, copied) {
  const last = copied.sections[copied.sections.length - 1];
  const lastQ = last?.questions[last.questions.length - 1];
  return `${basePrompt}

You already copied everything up to and including question ${lastQ?.number} of the section "${last?.heading}". Copy ONLY what comes after it (the rest of that section, then any later sections), in the same JSON format. Repeat the section heading for the rest of that section.`;
}

// Joins a continuation reply onto what was already copied (same heading = same section).
function mergeSections(a, b) {
  const out = a.map((s) => ({ ...s, questions: [...s.questions] }));
  for (const s of b) {
    const last = out[out.length - 1];
    if (last && last.heading.trim().toLowerCase() === s.heading.trim().toLowerCase()) {
      const seen = new Set(last.questions.map((q) => q.number));
      last.questions.push(...s.questions.filter((q) => !seen.has(q.number)));
    } else out.push(s);
  }
  return out;
}

module.exports = {
  exercisePages, regionText, chapterParts, buildTextPrompt, lastQuestionNumber, buildContinuePrompt, mergeSections,
  endBlockStart, pagesOf, END_HEADING, NUMBERED_SET, MAX_CHARS,
};
