// services/chapterExercises/extract: the chapter list over the real NCERT data, the copy prompt, and the saved row.
const path = require('path');
const { chapterList, buildExtractPrompt, toRow } = require('../../services/chapterExercises/extract');

const ROOT = path.join(__dirname, '..', '..');

describe('chapterList', () => {
  test('the Class 10 Science pilot book gives its 13 chapters in order, keyed by lower-case PDF', () => {
    const units = chapterList(ROOT, { books: ['jesc1'] });
    expect(units).toHaveLength(13);
    expect(units[0]).toEqual(expect.objectContaining({
      curriculum: 'CBSE', grade: 10, subject: 'Science', code: 'jesc1', chapterNo: 1,
      chapterTitle: 'Chemical Reactions and Equations', pdf: 'jesc101.pdf', bookPath: 'grade10/science/jesc101.pdf',
    }));
    expect(units.map((u) => u.chapterNo)).toEqual([...Array(13)].map((_, i) => i + 1));
  });

  test('picks single chapters by file name, with or without .pdf', () => {
    const units = chapterList(ROOT, { pdfs: ['jesc108', 'jemh101.pdf'] });
    expect(units.map((u) => u.pdf).sort()).toEqual(['jemh101.pdf', 'jesc108.pdf']);
  });

  test('covers Grades 1-12 with every chapter PDF once', () => {
    const all = chapterList(ROOT);
    expect(new Set(all.map((u) => u.grade))).toEqual(new Set([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]));
    expect(new Set(all.map((u) => u.pdf)).size).toBe(all.length);
    expect(all.length).toBeGreaterThan(1000);
    expect(all.every((u) => /\.pdf$/.test(u.pdf) && u.pdf === u.pdf.toLowerCase())).toBe(true);
  });

  test('grade and subject filters', () => {
    const g10sci = chapterList(ROOT, { grades: [10], subjects: ['science'] });
    expect(g10sci.length).toBeGreaterThanOrEqual(13);
    expect(g10sci.every((u) => u.grade === 10 && u.subject === 'Science')).toBe(true);
  });
});

describe('buildExtractPrompt', () => {
  const u = { grade: 10, subject: 'Science', book: 'Science', chapterNo: 1, chapterTitle: 'Chemical Reactions and Equations' };
  test('asks for the end-of-chapter questions word for word, with the book numbering, and not the in-text boxes or answers', () => {
    const p = buildExtractPrompt(u, 16);
    expect(p).toContain('Chapter 1 "Chemical Reactions and Equations" (16 pages) of the NCERT Grade 10 Science');
    expect(p).toMatch(/at its END/);
    expect(p).toMatch(/Word for word/);
    expect(p).toMatch(/Do NOT copy: question boxes printed in the middle/);
    expect(p).toMatch(/solutions or answers/);
    expect(p).toContain('"Exercise 1.1"');
  });
  test('Hindi books are copied in Devanagari', () => {
    expect(buildExtractPrompt({ ...u, subject: 'Hindi' }, 8)).toContain('in Hindi (Devanagari script)');
  });
});

test('toRow maps a built chapter to a chapter_exercises row', () => {
  const u = { curriculum: 'CBSE', grade: 10, subject: 'Science', code: 'jesc1', chapterNo: 1, chapterTitle: 'Chemical Reactions and Equations', pdf: 'jesc101.pdf' };
  const n = { sections: [{ heading: 'EXERCISES', questions: [{ number: '1', text: 'Q', type: 'short' }] }], questionCount: 1, pageFrom: 14, pageTo: 14 };
  const v = { script: 'latin', matched: 1, total: 1, unmatched: [] };
  expect(toRow(u, n, v, 'published', 'gemini-3-flash-preview')).toEqual(expect.objectContaining({
    pdf_file: 'jesc101.pdf', grade: 10, subject: 'Science', book_code: 'jesc1', chapter_no: 1, sections: n.sections,
    question_count: 1, page_from: 14, page_to: 14, verification: v, status: 'published', source: 'ncert_pdf', model: 'gemini-3-flash-preview',
  }));
});
