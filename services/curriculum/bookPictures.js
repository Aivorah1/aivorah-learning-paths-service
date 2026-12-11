// The textbook's own pictures for a book section: which pictures on the section's pages count, how they are named in
// Cloudinary, and where they sit in a Learn lesson. Pure functions only; scripts/add-section-pictures.cjs does the
// PDF reading, uploading and saving.

// Smallest picture kept: smaller ones are icons, bullets and page decorations, not figures a student needs.
const MIN_WIDTH = 200;
const MIN_HEIGHT = 120;
const MIN_AREA = 60000;
// The same image on this many pages of a section is a header, footer or margin decoration.
const REPEATED_ON_PAGES = 3;

// Every picture worth showing from `pdfimages -list` output, in book order: [{ page, idx, width, height, object }].
// `idx` is the picture's position among all images listed for its page, which is the number pdfimages gives the file
// when that one page is extracted (soft masks included), so it can be cut out again later.
function picturesFromList(listText) {
  const seenOnPage = {};
  const all = [];
  for (const line of String(listText || '').split('\n').slice(2)) {
    const c = line.trim().split(/\s+/);
    if (c.length < 12) continue;
    const page = Number(c[0]);
    if (!Number.isFinite(page)) continue;
    const idx = (seenOnPage[page] = (seenOnPage[page] ?? -1) + 1);
    all.push({ page, idx, type: c[2], width: Number(c[3]), height: Number(c[4]), object: `${c[10]} ${c[11]}` });
  }
  const pagesPerObject = {};
  for (const p of all) (pagesPerObject[p.object] = pagesPerObject[p.object] || new Set()).add(p.page);
  const kept = new Set();
  const out = [];
  for (const p of all) {
    if (p.type !== 'image') continue; // soft masks and stencils are parts of another picture
    if (p.width < MIN_WIDTH || p.height < MIN_HEIGHT || p.width * p.height < MIN_AREA) continue;
    if (p.width / p.height > 6 || p.height / p.width > 4) continue; // rules, borders and strips
    if (pagesPerObject[p.object].size >= REPEATED_ON_PAGES) continue;
    if (kept.has(p.object)) continue; // one image drawn twice
    kept.add(p.object);
    out.push({ page: p.page, idx: p.idx, width: p.width, height: p.height, object: p.object });
  }
  return out.sort((a, b) => a.page - b.page || a.idx - b.idx);
}

// Cloudinary name for a picture (unchanged from the first version of the script, so pictures already uploaded are
// recognised and not added twice).
const pictureId = (pdfFile, pic) => `${String(pdfFile).replace(/\.pdf$/i, '')}-p${pic.page}-${pic.idx}`;

// The picture name inside a book-picture URL, or null when the URL is not one of ours.
function idFromUrl(url) {
  const m = /aivorah\/book-images\/([^/.?]+)/.exec(String(url || ''));
  return m ? m[1] : null;
}

const isBookPicture = (b) => !!b && b.type === 'image' && !!idFromUrl(b.url);

// Book order of a picture name: [page, idx].
function orderOf(id) {
  const m = /-p(\d+)-(\d+)$/.exec(String(id || ''));
  return m ? [Number(m[1]), Number(m[2])] : [Infinity, Infinity];
}

function caption(subject, page) {
  if (/hindi|sanskrit/i.test(subject || '')) return `पुस्तक से, पृष्ठ ${page}`;
  if (/urdu/i.test(subject || '')) return `کتاب سے، صفحہ ${page}`;
  return `From the book, page ${page}.`;
}

// Pictures the section does not have yet: the ones whose names are not already used by `existing` (blocks or images).
function missingPictures(pdfFile, pics, existing) {
  const have = new Set((existing || []).map((b) => idFromUrl(b && b.url)).filter(Boolean));
  return pics.filter((p) => !have.has(pictureId(pdfFile, p)));
}

// Learn blocks with every book picture placed in book order: one after each text block from the first on, so a
// picture sits next to the text it belongs to; any left over go at the end. Other blocks (diagrams, other images) stay
// where they were. `added` are new picture blocks; book pictures already in `blocks` are kept and re-placed with them.
function placeBookPictures(blocks, added) {
  const list = Array.isArray(blocks) ? blocks : [];
  const pictures = [...list.filter(isBookPicture), ...(added || [])];
  const seen = new Set();
  const queue = pictures
    .filter((b) => { const key = idFromUrl(b.url) || b.url; return !seen.has(key) && seen.add(key); })
    .sort((a, b) => {
      const [pa, ia] = orderOf(idFromUrl(a.url));
      const [pb, ib] = orderOf(idFromUrl(b.url));
      return pa - pb || ia - ib;
    });
  if (!queue.length) return list;
  const out = [];
  for (const b of list) {
    if (isBookPicture(b)) continue;
    out.push(b);
    const isText = !['image', 'visual', 'visual_representation'].includes(b.type);
    if (isText && queue.length) out.push(queue.shift());
  }
  out.push(...queue);
  return out;
}

module.exports = {
  picturesFromList, pictureId, idFromUrl, isBookPicture, caption, missingPictures, placeBookPictures,
  MIN_WIDTH, MIN_HEIGHT, MIN_AREA,
};
