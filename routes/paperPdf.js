/**
 * routes/paperPdf.js — Previous Year Papers, served so the browser can show them.
 *
 *   GET /papers/pdf?path=CBSE/Class-09/Science/2018-19_Science_Sample_QP.pdf
 *
 * The papers live in the public GitHub repo aivorah01/indian-curriculum-papers. raw.githubusercontent.com serves
 * them as application/octet-stream with X-Frame-Options: deny, so the website's preview iframe downloads the file
 * instead of showing it (and the repo is too big for jsDelivr). This route fetches the file from that repo only and
 * returns it as an inline PDF the browser's own viewer can display in the lesson page.
 */
const express = require('express');
const { Readable } = require('stream');

const router = express.Router();
const REPO_RAW = 'https://raw.githubusercontent.com/aivorah01/indian-curriculum-papers/main/';
const MAX_BYTES = 40 * 1024 * 1024;
// Letters, digits, spaces and . _ - ( ) in each folder/file name; must end in .pdf; no "..".
const SAFE_PATH = /^(?:[A-Za-z0-9 ._()-]+\/)*[A-Za-z0-9 ._()-]+\.pdf$/i;

const deps = { fetch: (...a) => fetch(...a) };

function cleanPath(p) {
  const s = String(p || '').replace(/^\/+/, '');
  if (!s || s.length > 300 || s.includes('..') || !SAFE_PATH.test(s)) return null;
  return s;
}

router.get('/pdf', async (req, res) => {
  const path = cleanPath(req.query.path);
  if (!path) return res.status(400).json({ error: 'Unknown paper' });
  let upstream;
  try {
    upstream = await deps.fetch(REPO_RAW + path.split('/').map(encodeURIComponent).join('/'), { signal: AbortSignal.timeout(60000) });
  } catch (err) {
    console.error('[papers/pdf] fetch failed:', err.message);
    return res.status(502).json({ error: 'Could not load the paper just now.' });
  }
  if (upstream.status === 404) return res.status(404).json({ error: 'Paper not found' });
  if (!upstream.ok || !upstream.body) return res.status(502).json({ error: 'Could not load the paper just now.' });
  const size = Number(upstream.headers.get('content-length') || 0);
  if (size > MAX_BYTES) return res.status(413).json({ error: 'This paper is too large to preview.' });

  const name = path.split('/').pop().replace(/"/g, '');
  res.set({
    'Content-Type': 'application/pdf',
    'Content-Disposition': `inline; filename="${name}"`,
    'Cache-Control': 'public, max-age=86400',
    ...(size ? { 'Content-Length': String(size) } : {}),
  });
  Readable.fromWeb(upstream.body).on('error', () => res.destroy()).pipe(res);
});

module.exports = router;
module.exports._deps = deps;
module.exports.cleanPath = cleanPath;
