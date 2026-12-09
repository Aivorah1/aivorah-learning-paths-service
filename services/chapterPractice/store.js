// Chapter practice read from the RAG (Qdrant aivorah_chapter_practice_v1): question bank,
// illustrations, FAQs and assessment rubric, one point per item (see shape.js).
const { client } = require('../qdrant');
const { COLLECTION, fromPoints } = require('./shape');

const keyOf = (k) => String(k || '').toLowerCase();

async function scroll(filter, withPayload) {
  const points = [];
  let offset;
  do {
    const res = await client.scroll(COLLECTION, { limit: 500, offset, with_payload: withPayload, with_vector: false, filter });
    points.push(...res.points);
    offset = res.next_page_offset;
  } while (offset);
  return points;
}

/** One chapter's practice, or null when the RAG has none for it. */
async function getPractice(chapterKey) {
  const points = await scroll({ must: [{ key: 'chapter_key', match: { value: keyOf(chapterKey) } }] }, true);
  if (!points.length) return null;
  const meta = points[0].payload;
  return {
    chapter: {
      pdf_file: meta.chapter_key, curriculum: meta.curriculum, grade: meta.grade, subject: meta.subject,
      chapter_no: meta.chapter_no, chapter_title: meta.chapter_title, page_from: null, page_to: null,
    },
    ...fromPoints(points.map((p) => p.payload)),
  };
}

/** Which of these chapter keys have practice in the RAG (each built chapter has one rubric point). */
async function practiceAmong(chapterKeys) {
  const keys = [...new Set((chapterKeys || []).map(keyOf).filter(Boolean))];
  const found = new Set();
  for (let i = 0; i < keys.length; i += 200) {
    const points = await scroll({ must: [
      { key: 'kind', match: { value: 'rubric' } },
      { key: 'chapter_key', match: { any: keys.slice(i, i + 200) } },
    ] }, ['chapter_key']);
    for (const p of points) found.add(p.payload.chapter_key);
  }
  return found;
}

module.exports = { getPractice, practiceAmong };
