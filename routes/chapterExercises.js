/**
 * routes/chapterExercises.js — the questions printed at the end of a textbook chapter, for signed-in students.
 *
 *   GET  /chapter-exercises/:pdfFile
 *        -> { pdfFile, curriculum, grade, subject, chapterNo, chapterTitle, pageFrom, pageTo, sections[], answers{} }
 *           sections keep the book's headings, numbering, options and sub-parts (see services/chapterExercises/shape.js);
 *           answers = the student's latest answer + feedback per question key. 404 { code: 'not_ready' } until built.
 *   POST /chapter-exercises/:pdfFile/check   { questionKey, answer }
 *        -> { verdict: 'correct'|'partly'|'not_yet'|'unchecked', feedback }
 *           The question is looked up server-side by its key; the answer is saved with the feedback.
 */
const express = require('express');
const { requireStudentAuth } = require('../middleware/auth');
const store = require('../services/chapterExercises/store');
const { findQuestion } = require('../services/chapterExercises/shape');
const { checkAnswer } = require('../services/chapterExercises/check');
const practice = require('../services/chapterPractice/store');

const router = express.Router();
const deps = { store, checkAnswer, practice };
const MAX_ANSWER = 4000;
const PDF_RE = /^[a-z0-9_-]{2,40}\.pdf$/i;

// A chapter's practice: the published database copy of its textbook exercises when there is one,
// else the question bank built into the RAG; illustrations, FAQs and the rubric come from the RAG.
// -> { row (chapter + sections), rag } or null when neither has the chapter.
async function loadChapter(pdfFile) {
  const [row, rag] = await Promise.all([
    deps.store.getPublished(pdfFile).catch((err) => { console.error('[chapter-exercises] db load failed:', err.message); return null; }),
    deps.practice.getPractice(pdfFile).catch((err) => { console.error('[chapter-exercises] RAG load failed:', err.message); return null; }),
  ]);
  if (row?.sections?.length) return { row, rag };
  if (rag?.sections?.length || rag?.illustrations?.length || rag?.faqs?.length) return { row: { ...rag.chapter, sections: rag.sections }, rag };
  return row ? { row, rag } : null;
}

router.get('/:pdfFile', requireStudentAuth, async (req, res) => {
  const { pdfFile } = req.params;
  if (!PDF_RE.test(pdfFile)) return res.status(400).json({ error: 'Unknown chapter' });
  try {
    const found = await loadChapter(pdfFile);
    if (!found) return res.status(404).json({ code: 'not_ready', error: 'The exercises for this chapter are being prepared.' });
    const { row, rag } = found;
    const answers = await deps.store.latestAnswers(req.auth.studentId, row.pdf_file).catch(() => ({}));
    res.json({
      pdfFile: row.pdf_file,
      curriculum: row.curriculum,
      grade: row.grade,
      subject: row.subject,
      chapterNo: row.chapter_no,
      chapterTitle: row.chapter_title,
      pageFrom: row.page_from,
      pageTo: row.page_to,
      sections: row.sections || [],
      illustrations: rag?.illustrations || [],
      faqs: rag?.faqs || [],
      rubric: rag?.rubric || null,
      answers,
    });
  } catch (err) {
    console.error('[chapter-exercises] load failed:', err.message);
    res.status(500).json({ error: 'Could not load the exercises.' });
  }
});

router.post('/:pdfFile/check', requireStudentAuth, async (req, res) => {
  const { pdfFile } = req.params;
  const questionKey = typeof req.body?.questionKey === 'string' ? req.body.questionKey : '';
  const answer = typeof req.body?.answer === 'string' ? req.body.answer.trim() : '';
  if (!PDF_RE.test(pdfFile)) return res.status(400).json({ error: 'Unknown chapter' });
  if (!questionKey || questionKey.length > 40) return res.status(400).json({ error: 'questionKey is required' });
  if (!answer) return res.status(400).json({ error: 'Please write an answer first.' });
  if (answer.length > MAX_ANSWER) return res.status(400).json({ error: `Please keep the answer under ${MAX_ANSWER} characters.` });
  try {
    const loaded = await loadChapter(pdfFile);
    if (!loaded) return res.status(404).json({ code: 'not_ready', error: 'The exercises for this chapter are being prepared.' });
    const { row } = loaded;
    const found = findQuestion(row.sections, questionKey);
    if (!found) return res.status(404).json({ error: 'That question is not in this chapter.' });

    let result;
    if (found.question.type === 'activity') {
      result = { verdict: 'unchecked', feedback: 'This is an activity to do. Your notes are saved.' };
    } else {
      // The material's own model answer (ICSE question bank) grounds the check when the chapter has no built text.
      const modelAnswer = found.question.answer ? `Model answer from the study material: ${found.question.answer}` : '';
      const context = [await deps.store.chapterText(row.pdf_file).catch(() => ''), modelAnswer].filter(Boolean).join('\n\n');
      try {
        result = await deps.checkAnswer({ chapter: row, question: found.question, part: found.part, answer, context });
      } catch (err) {
        console.error('[chapter-exercises] check failed:', err.message);
        return res.status(503).json({ code: 'check_failed', error: "I couldn't check your answer just now. Please try again." });
      }
    }
    await deps.store.saveAnswer({
      student_id: req.auth.studentId, pdf_file: row.pdf_file, question_key: questionKey,
      answer, verdict: result.verdict, feedback: result.feedback,
    }).catch((err) => console.error('[chapter-exercises] save failed:', err.message));
    res.json(result);
  } catch (err) {
    console.error('[chapter-exercises] check route failed:', err.message);
    res.status(500).json({ error: 'Could not check the answer.' });
  }
});

module.exports = router;
module.exports._deps = deps;
