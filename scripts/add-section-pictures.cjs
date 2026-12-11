// Adds every picture from the textbook to each built section's lesson (no AI). For each section it reads the
// pictures on the section's pages (colour and black-and-white, skipping icons and page decorations), uploads the
// ones the section does not have yet to Cloudinary, and places them between the Learn text in book order with a page
// caption. Running it again only adds what is missing.
//   - unit_content_sections (all subjects except Maths): the pictures go into learn.blocks.
//   - math_tutor_sections (Maths): the pictures go into tutor.bookImages; bookSections.mathsLearnBlocks() shows them.
// Without --write nothing is uploaded or saved: it prints how many pictures each section would get.
// Usage:
//   node scripts/add-section-pictures.cjs --env-file <.env with Supabase and Cloudinary keys>
//     [--grades 6,7] [--tables unit,math] [--limit 5] [--write]
// Needs `pdfimages` (Poppler) on PATH.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const dotenv = require('dotenv');

const arg = (n) => { const i = process.argv.indexOf(n); return i > -1 ? process.argv[i + 1] : null; };
const ENV_FILE = arg('--env-file');
if (ENV_FILE) {
  const e = dotenv.parse(fs.readFileSync(path.resolve(ENV_FILE)));
  process.env.SUPABASE_URL = e.SUPABASE_URL;
  process.env.SUPABASE_SERVICE_KEY = e.SUPABASE_SERVICE_KEY || e.SUPABASE_SERVICE_ROLE_KEY;
  for (const k of ['CLOUDINARY_CLOUD_NAME', 'CLOUDINARY_API_KEY', 'CLOUDINARY_API_SECRET']) if (e[k]) process.env[k] = e[k];
}
require('dotenv').config();
const supabase = require('../services/supabase');
const cloudinary = require('cloudinary').v2;
const { picturesFromList, pictureId, caption, missingPictures, placeBookPictures } = require('../services/curriculum/bookPictures');

cloudinary.config({ cloud_name: process.env.CLOUDINARY_CLOUD_NAME, api_key: process.env.CLOUDINARY_API_KEY, api_secret: process.env.CLOUDINARY_API_SECRET });

const ROOT = path.join(__dirname, '..');
const CACHE = process.env.NCERT_CHAPTER_CACHE || os.tmpdir();
const WRITE = process.argv.includes('--write');
const GRADES = arg('--grades') ? arg('--grades').split(',').map(Number) : null;
const TABLES = (arg('--tables') || 'unit,math').split(',');
const LIMIT = Number(arg('--limit') || 0);
const BOOKS = 'https://aivorah-auth-service-g27s.onrender.com/data/ncert_books/';

if (WRITE && !(process.env.CLOUDINARY_CLOUD_NAME && process.env.CLOUDINARY_API_KEY && process.env.CLOUDINARY_API_SECRET)) {
  console.error('--write needs CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY and CLOUDINARY_API_SECRET.');
  process.exit(1);
}
if (spawnSync('pdfimages', ['-v']).error) {
  console.error('pdfimages (Poppler) is not on PATH. Install Poppler first.');
  process.exit(1);
}

const paths = {};
for (const f of fs.readdirSync(path.join(ROOT, 'data', 'curricula')).filter((x) => x.endsWith('-chapters.json'))) {
  for (const c of JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'curricula', f), 'utf8')).chapters || []) paths[c.pdfFile] = c.bookPath;
}

async function pdfFor(pdf) {
  const p = path.join(CACHE, pdf);
  if (fs.existsSync(p) && fs.statSync(p).size > 1000) return p;
  if (!paths[pdf]) return null;
  const r = await fetch(BOOKS + paths[pdf], { signal: AbortSignal.timeout(180000) }).catch(() => null);
  if (!r || !r.ok) return null;
  fs.writeFileSync(p, Buffer.from(await r.arrayBuffer()));
  return p;
}

function sectionPictures(file, from, to) {
  const list = spawnSync('pdfimages', ['-list', '-f', String(from), '-l', String(to), file], { encoding: 'utf8', maxBuffer: 1 << 26 }).stdout || '';
  return picturesFromList(list);
}

async function upload(file, pdf, pic) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'secpic-'));
  try {
    spawnSync('pdfimages', ['-png', '-f', String(pic.page), '-l', String(pic.page), file, path.join(tmp, 'p')]);
    const png = path.join(tmp, `p-${String(pic.idx).padStart(3, '0')}.png`);
    if (!fs.existsSync(png)) return null;
    const up = await cloudinary.uploader.upload(png, { public_id: `aivorah/book-images/${pictureId(pdf, pic)}`, overwrite: true });
    return up.secure_url.replace('/upload/', '/upload/f_auto,q_auto,w_1000/');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// New picture entries for a section: uploaded URLs with --write, placeholders for the dry run.
async function newPictures(row, file, existing) {
  const from = row.page_from || 1;
  const to = Math.max(from, row.page_to || from);
  const all = sectionPictures(file, from, to);
  const todo = missingPictures(row.pdf_file, all, existing);
  const out = [];
  for (const pic of todo) {
    const url = WRITE
      ? await upload(file, row.pdf_file, pic).catch((e) => { console.log(`  upload failed ${pictureId(row.pdf_file, pic)}: ${e.message}`); return null; })
      : `https://res.cloudinary.com/dry-run/image/upload/aivorah/book-images/${pictureId(row.pdf_file, pic)}.png`;
    if (url) out.push({ url, caption: caption(row.subject, pic.page), page: pic.page });
  }
  return { found: all.length, added: out };
}

const stats = { checked: 0, added: 0, noPictures: 0, complete: 0, noLesson: 0, pdfMissing: 0, failed: 0 };
const label = (row) => `G${row.grade} ${row.subject || 'Maths'} ${row.pdf_file} "${String(row.section_title).slice(0, 40)}"`;

async function rows(table, cols, order) {
  const out = [];
  for (let from = 0; ; from += 1000) {
    let q = supabase.from(table).select(cols);
    for (const c of order) q = q.order(c);
    q = q.range(from, from + 999);
    if (GRADES) q = q.in('grade', GRADES);
    const { data, error } = await q;
    if (error) throw new Error(`${table}: ${error.message}`);
    out.push(...data);
    if (data.length < 1000) return out;
  }
}

async function eachSection(list, handle) {
  for (const row of list) {
    if (LIMIT && stats.checked >= LIMIT) return;
    stats.checked += 1;
    const file = await pdfFor(row.pdf_file);
    if (!file) { stats.pdfMissing += 1; console.log(`${label(row)}: PDF missing`); continue; }
    await handle(row, file);
  }
}

async function unitSections() {
  const list = await rows('unit_content_sections', 'id, grade, subject, pdf_file, section_title, page_from, page_to, learn', ['grade', 'id']);
  const withLesson = list.filter((r) => (r.learn?.blocks || []).length);
  stats.noLesson += list.length - withLesson.length;
  await eachSection(withLesson, async (row, file) => {
    const blocks = row.learn.blocks;
    const { found, added } = await newPictures(row, file, blocks);
    if (!found) { stats.noPictures += 1; return; }
    if (!added.length) { stats.complete += 1; return; }
    const out = placeBookPictures(blocks, added.map((p) => ({ type: 'image', url: p.url, caption: p.caption })));
    if (WRITE) {
      const { error } = await supabase.from('unit_content_sections').update({ learn: { ...row.learn, blocks: out }, updated_at: new Date().toISOString() }).eq('id', row.id);
      if (error) { stats.failed += 1; console.log(`${label(row)}: ${error.message}`); return; }
    }
    stats.added += added.length;
    console.log(`${label(row)}: +${added.length} book picture(s), ${found} on its pages`);
  });
}

async function mathSections() {
  const list = await rows('math_tutor_sections', 'grade, pdf_file, section_no, section_title, page_from, page_to, tutor', ['grade', 'pdf_file', 'section_no']);
  await eachSection(list, async (row, file) => {
    const have = Array.isArray(row.tutor?.bookImages) ? row.tutor.bookImages : [];
    const { found, added } = await newPictures({ ...row, subject: 'Maths' }, file, have);
    if (!found) { stats.noPictures += 1; return; }
    if (!added.length) { stats.complete += 1; return; }
    const bookImages = [...have, ...added].sort((a, b) => (a.page || 0) - (b.page || 0));
    if (WRITE) {
      const { error } = await supabase.from('math_tutor_sections').update({ tutor: { ...row.tutor, bookImages }, updated_at: new Date().toISOString() })
        .eq('pdf_file', row.pdf_file).eq('section_no', row.section_no);
      if (error) { stats.failed += 1; console.log(`${label(row)}: ${error.message}`); return; }
    }
    stats.added += added.length;
    console.log(`${label(row)}: +${added.length} book picture(s), ${found} on its pages`);
  });
}

(async () => {
  if (TABLES.includes('unit')) await unitSections();
  if (TABLES.includes('math')) await mathSections();
  console.log(`${WRITE ? 'DONE' : 'DRY RUN (nothing saved)'}: ${stats.checked} sections checked, ${stats.added} pictures ${WRITE ? 'added' : 'to add'}, `
    + `${stats.complete} already had all their pictures, ${stats.noPictures} have no picture on their pages, `
    + `${stats.noLesson} skipped with no Learn lesson yet, ${stats.pdfMissing} with the book PDF missing, ${stats.failed} failed to save`);
})().catch((e) => { console.error(e.message); process.exitCode = 1; });
