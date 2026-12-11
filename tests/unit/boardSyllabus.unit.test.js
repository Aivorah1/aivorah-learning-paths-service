// ICSE / Cambridge Learning Path: no official textbook yet, but syllabus
// outlines (Supabase) and topic content (Qdrant) were ingested under grade
// labels a student profile never uses ("Class VI", "Stage 6", "IGCSE Year
// 10"). These tests pin the alias resolution, the merge of both sources and
// the "every topic is Coming soon" contract.

const mockScroll = jest.fn();
jest.mock('@qdrant/js-client-rest', () => ({
  QdrantClient: jest.fn().mockImplementation(() => ({ scroll: (...args) => mockScroll(...args) })),
}));

// Minimal chainable Supabase double: records every filter, resolves from a
// per-table fixture filtered the way the real query would be.
const mockDb = { syllabus_chapters: [], syllabus_topics: [], board_syllabus_nodes: [] };
const mockCalls = [];
jest.mock('../../services/supabase', () => ({
  from: (table) => {
    const filters = [];
    const q = {
      select: () => q,
      in: (col, vals) => { filters.push(['in', col, vals]); return q; },
      is: (col, val) => { filters.push(['is', col, val]); return q; },
      ilike: (col, val) => { filters.push(['ilike', col, val]); return q; },
      eq: (col, val) => { filters.push(['eq', col, val]); return q; },
      lte: (col, val) => { filters.push(['lte', col, val]); return q; },
      gte: (col, val) => { filters.push(['gte', col, val]); return q; },
      range: () => q,
      order: () => q,
      then: (resolve) => {
        mockCalls.push({ table, filters });
        const rows = mockDb[table].filter((r) => filters.every(([op, col, v]) => {
          if (op === 'in') return v.includes(r[col]);
          if (op === 'is') return (r[col] ?? null) === v;
          if (op === 'ilike') return String(r[col]).toLowerCase() === String(v).toLowerCase();
          if (op === 'eq') return r[col] === v;
          if (op === 'lte') return r[col] <= v;
          if (op === 'gte') return r[col] >= v;
          return true;
        }));
        return Promise.resolve({ data: rows, error: null }).then(resolve);
      },
    };
    return q;
  },
}));

// ICSE book data (data/icse-books.json), per test: { "<grade>": { "<subject>": { material, chapters } } }.
const mockBooks = {};
jest.mock('../../services/icseBooks', () => ({
  icseBooks: (grade) => mockBooks[String(grade).match(/(\d+)/)?.[1]] || {},
  icseBook: (grade, subject) => {
    const books = mockBooks[String(grade).match(/(\d+)/)?.[1]] || {};
    const name = Object.keys(books).find((k) => k.toLowerCase() === String(subject).trim().toLowerCase());
    return name ? { subject: name, ...books[name] } : null;
  },
}));

const {
  isBoardWithoutBooks, boardGradeAliases, gradeNumber, examYearFor, listBoardSubjects, listBoardSyllabus,
} = require('../../services/boardSyllabus');

beforeEach(() => {
  jest.clearAllMocks();
  mockCalls.length = 0;
  mockDb.syllabus_chapters = [];
  mockDb.syllabus_topics = [];
  mockDb.board_syllabus_nodes = [];
  mockScroll.mockResolvedValue({ points: [], next_page_offset: null });
  for (const k of Object.keys(mockBooks)) delete mockBooks[k];
});

describe('grade alias resolution', () => {
  test('ICSE / Cambridge only', () => {
    expect(isBoardWithoutBooks('ICSE')).toBe(true);
    expect(isBoardWithoutBooks(' cambridge ')).toBe(true);
    expect(isBoardWithoutBooks('CBSE')).toBe(false);
    expect(isBoardWithoutBooks('IB PYP')).toBe(false);
    // ISC (Classes 11-12) and CISCE are the same board as ICSE.
    expect(isBoardWithoutBooks('ISC')).toBe(true);
    expect(isBoardWithoutBooks('cisce')).toBe(true);
  });

  test('parses Grade N, Class roman numerals, Stage N, IGCSE Year N', () => {
    expect(gradeNumber('Grade 6')).toBe(6);
    expect(gradeNumber('Class VI')).toBe(6);
    expect(gradeNumber('Class X')).toBe(10);
    expect(gradeNumber('Stage 3')).toBe(3);
    expect(gradeNumber('IGCSE Year 10')).toBe(10);
  });

  test('ICSE Grade 6 → the "Class VI" label ingestion used', () => {
    expect(boardGradeAliases('ICSE', 'Grade 6')).toEqual(expect.arrayContaining(['Grade 6', 'Class VI', 'Class 6']));
    expect(boardGradeAliases('ICSE', 'Grade 6')).not.toContain('Stage 6');
  });

  test('Cambridge Grade 10 → "Stage 10" / "IGCSE Year 10" too', () => {
    expect(boardGradeAliases('Cambridge', 'Grade 10')).toEqual(expect.arrayContaining(['Grade 10', 'Stage 10', 'IGCSE Year 10']));
  });
});

describe('listBoardSubjects', () => {
  test('ICSE Grade 1: subjects + chapters from the "Class I" syllabus outline', async () => {
    mockDb.syllabus_chapters = [
      { id: 'c1', curriculum: 'ICSE', grade: 'Class I', subject: 'English', unit_no: 1, title: 'Alphabet Fun', school_id: null },
      { id: 'c2', curriculum: 'ICSE', grade: 'Class I', subject: 'Mathematics', unit_no: 1, title: 'Numbers 1 to 20', school_id: null },
      // a school's own upload is not the board syllabus
      { id: 'c3', curriculum: 'ICSE', grade: 'Class I', subject: 'Art', unit_no: 1, title: 'School only', school_id: 's1' },
      // other grade
      { id: 'c4', curriculum: 'ICSE', grade: 'Class II', subject: 'English', unit_no: 1, title: 'Nope', school_id: null },
    ];
    mockDb.syllabus_topics = [
      { id: 't1', chapter_id: 'c1', topic_order: 0, name: 'Vowels' },
      { id: 't2', chapter_id: 'c1', topic_order: 1, name: 'Consonants' },
      { id: 't3', chapter_id: 'c2', topic_order: 0, name: 'Counting' },
    ];
    const subjects = await listBoardSubjects('ICSE', 'Grade 1');
    expect(subjects.map((s) => s.subject)).toEqual(['English', 'Mathematics']);
    expect(subjects[0]).toMatchObject({
      topicCount: 2, units: ['Alphabet Fun'], chapters: [{ unitNo: 1, title: 'Alphabet Fun' }], comingSoon: true,
    });
    expect(subjects[0].topics.map((t) => t.topic)).toEqual(['Vowels', 'Consonants']);
  });

  test('Qdrant-only subjects are listed too, matched across grade aliases', async () => {
    mockScroll.mockResolvedValueOnce({
      points: [
        { payload: { curriculum: 'ICSE', grade: 'Class VI', subject: 'Geography', topic: 'Maps and Globes' } },
        { payload: { curriculum: 'ICSE', grade: 'Class VI', subject: 'Geography', topic: 'iemr101' } }, // junk
      ],
      next_page_offset: null,
    });
    const subjects = await listBoardSubjects('ICSE', 'Grade 6');
    expect(subjects).toEqual([expect.objectContaining({ subject: 'Geography', topicCount: 1, comingSoon: true })]);
    const filter = mockScroll.mock.calls[0][1].filter;
    expect(filter.must).toEqual(expect.arrayContaining([
      { key: 'grade', match: { any: expect.arrayContaining(['Grade 6', 'Class VI']) } },
      { key: 'curriculum', match: { any: expect.arrayContaining(['ICSE']) } },
    ]));
  });

  test('Cambridge also reads the Grade 1-5 topic maps in the second collection', async () => {
    mockScroll.mockImplementation((collection) => Promise.resolve({
      points: collection === 'aivorah_curriculum_chunks_v1'
        ? [{ payload: { curriculum: 'Cambridge', grade: 'Grade 3', subject: 'Science', topic: 'Plant Parts and Functions', unit: 'Science Grade 3 Topic Map' } }]
        : [],
      next_page_offset: null,
    }));
    const subjects = await listBoardSubjects('Cambridge', 'Grade 3');
    expect(subjects).toEqual([expect.objectContaining({ subject: 'Science', topicCount: 1 })]);
    expect(subjects[0].topics[0].unit).toBe('Topics');
  });

  test('a Supabase or Qdrant failure degrades to whatever the other source has', async () => {
    mockScroll.mockRejectedValue(new Error('qdrant down'));
    mockDb.syllabus_chapters = [{ id: 'c1', curriculum: 'Cambridge', grade: 'Stage 4', subject: 'English', unit_no: 1, title: 'Stories', school_id: null }];
    const subjects = await listBoardSubjects('Cambridge', 'Grade 4');
    expect(subjects.map((s) => s.subject)).toEqual(['English']);
  });
});

describe('Cambridge Primary / Lower Secondary strands', () => {
  const strand = (id, subject, ordinal, title, [from, to] = [1, 6]) => ({
    id, board: 'CAMBRIDGE', subject, version: `${subject}-public`, year_from: 2020, year_to: 2030, level: 'UNIT', parent_id: null, ordinal, title, grade_from: from, grade_to: to,
  });

  test('a Primary class shows the official strands instead of the AI outline', async () => {
    mockDb.board_syllabus_nodes = [strand('n1', 'Mathematics', 1, 'Number'), strand('n2', 'Mathematics', 2, 'Geometry and Measure')];
    mockDb.syllabus_chapters = [{ id: 'c1', curriculum: 'Cambridge', grade: 'Stage 4', subject: 'Social Studies', unit_no: 1, title: 'Maps', school_id: null }];
    const subjects = await listBoardSubjects('Cambridge', 'Grade 4');
    expect(subjects.map((s) => s.subject)).toEqual(['Mathematics']);
    expect(subjects[0].units).toEqual(['Number', 'Geometry and Measure']);
  });

  test('strands only reach the classes of their stage', async () => {
    mockDb.board_syllabus_nodes = [strand('n1', 'Mathematics', 1, 'Number', [7, 8])];
    expect(await listBoardSubjects('Cambridge', 'Grade 6')).toEqual([]);
    expect((await listBoardSubjects('Cambridge', 'Grade 8')).map((s) => s.subject)).toEqual(['Mathematics']);
  });

  test('a strand with no topics opens as one Coming soon topic of the same name', async () => {
    mockDb.board_syllabus_nodes = [strand('n1', 'Science', 1, 'Earth and Space')];
    const units = await listBoardSyllabus('Cambridge', 'Grade 2', 'Science');
    expect(units).toEqual([expect.objectContaining({ title: 'Earth and Space', topics: [expect.objectContaining({ name: 'Earth and Space' })] })]);
  });
});

describe('ICSE book subjects (laid out like CBSE)', () => {
  afterEach(() => { delete mockDb.cisce_curriculum_nodes; });
  const BIO = { material: ['Biology'], chapters: [
    { chapter: 1, title: 'Biology - An Introduction', topics: ['Biology - An Introduction', 'Branches Of Biology'] },
    { chapter: 2, title: 'Basic Biology (Cell and Tissues)', topics: ['Basic Biology (Cell and Tissues)', 'Cell Theory Points'] },
  ] };

  test('grid: book subjects from their book; official subjects without a book still listed, no duplicates', async () => {
    const year = examYearFor(9);
    mockBooks['9'] = { Biology: BIO };
    mockDb.cisce_curriculum_nodes = [
      { id: 'u1', grade_label: 'Class IX', programme: 'ICSE', level: 'UNIT', exam_year: year, subject: 'Biology', parent_id: null, ordinal: 1, title: 'Basic Biology' },
      { id: 'u2', grade_label: 'Class IX', programme: 'ICSE', level: 'UNIT', exam_year: year, subject: 'Cookery', parent_id: null, ordinal: 1, title: 'Food' },
    ];
    const subjects = await listBoardSubjects('ICSE', 'Grade 9');
    expect(subjects.map((s) => [s.subject, s.comingSoon])).toEqual([['Biology', false], ['Cookery', true]]);
    expect(subjects[0]).toMatchObject({
      topicCount: 4,
      units: ['Biology - An Introduction', 'Basic Biology (Cell and Tissues)'],
      chapters: [{ unitNo: 1, title: 'Biology - An Introduction' }, { unitNo: 2, title: 'Basic Biology (Cell and Tissues)' }],
    });
  });

  test('syllabus: a book subject is its chapters in order, every topic a lesson, with its practice key; no outline read', async () => {
    mockBooks['9'] = { Biology: BIO };
    // The RAG has practice for chapter 2 only.
    mockScroll.mockResolvedValueOnce({ points: [{ payload: { chapter_key: 'icse-9-biology-02.pdf' } }], next_page_offset: null });
    const units = await listBoardSyllabus('ICSE', 'Grade 9', 'biology');
    expect(units.map((u) => [u.pdfFile, !!u.hasExercises])).toEqual([['icse-9-biology-01.pdf', false], ['icse-9-biology-02.pdf', true]]);
    const [collection, req] = mockScroll.mock.calls[0];
    expect(collection).toBe('aivorah_chapter_practice_v1');
    expect(req.filter.must).toEqual([
      { key: 'kind', match: { value: 'rubric' } },
      { key: 'chapter_key', match: { any: ['icse-9-biology-01.pdf', 'icse-9-biology-02.pdf'] } },
    ]);
    expect(units.map((u) => [u.unitNo, u.title, u.comingSoon, u.pending])).toEqual([[1, 'Biology - An Introduction', false, false], [2, 'Basic Biology (Cell and Tissues)', false, false]]);
    expect(units[1].topics).toEqual([
      { id: 'icse:9:Biology:2:1', name: 'Basic Biology (Cell and Tissues)', kind: 'qdrant', page: '', comingSoon: false },
      { id: 'icse:9:Biology:2:2', name: 'Cell Theory Points', kind: 'qdrant', page: '', comingSoon: false },
    ]);
    expect(mockScroll).toHaveBeenCalledTimes(1);
    expect(mockCalls).toEqual([]);
  });

  test('a subject with no book keeps the official outline; Cambridge never reads ICSE books', async () => {
    mockBooks['9'] = { Biology: BIO };
    mockDb.syllabus_chapters = [{ id: 'c1', curriculum: 'ICSE', grade: 'Class IX', subject: 'Cookery', unit_no: 1, title: 'Food', school_id: null }];
    expect((await listBoardSyllabus('ICSE', 'Grade 9', 'Cookery'))[0]).toMatchObject({ title: 'Food' });
    mockDb.syllabus_chapters = [{ id: 'c2', curriculum: 'Cambridge', grade: 'IGCSE Year 9', subject: 'Biology', unit_no: 1, title: 'Cells', school_id: null }];
    expect((await listBoardSyllabus('Cambridge', 'Grade 9', 'Biology'))[0]).toMatchObject({ title: 'Cells', comingSoon: true });
  });
});

describe('listBoardSyllabus', () => {
  test('chapters + topics from the outline, every topic Coming soon', async () => {
    mockDb.syllabus_chapters = [
      { id: 'c1', curriculum: 'Cambridge', grade: 'IGCSE Year 10', subject: 'Physics', unit_no: 1, title: 'Motion', school_id: null },
      { id: 'c2', curriculum: 'Cambridge', grade: 'IGCSE Year 10', subject: 'Physics', unit_no: 2, title: 'Energy', school_id: null },
    ];
    mockDb.syllabus_topics = [{ id: 't1', chapter_id: 'c1', topic_order: 0, name: 'Speed and Velocity' }];
    const units = await listBoardSyllabus('Cambridge', 'Grade 10', 'Physics');
    expect(units).toEqual([
      { unitNo: 1, title: 'Motion', topics: [{ id: 't1', name: 'Speed and Velocity', kind: 'coming_soon', page: '', comingSoon: true }], comingSoon: true, pending: false },
      { unitNo: 2, title: 'Energy', topics: [expect.objectContaining({ name: 'Energy', comingSoon: true })], comingSoon: true, pending: false },
    ]);
  });

  test('the same chapter stored under two grade labels is listed once', async () => {
    mockDb.syllabus_chapters = [
      { id: 'c1', curriculum: 'ICSE', grade: 'Class VI', subject: 'History', unit_no: 1, title: 'Early Humans', school_id: null },
      { id: 'c2', curriculum: 'ICSE', grade: 'Grade 6', subject: 'History', unit_no: 1, title: 'Early Humans', school_id: null },
    ];
    const units = await listBoardSyllabus('ICSE', 'Grade 6', 'History');
    expect(units).toHaveLength(1);
  });

  test('ICSE: every syllabus topic opens as a lesson by name; Cambridge stays Coming soon', async () => {
    mockDb.syllabus_chapters = [
      { id: 'c1', curriculum: 'ICSE', grade: 'Class VII', subject: 'Biology', unit_no: 1, title: 'Cells', school_id: null },
      { id: 'c2', curriculum: 'ICSE', grade: 'Class VII', subject: 'Biology', unit_no: 2, title: 'Plants', school_id: null },
    ];
    mockDb.syllabus_topics = [
      { id: 't1', chapter_id: 'c1', topic_order: 0, name: 'Cell Structure' },
      { id: 't2', chapter_id: 'c1', topic_order: 1, name: 'Tissues' },
    ];
    const units = await listBoardSyllabus('ICSE', 'Grade 7', 'Biology');
    expect(units[0].topics).toEqual([
      { id: 't1', name: 'Cell Structure', kind: 'qdrant', page: '', comingSoon: false },
      { id: 't2', name: 'Tissues', kind: 'qdrant', page: '', comingSoon: false },
    ]);
    expect(units[0].comingSoon).toBe(false);
    // A chapter with no listed topics opens as one topic of the same name.
    expect(units[1]).toMatchObject({ title: 'Plants', comingSoon: false, topics: [expect.objectContaining({ name: 'Plants', kind: 'qdrant', comingSoon: false })] });
    expect(mockScroll).not.toHaveBeenCalled(); // the outline needs no Qdrant lookup

    mockDb.syllabus_chapters = [{ id: 'c9', curriculum: 'Cambridge', grade: 'IGCSE Year 10', subject: 'Physics', unit_no: 1, title: 'Motion', school_id: null }];
    const cambridge = await listBoardSyllabus('Cambridge', 'Grade 10', 'Physics');
    expect(cambridge[0]).toMatchObject({ comingSoon: true, topics: [expect.objectContaining({ comingSoon: true })] });
  });

  test('no outline: Qdrant topics grouped into chapters (book order); ICSE topics open, Cambridge ones are Coming soon', async () => {
    const pts = (curriculum, grade) => ({
      points: [
        { payload: { curriculum, grade, subject: 'Biology', topic: 'Tissues', unit: 'Tissues', chapter: 2 } },
        { payload: { curriculum, grade, subject: 'Biology', topic: 'Cell Structure', unit: 'Cells', chapter: 1 } },
        { payload: { curriculum, grade, subject: 'Biology', topic: 'Cell Structure', unit: 'Cells', chapter: 1 } },
      ],
      next_page_offset: null,
    });
    mockScroll.mockResolvedValueOnce(pts('ICSE', 'Class VII'));
    const units = await listBoardSyllabus('ICSE', 'Grade 7', 'Biology');
    expect(units.map((u) => [u.unitNo, u.title, u.comingSoon])).toEqual([[1, 'Cells', false], [2, 'Tissues', false]]);
    expect(units[0].topics).toEqual([expect.objectContaining({ name: 'Cell Structure', kind: 'qdrant', comingSoon: false })]);
    // Only the listing fields are read, not each chunk's text.
    expect(mockScroll.mock.calls[0][1].with_payload).toEqual(['subject', 'topic', 'unit', 'chapter']);

    mockScroll.mockReset();
    mockScroll.mockResolvedValue({ points: [], next_page_offset: null });
    mockScroll.mockResolvedValueOnce(pts('Cambridge', 'Stage 7'));
    const cambridge = await listBoardSyllabus('Cambridge', 'Grade 7', 'Biology');
    expect(cambridge.every((u) => u.comingSoon && u.topics.every((t) => t.comingSoon))).toBe(true);
  });
});
