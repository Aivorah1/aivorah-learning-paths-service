/**
 * services/icseBooks.js — book-style ICSE chapters, the ICSE counterpart of
 * syllabus-map.js's NCERT chapter files.
 *
 * data/icse-books.json is built from the ICSE study material in Qdrant
 * (ai_mentor_content, curriculum "ICSE"): per class and subject, its numbered
 * chapters and each chapter's section topics, in book order. Each chunk's
 * Qdrant `topic` is the topic it is listed under, so a lesson resolves by
 * subject + topic name. `material` names the subject(s) the chunks are stored
 * under (e.g. "EVS" for the app's "Environmental Studies").
 */
const fs = require('fs');
const path = require('path');

const FILE = path.resolve(__dirname, '..', 'data', 'icse-books.json');
let _books = null;

function load() {
  if (_books) return _books;
  try { _books = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { _books = {}; }
  return _books;
}

const gradeKey = (grade) => String(String(grade || '').match(/(\d+)/)?.[1] || '');

/** { subject: { material, chapters } } for one class; {} when it has no book material. */
function icseBooks(grade) {
  return load()[gradeKey(grade)] || {};
}

/** One subject's book, case-insensitively; null when the subject has no book material. */
function icseBook(grade, subject) {
  const want = String(subject || '').trim().toLowerCase();
  const books = icseBooks(grade);
  const name = Object.keys(books).find((s) => s.toLowerCase() === want);
  return name ? { subject: name, ...books[name] } : null;
}

/** Where a topic sits in its book: { chapter, index (1-based within the chapter) } or null. */
function topicPlace(grade, subject, topic) {
  const book = icseBook(grade, subject);
  const want = String(topic || '').trim();
  for (const ch of book?.chapters || []) {
    const i = ch.topics.indexOf(want);
    if (i !== -1) return { book, chapter: ch, index: i + 1 };
  }
  return null;
}

module.exports = { icseBooks, icseBook, topicPlace };
