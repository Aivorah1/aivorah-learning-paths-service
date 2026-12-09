// NCERT publishes the CBSE textbooks — it is not a curriculum. Any incoming
// "NCERT" (any case/spacing) is CBSE. The Qdrant book collection is the one
// place that still keys this content "NCERT" (see toQdrantCurriculum).
// ICSE (Classes 1–10) and ISC (11–12) are both CISCE's board: "ISC"/"CISCE" read the same syllabus as "ICSE".
function normalizeCurriculum(value) {
  if (value == null) return value;
  const s = String(value).trim();
  const compact = s.replace(/\s+/g, '');
  if (/^(ncert|cbse)$/i.test(compact)) return 'CBSE';
  if (/^(icse|isc|cisce)$/i.test(compact)) return 'ICSE';
  return s;
}

function isCbse(value) {
  return normalizeCurriculum(value) === 'CBSE';
}

// CBSE content lives in Qdrant tagged "NCERT"; every other curriculum as typed.
function toQdrantCurriculum(value) {
  return isCbse(value) ? 'NCERT' : value;
}

// Normalises ?curriculum= and JSON body.curriculum once, before any route sees them.
function normalizeCurriculumParams(req, _res, next) {
  if (typeof req.query?.curriculum === 'string') req.query.curriculum = normalizeCurriculum(req.query.curriculum);
  if (typeof req.body?.curriculum === 'string') req.body.curriculum = normalizeCurriculum(req.body.curriculum);
  next();
}

// ICSE: no textbook here, so its lessons come from study material linked to the syllabus (services/qdrant.js).
const isLessonBoard = (curriculum) => normalizeCurriculum(String(curriculum || '')) === 'ICSE';

module.exports = { normalizeCurriculum, isCbse, toQdrantCurriculum, normalizeCurriculumParams, isLessonBoard };
