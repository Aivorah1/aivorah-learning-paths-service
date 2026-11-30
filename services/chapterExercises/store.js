// Chapter exercises database access (aivorah-db 0035: chapter_exercises, chapter_exercise_answers).
const supabase = require('../supabase');

const CHAPTER_COLS = 'pdf_file, curriculum, grade, subject, book_code, chapter_no, chapter_title, sections, question_count, page_from, page_to, status';
const fail = (error) => { const e = new Error(error.message || 'database error'); e.code = error.code; throw e; };

// Only published chapters reach students.
async function getPublished(pdfFile) {
  const { data, error } = await supabase.from('chapter_exercises').select(CHAPTER_COLS)
    .eq('pdf_file', String(pdfFile).toLowerCase()).eq('status', 'published').maybeSingle();
  if (error) fail(error);
  return data;
}

// Which of these chapters already have published exercises (the syllabus screen shows the button only for them).
async function publishedAmong(pdfFiles) {
  const list = [...new Set((pdfFiles || []).map((p) => String(p).toLowerCase()).filter(Boolean))];
  if (!list.length) return new Set();
  const { data, error } = await supabase.from('chapter_exercises').select('pdf_file')
    .in('pdf_file', list).eq('status', 'published');
  if (error) fail(error);
  return new Set((data || []).map((r) => r.pdf_file));
}

// The student's latest answer to each question of a chapter.
async function latestAnswers(studentId, pdfFile) {
  const { data, error } = await supabase.from('chapter_exercise_answers')
    .select('question_key, answer, verdict, feedback, created_at')
    .eq('student_id', studentId).eq('pdf_file', String(pdfFile).toLowerCase())
    .order('created_at', { ascending: false }).limit(1000);
  if (error) fail(error);
  const out = {};
  for (const r of data || []) if (!out[r.question_key]) out[r.question_key] = { answer: r.answer, verdict: r.verdict, feedback: r.feedback };
  return out;
}

async function saveAnswer(row) {
  const { error } = await supabase.from('chapter_exercise_answers').insert(row);
  if (error) fail(error);
}

// Chapter text the answer check is grounded in: the built lesson sections for this chapter PDF.
async function chapterText(pdfFile, maxChars = 9000) {
  const pdf = String(pdfFile).toLowerCase();
  const [units, maths] = await Promise.all([
    supabase.from('unit_content_sections').select('section_no, section_title, learn').eq('pdf_file', pdf).order('section_no'),
    supabase.from('math_tutor_sections').select('section_no, section_title, tutor').eq('pdf_file', pdf).order('section_no'),
  ]);
  const parts = [];
  for (const s of units.data || []) {
    parts.push(`## ${s.section_title}`);
    for (const b of s.learn?.blocks || []) {
      const t = [b.text, b.sourceText, b.explanation, ...(b.items || []).map((i) => (typeof i === 'string' ? i : [i.term, i.definition, i.meaning, i.name, i.description].filter(Boolean).join(': ')))]
        .filter(Boolean).join(' ');
      if (t) parts.push(t);
    }
  }
  for (const s of maths.data || []) {
    const t = s.tutor || {};
    parts.push(`## ${s.section_title}`, t.intro, t.keyIdea, ...(t.examples || []).map((e) => [e.problem, ...(e.steps || []).map((x) => x.say), e.answer].filter(Boolean).join(' ')));
  }
  return parts.filter(Boolean).join('\n').slice(0, maxChars);
}

module.exports = { getPublished, publishedAmong, latestAnswers, saveAnswer, chapterText };
