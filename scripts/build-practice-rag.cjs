// Builds every chapter's practice into the RAG (Qdrant aivorah_chapter_practice_v1, services/chapterPractice):
//   CBSE  — one Gemini call reads the chapter PDF (or, when it cannot be downloaded, the chapter text in the
//           CBSE RAG) and returns the question bank (copied as printed), the worked
//           examples (illustrations), FAQs and the assessment rubric.
//   ICSE  — the question bank and illustrations are already there (built from the ICSE material without AI);
//           one Gemini call per chapter writes its FAQs and rubric from the material.
// A chapter is skipped once its rubric is built, so a re-run continues where the last one stopped.
//
// Usage:
//   node scripts/build-practice-rag.cjs [--curriculum cbse|icse|both] [--grades 9,10] [--books jesc1] [--limit 5] [--redo]
// Needs GEMINI_API_KEY (or ~/.config/aivorah/gemini_keys.txt), QDRANT_URL, QDRANT_API_KEY.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
require('dotenv').config();
const { parseJsonLoose } = require('./lib/jsonRepair.cjs');
const { chapterList } = require('../services/chapterExercises/extract');
const P = require('../services/chapterPractice/shape');

const arg = (n) => { const i = process.argv.indexOf(n); return i > -1 ? process.argv[i + 1] : null; };
const list = (n, fn = (x) => x) => (arg(n) ? arg(n).split(',').map((x) => fn(x.trim())).filter((x) => x !== '' && x !== 0) : null);
const CURRICULUM = (arg('--curriculum') || 'both').toLowerCase();
const GRADES = list('--grades', Number);
const BOOKS = list('--books', (s) => s.toLowerCase());
const LIMIT = Number(arg('--limit') || 0);
const REDO = process.argv.includes('--redo');
const ROOT = path.join(__dirname, '..');
const CACHE = process.env.NCERT_CHAPTER_CACHE || os.tmpdir();
const BOOKS_URL = 'https://aivorah-auth-service-g27s.onrender.com/data/ncert_books/';
const NCERT_URL = 'https://ncert.nic.in/textbook/pdf/';
const MODELS = ['gemini-3-flash-preview', 'gemini-flash-lite-latest'];
// The same point ids the ICSE loader used (uuid v5 of "<chapter key>|<kind>|...") so a rebuild replaces, never duplicates.
const NS = '3b1f6c2e-8a4d-4e7b-9c10-5d2a7e9f1b33';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function uuid5(name) {
  const ns = Buffer.from(NS.replace(/-/g, ''), 'hex');
  const h = crypto.createHash('sha1').update(Buffer.concat([ns, Buffer.from(name, 'utf8')])).digest();
  h[6] = (h[6] & 0x0f) | 0x50;
  h[8] = (h[8] & 0x3f) | 0x80;
  const x = h.subarray(0, 16).toString('hex');
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20, 32)}`;
}

// ── Gemini (same key rotation and rests as build-chapter-exercises.cjs) ─────────────
const keyFile = path.join(os.homedir(), '.config', 'aivorah', 'gemini_keys.txt');
const loadKeys = () => [...new Set([process.env.GEMINI_API_KEY, ...(fs.existsSync(keyFile) ? fs.readFileSync(keyFile, 'utf8').split(/\r?\n/) : [])]
  .map((k) => (k || '').trim()).filter(Boolean))];
const restedUntil = {};
async function gemini(text, pdfB64) {
  let lastErr = '';
  for (let round = 0; round < 6; round += 1) {
    const keys = loadKeys();
    if (!keys.length) throw new Error('no Gemini key: set GEMINI_API_KEY');
    for (const model of MODELS) {
      for (let k = 0; k < keys.length; k += 1) {
        const slot = `${keys[k].slice(-6)}|${model}`;
        if ((restedUntil[slot] || 0) > Date.now()) continue;
        const parts = pdfB64 ? [{ inline_data: { mime_type: 'application/pdf', data: pdfB64 } }, { text }] : [{ text }];
        const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
          method: 'POST',
          headers: { 'x-goog-api-key': keys[k], 'Content-Type': 'application/json' },
          body: JSON.stringify({ contents: [{ parts }], generationConfig: { responseMimeType: 'application/json', temperature: 0.2, maxOutputTokens: 40000 } }),
          signal: AbortSignal.timeout(420000),
        }).catch((e) => ({ ok: false, status: 0, json: async () => ({ error: { message: e.message } }) }));
        const j = await r.json().catch(() => ({}));
        if (r.ok) return { model, text: j.candidates?.[0]?.content?.parts?.map((p) => p.text).join('') || '' };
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
async function ask(text, pdfB64) {
  let last;
  for (let i = 0; i < 3; i += 1) {
    const r = await gemini(text, pdfB64);
    try { return { ...r, parsed: parseJsonLoose(r.text) }; } catch (e) { last = e; }
  }
  throw last;
}

// A real PDF, not an error page: ncert.nic.in answers a missing file with "200 OK" and an HTML page.
const isPdf = (buf) => buf.length > 1000 && buf.subarray(0, 5).toString('latin1') === '%PDF-';

async function pdfFor(u) {
  const p = path.join(CACHE, u.pdf);
  if (fs.existsSync(p) && isPdf(fs.readFileSync(p))) return p;
  const urls = [u.bookPath && BOOKS_URL + u.bookPath, NCERT_URL + u.pdf].filter(Boolean);
  for (let i = 0; i < 3; i += 1) {
    for (const url of urls) {
      try {
        const r = await fetch(url, { signal: AbortSignal.timeout(180000) });
        const buf = r.ok ? Buffer.from(await r.arrayBuffer()) : null;
        if (buf && isPdf(buf)) { fs.writeFileSync(p, buf); return p; }
      } catch { /* next source / retry */ }
    }
    await sleep(3000 * (i + 1));
  }
  return null;
}

// The chapter's text as stored in the CBSE RAG (aivorah_curriculum_chunks_v1): chunks whose "source" is
// ".../<chapter pdf>". Used when the PDF cannot be downloaded — books missing from storage, NCERT refusing
// GitHub's servers, and the CBSE-published books (Applied Maths, Legal Studies, Entrepreneurship) NCERT
// does not host. One scroll per grade + subject, kept for the rest of the run.
const CHUNKS = 'aivorah_curriculum_chunks_v1';
const _subjectText = new Map();
async function chapterText(client, u) {
  const id = `${u.grade}|${u.subject}`;
  if (!_subjectText.has(id)) {
    const byPdf = new Map();
    let offset;
    do {
      const r = await client.scroll(CHUNKS, {
        limit: 250, with_payload: ['source', 'content'], with_vector: false, offset,
        filter: { must: [{ key: 'grade', match: { value: Number(u.grade) } }, { key: 'subject', match: { value: u.subject } }] },
      });
      for (const pt of r.points) {
        const file = String(pt.payload?.source || '').split('/').pop().toLowerCase();
        const text = String(pt.payload?.content || '').trim();
        if (!file.endsWith('.pdf') || !text) continue;
        if (!byPdf.has(file)) byPdf.set(file, []);
        byPdf.get(file).push(text);
      }
      offset = r.next_page_offset;
    } while (offset);
    _subjectText.set(id, byPdf);
  }
  return [...new Set(_subjectText.get(id).get(u.pdf) || [])];
}

// ── RAG ─────────────────────────────────────────────────────────────────────────────
let _embed;
async function embed(texts) {
  if (!_embed) {
    const { pipeline } = await import('@xenova/transformers');
    _embed = await pipeline('feature-extraction', 'Xenova/all-MiniLM-L6-v2');
  }
  const out = [];
  for (const t of texts) {
    const v = await _embed(String(t).slice(0, 2000) || ' ', { pooling: 'mean', normalize: true });
    out.push(Array.from(v.data));
  }
  return out;
}

async function ensureCollection(client) {
  const { exists } = await client.collectionExists(P.COLLECTION);
  if (exists) return;
  await client.createCollection(P.COLLECTION, { vectors: { size: 384, distance: 'Cosine' }, on_disk_payload: true });
  for (const [field, schema] of [['chapter_key', 'keyword'], ['kind', 'keyword'], ['curriculum', 'keyword'], ['subject', 'keyword'], ['grade', 'integer']]) {
    await client.createPayloadIndex(P.COLLECTION, { field_name: field, field_schema: schema, wait: true });
  }
}

// Chapters whose rubric is already written (criteria present): done.
async function builtKeys(client, keys) {
  const done = new Set();
  for (let i = 0; i < keys.length; i += 200) {
    let offset;
    do {
      const res = await client.scroll(P.COLLECTION, {
        limit: 500, offset, with_payload: ['chapter_key', 'data'], with_vector: false,
        filter: { must: [{ key: 'kind', match: { value: 'rubric' } }, { key: 'chapter_key', match: { any: keys.slice(i, i + 200) } }] },
      });
      for (const p of res.points) if (p.payload?.data?.criteria?.length) done.add(p.payload.chapter_key);
      offset = res.next_page_offset;
    } while (offset);
  }
  return done;
}

async function write(client, points) {
  const vectors = await embed(points.map((p) => p.text));
  for (let i = 0; i < points.length; i += 64) {
    await client.upsert(P.COLLECTION, {
      wait: true,
      points: points.slice(i, i + 64).map((p, j) => ({ id: uuid5(p.id), vector: vectors[i + j], payload: p.payload })),
    });
  }
}

// ── Chapters ────────────────────────────────────────────────────────────────────────
function cbseUnits() {
  return chapterList(ROOT, { grades: GRADES, books: BOOKS }).map((u) => ({ ...u, key: u.pdf, curriculum: 'CBSE' }));
}
function icseUnits() {
  const books = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'icse-books.json'), 'utf8'));
  const out = [];
  for (const [g, subjects] of Object.entries(books)) {
    if (GRADES && !GRADES.includes(Number(g))) continue;
    for (const [subject, b] of Object.entries(subjects)) {
      for (const ch of b.chapters) {
        out.push({ curriculum: 'ICSE', grade: Number(g), subject, material: b.material, topics: ch.topics,
          chapterNo: ch.chapter, chapterTitle: ch.title, book: 'Aivorah ICSE study material', key: P.icseChapterKey(g, subject, ch.chapter) });
      }
    }
  }
  return out;
}

async function buildCbse(client, u) {
  const p = await pdfFor(u);
  let from = 'PDF';
  let prompt;
  let b64;
  if (p) {
    const text = spawnSync('pdftotext', ['-enc', 'UTF-8', p, '-'], { encoding: 'utf8', maxBuffer: 1 << 27 }).stdout || '';
    const pages = Math.max(1, text.split('\f').length - 1);
    b64 = fs.readFileSync(p).toString('base64');
    if (b64.length > 19e6) return 'PDF too large for one call';
    prompt = P.buildPdfPrompt(u, pages);
  } else {
    const pieces = await chapterText(client, u);
    if (!pieces.length) return 'PDF missing, and no chapter text in the RAG';
    from = `RAG text (${pieces.length} pieces)`;
    prompt = P.buildTextPrompt(u, pieces);
  }
  const { model, parsed } = await ask(prompt, b64);
  const practice = P.normalizePractice(parsed);
  await client.delete(P.COLLECTION, { wait: true, filter: { must: [{ key: 'chapter_key', match: { value: u.key } }] } });
  await write(client, P.toPoints(u, u.key, practice));
  return `${model} from ${from}: ${practice.questionBank.questionCount} questions, ${practice.illustrations.length} examples, ${practice.faqs.length} FAQs, rubric ${practice.rubric ? 'yes' : 'no'}`;
}

async function buildIcse(client, u) {
  const { boardChapterMaterial } = require('../services/qdrant');
  const material = await boardChapterMaterial(`Grade ${u.grade}`, u.material, u.topics);
  if (!material.length) return 'no material';
  const { model, parsed } = await ask(P.buildExtrasPrompt(u, material));
  const faqs = P.cleanFaqs(parsed?.faqs);
  const rubric = P.cleanRubric(parsed?.rubric);
  const questionCount = material.filter((m) => m.type === 'exercise').length;
  const base = { chapter_key: u.key, curriculum: 'ICSE', grade: u.grade, subject: u.subject, chapter_no: u.chapterNo,
    chapter_title: u.chapterTitle, book: u.book, source: 'icse_material' };
  await write(client, [
    ...faqs.map((x, i) => ({ id: `${u.key}|f|${i}`, text: `${x.question} ${x.answer}`, payload: { ...base, kind: 'faq', order: i, data: x } })),
    { id: `${u.key}|r`, text: `Assessment rubric: ${u.chapterTitle}`,
      payload: { ...base, kind: 'rubric', order: 0, data: rubric || { criteria: [], byType: {} }, question_count: questionCount } },
  ]);
  return `${model}: ${faqs.length} FAQs, rubric ${rubric ? 'yes' : 'no'}`;
}

async function main() {
  const { QdrantClient } = require('@qdrant/js-client-rest');
  const client = new QdrantClient({ url: process.env.QDRANT_URL, apiKey: process.env.QDRANT_API_KEY, checkCompatibility: false });
  await ensureCollection(client);
  let units = [
    ...(CURRICULUM !== 'icse' ? cbseUnits() : []),
    ...(CURRICULUM !== 'cbse' && !BOOKS ? icseUnits() : []),
  ];
  if (!REDO) {
    const done = await builtKeys(client, units.map((u) => u.key));
    units = units.filter((u) => !done.has(u.key));
  }
  if (LIMIT) units = units.slice(0, LIMIT);
  console.log(`chapters to build: ${units.length} (curriculum ${CURRICULUM}, Gemini keys ${loadKeys().length})`);
  const totals = { built: 0, failed: 0 };
  for (const u of units) {
    const tag = `${u.curriculum} G${u.grade} ${u.subject} ch${u.chapterNo} ${String(u.chapterTitle).slice(0, 30)}`;
    try {
      const t0 = Date.now();
      const note = u.curriculum === 'ICSE' ? await buildIcse(client, u) : await buildCbse(client, u);
      totals.built += 1;
      console.log(`${tag} [${Math.round((Date.now() - t0) / 1000)}s]: ${note}`);
    } catch (e) {
      totals.failed += 1;
      console.log(`${tag}: FAILED ${e.message}`);
      if (/no Gemini key|daily/i.test(e.message)) break;
    }
  }
  console.log(`done: ${totals.built} built, ${totals.failed} failed`);
}

if (require.main === module) main().catch((e) => { console.error(e); process.exit(1); });
module.exports = { isPdf, pdfFor, chapterText };
