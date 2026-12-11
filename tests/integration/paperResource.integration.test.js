// GET /teacher/syllabus/topic/papers-N/resources: the paper's PDF link comes from its stored paperPath.
const mockPaths = [];
jest.mock('../../services/supabase', () => ({
  from: () => ({
    select: () => ({
      eq: () => ({
        order: () => ({
          limit: async () => ({ data: mockPaths.length ? [{ published_content: { metadata: { grade: 'Grade 9', subject: 'English' }, units: [{ title: 'Previous Year Papers', topics: mockPaths.map((p, i) => ({ title: `Paper ${i}`, content: p })) }] } }] : [] }),
        }),
      }),
    }),
  }),
}));
const express = require('express');
const request = require('supertest');
const app = express();
app.use('/teacher/syllabus', require('../../routes/syllabus'));

const RAW = 'https://raw.githubusercontent.com/aivorah01/indian-curriculum-papers/main/';
const get = (n) => request(app).get(`/teacher/syllabus/topic/papers-${n}/resources`).query({ grade: 'Grade 9', subject: 'English', curriculum: 'CBSE' });

beforeEach(() => { mockPaths.length = 0; });

test('the stored paperPath is used, not a folder guessed from the title', async () => {
  mockPaths.push({ subject: 'School-Papers', filename: 'Mathematics_Worksheet_QP.pdf', paperPath: 'CBSE/Class-9/School-Papers/2015-16/Mathematics_Worksheet_QP.pdf' });
  const r = await get(0);
  expect(r.body.resources[0]).toEqual(expect.objectContaining({ resourceType: 'BOOK_REFERENCE', status: 'READY' }));
  expect(r.body.resources[0].payload.pdfUrl).toBe(`${RAW}CBSE/Class-9/School-Papers/2015-16/Mathematics_Worksheet_QP.pdf`);
});

test('spaces in a stored path are encoded; a leading slash is dropped', async () => {
  mockPaths.push({ paperPath: '/CBSE/Class-10/Social Science/Paper 1.pdf' });
  expect((await get(0)).body.resources[0].payload.pdfUrl).toBe(`${RAW}CBSE/Class-10/Social%20Science/Paper%201.pdf`);
});

test('an explicit pdfUrl still wins; without either, the old guess from the title is the fallback', async () => {
  mockPaths.push({ pdfUrl: 'https://res.cloudinary.com/x/p.pdf', paperPath: 'CBSE/a.pdf' }, { filename: 'x.pdf' });
  expect((await get(0)).body.resources[0].payload.pdfUrl).toBe('https://res.cloudinary.com/x/p.pdf');
  expect((await get(1)).body.resources[0].payload.pdfUrl).toBe(`${RAW}CBSE/Class-09/English/Paper_1.pdf`);
});
