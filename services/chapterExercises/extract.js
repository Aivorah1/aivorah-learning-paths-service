// Inputs for scripts/build-chapter-exercises.cjs: which NCERT chapters to build, the prompt that asks the model to
// copy a chapter's end-of-chapter questions from the chapter PDF, and the chapter_exercises row that gets saved.
const fs = require('fs');
const path = require('path');

const gradeNo = (g) => Number(String(g).replace(/\D/g, '')) || 0;

// Every NCERT chapter in data/curricula, one entry per chapter PDF (a PDF listed under two subjects is kept once).
function chapterList(root, { grades = null, subjects = null, books = null, pdfs = null } = {}) {
  const cat = JSON.parse(fs.readFileSync(path.join(root, 'data', 'book-catalog.json'), 'utf8'));
  const catalog = cat.books || cat;
  const seen = new Set();
  const out = [];
  const files = fs.readdirSync(path.join(root, 'data', 'curricula')).filter((f) => f.endsWith('-chapters.json')).sort();
  for (const f of files) {
    const j = JSON.parse(fs.readFileSync(path.join(root, 'data', 'curricula', f), 'utf8'));
    const code = j.code || f.split('-').slice(-2)[0];
    if (!j.subject || catalog[code]?.hidden) continue;
    const grade = gradeNo(j.grade);
    for (const c of j.chapters || []) {
      const pdf = String(c.pdfFile || '').toLowerCase();
      if (!pdf || seen.has(pdf)) continue;
      seen.add(pdf);
      out.push({
        curriculum: j.curriculum || 'CBSE', grade, subject: j.subject, code, book: catalog[code]?.title || code,
        chapterNo: Number(c.chapter), chapterTitle: c.title || '', pdf, bookPath: c.bookPath,
      });
    }
  }
  // Filters apply after de-duplication, so a book listed under two subjects keeps the subject of its first file
  // (e.g. jemh1, the Class 10 Maths book, also listed under Science, stays Mathematics).
  return out.filter((u) => (!grades || grades.includes(u.grade))
    && (!subjects || subjects.includes(String(u.subject).toLowerCase()))
    && (!books || books.includes(String(u.code).toLowerCase()))
    && (!pdfs || pdfs.includes(u.pdf) || pdfs.includes(u.pdf.replace(/\.pdf$/, ''))));
}

const language = (subject) => (/hindi/i.test(subject) ? 'Hindi (Devanagari script)' : /urdu/i.test(subject) ? 'Urdu (Urdu script)'
  : /sanskrit/i.test(subject) ? 'Sanskrit/Hindi (Devanagari script)' : 'the language the book is printed in');

// What to copy. 'end' (default): the end-of-chapter block. 'all': every question set the chapter gives students,
// for books (e.g. the new English readers) that print their exercises after each reading instead of at the end.
const SCOPE_END = `Copy, exactly as printed, the questions the chapter gives students to answer at its END: the end-of-chapter exercise block(s), whatever the book calls them (e.g. "Exercises", "Questions", "Let us reflect", "Let us discuss", "Think and answer", "Reading is fun", "Let us write", "Figure it Out", "Project/Activity").
If the book places its numbered exercise sets after sections instead (e.g. "Exercise 1.1", "Exercise 1.2" in a Maths book), copy every numbered exercise set in the order printed.
Do NOT copy: question boxes printed in the middle of the chapter between sections (e.g. the short "Questions" boxes in Science), worked examples, solutions or answers, summaries, "What you have learnt", or notes for teachers.`;
const SCOPE_ALL = `Copy, exactly as printed, EVERY set of questions and tasks the chapter gives students to answer or do, wherever it is printed: the questions after each reading or section (e.g. "Reading for Meaning", "Reflect and Respond", "Let us discuss", "Think and answer", "Vocabulary and Structures in Context", "Listen and Respond", "Speaking Activity", "Writing Task", "Figure it Out", "Exercises"), in the order printed. Keep each set under its own printed heading.
Do NOT copy: the reading texts, stories or poems themselves, explanations, worked examples, solutions or answers, tips or "points to remember" boxes, transcripts, or notes for teachers.`;

function buildExtractPrompt(u, pages, { scope = 'end' } = {}) {
  return `The attached PDF is Chapter ${u.chapterNo} "${u.chapterTitle}" (${pages} pages) of the NCERT Grade ${u.grade} ${u.subject} textbook "${u.book}".

${scope === 'all' ? SCOPE_ALL : SCOPE_END}

Rules:
- Word for word, in ${language(u.subject)}, with the book's own headings, question numbers ("1", "2", "Q3"), sub-part labels ("(a)", "(i)") and option labels. Never reword, shorten, translate, merge, fix or add questions.
- Maths and science notation as plain Unicode text (x², √3, ½, π, ≤, →, H₂O), a fraction as a/b.
- Choice questions: "options" holds the answer choices to pick from. If a choice question first lists statements (e.g. (a)-(d)) and then answer choices (e.g. (i)-(iv)), the statements go in "parts" and the answer choices in "options".
- Sub-questions (a), (b), ... that each need their own answer go in "parts".
- A box printed under its own heading (e.g. "Group Activity", "Project") is its own section. "number" is the printed question number only; use "" when none is printed.
- A printed table that is part of the question (e.g. match the columns, fill in the table) goes in "table" as headers and rows.
- If a question needs a picture or figure from the book, keep its text and set "hasFigure": true.
- "type": "mcq" (choose from options), "true_false", "fill_blank", "match", "short" (a line or two), "long" (a paragraph or working), or "activity" (something to do, draw, find out or discuss, not to answer in writing).
- "page": the PDF page the question is on (first attached page = 1).
- If the chapter prints no such questions, return {"sections": []}.

Output ONLY JSON:
{"sections":[{"heading":"as printed","instructions":"any line printed under the heading, else empty","page":N,"questions":[{"number":"1","text":"...","type":"short","options":[{"label":"(a)","text":"..."}],"parts":[{"label":"(a)","text":"..."}],"table":{"headers":["..."],"rows":[["..."]]},"page":N,"hasFigure":false}]}]}`;
}

function toRow(u, normalized, verification, status, model) {
  return {
    pdf_file: u.pdf,
    curriculum: u.curriculum || 'CBSE',
    grade: u.grade,
    subject: u.subject,
    book_code: u.code,
    chapter_no: u.chapterNo,
    chapter_title: u.chapterTitle || null,
    sections: normalized.sections,
    question_count: normalized.questionCount,
    page_from: normalized.pageFrom,
    page_to: normalized.pageTo,
    verification,
    status,
    source: 'ncert_pdf',
    model,
    updated_at: new Date().toISOString(),
  };
}

module.exports = { chapterList, buildExtractPrompt, toRow };
