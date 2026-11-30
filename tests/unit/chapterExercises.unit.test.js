// services/chapterExercises: cleaning the model's copy of a chapter's exercises, checking it against the
// book text, publish decisions, question keys, and the answer-check prompt/parse.
const {
  normalizeExercises, verifyAgainstBook, decideStatus, questionKey, findQuestion, isLatinBook,
} = require('../../services/chapterExercises/shape');
const { checkAnswer, buildCheckPrompt, questionText } = require('../../services/chapterExercises/check');

const BOOK = `Chemical Reactions and Equations. ${'The reaction of magnesium with oxygen is a combination reaction and it is shown in the equation. '.repeat(5)}
EXERCISES
1. Which of the statements about the reaction below are incorrect? (a) Lead is getting reduced. (b) Carbon dioxide is getting oxidised.
2. Why should a magnesium ribbon be cleaned before burning in air?
3. Write the balanced equation for the following chemical reactions. (i) Hydrogen + Chlorine → Hydrogen chloride (ii) Barium chloride + Aluminium sulphate`;

const MODEL = {
  sections: [
    {
      heading: 'EXERCISES', page: 14,
      questions: [
        { number: '1', text: 'Which of the statements about the reaction below are incorrect?', type: 'mcq', options: [{ label: '(a)', text: 'Lead is getting reduced.' }, { label: '(b)', text: 'Carbon dioxide is getting oxidised.' }], page: 14 },
        { number: '2', text: 'Why should a magnesium ribbon be cleaned before burning in air?', type: 'short', page: 14 },
        { number: '3', text: 'Write the balanced equation for the following chemical reactions.', type: 'short', parts: [{ label: '(i)', text: 'Hydrogen + Chlorine → Hydrogen chloride' }, { label: '(ii)', text: 'Barium chloride + Aluminium sulphate' }], page: 15 },
        { number: '4', text: '   ', type: 'long' },
      ],
    },
    { heading: 'Empty', questions: [] },
  ],
};

describe('normalizeExercises', () => {
  test('keeps the book headings, numbers, options and sub-parts; drops empty questions and sections', () => {
    const out = normalizeExercises(MODEL);
    expect(out.sections).toHaveLength(1);
    expect(out.sections[0].heading).toBe('EXERCISES');
    expect(out.sections[0].questions.map((q) => q.number)).toEqual(['1', '2', '3']);
    expect(out.sections[0].questions[0].options[1]).toEqual({ label: '(b)', text: 'Carbon dioxide is getting oxidised.' });
    expect(out.sections[0].questions[2].parts.map((p) => p.label)).toEqual(['(i)', '(ii)']);
    expect(out).toEqual(expect.objectContaining({ questionCount: 3, pageFrom: 14, pageTo: 15 }));
  });

  test('unknown types become short answers; an MCQ without options is a short answer; numbers default to position', () => {
    const out = normalizeExercises({ sections: [{ questions: [{ text: 'Explain.', type: 'essay' }, { text: 'Pick one.', type: 'mcq', options: ['only one'] }] }] });
    expect(out.sections[0].heading).toBe('Exercises');
    expect(out.sections[0].questions.map((q) => [q.number, q.type])).toEqual([['1', 'short'], ['2', 'short']]);
  });

  test('keeps a printed table (match the columns) and the figure flag', () => {
    const out = normalizeExercises({ sections: [{ heading: 'Let us reflect', questions: [{ number: '5', text: 'Match the columns.', type: 'match', hasFigure: true, table: { headers: ['A', 'B'], rows: [['Rust', 'Oxidation']] } }] }] });
    expect(out.sections[0].questions[0]).toEqual({ number: '5', text: 'Match the columns.', type: 'match', hasFigure: true, table: { headers: ['A', 'B'], rows: [['Rust', 'Oxidation']] } });
  });

  test('anything that is not the expected JSON gives no sections', () => {
    expect(normalizeExercises(null).sections).toEqual([]);
    expect(normalizeExercises({ sections: 'x' }).questionCount).toBe(0);
  });
});

describe('verifyAgainstBook and decideStatus', () => {
  test('questions copied from the book pass; an invented one is listed by key', () => {
    const { sections } = normalizeExercises({
      sections: [{ heading: 'EXERCISES', questions: [...MODEL.sections[0].questions.slice(0, 3), { number: '9', text: 'Describe photosynthesis in green plants using sunlight energy.', type: 'long' }] }],
    });
    const v = verifyAgainstBook(sections, BOOK);
    expect(v).toEqual({ script: 'latin', matched: 3, total: 4, unmatched: ['0:9'], numberingGaps: [0] });
    expect(decideStatus(v)).toBe('needs_review');
  });

  test('a fully matched English chapter is published; a pilot run stays a draft', () => {
    const v = verifyAgainstBook(normalizeExercises(MODEL).sections, BOOK);
    expect(v.matched).toBe(3);
    expect(decideStatus(v)).toBe('published');
    expect(decideStatus(v, { draft: true })).toBe('draft');
  });

  test('a book whose text layer is not English cannot be checked word by word, so it needs review', () => {
    const hindi = 'यह एक पाठ है। '.repeat(100);
    expect(isLatinBook(hindi)).toBe(false);
    const v = verifyAgainstBook(normalizeExercises(MODEL).sections, hindi);
    expect(v).toEqual({ script: 'other', matched: null, total: 3, unmatched: [] });
    expect(decideStatus(v)).toBe('needs_review');
    expect(decideStatus({ script: 'latin', matched: 0, total: 0 })).toBe('needs_review');
  });
});

describe('question keys', () => {
  const { sections } = normalizeExercises(MODEL);
  test('finds a whole question and one of its parts', () => {
    expect(questionKey(0, '3', '(ii)')).toBe('0:3(ii)');
    expect(findQuestion(sections, '0:2').question.number).toBe('2');
    const p = findQuestion(sections, '0:3(ii)');
    expect(p.question.number).toBe('3');
    expect(p.part).toEqual({ label: '(ii)', text: 'Barium chloride + Aluminium sulphate' });
  });
  test('unknown or malformed keys find nothing', () => {
    expect(findQuestion(sections, '0:7')).toBeNull();
    expect(findQuestion(sections, '4:1')).toBeNull();
    expect(findQuestion(sections, 'nonsense')).toBeNull();
  });
});

describe('checkAnswer', () => {
  const chapter = { grade: 10, subject: 'Science', chapter_no: 1, chapter_title: 'Chemical Reactions and Equations' };
  const q = normalizeExercises(MODEL).sections[0].questions[2];

  test('the prompt carries the printed question, only the asked part, the answer and the chapter text', () => {
    const p = buildCheckPrompt({ chapter, question: q, part: q.parts[0], answer: 'H2 + Cl2 → 2HCl', context: 'Combination reactions join two substances.' });
    expect(p).toContain('3. Write the balanced equation');
    expect(p).toContain('Answer only this part: (i) Hydrogen + Chlorine');
    expect(p).not.toContain('Barium chloride');
    expect(p).toContain('"""H2 + Cl2 → 2HCl"""');
    expect(p).toContain('Combination reactions join two substances.');
    expect(p).toContain('in English');
  });

  test('a Hindi question gets feedback in Hindi', () => {
    const p = buildCheckPrompt({ chapter: { ...chapter, subject: 'Hindi' }, question: { number: '1', text: 'कविता का मुख्य भाव लिखिए।' }, answer: 'प्रकृति' });
    expect(p).toContain('in Hindi (Devanagari script)');
  });

  test('MCQ options and printed tables are part of the question text', () => {
    expect(questionText(normalizeExercises(MODEL).sections[0].questions[0])).toContain('(b) Carbon dioxide is getting oxidised.');
    expect(questionText({ number: '5', text: 'Match.', table: { headers: ['A', 'B'], rows: [['Rust', 'Oxidation']] } })).toContain('Rust | Oxidation');
  });

  test('returns the verdict and feedback; rejects a reply without them', async () => {
    const call = jest.fn(async () => 'Sure: {"verdict":"partly","feedback":"Good start. Check the number of chlorine atoms."}');
    await expect(checkAnswer({ chapter, question: q, part: q.parts[0], answer: 'H2 + Cl2 → HCl' }, { call }))
      .resolves.toEqual({ verdict: 'partly', feedback: 'Good start. Check the number of chlorine atoms.' });
    expect(call.mock.calls[0][1]).toEqual({ json: true, temperature: 0.2 });
    await expect(checkAnswer({ chapter, question: q, answer: 'x' }, { call: async () => '{"verdict":"great"}' })).rejects.toThrow('incomplete');
    await expect(checkAnswer({ chapter, question: q, answer: 'x' }, { call: async () => 'no json' })).rejects.toThrow('no JSON');
  });
});

describe('numbering checks', () => {
  const { numberingGaps } = require('../../services/chapterExercises/shape');
  const sec = (heading, nums) => ({ heading, questions: nums.map((n) => ({ number: String(n), text: `Question ${n} text`, type: 'short' })) });

  test('a list split at a page break (numbering continues) is joined back into one section', () => {
    const out = normalizeExercises({ sections: [sec('Revise, Reflect, Refine', [1, 2, 3]), sec('Exploration|Grade 9', [4, 5]), sec('The Journey Beyond', [1, 2])] });
    expect(out.sections.map((s) => [s.heading, s.questions.map((q) => q.number).join(',')])).toEqual([
      ['Revise, Reflect, Refine', '1,2,3,4,5'], ['The Journey Beyond', '1,2'],
    ]);
    expect(numberingGaps(out.sections)).toEqual([]);
  });

  test('a section that does not start at 1 or skips a number is reported, and such a chapter is not published', () => {
    const out = normalizeExercises({ sections: [sec('Exercises', [3, 4, 5]), sec('More', [1, 2, 4])] });
    expect(numberingGaps(out.sections)).toEqual([0, 1]);
    expect(decideStatus({ script: 'latin', matched: 6, total: 6, numberingGaps: [0, 1] })).toBe('needs_review');
  });

  test('unnumbered or labelled items are not counted', () => {
    expect(numberingGaps([{ heading: 'Group Activity', questions: [{ number: 'A', text: 'x', type: 'activity' }] }])).toEqual([]);
  });
});
