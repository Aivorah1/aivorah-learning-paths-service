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

const router = express.Router();
const deps = { store, checkAnswer };
const MAX_ANSWER = 4000;
const PDF_RE = /^[a-z0-9_-]{2,40}\.pdf$/i;

router.get('/:pdfFile', requireStudentAuth, async (req, res) => {
  const { pdfFile } = req.params;
  if (!PDF_RE.test(pdfFile)) return res.status(400).json({ error: 'Unknown chapter' });
  try {
    const row = await deps.store.getPublished(pdfFile);
    if (!row) return res.status(404).json({ code: 'not_ready', error: 'The exercises for this chapter are being prepared.' });
    const answers = await deps.store.latestAnswers(req.auth.studentId, row.pdf_file);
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
    const row = await deps.store.getPublished(pdfFile);
    if (!row) return res.status(404).json({ code: 'not_ready', error: 'The exercises for this chapter are being prepared.' });
    const found = findQuestion(row.sections, questionKey);
    if (!found) return res.status(404).json({ error: 'That question is not in this chapter.' });

    let result;
    if (found.question.type === 'activity') {
      result = { verdict: 'unchecked', feedback: 'This is an activity to do. Your notes are saved.' };
    } else {
      const context = await deps.store.chapterText(row.pdf_file).catch(() => '');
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
