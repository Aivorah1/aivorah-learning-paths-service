/**
 * routes/icseBook.js — the ICSE "View in Book" page.
 *
 * ICSE has no free official textbook PDF (CISCE schools use private
 * publishers' books), so an ICSE lesson's book pane opens this page instead:
 * one chapter of the ICSE study material laid out like a textbook chapter —
 * introduction and key terms, each section in book order, worked examples,
 * then the exercises. The app frames it exactly like a teacher's uploaded book
 * (payload.bookUrl) and appends "#page=N"; N is the topic's place in the
 * chapter, and the page scrolls to that section.
 *
 *   GET /icse/book?grade=Grade 9&subject=Biology&chapter=2
 */
const express = require('express');
const { icseBook } = require('../services/icseBooks');
const { boardChapterMaterial } = require('../services/qdrant');

const router = express.Router();

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// Paragraphs and single line breaks, escaped.
const paras = (text) => esc(text).split(/\n{2,}/).map((p) => `<p>${p.replace(/\n/g, '<br>')}</p>`).join('');
// A section's own heading is already the section title: "Cell Theory Points: Three tenets…" → "Three tenets…".
const body = (text, heading) => {
  const t = String(text || '').trim();
  const prefix = `${heading}:`;
  return t.toLowerCase().startsWith(prefix.toLowerCase()) ? t.slice(prefix.length).trim() : t;
};

const TYPE_LABEL = { definition: 'Key terms', key_facts: 'Key facts', formula: 'Formulae' };
const PRACTICE = new Set(['worked_example', 'exercise']);

function renderChapter({ grade, subject, chapter, material }) {
  const n = String(grade).match(/(\d+)/)?.[1] || '';
  const sections = chapter.topics.map((topic, i) => {
    const items = material.filter((m) => m.topic === topic && !PRACTICE.has(m.type));
    const groups = new Map();
    for (const m of items) {
      const label = TYPE_LABEL[m.type] || '';
      if (!groups.has(label)) groups.set(label, []);
      groups.get(label).push(m);
    }
    const parts = [...groups.entries()].map(([label, ms]) => (label
      ? `<div class="box"><div class="box-title">${esc(label)}</div>${ms.map((m) => paras(body(m.text, topic))).join('')}</div>`
      : ms.map((m) => paras(body(m.text, topic))).join('')));
    const title = i === 0 ? 'Introduction' : topic;
    return `<section id="t${i + 1}"><h2><span class="num">${i + 1}</span>${esc(title)}</h2>${parts.join('') || '<p class="muted">This section is taught in the lesson.</p>'}</section>`;
  });
  const worked = material.filter((m) => m.type === 'worked_example');
  const exercises = material.filter((m) => m.type === 'exercise');
  const list = (ms) => `<ol>${ms.map((m) => `<li>${paras(m.text)}</li>`).join('')}</ol>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(`Chapter ${chapter.chapter}: ${chapter.title}`)}</title>
<style>
:root{--ink:#2b2622;--muted:#7a6f66;--line:#e6dccf;--paper:#fffdf8;--accent:#b5562a;--tint:#f7efe3}
*{box-sizing:border-box}body{margin:0;background:var(--paper);color:var(--ink);font:16px/1.65 Georgia,'Noto Serif','Noto Serif Devanagari',serif}
main{max-width:760px;margin:0 auto;padding:28px 22px 60px}
.kicker{font:600 12px/1.4 system-ui,sans-serif;letter-spacing:.08em;text-transform:uppercase;color:var(--muted)}
h1{font-size:28px;line-height:1.25;margin:6px 0 4px}h1 .chap{color:var(--accent)}
.lead{color:var(--muted);font-size:14px;margin:0 0 22px;font-family:system-ui,sans-serif}
section{padding:14px 0 6px;border-top:1px solid var(--line);scroll-margin-top:12px}
section.here{background:linear-gradient(90deg,var(--tint),transparent 70%);margin:0 -12px;padding:14px 12px 6px;border-radius:8px}
h2{font-size:19px;margin:6px 0 8px;display:flex;gap:10px;align-items:baseline}
h2 .num{font:700 12px system-ui,sans-serif;color:#fff;background:var(--accent);border-radius:999px;padding:2px 8px}
p{margin:0 0 10px}.muted{color:var(--muted);font-style:italic}
.box{background:var(--tint);border-left:3px solid var(--accent);border-radius:6px;padding:10px 14px;margin:8px 0 12px}
.box-title{font:700 12px system-ui,sans-serif;text-transform:uppercase;letter-spacing:.06em;color:var(--accent);margin-bottom:4px}
.end h2{color:var(--accent)}ol{padding-left:22px}li{margin-bottom:8px}li p{margin:0}
</style></head><body><main>
<div class="kicker">ICSE · Class ${esc(n)} · ${esc(subject)}</div>
<h1><span class="chap">Chapter ${esc(chapter.chapter)}:</span> ${esc(chapter.title)}</h1>
<p class="lead">Aivorah ICSE study book · ${chapter.topics.length} section${chapter.topics.length === 1 ? '' : 's'}</p>
${sections.join('\n')}
${worked.length ? `<section class="end" id="worked"><h2>Worked examples</h2>${list(worked)}</section>` : ''}
${exercises.length ? `<section class="end" id="exercises"><h2>Exercises</h2>${list(exercises)}</section>` : ''}
</main><script>
(function(){var m=/page=(\\d+)/.exec(location.hash);var el=m&&document.getElementById('t'+m[1]);if(el){el.classList.add('here');el.scrollIntoView();}})();
</script></body></html>`;
}

router.get('/book', async (req, res) => {
  const { grade, subject } = req.query;
  const book = icseBook(grade, subject);
  const chapter = book?.chapters.find((ch) => String(ch.chapter) === String(req.query.chapter));
  if (!book || !chapter) return res.status(404).type('text/plain').send('No ICSE book chapter here.');
  try {
    const material = await boardChapterMaterial(grade, book.material, chapter.topics);
    res.set('Cache-Control', 'public, max-age=3600');
    res.type('html').send(renderChapter({ grade, subject: book.subject, chapter, material }));
  } catch (err) {
    console.error('[icse/book] error:', err.message);
    res.status(502).type('text/plain').send('The book page could not be loaded. Please try again.');
  }
});

router.renderChapter = renderChapter;
module.exports = router;
