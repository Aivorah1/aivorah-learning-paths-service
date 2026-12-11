// Copies the questions printed at the end of every NCERT chapter (Grades 1-12) into chapter_exercises (aivorah-db 0035),
// keeping the book's headings, numbering, options and sub-parts. One Gemini call per chapter reads the chapter PDF itself
// (page images, so Hindi/Urdu books work too). For English-script books every question is checked against the PDF's
// text: a chapter is published only when (nearly) all of it is found there; otherwise it is saved as 'needs_review'.
// Output: out/chapter-exercises/<pdf>.json (resumable) and, with --write, the chapter_exercises table.
//
// Usage:
//   node scripts/build-chapter-exercises.cjs [--env-file ../wt-pts-lp/.env] [--grades 10] [--subjects Science] [--books jesc1] [--pdfs jesc108,gegp101]
//        [--limit 3] [--write] [--draft] [--redo] [--text]
//   node scripts/build-chapter-exercises.cjs --set-status published --books jesc1   (after reviewing a draft pilot)
// --draft saves every chapter as 'draft' (students do not see it). --redo rebuilds chapters already in the table.
// Needs GEMINI_API_KEY (or ~/.config/aivorah/gemini_keys.txt, one key per line) and pdftotext (poppler-utils).
// --text: no Gemini; sends only the exercise pages of the PDF's text layer to Groq (GROQ_API_KEY; models in
// TEXT_MODELS). English-script books only; others are skipped and left for the PDF mode.
// --all-questions (text mode): copy every question set in the chapter (e.g. after each reading in the new English
// readers), part by part; also used automatically when the end of the chapter has no exercise block.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const dotenv = require('dotenv');
const { parseJsonLoose } = require('./lib/jsonRepair.cjs');

const arg = (n) => { const i = process.argv.indexOf(n); return i > -1 ? process.argv[i + 1] : null; };
const list = (n, fn = (x) => x) => (arg(n) ? arg(n).split(',').map((x) => fn(x.trim())).filter((x) => x !== '' && x !== 0) : null);
const ENV_FILE = arg('--env-file');
if (ENV_FILE) {
  const e = dotenv.parse(fs.readFileSync(path.resolve(ENV_FILE)));
  process.env.SUPABASE_URL ||= e.SUPABASE_URL;
  process.env.SUPABASE_SERVICE_KEY ||= e.SUPABASE_SERVICE_KEY || e.SUPABASE_SERVICE_ROLE_KEY;
  process.env.GEMINI_API_KEY ||= e.GEMINI_API_KEY || '';
  process.env.GROQ_API_KEY ||= e.GROQ_API_KEY || '';
}
require('dotenv').config();
const { normalizeExercises, verifyAgainstBook, decideStatus, isLatinBook } = require('../services/chapterExercises/shape');
const { regionText, chapterParts, buildTextPrompt, lastQuestionNumber, buildContinuePrompt, mergeSections } = require('../services/chapterExercises/textRegion');
const { chapterList, buildExtractPrompt, toRow } = require('../services/chapterExercises/extract');

const ROOT = path.join(__dirname, '..');
const CACHE = process.env.NCERT_CHAPTER_CACHE || os.tmpdir();
const OUT = path.join(ROOT, 'out', 'chapter-exercises');
const WRITE = process.argv.includes('--write');
const DRAFT = process.argv.includes('--draft');
const REDO = process.argv.includes('--redo');
const TEXT = process.argv.includes('--text');
// Copy every question set in the chapter, not only the end-of-chapter block (text mode).
const ALL_QUESTIONS = process.argv.includes('--all-questions');
const LIMIT = Number(arg('--limit') || 0);
const SET_STATUS = arg('--set-status');
const FILTER = {
  grades: list('--grades', Number),
  subjects: list('--subjects', (s) => s.toLowerCase()),
  books: list('--books', (s) => s.toLowerCase()),
  // Single chapters by file name (jesc108 or jesc108.pdf), e.g. the ones still without questions.
  pdfs: list('--pdfs', (s) => s.toLowerCase()),
};
const BOOKS_URL = 'https://aivorah-auth-service-g27s.onrender.com/data/ncert_books/';
const NCERT_URL = 'https://ncert.nic.in/textbook/pdf/';
const MODELS = ['gemini-3-flash-preview', 'gemini-flash-lite-latest'];
fs.mkdirSync(OUT, { recursive: true });

const keyFile = path.join(os.homedir(), '.config', 'aivorah', 'gemini_keys.txt');
const loadKeys = () => [...new Set([process.env.GEMINI_API_KEY, ...(fs.existsSync(keyFile) ? fs.readFileSync(keyFile, 'utf8').split(/\r?\n/) : [])]
  .map((k) => (k || '').trim()).filter(Boolean))];
const restedUntil = {};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function pdfFor(u) {
  const p = path.join(CACHE, u.pdf);
  if (fs.existsSync(p) && fs.statSync(p).size > 1000) return p;
  const urls = [u.bookPath && BOOKS_URL + u.bookPath, NCERT_URL + u.pdf].filter(Boolean);
  for (let i = 0; i < 3; i += 1) {
    for (const url of urls) {
      try {
        const r = await fetch(url, { signal: AbortSignal.timeout(180000) });
        if (r.ok) { fs.writeFileSync(p, Buffer.from(await r.arrayBuffer())); if (fs.statSync(p).size > 1000) return p; }
      } catch { /* next source / retry */ }
    }
    await sleep(3000 * (i + 1));
  }
  return null;
}

async function gemini(pdfB64, text) {
  let lastErr = '';
  for (let round = 0; round < 6; round += 1) {
    const keys = loadKeys();
    if (!keys.length) throw new Error('no Gemini key: set GEMINI_API_KEY or ~/.config/aivorah/gemini_keys.txt');
    for (const model of MODELS) {
      for (let k = 0; k < keys.length; k += 1) {
        const slot = `${keys[k].slice(-6)}|${model}`;
        if ((restedUntil[slot] || 0) > Date.now()) continue;
        const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
          method: 'POST',
          headers: { 'x-goog-api-key': keys[k], 'Content-Type': 'application/json' },
          body: JSON.stringify({ contents: [{ parts: [{ inline_data: { mime_type: 'application/pdf', data: pdfB64 } }, { text }] }], generationConfig: { responseMimeType: 'application/json', temperature: 0, maxOutputTokens: 40000 } }),
          signal: AbortSignal.timeout(420000),
        }).catch((e) => ({ ok: false, status: 0, json: async () => ({ error: { message: e.message } }) }));
        const j = await r.json().catch(() => ({}));
        if (r.ok) return { model, key: k, text: j.candidates?.[0]?.content?.parts?.map((p) => p.text).join('') || '' };
        const msg = j.error?.message || '';
        lastErr = `key${k} ${model} ${r.status} ${msg.slice(0, 90)}`;
        if (r.status === 429) restedUntil[slot] = Date.now() + (/per.?day|daily|PerDay/i.test(msg) ? 6 * 3600e3 : 65e3);
        else if (r.status >= 500 || r.status === 0) await sleep(5000);
        else if (r.status === 400) throw new Error(lastErr);
      }
    }
    await sleep(20000);
  }
  throw new Error(`Gemini unavailable (${lastErr})`);
}

// A cut-off or malformed JSON reply is asked for again (up to 3 tries).
async function extract(pdfB64, text) {
  let last;
  for (let i = 0; i < 3; i += 1) {
    const r = await gemini(pdfB64, text);
    try { return { ...r, parsed: parseJsonLoose(r.text) }; } catch (e) { last = e; }
  }
  throw last;
}

// Text mode calls Groq directly: low reasoning effort and an explicit answer budget, because free-tier keys allow
// ~8k tokens a minute for prompt + answer together. Models are tried in order; a rate limit waits for the reset.
// Only the large model by default: smaller ones left questions out. A rate limit waits for the reset instead.
const TEXT_MODELS = (process.env.TEXT_MODELS || 'openai/gpt-oss-120b').split(',').map((m) => m.trim()).filter(Boolean);
const textRested = {};
async function groqText(prompt) {
  if (!process.env.GROQ_API_KEY) throw new Error('no GROQ_API_KEY for --text mode');
  let lastErr = '';
  // Models that refused this prompt as too large: skipped for this prompt only (other chapters still use them).
  const tooBig = new Set();
  for (let round = 0; round < 8; round += 1) {
    for (const model of TEXT_MODELS) {
      if (tooBig.has(model) || (textRested[model] || 0) > Date.now()) continue;
      const body = { model, messages: [{ role: 'user', content: prompt }], temperature: 0, response_format: { type: 'json_object' }, max_completion_tokens: 3800 };
      if (/gpt-oss/.test(model)) body.reasoning_effort = 'low';
      const r = await fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.GROQ_API_KEY}` },
        body: JSON.stringify(body), signal: AbortSignal.timeout(180000),
      }).catch((e) => ({ ok: false, status: 0, headers: new Map(), json: async () => ({ error: { message: e.message } }) }));
      const j = await r.json().catch(() => ({}));
      if (r.ok) return { model, text: j.choices?.[0]?.message?.content || '', finish: j.choices?.[0]?.finish_reason };
      const msg = j.error?.message || '';
      lastErr = `${model} ${r.status} ${msg.slice(0, 120)}`;
      if (r.status === 429) {
        const daily = /per day|TPD|RPD/i.test(msg);
        // Every text model has hit its daily limit: stop the run (a re-run continues where it stopped).
        if (daily && TEXT_MODELS.every((m) => m === model || (textRested[m] || 0) > Date.now() + 1800e3)) throw new Error(`Groq daily limit reached (${model})`);
        const secs = Number((msg.match(/try again in (?:(\d+)m)?([\d.]+)s/) || []).slice(1).reduce((a, x, i) => a + (Number(x) || 0) * (i === 0 ? 60 : 1), 0)) || 20;
        textRested[model] = Date.now() + (daily ? 3600e3 : (secs + 1) * 1000);
      } else if (r.status === 413 || r.status === 400) {
        tooBig.add(model);
        if (tooBig.size === TEXT_MODELS.length) throw new Error(`chapter too large for Groq (${lastErr}); needs PDF mode`);
      }
      else await sleep(3000);
    }
    const wait = Math.min(...TEXT_MODELS.map((m) => textRested[m] || 0)) - Date.now();
    await sleep(Math.min(Math.max(wait, 2000), 120000));
  }
  throw new Error(`Groq unavailable (${lastErr})`);
}

// Text mode: the exercise pages' text to Groq. If the copy stops before the last printed question number, ask for
// the rest (up to 3 more calls). A malformed reply is asked for again.
const askText = async (prompt) => {
  let last;
  for (let i = 0; i < 3; i += 1) {
    const r = await groqText(prompt);
    try { return { ...r, parsed: parseJsonLoose(r.text) }; } catch (e) { last = e; }
  }
  throw last;
};

// Whole-chapter mode (--all-questions, or when the end of the chapter has no exercise block): every question set the
// chapter prints, e.g. after each reading in the new English readers. The chapter is copied part by part (each part
// fits Groq's per-minute budget); a part whose answer was cut off is asked to continue.
// Small parts: a chapter part full of questions needs a long answer, and prompt + answer must fit ~8k tokens a minute.
const WHOLE_PART_CHARS = 5000;
async function extractWholeChapter(u, bookText, pages) {
  let sections = [];
  const models = new Set();
  for (const part of chapterParts(bookText, WHOLE_PART_CHARS)) {
    const base = buildTextPrompt(u, pages, part, { scope: 'all' });
    let got = await askText(base);
    models.add(got.model);
    let copied = normalizeExercises(got.parsed);
    for (let i = 0; i < 2 && got.finish === 'length' && copied.questionCount; i += 1) {
      got = await askText(buildContinuePrompt(base, copied));
      models.add(got.model);
      copied = normalizeExercises({ sections: mergeSections(copied.sections, normalizeExercises(got.parsed).sections) });
    }
    sections = mergeSections(sections, copied.sections);
  }
  return { model: `groq:${[...models].join('+')}:all`, key: 0, parsed: { sections } };
}

async function extractFromText(u, bookText, pages) {
  const region = regionText(bookText);
  const base = buildTextPrompt(u, pages, region);
  const expected = lastQuestionNumber(region.text);
  const ask = askText;
  const first = await ask(base);
  let copied = normalizeExercises(first.parsed);
  const models = new Set([first.model]);
  const maxNo = (c) => Math.max(0, ...c.sections.flatMap((s) => s.questions.map((q) => Number(q.number) || 0)));
  for (let i = 0; i < 3 && copied.sections.length && maxNo(copied) < expected; i += 1) {
    const more = await ask(buildContinuePrompt(base, copied));
    models.add(more.model);
    const extra = normalizeExercises(more.parsed);
    if (!extra.questionCount) break;
    copied = normalizeExercises({ sections: mergeSections(copied.sections, extra.sections) });
  }
  return { model: `groq:${[...models].join('+')}`, key: 0, parsed: { sections: copied.sections }, region };
}

async function save(row) {
  const supabase = require('../services/supabase');
  const { error } = await supabase.from('chapter_exercises').upsert(row, { onConflict: 'pdf_file' });
  if (error) throw new Error(`save failed: ${error.message}`);
}

async function setStatus(status) {
  if (!['draft', 'needs_review', 'published'].includes(status)) throw new Error(`unknown status ${status}`);
  if (!FILTER.books && !FILTER.grades && !FILTER.pdfs) throw new Error('--set-status needs --books, --grades or --pdfs');
  const pdfs = chapterList(ROOT, FILTER).map((u) => u.pdf);
  const { data, error } = await require('../services/supabase').from('chapter_exercises')
    .update({ status, updated_at: new Date().toISOString() }).in('pdf_file', pdfs).gt('question_count', 0).select('pdf_file');
  if (error) throw new Error(error.message);
  console.log(`${(data || []).length} chapters set to ${status}`);
}

async function build() {
  let units = chapterList(ROOT, FILTER);
  if (WRITE && !REDO) {
    // In batches: ~1,500 file names in one filter make the request URL too long.
    const saved = new Set();
    const pdfs = units.map((u) => u.pdf);
    for (let i = 0; i < pdfs.length; i += 150) {
      const { data, error } = await require('../services/supabase').from('chapter_exercises').select('pdf_file').in('pdf_file', pdfs.slice(i, i + 150));
      if (error) throw new Error(`saved-chapters lookup failed: ${error.message}`);
      for (const r of data || []) saved.add(r.pdf_file);
    }
    units = units.filter((u) => !saved.has(u.pdf));
  }
  console.log(`chapters: ${units.length}; mode: ${TEXT ? 'text (Groq)' : `pdf (Gemini keys: ${loadKeys().length})`}; write: ${WRITE}; draft: ${DRAFT}`);
  const totals = { built: 0, published: 0, needs_review: 0, draft: 0, none: 0, failed: 0 };
  let n = 0;
  for (const u of units) {
    if (LIMIT && n >= LIMIT) break;
    const done = path.join(OUT, `${u.pdf}.json`);
    if (fs.existsSync(done) && !REDO) {
      const d = JSON.parse(fs.readFileSync(done, 'utf8'));
      if (WRITE && !d.saved && d.row.question_count) {
        const row = { ...d.row, status: DRAFT ? 'draft' : d.row.status };
        try { await save(row); d.saved = true; fs.writeFileSync(done, JSON.stringify(d, null, 1)); } catch (e) { console.log(`${u.pdf}: ${e.message}`); }
      }
      continue;
    }
    n += 1;
    const tag = `G${u.grade} ${u.subject} ${u.code} ch${u.chapterNo}`;
    const p = await pdfFor(u);
    if (!p) { console.log(`${tag} ${u.pdf}: PDF missing`); totals.failed += 1; continue; }
    const bookText = spawnSync('pdftotext', ['-enc', 'UTF-8', p, '-'], { encoding: 'utf8', maxBuffer: 1 << 27 }).stdout || '';
    const pages = Math.max(1, bookText.split('\f').length - 1);
    if (TEXT && !isLatinBook(bookText)) {
      const why = bookText.replace(/\s+/g, '').length < 500 ? 'no text layer (image-only PDF)' : 'text layer not English script';
      console.log(`${tag}: skipped (${why}; needs PDF mode)`);
      totals.skipped = (totals.skipped || 0) + 1;
      continue;
    }
    try {
      const t0 = Date.now();
      let got;
      if (TEXT && ALL_QUESTIONS) got = await extractWholeChapter(u, bookText, pages);
      else if (TEXT) {
        got = await extractFromText(u, bookText, pages);
        // Nothing at the end of the chapter: the book prints its questions inside the chapter (e.g. after each reading).
        if (!normalizeExercises(got.parsed).questionCount) got = await extractWholeChapter(u, bookText, pages);
      }
      else {
        const b64 = fs.readFileSync(p).toString('base64');
        if (b64.length > 19e6) { console.log(`${tag}: skipped (PDF too large for one call)`); totals.failed += 1; continue; }
        got = await extract(b64, buildExtractPrompt(u, pages));
      }
      const { model, key, parsed } = got;
      const normalized = normalizeExercises(parsed);
      const verification = verifyAgainstBook(normalized.sections, bookText);
      const status = decideStatus(verification, { draft: DRAFT });
      const row = toRow(u, normalized, verification, status, model);
      const rec = { unit: u, row, saved: false };
      if (!normalized.questionCount) totals.none += 1;
      else {
        totals.built += 1;
        totals[status] += 1;
        if (WRITE) { try { await save(row); rec.saved = true; } catch (e) { console.log(`${tag}: ${e.message}`); } }
      }
      fs.writeFileSync(done, JSON.stringify(rec, null, 1));
      const check = verification.script === 'latin' ? `${verification.matched}/${verification.total} found in book text` : 'not English script, needs review';
      console.log(`${tag} ${u.chapterTitle.slice(0, 30)} [${model} k${key} ${Math.round((Date.now() - t0) / 1000)}s]: ${normalized.sections.length} sections, ${normalized.questionCount} questions, ${check} -> ${normalized.questionCount ? status : 'nothing to save'}${rec.saved ? ', saved' : ''}${verification.unmatched?.length ? ` | not found: ${verification.unmatched.slice(0, 5).join(' ')}` : ''}`);
    } catch (e) {
      totals.failed += 1;
      console.log(`${tag} ${u.pdf}: FAILED ${String(e.message).slice(0, 160)}`);
      if (/daily limit reached/.test(e.message)) { console.log('Stopping: Groq daily limit reached. Run again later to continue.'); break; }
      if (/unavailable/.test(e.message)) await sleep(60000);
    }
  }
  console.log(`DONE: ${JSON.stringify(totals)}`);
}

(SET_STATUS ? setStatus(SET_STATUS) : build()).catch((e) => { console.error(e.message); process.exit(1); });
