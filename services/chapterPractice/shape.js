// Chapter practice: the four parts a chapter's Practice screen shows, kept in the RAG
// (Qdrant collection aivorah_chapter_practice_v1, one point per item):
//   question     — the book's own end-of-chapter questions (Question bank), copied as printed
//   illustration — the book's worked / solved examples, copied as printed
//   faq          — frequently asked questions written from this chapter only
//   rubric       — how answers to this chapter's questions are assessed (one per chapter)
// Pure functions only: the build script, the routes and the tests share them.
const { normalizeExercises } = require('../chapterExercises/shape');

const COLLECTION = 'aivorah_chapter_practice_v1';
const KINDS = ['question', 'illustration', 'faq', 'rubric'];
const LEVELS = ['excellent', 'good', 'developing', 'beginning'];
const str = (v, max = 3000) => (typeof v === 'string' ? v.replace(/\r\n?/g, '\n').replace(/[ \t]+/g, ' ').trim().slice(0, max) : '');
const slug = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 24);

// The key a chapter's practice is stored under: the chapter PDF for CBSE ("iesc101.pdf"); for ICSE
// (no PDF) a PDF-shaped name, so the existing chapter-exercises route and app screen take it as-is.
function icseChapterKey(grade, subject, chapter) {
  const g = String(grade).match(/(\d+)/)?.[1] || '0';
  return `icse-${g}-${slug(subject)}-${String(chapter).padStart(2, '0')}.pdf`;
}

const language = (subject) => (/hindi/i.test(subject) ? 'Hindi (Devanagari script)' : /urdu/i.test(subject) ? 'Urdu (Urdu script)'
  : /sanskrit/i.test(subject) ? 'Sanskrit/Hindi (Devanagari script)' : 'the language the chapter is written in');

const EXTRAS = (lang, grade) => `
ILLUSTRATIONS — copy every worked or solved example the chapter prints ("Example 1", "Solved example", "Illustration"), word for word in ${lang}: its problem, its solution steps in order, and its final answer. Never invent one; if the chapter prints none, return [].

FAQS — write 8 to 12 questions a Grade ${grade} student commonly asks about THIS chapter, each with a short, correct answer (2-4 sentences) taken only from the chapter's content. In ${lang}. No questions about other chapters.

RUBRIC — how a teacher marks answers to this chapter's questions: 3 to 5 criteria (e.g. understanding of the concept, use of key terms, steps/working, accuracy, presentation), each described at four levels: excellent, good, developing, beginning (one sentence each, specific to this chapter). Plus "byType": one sentence each on what a full-mark answer looks like for "mcq", "short", "long" and "activity" questions here.`;

const SHAPE = `{"questionBank":{"sections":[{"heading":"as printed","instructions":"","page":N,"questions":[{"number":"1","text":"...","type":"short","options":[{"label":"(a)","text":"..."}],"parts":[{"label":"(a)","text":"..."}],"table":{"headers":["..."],"rows":[["..."]]},"page":N,"hasFigure":false,"answer":"only if the source prints it, else omit"}]}]},
"illustrations":[{"title":"Example 1","problem":"...","steps":["..."],"answer":"...","page":N}],
"faqs":[{"question":"...","answer":"..."}],
"rubric":{"criteria":[{"criterion":"...","excellent":"...","good":"...","developing":"...","beginning":"..."}],"byType":{"mcq":"...","short":"...","long":"...","activity":"..."}}}`;

// CBSE: the model reads the chapter PDF.
function buildPdfPrompt(u, pages) {
  const lang = language(u.subject);
  return `The attached PDF is Chapter ${u.chapterNo} "${u.chapterTitle}" (${pages} pages) of the ${u.curriculum === 'ICSE' ? 'ICSE' : 'NCERT'} Grade ${u.grade} ${u.subject} textbook "${u.book}".

QUESTION BANK — copy, exactly as printed, the questions the chapter gives students to answer at its END (whatever the book calls them: "Exercises", "Questions", "Let us reflect", "Think and answer", "Figure it Out", "Project/Activity"). If the book prints numbered exercise sets after sections instead ("Exercise 1.1", "Exercise 1.2"), copy every set in order. Do NOT copy mid-chapter question boxes, worked examples, answers, summaries or teacher notes here.
Word for word in ${lang}, with the book's headings, question numbers, sub-part labels and option labels; never reword, shorten, translate, merge or add. Maths/science notation as plain Unicode (x², √3, ½, H₂O). "options" are the choices to pick from; sub-questions needing their own answer go in "parts"; a printed table that is part of the question goes in "table"; a question needing a book figure keeps its text with "hasFigure": true. "type": mcq, true_false, fill_blank, match, short, long or activity. "page": the PDF page (first attached page = 1).
${EXTRAS(lang, u.grade)}

Output ONLY JSON:
${SHAPE}`;
}

// CBSE, when the chapter PDF cannot be downloaded (books not in storage, or published by CBSE rather than
// NCERT): the model reads the chapter's text as stored in the CBSE RAG, in pieces that may be out of order.
function buildTextPrompt(u, pieces) {
  const lang = language(u.subject);
  const text = pieces.map((t, i) => `--- piece ${i + 1} ---\n${t}`).join('\n\n').slice(0, 120000);
  return `Below is the text of Chapter ${u.chapterNo} "${u.chapterTitle}" of the ${/\bCBSE\b/.test(u.book || '') ? 'CBSE' : 'NCERT'} Grade ${u.grade} ${u.subject} textbook "${u.book}", extracted from the book in pieces. The pieces may be out of order or overlap; some layout and figures are lost.

QUESTION BANK — copy, exactly as written in the text, the questions the chapter gives students to answer at its END (whatever the book calls them: "Exercises", "Questions", "Let us reflect", "Think and answer", "Figure it Out", "Project/Activity"), and every numbered exercise set ("Exercise 1.1", "Exercise 1.2") in order. Do NOT copy mid-chapter question boxes, worked examples, answers, summaries or teacher notes here. If the text has no such questions, return "sections": [].
Word for word in ${lang}, with the book's headings, question numbers, sub-part labels and option labels; never reword, shorten, translate, merge, complete or add — skip a question whose text is cut off. Maths/science notation as plain Unicode (x², √3, ½, H₂O). "options" are the choices to pick from; sub-questions needing their own answer go in "parts"; a printed table that is part of the question goes in "table"; a question that refers to a figure keeps its text with "hasFigure": true. "type": mcq, true_false, fill_blank, match, short, long or activity. Omit every "page" field.
${EXTRAS(lang, u.grade).replace('the chapter prints', 'the text gives')}

Output ONLY JSON:
${SHAPE}

TEXT:
${text}`;
}

// ICSE: the model reads the chapter's study material (no PDF exists).
function buildMaterialPrompt(u, material) {
  const lang = language(u.subject);
  const lines = material.map((m) => `[${m.type}${m.topic ? ` · ${m.topic}` : ''}] ${m.text}`).join('\n\n').slice(0, 60000);
  return `Below is the complete study material for Chapter ${u.chapterNo} "${u.chapterTitle}" of ICSE Class ${u.grade} ${u.subject}. Each block is tagged with its type.

QUESTION BANK — every block tagged [exercise] is a practice question, usually written "Question: … Answer: …". Copy each one word for word as a question: "text" is the question, "answer" its printed answer. Group them in one section headed "Exercises" (a different heading only if the material gives one). Choice questions keep their options; "type": mcq, true_false, fill_blank, match, short, long or activity. Never invent, reword or drop a question.
${EXTRAS(lang, u.grade).replace('the chapter prints', 'the material gives (blocks tagged [worked_example])')}

Output ONLY JSON:
${SHAPE}

MATERIAL:
${lines}`;
}

// ICSE: the question bank and illustrations are already in the RAG (built from the material without AI);
// only the FAQs and the rubric are written.
function buildExtrasPrompt(u, material) {
  const lang = language(u.subject);
  const lines = material.filter((m) => m.type !== 'exercise').map((m) => `[${m.type}${m.topic ? ` · ${m.topic}` : ''}] ${m.text}`).join('\n\n').slice(0, 40000);
  return `Below is the study material for Chapter ${u.chapterNo} "${u.chapterTitle}" of ICSE Class ${u.grade} ${u.subject}.
${EXTRAS(lang, u.grade).replace(/\nILLUSTRATIONS[\s\S]*?\n\n/, '\n')}

Output ONLY JSON:
{"faqs":[{"question":"...","answer":"..."}],"rubric":{"criteria":[{"criterion":"...","excellent":"...","good":"...","developing":"...","beginning":"..."}],"byType":{"mcq":"...","short":"...","long":"...","activity":"..."}}}

MATERIAL:
${lines}`;
}

function cleanIllustrations(list) {
  return (Array.isArray(list) ? list : []).slice(0, 40).map((x, i) => ({
    title: str(x?.title, 120) || `Example ${i + 1}`,
    problem: str(x?.problem),
    steps: (Array.isArray(x?.steps) ? x.steps : []).map((s) => str(s, 800)).filter(Boolean).slice(0, 25),
    answer: str(x?.answer, 800),
    ...(Number.isInteger(x?.page) && x.page > 0 ? { page: x.page } : {}),
  })).filter((x) => x.problem || x.steps.length);
}

function cleanFaqs(list) {
  return (Array.isArray(list) ? list : []).slice(0, 15)
    .map((x) => ({ question: str(x?.question, 400), answer: str(x?.answer, 1200) }))
    .filter((x) => x.question && x.answer);
}

function cleanRubric(r) {
  const criteria = (Array.isArray(r?.criteria) ? r.criteria : []).slice(0, 6).map((c) => ({
    criterion: str(c?.criterion, 120),
    ...Object.fromEntries(LEVELS.map((l) => [l, str(c?.[l], 400)])),
  })).filter((c) => c.criterion && LEVELS.every((l) => c[l]));
  const byType = Object.fromEntries(['mcq', 'short', 'long', 'activity'].map((t) => [t, str(r?.byType?.[t], 400)]).filter(([, v]) => v));
  return criteria.length ? { criteria, byType } : null;
}

// Answers printed in the source (ICSE material) travel with their question.
function keepAnswers(parsedSections, normalized) {
  const answers = new Map();
  (Array.isArray(parsedSections) ? parsedSections : []).forEach((s, si) => (s?.questions || []).forEach((q, qi) => {
    const a = str(q?.answer, 1500);
    if (a) answers.set(`${si}|${qi}`, a);
  }));
  if (!answers.size) return normalized;
  normalized.sections.forEach((s, si) => s.questions.forEach((q, qi) => {
    const a = answers.get(`${si}|${qi}`);
    if (a) q.answer = a;
  }));
  return normalized;
}

/** The model's reply → { questionBank: {sections, questionCount}, illustrations, faqs, rubric }. */
function normalizePractice(parsed) {
  const raw = parsed?.questionBank?.sections;
  const questionBank = keepAnswers(raw, normalizeExercises({ sections: raw || [] }));
  return {
    questionBank,
    illustrations: cleanIllustrations(parsed?.illustrations),
    faqs: cleanFaqs(parsed?.faqs),
    rubric: cleanRubric(parsed?.rubric),
  };
}

/** RAG points for one chapter: [{ id key, kind, text (embedded), payload }]. */
function toPoints(u, key, p) {
  const base = {
    chapter_key: key, curriculum: u.curriculum, grade: Number(u.grade), subject: u.subject,
    chapter_no: Number(u.chapterNo), chapter_title: u.chapterTitle || '', book: u.book || '',
  };
  const out = [];
  p.questionBank.sections.forEach((s, si) => s.questions.forEach((q, qi) => out.push({
    id: `${key}|q|${si}|${qi}`, kind: 'question',
    text: [q.text, ...(q.parts || []).map((x) => x.text), ...(q.options || []).map((x) => x.text)].filter(Boolean).join(' '),
    payload: { ...base, kind: 'question', order: out.length, section: s.heading, section_index: si, instructions: s.instructions || '', data: q },
  })));
  p.illustrations.forEach((x, i) => out.push({
    id: `${key}|i|${i}`, kind: 'illustration', text: [x.title, x.problem, ...x.steps, x.answer].filter(Boolean).join(' '),
    payload: { ...base, kind: 'illustration', order: i, data: x },
  }));
  p.faqs.forEach((x, i) => out.push({
    id: `${key}|f|${i}`, kind: 'faq', text: `${x.question} ${x.answer}`, payload: { ...base, kind: 'faq', order: i, data: x },
  }));
  // Always one rubric point: it marks the chapter as built (even when the chapter prints no questions).
  out.push({
    id: `${key}|r`, kind: 'rubric', text: `Assessment rubric: ${u.chapterTitle}`,
    payload: { ...base, kind: 'rubric', order: 0, data: p.rubric || { criteria: [], byType: {} }, question_count: p.questionBank.questionCount },
  });
  return out;
}

/** Stored points → the shape the Practice screen gets. */
function fromPoints(points) {
  const by = (k) => points.filter((p) => p.kind === k).sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  const sections = [];
  for (const q of by('question')) {
    let s = sections[sections.length - 1];
    if (!s || s.index !== q.section_index) {
      s = { index: q.section_index, heading: q.section || '', instructions: q.instructions || '', questions: [] };
      sections.push(s);
    }
    s.questions.push(q.data);
  }
  const rubric = by('rubric')[0]?.data || null;
  return {
    sections: sections.map(({ index, ...s }) => s),
    illustrations: by('illustration').map((p) => p.data),
    faqs: by('faq').map((p) => p.data),
    rubric: rubric && rubric.criteria?.length ? rubric : null,
  };
}

module.exports = { COLLECTION, KINDS, icseChapterKey, buildPdfPrompt, buildTextPrompt, buildMaterialPrompt, buildExtrasPrompt, cleanFaqs, cleanRubric, normalizePractice, toPoints, fromPoints };
