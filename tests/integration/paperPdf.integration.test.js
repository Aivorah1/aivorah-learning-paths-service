// GET /papers/pdf: serves a Previous Year Paper from the papers repo as an inline PDF (upstream fetch is faked).
const express = require('express');
const request = require('supertest');
const router = require('../../routes/paperPdf');

const app = express();
app.use('/papers', router);
const deps = router._deps;

const pdfBytes = Buffer.from('%PDF-1.4 fake paper');
const upstream = (status, body = pdfBytes, headers = {}) => ({
  ok: status >= 200 && status < 300,
  status,
  headers: new Headers({ 'content-length': String(body.length), ...headers }),
  body: status === 200 ? new Blob([body]).stream() : null,
});

beforeAll(() => jest.spyOn(console, 'error').mockImplementation(() => {}));
beforeEach(() => { deps.fetch = jest.fn(async () => upstream(200)); });

test('returns the paper as an inline PDF the browser can show, fetched from the papers repo only', async () => {
  const r = await request(app).get('/papers/pdf').query({ path: 'CBSE/Class-09/Science/2018-19_Science_Sample_QP.pdf' }).buffer(true).parse((res, cb) => {
    const chunks = []; res.on('data', (c) => chunks.push(c)); res.on('end', () => cb(null, Buffer.concat(chunks)));
  });
  expect(r.status).toBe(200);
  expect(r.headers['content-type']).toBe('application/pdf');
  expect(r.headers['content-disposition']).toBe('inline; filename="2018-19_Science_Sample_QP.pdf"');
  expect(r.headers['x-frame-options']).toBeUndefined();
  expect(r.body.equals(pdfBytes)).toBe(true);
  expect(deps.fetch.mock.calls[0][0]).toBe('https://raw.githubusercontent.com/aivorah01/indian-curriculum-papers/main/CBSE/Class-09/Science/2018-19_Science_Sample_QP.pdf');
});

test('spaces in names are encoded for the upstream request', async () => {
  await request(app).get('/papers/pdf').query({ path: 'CBSE/Class-10/Social Science/Paper 1.pdf' });
  expect(deps.fetch.mock.calls[0][0]).toBe('https://raw.githubusercontent.com/aivorah01/indian-curriculum-papers/main/CBSE/Class-10/Social%20Science/Paper%201.pdf');
});

test('only .pdf paths inside the repo are accepted', async () => {
  for (const path of ['', '../secret.pdf', 'CBSE/../../x.pdf', 'CBSE/notes.txt', 'https://evil.example/x.pdf', 'CBSE/a;b.pdf']) {
    expect((await request(app).get('/papers/pdf').query({ path })).status).toBe(400);
  }
  expect(deps.fetch).not.toHaveBeenCalled();
});

test('a missing paper is 404, an upstream failure 502, a huge file 413', async () => {
  deps.fetch = jest.fn(async () => upstream(404));
  expect((await request(app).get('/papers/pdf').query({ path: 'CBSE/x.pdf' })).status).toBe(404);
  deps.fetch = jest.fn(async () => upstream(500));
  expect((await request(app).get('/papers/pdf').query({ path: 'CBSE/x.pdf' })).status).toBe(502);
  deps.fetch = jest.fn(async () => { throw new Error('timeout'); });
  expect((await request(app).get('/papers/pdf').query({ path: 'CBSE/x.pdf' })).status).toBe(502);
  deps.fetch = jest.fn(async () => upstream(200, pdfBytes, { 'content-length': String(50 * 1024 * 1024) }));
  expect((await request(app).get('/papers/pdf').query({ path: 'CBSE/x.pdf' })).status).toBe(413);
});
