/**
 * isc-open-books.cjs — builds the ISC (Class 11-12) science chapter PDFs from the open OpenStax books and stores
 * them in the public Supabase Storage bucket `isc-books`, where the lesson's book view finds them
 * (services/iscOpenBooks.js). Runs in GitHub Actions (.github/workflows/isc-open-books.yml); needs qpdf and
 * ghostscript on the PATH.
 *
 * For each book in data/isc-open-books.json:
 *   1. checks with OpenStax's own API that the book is still "Creative Commons Attribution License" (CC BY) — a
 *      non-commercial book is refused;
 *   2. downloads the book PDF from OpenStax;
 *   3. reads its chapter bookmarks and checks every chapter the map uses has the title the map expects;
 *   4. for every ISC chapter, joins its OpenStax chapters into one PDF and shrinks it (ghostscript /ebook);
 *   5. with --write, uploads it to isc-books/<gradeNN>/<subject>/chapter-NN.pdf.
 *
 * Usage:
 *   node scripts/isc-open-books.cjs                 check only: download, verify, build, upload nothing
 *   node scripts/isc-open-books.cjs --write         build and upload
 *   node scripts/isc-open-books.cjs --books biology [--cache /tmp/isc-books]
 */
require('dotenv').config();
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');
const { allChapterBooks, findChapters, chapterProblems, flattenOutlines, _data } = require('../services/iscOpenBooks');

const args = process.argv.slice(2);
const WRITE = args.includes('--write');
const arg = (name) => { const i = args.indexOf(name); return i === -1 ? null : args[i + 1]; };
const ONLY = (arg('--books') || '').split(',').map((s) => s.trim()).filter(Boolean);
const CACHE = arg('--cache') || path.join(os.tmpdir(), 'isc-open-books');
const MAX_BYTES = 45 * 1024 * 1024; // Supabase's default per-file limit is 50 MB
const CC_BY = 'Creative Commons Attribution License';

const run = (cmd, argv) => execFileSync(cmd, argv, { stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 256 * 1024 * 1024 }).toString();
const mb = (n) => `${(n / 1024 / 1024).toFixed(1)} MB`;

async function licenceOf(slug) {
  const url = `https://openstax.org/apps/cms/api/v2/pages/?type=books.Book&slug=${encodeURIComponent(slug)}&fields=title,license_name`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`OpenStax API ${res.status} for ${slug}`);
  return (await res.json()).items?.[0]?.license_name || null;
}

async function download(url, file) {
  if (fs.existsSync(file) && fs.statSync(file).size > 1024 * 1024) return;
  const res = await fetch(url);
  if (!res.ok || !res.body) throw new Error(`download ${res.status} for ${url}`);
  await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(`${file}.part`));
  fs.renameSync(`${file}.part`, file);
}

function readBookmarks(file) {
  const pages = Number(run('qpdf', ['--warning-exit-0', '--show-npages', file]).trim());
  const json = JSON.parse(run('qpdf', ['--warning-exit-0', '--json=2', '--json-key=outlines', file]));
  return { pages, outlines: json.outlines };
}

function buildChapter(src, ranges, nums, out) {
  const spec = nums.map((n) => `${ranges.get(n).from}-${ranges.get(n).to}`).join(',');
  const joined = `${out}.joined.pdf`;
  run('qpdf', ['--warning-exit-0', '--empty', '--pages', src, spec, '--', joined]);
  try {
    run('gs', ['-sDEVICE=pdfwrite', '-dCompatibilityLevel=1.5', '-dPDFSETTINGS=/ebook', '-dNOPAUSE', '-dQUIET', '-dBATCH', `-sOutputFile=${out}`, joined]);
  } catch (e) {
    console.warn(`   ghostscript failed (${e.message.split('\n')[0]}), keeping the uncompressed file`);
  }
  if (!fs.existsSync(out) || fs.statSync(out).size >= fs.statSync(joined).size) fs.copyFileSync(joined, out);
  fs.unlinkSync(joined);
  return fs.statSync(out).size;
}

async function upload(supabase, bucket, filePath, file) {
  const { error } = await supabase.storage.from(bucket).upload(filePath, fs.readFileSync(file), { contentType: 'application/pdf', upsert: true });
  if (error) throw new Error(`upload ${filePath}: ${error.message}`);
}

async function main() {
  const data = _data();
  fs.mkdirSync(CACHE, { recursive: true });
  const wanted = allChapterBooks().filter((c) => !ONLY.length || ONLY.includes(c.bookKey));
  const bookKeys = [...new Set(wanted.map((c) => c.bookKey))];
  if (!bookKeys.length) throw new Error('No books selected.');

  let supabase = null;
  if (WRITE) {
    const { createClient } = require('@supabase/supabase-js');
    supabase = createClient(String(process.env.SUPABASE_URL || '').trim(), String(process.env.SUPABASE_SERVICE_KEY || '').trim());
    const { error } = await supabase.storage.createBucket(data.bucket, { public: true });
    if (error && !/already exists/i.test(error.message)) throw new Error(`bucket ${data.bucket}: ${error.message}`);
  }

  const problems = [];
  let built = 0;
  let uploaded = 0;
  for (const key of bookKeys) {
    const book = data.books[key];
    const licence = await licenceOf(book.slug);
    if (licence !== CC_BY) {
      problems.push(`${book.title}: licence is "${licence}", not CC BY — skipped`);
      continue;
    }
    const src = path.join(CACHE, `${key}.pdf`);
    console.log(`\n${book.publisher} ${book.title} (${licence}) — downloading…`);
    await download(book.pdfUrl, src);
    const { pages: pageCount, outlines } = readBookmarks(src);
    const ranges = findChapters(outlines, pageCount, book.chapters);
    console.log(`   ${mb(fs.statSync(src).size)}, ${pageCount} pages, ${ranges.size} of ${Object.keys(book.chapters).length} chapters found`);
    for (const [n, r] of ranges) console.log(`     ${n}. ${r.title} (pages ${r.from}-${r.to})`);

    const bad = chapterProblems(ranges, book.chapters);
    for (const b of bad) problems.push(`${book.title} ${b}`);
    if (bad.length) {
      console.log(`   ${bad.length} problem(s) — not building this book. Its top bookmarks:`);
      for (const o of flattenOutlines(outlines).filter((x) => x.depth <= 1)) console.log(`     ${'  '.repeat(o.depth)}${o.title} (page ${o.page})`);
      continue;
    }

    for (const c of wanted.filter((w) => w.bookKey === key)) {
      const out = path.join(CACHE, c.path.replace(/\//g, '__'));
      const size = buildChapter(src, ranges, c.openstaxChapters, out);
      built += 1;
      const pages = c.openstaxChapters.map((n) => `${ranges.get(n).from}-${ranges.get(n).to}`).join(',');
      if (size > MAX_BYTES) { problems.push(`${c.path}: ${mb(size)} is over the 45 MB limit — not uploaded`); continue; }
      if (WRITE) { await upload(supabase, data.bucket, c.path, out); uploaded += 1; }
      console.log(`   ${c.grade} ${c.subject} ch. ${c.chapter} ← OpenStax ch. ${c.openstaxChapters.join(', ')} (pages ${pages}) → ${c.path} ${mb(size)}${WRITE ? ' uploaded' : ''}`);
    }
  }

  console.log(`\n${built} chapter PDFs built, ${uploaded} uploaded${WRITE ? '' : ' (check only — run with --write to upload)'}.`);
  if (problems.length) {
    console.log(`\n${problems.length} problem(s):\n - ${problems.join('\n - ')}`);
    process.exitCode = 1;
  }
}

main().catch((e) => { console.error(e.message); process.exit(1); });
