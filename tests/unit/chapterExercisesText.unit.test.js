// services/chapterExercises/textRegion: choosing the exercise pages from a PDF's text layer for --text mode.
const { regionText, exercisePages, lastQuestionNumber, buildTextPrompt, buildContinuePrompt, mergeSections, pagesOf } = require('../../services/chapterExercises/textRegion');

const page = (t) => `${t}\n`;
const book = (pages) => pages.map(page).join('\f');

test('starts at the end-of-chapter heading, not at an in-text "Questions" box earlier on', () => {
  const text = book([
    'Intro', 'Section 1.1 text', 'QUESTIONS\n1. In-text question?', 'Section 1.2 text', 'More text',
    'Last section text\nEXERCISES\n1. Which of these? (a) x (b) y\n2. Why is it so?', '3. Explain the reaction.\n4. Name the gas.',
  ]);
  const r = regionText(text);
  expect(r.pages).toEqual([6, 7]);
  expect(r.text.startsWith('[Page 6]\nEXERCISES')).toBe(true);
  expect(r.text).not.toContain('Last section text');
  expect(lastQuestionNumber(r.text)).toBe(4);
});

test('new-edition headings such as "Revise, Reflect, Refine" are found', () => {
  const pages = pagesOf(book(['a', 'b', 'c', 'Revise, Reflect, Refine\n1. My father went to a shop.']));
  expect(exercisePages(pages)).toEqual([3]);
});

test('Maths books: every page with a numbered exercise set and the page after it', () => {
  const pages = pagesOf(book(['1.1 Intro', 'EXERCISE 1.1\n1. Find x.', 'continued', '1.2 More', 'EXERCISE 1.2\n1. Solve.', 'end']));
  expect(exercisePages(pages)).toEqual([1, 2, 4, 5]);
});

test('without any heading the last pages are sent', () => {
  expect(exercisePages(pagesOf(book(['a', 'b', 'c', 'd', 'e'])))).toEqual([2, 3, 4]);
});

test('the text prompt keeps the copy rules and carries the page markers; continuation names where to resume', () => {
  const u = { grade: 10, subject: 'Science', book: 'Science', chapterNo: 1, chapterTitle: 'Chemical Reactions' };
  const p = buildTextPrompt(u, 16, { text: '[Page 14]\nEXERCISES\n1. Q', pages: [14] });
  expect(p).toMatch(/^Below is the text layer of Chapter 1/);
  expect(p).toContain('Word for word');
  expect(p).toContain('[Page N] marker');
  expect(p).toContain('Only these pages are included: 14.');
  const c = buildContinuePrompt(p, { sections: [{ heading: 'EXERCISES', questions: [{ number: '7' }] }] });
  expect(c).toContain('up to and including question 7 of the section "EXERCISES"');
});

test('a continuation reply is merged into the same section without repeating questions', () => {
  const a = [{ heading: 'EXERCISES', questions: [{ number: '1' }, { number: '2' }] }];
  const b = [{ heading: 'Exercises', questions: [{ number: '2' }, { number: '3' }] }, { heading: 'Group Activity', questions: [{ number: '1' }] }];
  expect(mergeSections(a, b).map((s) => [s.heading, s.questions.map((q) => q.number).join(',')])).toEqual([['EXERCISES', '1,2,3'], ['Group Activity', '1']]);
});
