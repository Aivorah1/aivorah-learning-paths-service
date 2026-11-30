// /chapter-exercises routes end to end with an in-memory store and a fake answer checker.
const mockDb = { chapters: [], answers: [] };
const mockClone = (x) => JSON.parse(JSON.stringify(x));
jest.mock('../../services/chapterExercises/store', () => ({
  async getPublished(pdf) { return mockClone(mockDb.chapters.find((c) => c.pdf_file === String(pdf).toLowerCase() && c.status === 'published') || null); },
  async latestAnswers(sid, pdf) {
    const out = {};
    for (const a of [...mockDb.answers].reverse()) if (a.student_id === sid && a.pdf_file === pdf && !out[a.question_key]) out[a.question_key] = { answer: a.answer, verdict: a.verdict, feedback: a.feedback };
    return out;
  },
  async saveAnswer(row) { mockDb.answers.push(mockClone(row)); },
  async chapterText() { return 'A combination reaction joins two substances into one.'; },
}));
jest.mock('../../middleware/auth', () => ({
  requireStudentAuth: (req, res, next) => {
    const id = String(req.headers.authorization || '').replace('Bearer student:', '');
    if (!id || id.startsWith('Bearer')) return res.status(401).json({ error: 'nope' });
    req.auth = { studentId: id };
    next();
  },
}));

const express = require('express');
const request = require('supertest');
const router = require('../../routes/chapterExercises');

const app = express();
app.use(express.json());
app.use('/chapter-exercises', router);
const deps = router._deps;

const DEMO = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const as = (id) => ({ Authorization: `Bearer student:${id}` });
const SECTIONS = [{
  heading: 'EXERCISES', page: 14,
  questions: [
    { number: '1', text: 'Why should a magnesium ribbon be cleaned before burning in air?', type: 'short', page: 14 },
    { number: '2', text: 'Write the balanced equation.', type: 'short', parts: [{ label: '(a)', text: 'Hydrogen + Chlorine → Hydrogen chloride' }] },
    { number: '3', text: 'Collect samples of rusted iron from home.', type: 'activity' },
  ],
}];

beforeAll(() => jest.spyOn(console, 'error').mockImplementation(() => {}));
beforeEach(() => {
  mockDb.chapters = [
    { pdf_file: 'jesc101.pdf', curriculum: 'CBSE', grade: 10, subject: 'Science', book_code: 'jesc1', chapter_no: 1, chapter_title: 'Chemical Reactions and Equations', sections: SECTIONS, question_count: 3, page_from: 14, page_to: 15, status: 'published' },
    { pdf_file: 'jesc102.pdf', curriculum: 'CBSE', grade: 10, subject: 'Science', book_code: 'jesc1', chapter_no: 2, chapter_title: 'Acids', sections: SECTIONS, question_count: 3, status: 'needs_review' },
  ];
  mockDb.answers = [];
  deps.checkAnswer = jest.fn(async () => ({ verdict: 'correct', feedback: 'Yes! Cleaning removes the oxide layer.' }));
});

describe('GET /chapter-exercises/:pdfFile', () => {
  test('returns the chapter with the book sections as stored, and no answers yet', async () => {
    const r = await request(app).get('/chapter-exercises/JESC101.pdf').set(as(DEMO));
    expect(r.status).toBe(200);
    expect(r.body).toEqual({
      pdfFile: 'jesc101.pdf', curriculum: 'CBSE', grade: 10, subject: 'Science', chapterNo: 1,
      chapterTitle: 'Chemical Reactions and Equations', pageFrom: 14, pageTo: 15, sections: SECTIONS, answers: {},
    });
  });

  test('a chapter not yet published (or unknown) is "not ready"; a bad file name is refused; no token is refused', async () => {
    expect((await request(app).get('/chapter-exercises/jesc102.pdf').set(as(DEMO))).body.code).toBe('not_ready');
    expect((await request(app).get('/chapter-exercises/zzzz101.pdf').set(as(DEMO))).status).toBe(404);
    expect((await request(app).get('/chapter-exercises/..%2Fsecret').set(as(DEMO))).status).toBe(400);
    expect((await request(app).get('/chapter-exercises/jesc101.pdf')).status).toBe(401);
  });
});

describe('POST /chapter-exercises/:pdfFile/check', () => {
  const check = (body, id = DEMO) => request(app).post('/chapter-exercises/jesc101.pdf/check').set(as(id)).send(body);

  test('checks the answer against the server copy of the question, saves it, and returns it on the next load', async () => {
    const r = await check({ questionKey: '0:1', answer: '  To remove the layer of magnesium oxide.  ' });
    expect(r.body).toEqual({ verdict: 'correct', feedback: 'Yes! Cleaning removes the oxide layer.' });
    const arg = deps.checkAnswer.mock.calls[0][0];
    expect(arg.question.number).toBe('1');
    expect(arg.part).toBeNull();
    expect(arg.answer).toBe('To remove the layer of magnesium oxide.');
    expect(arg.context).toContain('combination reaction');

    const mine = await request(app).get('/chapter-exercises/jesc101.pdf').set(as(DEMO));
    expect(mine.body.answers['0:1']).toEqual({ answer: 'To remove the layer of magnesium oxide.', verdict: 'correct', feedback: 'Yes! Cleaning removes the oxide layer.' });
    const theirs = await request(app).get('/chapter-exercises/jesc101.pdf').set(as(OTHER));
    expect(theirs.body.answers).toEqual({});
  });

  test('a sub-part is checked on its own', async () => {
    await check({ questionKey: '0:2(a)', answer: 'H2 + Cl2 → 2HCl' });
    expect(deps.checkAnswer.mock.calls[0][0].part).toEqual({ label: '(a)', text: 'Hydrogen + Chlorine → Hydrogen chloride' });
  });

  test('an activity is saved without an AI check', async () => {
    const r = await check({ questionKey: '0:3', answer: 'I found a rusty nail.' });
    expect(r.body.verdict).toBe('unchecked');
    expect(deps.checkAnswer).not.toHaveBeenCalled();
    expect(mockDb.answers).toHaveLength(1);
  });

  test('empty, too long, unknown question and unpublished chapter are refused without calling the model', async () => {
    expect((await check({ questionKey: '0:1', answer: '   ' })).status).toBe(400);
    expect((await check({ questionKey: '0:1', answer: 'x'.repeat(4001) })).status).toBe(400);
    expect((await check({ answer: 'x' })).status).toBe(400);
    expect((await check({ questionKey: '0:99', answer: 'x' })).status).toBe(404);
    const r = await request(app).post('/chapter-exercises/jesc102.pdf/check').set(as(DEMO)).send({ questionKey: '0:1', answer: 'x' });
    expect(r.body.code).toBe('not_ready');
    expect(deps.checkAnswer).not.toHaveBeenCalled();
    expect(mockDb.answers).toHaveLength(0);
  });

  test('when the checker fails the student is asked to try again and nothing is saved', async () => {
    deps.checkAnswer = jest.fn(async () => { throw new Error('all models busy'); });
    const r = await check({ questionKey: '0:1', answer: 'oxide' });
    expect(r.status).toBe(503);
    expect(r.body.code).toBe('check_failed');
    expect(mockDb.answers).toHaveLength(0);
  });
});
