// services/chapterPractice/shape.js: the model reply → stored RAG points → what the Practice screen gets.
const P = require('../../services/chapterPractice/shape');

const UNIT = { curriculum: 'CBSE', grade: 10, subject: 'Science', chapterNo: 1, chapterTitle: 'Chemical Reactions', book: 'Science' };
const REPLY = {
  questionBank: { sections: [
    { heading: 'EXERCISES', questions: [
      { number: '1', text: 'What is a balanced equation?', type: 'short' },
      { number: '2', text: 'Pick the oxidising agent.', type: 'mcq', options: [{ label: '(a)', text: 'O₂' }, { label: '(b)', text: 'H₂' }], answer: '(a)' },
    ] },
    { heading: 'Group Activity', questions: [{ number: '', text: 'Rust an iron nail.', type: 'activity' }] },
  ] },
  illustrations: [{ title: 'Example 1.1', problem: 'Balance H₂ + O₂ → H₂O', steps: ['Count atoms.', ''], answer: '2H₂ + O₂ → 2H₂O' }, { title: 'empty' }],
  faqs: [{ question: 'Why balance?', answer: 'Mass is conserved.' }, { question: 'no answer' }],
  rubric: {
    criteria: [{ criterion: 'Concept', excellent: 'a', good: 'b', developing: 'c', beginning: 'd' }, { criterion: 'Half', excellent: 'x' }],
    byType: { short: 'Two points.', essay: 'ignored' },
  },
};

test('the model reply is cleaned: empty items dropped, printed answers kept, incomplete rubric rows dropped', () => {
  const p = P.normalizePractice(REPLY);
  expect(p.questionBank.questionCount).toBe(3);
  expect(p.questionBank.sections[0].questions[1]).toMatchObject({ type: 'mcq', answer: '(a)' });
  expect(p.illustrations).toEqual([{ title: 'Example 1.1', problem: 'Balance H₂ + O₂ → H₂O', steps: ['Count atoms.'], answer: '2H₂ + O₂ → 2H₂O' }]);
  expect(p.faqs).toEqual([{ question: 'Why balance?', answer: 'Mass is conserved.' }]);
  expect(p.rubric).toEqual({ criteria: [{ criterion: 'Concept', excellent: 'a', good: 'b', developing: 'c', beginning: 'd' }], byType: { short: 'Two points.' } });
});

test('points round-trip into the four parts in order, with one rubric point marking the chapter built', () => {
  const p = P.normalizePractice(REPLY);
  const points = P.toPoints(UNIT, 'jesc101.pdf', p);
  expect(points.filter((x) => x.kind === 'rubric')).toHaveLength(1);
  expect(new Set(points.map((x) => x.id)).size).toBe(points.length);
  expect(points.every((x) => x.payload.chapter_key === 'jesc101.pdf' && x.payload.grade === 10)).toBe(true);
  const back = P.fromPoints(points.map((x) => x.payload).reverse());
  expect(back.sections.map((s) => [s.heading, s.questions.length])).toEqual([['EXERCISES', 2], ['Group Activity', 1]]);
  expect(back.illustrations).toEqual(p.illustrations);
  expect(back.faqs).toEqual(p.faqs);
  expect(back.rubric).toEqual(p.rubric);
});

test('a chapter with no rubric yet reads as rubric null; ICSE keys are PDF-shaped', () => {
  const points = P.toPoints(UNIT, 'k.pdf', P.normalizePractice({}));
  expect(points).toHaveLength(1);
  expect(P.fromPoints(points.map((x) => x.payload)).rubric).toBeNull();
  expect(P.icseChapterKey('Grade 9', 'History & Civics', 3)).toBe('icse-9-history-civics-03.pdf');
});

test('the text prompt (no PDF) carries the chapter pieces and names the publisher from the book title', () => {
  const p = P.buildTextPrompt({ ...UNIT, subject: 'Applied Mathematics', grade: 11, book: 'Applied Mathematics (CBSE, 2026)' }, ['Exercise 1.1 Q1. Find x.', 'Intro text']);
  expect(p).toContain('of the CBSE Grade 11 Applied Mathematics textbook');
  expect(p).toContain('--- piece 1 ---\nExercise 1.1 Q1. Find x.');
  expect(p).toContain('--- piece 2 ---\nIntro text');
  expect(p).toContain('Omit every "page" field');
  expect(P.buildTextPrompt(UNIT, ['x'])).toContain('of the NCERT Grade 10 Science textbook');
  expect(P.buildTextPrompt({ ...UNIT, subject: 'Hindi' }, ['x'])).toContain('Hindi (Devanagari script)');
});
