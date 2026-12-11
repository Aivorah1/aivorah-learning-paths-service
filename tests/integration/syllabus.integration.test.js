// Unit tests for routes/syllabus.js — GET /current, GET /topic/:topicId/resources.
// Supabase and the syllabus-map/resourceResolver services are mocked.

const mockStorageList = jest.fn(async () => ({ data: [], error: null }));
const mockStorageDownload = jest.fn(async () => ({ data: null, error: { message: 'not found' } }));
jest.mock('../../services/supabase', () => {
  const chain = {
    select: jest.fn().mockReturnThis(),
    match: jest.fn().mockReturnThis(),
    in: jest.fn().mockReturnThis(),
    order: jest.fn(),
  };
  return {
    from: jest.fn(() => chain),
    _chain: chain,
    storage: { from: jest.fn(() => ({ list: (...a) => mockStorageList(...a), download: (...a) => mockStorageDownload(...a) })) },
  };
});

const mockChaptersFor = jest.fn();
jest.mock('../../services/syllabus-map', () => ({
  chaptersFor: (...args) => mockChaptersFor(...args),
}));

const mockResolveAllResources = jest.fn();
const mockResolveResourcesByTopicName = jest.fn();
jest.mock('../../services/curriculum/resourceResolver', () => ({
  resolveAllResources: (...args) => mockResolveAllResources(...args),
  resolveResourcesByTopicName: (...args) => mockResolveResourcesByTopicName(...args),
}));

const mockTopicsByPdfFile = jest.fn();
jest.mock('../../services/qdrant', () => ({
  topicsByPdfFile: (...args) => mockTopicsByPdfFile(...args),
}));

// AI enrichment pilot (see routes/syllabus.js's topic-by-name/resources
// handler) is mocked to return null (= "no enrichment available") by
// default, so these pre-existing tests never make a real Groq/Supabase call
// and their exact response-body assertions stay unaffected.
process.env.ENRICH_WAIT_MS = '60';
const mockGetOrGenerateEnrichment = jest.fn();
const mockGetCachedEnrichment = jest.fn();
jest.mock('../../services/curriculum/enrichment', () => ({
  getOrGenerateEnrichment: (...args) => mockGetOrGenerateEnrichment(...args),
  getCachedEnrichment: (...args) => mockGetCachedEnrichment(...args),
}));

const mockMathTutorForTopic = jest.fn();
jest.mock('../../services/curriculum/mathTutorSections', () => ({
  mathTutorForTopic: (...args) => mockMathTutorForTopic(...args),
}));

const mockUnitContentForTopic = jest.fn();
const mockLearnWithVisuals = jest.fn((learn) => learn);
jest.mock('../../services/curriculum/unitContentSections', () => ({
  unitContentForTopic: (...args) => mockUnitContentForTopic(...args),
  learnWithVisuals: (...args) => mockLearnWithVisuals(...args),
}));

const mockSectionsByPdf = jest.fn();
const mockSectionByTitle = jest.fn();
jest.mock('../../services/curriculum/bookSections', () => ({
  sectionsByPdf: (...args) => mockSectionsByPdf(...args),
  sectionByTitle: (...args) => mockSectionByTitle(...args),
}));

const mockPublishedAmong = jest.fn();
jest.mock('../../services/chapterExercises/store', () => ({
  publishedAmong: (...args) => mockPublishedAmong(...args),
}));

const express = require('express');
const request = require('supertest');
const supabase = require('../../services/supabase');
const syllabusRoute = require('../../routes/syllabus');

const app = express();
app.use(express.json());
app.use('/teacher/syllabus', syllabusRoute);

beforeEach(() => {
  jest.clearAllMocks();
  mockChaptersFor.mockReturnValue([]); // no book-chapter map by default, so `live` chapters pass through as-is
  mockTopicsByPdfFile.mockResolvedValue(new Map()); // no Qdrant content by default
  mockMathTutorForTopic.mockResolvedValue(null);
  mockUnitContentForTopic.mockResolvedValue(null);
  mockSectionsByPdf.mockResolvedValue(new Map());
  mockSectionByTitle.mockResolvedValue(null);
  mockPublishedAmong.mockResolvedValue(new Set()); // no chapter exercises by default
});

describe('GET /teacher/syllabus/current', () => {
  test('no chapters at all -> empty units list, no crash', async () => {
    supabase._chain.order.mockResolvedValueOnce({ data: [], error: null });

    const res = await request(app).get('/teacher/syllabus/current').query({ grade: 'Grade 4', subject: 'Mathematics' });

    expect(res.status).toBe(200);
    expect(res.body.units).toEqual([]);
  });

  test('a unit whose book sections are built lists those real sections as topics, and loses a Chapter N placeholder name', async () => {
    supabase._chain.order.mockResolvedValueOnce({ data: [], error: null });
    mockChaptersFor.mockReturnValue([{ chapter: 1, title: 'Chapter 1', pdfFile: 'hhbk101.pdf', bookPath: 'grade8/hindi/hhbk101.pdf', subtopics: [] }]);
    mockTopicsByPdfFile.mockResolvedValue(new Map([['hhbk101.pdf', [{ name: 'संज्ञा के भेद' }]]]));
    mockSectionsByPdf.mockResolvedValue(new Map([['hhbk101.pdf', [{ no: 1, title: 'अहमदनगर का किला', page: 1 }, { no: 2, title: 'अतीत का भार', page: 2 }]]]));

    const res = await request(app).get('/teacher/syllabus/current').query({ grade: 'Grade 8', subject: 'Hindi' });
    const u = res.body.units[0];
    expect(u.title).toBe('अहमदनगर का किला');
    expect(u.topics).toEqual([{ name: 'अहमदनगर का किला', kind: 'section', page: 1 }, { name: 'अतीत का भार', kind: 'section', page: 2 }]);
    expect(u.pending).toBe(false);
  });

  test('a chapter with published end-of-chapter exercises is flagged; others are left as they were', async () => {
    supabase._chain.order.mockResolvedValueOnce({ data: [], error: null });
    mockChaptersFor.mockReturnValue([
      { chapter: 1, title: 'Chemical Reactions and Equations', pdfFile: 'JESC101.pdf', subtopics: [] },
      { chapter: 2, title: 'Acids, Bases and Salts', pdfFile: 'jesc102.pdf', subtopics: [] },
    ]);
    mockPublishedAmong.mockResolvedValue(new Set(['jesc101.pdf']));

    const res = await request(app).get('/teacher/syllabus/current').query({ grade: 'Grade 10', subject: 'Science' });

    expect(mockPublishedAmong).toHaveBeenCalledWith(['JESC101.pdf', 'jesc102.pdf']);
    expect(res.body.units[0].hasExercises).toBe(true);
    expect(res.body.units[1]).not.toHaveProperty('hasExercises');
  });

  test('when the exercises lookup fails, the chapter list still loads', async () => {
    supabase._chain.order.mockResolvedValueOnce({ data: [], error: null });
    mockChaptersFor.mockReturnValue([{ chapter: 1, title: 'Light', pdfFile: 'jesc109.pdf', subtopics: [] }]);
    mockPublishedAmong.mockRejectedValue(new Error('relation "chapter_exercises" does not exist'));
    jest.spyOn(console, 'error').mockImplementationOnce(() => {});

    const res = await request(app).get('/teacher/syllabus/current').query({ grade: 'Grade 10', subject: 'Science' });

    expect(res.status).toBe(200);
    expect(res.body.units[0]).toEqual(expect.objectContaining({ unitNo: 1, title: 'Light' }));
    expect(res.body.units[0]).not.toHaveProperty('hasExercises');
  });

  test('chapters with no topics still appear (not silently dropped)', async () => {
    supabase._chain.order
      .mockResolvedValueOnce({ data: [{ id: 'c1', unit_no: 1, title: 'Fractions' }], error: null }) // chapters query
      .mockResolvedValueOnce({ data: [], error: null }); // topics query (chapterIds.length > 0, so goes through .in().order())

    const res = await request(app).get('/teacher/syllabus/current').query({ grade: 'Grade 4', subject: 'Mathematics' });

    expect(res.status).toBe(200);
    expect(res.body.units).toEqual([
      { unitNo: 1, title: 'Fractions', topics: [] },
    ]);
  });

  test('a chapter WITH topics returns them nested under it, ordered', async () => {
    supabase._chain.order
      .mockResolvedValueOnce({ data: [{ id: 'c1', unit_no: 1, title: 'Fractions' }], error: null })
      .mockResolvedValueOnce({
        data: [{ id: 't1', chapter_id: 'c1', topic_order: 1, name: 'Halves', kind: 'lesson', page: 'p.1' }],
        error: null,
      });

    const res = await request(app).get('/teacher/syllabus/current').query({ grade: 'Grade 4', subject: 'Mathematics' });

    expect(res.body.units[0].topics).toEqual([{ id: 't1', name: 'Halves', kind: 'lesson', page: 'p.1' }]);
  });

  test('when the syllabus map throws, falls back gracefully to the live chapters (no 500)', async () => {
    supabase._chain.order.mockResolvedValueOnce({ data: [{ id: 'c1', unit_no: 1, title: 'Fractions' }], error: null })
      .mockResolvedValueOnce({ data: [], error: null });
    mockChaptersFor.mockImplementation(() => { throw new Error('map file missing'); });

    const res = await request(app).get('/teacher/syllabus/current').query({ grade: 'Grade 4', subject: 'Mathematics' });

    expect(res.status).toBe(200);
    expect(res.body.units).toHaveLength(1);
  });

  test('a book chapter with no matching live row appears as pending (greyed out, not dropped)', async () => {
    supabase._chain.order.mockResolvedValueOnce({ data: [], error: null });
    mockChaptersFor.mockReturnValue([
      { chapter: 1, title: 'Whole Numbers', bookPath: '/book/1', subtopics: [] },
    ]);

    const res = await request(app).get('/teacher/syllabus/current').query({ grade: 'Grade 6', subject: 'Mathematics' });

    expect(res.body.units).toEqual([
      expect.objectContaining({ unitNo: 1, title: 'Whole Numbers', pending: true, topics: [] }),
    ]);
  });

  test('a live chapter matched to a book chapter by TITLE (not just number) keeps its real topics', async () => {
    supabase._chain.order
      .mockResolvedValueOnce({ data: [{ id: 'c1', unit_no: 1, title: 'Fractions' }], error: null })
      .mockResolvedValueOnce({ data: [{ id: 't1', chapter_id: 'c1', topic_order: 1, name: 'Halves', kind: 'lesson', page: 'p.1' }], error: null });
    // Book map has "Fractions" at a DIFFERENT chapter number (2) — title match should still find it.
    mockChaptersFor.mockReturnValue([{ chapter: 2, title: 'Fractions', bookPath: '/book/2', subtopics: [] }]);

    const res = await request(app).get('/teacher/syllabus/current').query({ grade: 'Grade 4', subject: 'Mathematics' });

    expect(res.body.units).toEqual([
      expect.objectContaining({ unitNo: 2, title: 'Fractions', pending: false, topics: [{ id: 't1', name: 'Halves', kind: 'lesson', page: 'p.1' }] }),
    ]);
  });

  test('a schoolId query param is passed through to the Supabase filter (B2B tenant scoping)', async () => {
    supabase._chain.order.mockResolvedValueOnce({ data: [], error: null });

    await request(app).get('/teacher/syllabus/current').query({ grade: 'Grade 4', subject: 'Mathematics', schoolId: 'school-42' });

    expect(supabase._chain.match).toHaveBeenCalledWith(
      expect.objectContaining({ school_id: 'school-42' })
    );
  });

  test('no schoolId query param -> the filter omits school_id entirely (not sent as undefined)', async () => {
    supabase._chain.order.mockResolvedValueOnce({ data: [], error: null });

    await request(app).get('/teacher/syllabus/current').query({ grade: 'Grade 4', subject: 'Mathematics' });

    const filterArg = supabase._chain.match.mock.calls[0][0];
    expect(filterArg).not.toHaveProperty('school_id');
  });

  test('two multi-volume book chapters sharing the same real title are de-duplicated to one unit', async () => {
    supabase._chain.order.mockResolvedValueOnce({ data: [], error: null });
    // Two different volumes, same title "Reading Comprehension" — both real titles, not placeholders.
    mockChaptersFor.mockReturnValue([
      { chapter: 1, title: 'Reading Comprehension', bookPath: '/vol1/1', subtopics: [] },
      { chapter: 1, title: 'Reading Comprehension', bookPath: '/vol2/1', subtopics: [] }, // repeats chapter number
    ]);

    const res = await request(app).get('/teacher/syllabus/current').query({ grade: 'Grade 8', subject: 'English' });

    expect(res.body.units).toHaveLength(1);
    expect(res.body.units[0].title).toBe('Reading Comprehension');
  });

  // S04: a single real primer (Grade 2 Hindi, cbse-g2-hindi-bhsr1) has 25
  // genuinely distinct chapters, several of which legitimately share a
  // recurring section-type label ("आनंदमयी कविता" = "Joyful Poem", used for 6
  // different actual poems). These have DIFFERENT chapter numbers (not the
  // multi-volume-restart-numbering case above, which always collides on
  // number too) — the title-based dedupe was incorrectly treating "same
  // label" as "same content" and silently dropping 14 of 25 real chapters.
  test('distinct chapters within ONE book that legitimately share a recurring section title are NOT collapsed', async () => {
    supabase._chain.order.mockResolvedValueOnce({ data: [], error: null });
    mockChaptersFor.mockReturnValue([
      { chapter: 2, title: 'आनंदमयी कविता', bookPath: '/g2/hindi/bhsr102.pdf', subtopics: [] },
      { chapter: 4, title: 'आनंदमयी कविता', bookPath: '/g2/hindi/bhsr104.pdf', subtopics: [] },
      { chapter: 9, title: 'आनंदमयी कविता', bookPath: '/g2/hindi/bhsr109.pdf', subtopics: [] },
    ]);

    const res = await request(app).get('/teacher/syllabus/current').query({ grade: 'Grade 2', subject: 'Hindi' });

    expect(res.body.units).toHaveLength(3);
    expect(res.body.units.map((u) => u.unitNo).sort()).toEqual([2, 4, 9]);
  });

  test('a leftover DB row whose title is still "Chapter N" gets folded into the matching mapped chapter, not shown as a duplicate', async () => {
    // Live DB has a real mapped chapter (unit 1, title "Sets") AND a legacy leftover
    // row at the same unit number whose title was never migrated past "Chapter 1".
    supabase._chain.order
      .mockResolvedValueOnce({
        data: [
          { id: 'c1', unit_no: 1, title: 'Sets' },
          { id: 'c2', unit_no: 1, title: 'Chapter 1' },
        ],
        error: null,
      })
      .mockResolvedValueOnce({
        data: [
          { id: 't1', chapter_id: 'c1', topic_order: 1, name: 'Set operations', kind: 'lesson', page: 'p.1' },
          { id: 't2', chapter_id: 'c2', topic_order: 1, name: 'Leftover topic', kind: 'lesson', page: 'p.9' },
        ],
        error: null,
      });
    mockChaptersFor.mockReturnValue([{ chapter: 1, title: 'Sets', bookPath: '/book/1', subtopics: [] }]);

    const res = await request(app).get('/teacher/syllabus/current').query({ grade: 'Grade 11', subject: 'Mathematics' });

    // Only ONE unit for chapter 1 — the placeholder row's topic is merged in, not a second accordion.
    expect(res.body.units).toHaveLength(1);
    expect(res.body.units[0].topics.map(t => t.name)).toEqual(
      expect.arrayContaining(['Set operations', 'Leftover topic'])
    );
  });

  test('a book chapter with real subtopics maps them to their titles', async () => {
    supabase._chain.order.mockResolvedValueOnce({ data: [], error: null });
    mockChaptersFor.mockReturnValue([
      {
        chapter: 1, title: 'Sets', bookPath: '/book/1',
        subtopics: [{ title: 'Set operations' }, { title: 'Venn diagrams' }],
      },
    ]);

    const res = await request(app).get('/teacher/syllabus/current').query({ grade: 'Grade 11', subject: 'Mathematics' });

    expect(res.body.units[0].subtopics).toEqual(['Set operations', 'Venn diagrams']);
  });

  test('a live DB chapter that matches no book chapter at all (by title or number) still appears, marked unmapped', async () => {
    supabase._chain.order.mockResolvedValueOnce({ data: [{ id: 'c9', unit_no: 9, title: 'A Locally-Added Chapter' }], error: null })
      .mockResolvedValueOnce({
        data: [{ id: 't9', chapter_id: 'c9', topic_order: 1, name: 'Some topic', kind: 'lesson', page: 'p.1' }],
        error: null,
      });
    // Book map has a totally different chapter — number 1, different title — no match for unit 9.
    mockChaptersFor.mockReturnValue([{ chapter: 1, title: 'Sets', bookPath: '/book/1', subtopics: [] }]);

    const res = await request(app).get('/teacher/syllabus/current').query({ grade: 'Grade 11', subject: 'Mathematics' });

    const unmappedUnit = res.body.units.find(u => u.unitNo === 9);
    expect(unmappedUnit).toEqual(expect.objectContaining({
      title: 'A Locally-Added Chapter', pending: false, unmapped: true,
    }));
  });

  // Bug #11 (BUGS_AND_FIXES.md): pending used to be computed only from
  // syllabus_topics (empty for NCERT), so a chapter with real content already
  // in Qdrant still showed "Coming Soon". Cross-check against Qdrant fixes
  // it — matched by PDF filename (Qdrant points have no reliable numeric
  // chapter field; an earlier version of this fix assumed one existed and
  // always returned an empty set).
  describe('pending reflects real Qdrant content (Bug #11)', () => {
    test('a chapter with no live DB topics but real Qdrant content (matched by pdfFile) is NOT pending, and topics are populated', async () => {
      supabase._chain.order.mockResolvedValueOnce({ data: [], error: null });
      mockChaptersFor.mockReturnValue([
        { chapter: 1, title: 'Real Numbers', pdfFile: 'iemh101.pdf', bookPath: '/book/1', subtopics: [] },
      ]);
      mockTopicsByPdfFile.mockResolvedValueOnce(new Map([
        ['iemh101.pdf', [{ id: 'qdrant:NCERT:9:Mathematics:Irrational Numbers', name: 'Irrational Numbers', kind: 'qdrant', page: '' }]],
      ]));

      const res = await request(app).get('/teacher/syllabus/current').query({ grade: 'Grade 9', subject: 'Mathematics', curriculum: 'CBSE' });

      expect(res.body.units[0]).toEqual(expect.objectContaining({ unitNo: 1, pending: false }));
      expect(res.body.units[0].topics).toEqual([
        { id: 'qdrant:NCERT:9:Mathematics:Irrational Numbers', name: 'Irrational Numbers', kind: 'qdrant', page: '' },
      ]);
      // The route passes curriculum through unmodified now — CBSE->NCERT
      // mapping moved down into services/qdrant.js's toQdrantCurriculum(),
      // applied inside topicsByPdfFile() itself (see qdrant-
      // resolveTopicContent.unit.test.js), so every NCERT_COLLECTION query
      // is protected at the source rather than each route remembering to map.
      expect(mockTopicsByPdfFile).toHaveBeenCalledWith('CBSE', 'Grade 9', 'Mathematics');
    });

    test('real DB topics (teacher-uploaded) take priority over Qdrant topics when both exist', async () => {
      supabase._chain.order
        .mockResolvedValueOnce({ data: [{ id: 'c1', unit_no: 1, title: 'Real Numbers' }], error: null })
        .mockResolvedValueOnce({ data: [{ id: 't1', chapter_id: 'c1', topic_order: 1, name: 'DB Topic', kind: 'lesson', page: 'p.1' }], error: null });
      mockChaptersFor.mockReturnValue([
        { chapter: 1, title: 'Real Numbers', pdfFile: 'iemh101.pdf', bookPath: '/book/1', subtopics: [] },
      ]);
      mockTopicsByPdfFile.mockResolvedValueOnce(new Map([
        ['iemh101.pdf', [{ id: 'qdrant:x', name: 'Qdrant Topic', kind: 'qdrant', page: '' }]],
      ]));

      const res = await request(app).get('/teacher/syllabus/current').query({ grade: 'Grade 9', subject: 'Mathematics', curriculum: 'CBSE' });

      expect(res.body.units[0].topics.map(t => t.name)).toEqual(['DB Topic']);
    });

    test('a chapter with no live DB topics AND no Qdrant content is genuinely pending, with an empty topics list', async () => {
      supabase._chain.order.mockResolvedValueOnce({ data: [], error: null });
      mockChaptersFor.mockReturnValue([
        { chapter: 2, title: 'Polynomials', pdfFile: 'iemh102.pdf', bookPath: '/book/2', subtopics: [] },
      ]);
      mockTopicsByPdfFile.mockResolvedValueOnce(new Map([['iemh101.pdf', [{ id: 'x', name: 'x', kind: 'qdrant', page: '' }]]])); // a different chapter's file has content, not this one

      const res = await request(app).get('/teacher/syllabus/current').query({ grade: 'Grade 9', subject: 'Mathematics', curriculum: 'CBSE' });

      expect(res.body.units[0]).toEqual(expect.objectContaining({ unitNo: 2, pending: true, topics: [] }));
    });

    test('a non-CBSE curriculum is passed through to Qdrant unchanged', async () => {
      supabase._chain.order.mockResolvedValueOnce({ data: [], error: null });
      mockChaptersFor.mockReturnValue([]);

      await request(app).get('/teacher/syllabus/current').query({ grade: 'Grade 9', subject: 'Mathematics', curriculum: 'IB DP' });

      expect(mockTopicsByPdfFile).toHaveBeenCalledWith('IB DP', 'Grade 9', 'Mathematics');
    });

    test('a Qdrant hiccup falls back to the old DB-only pending logic, no 500', async () => {
      supabase._chain.order.mockResolvedValueOnce({ data: [], error: null });
      mockChaptersFor.mockReturnValue([
        { chapter: 1, title: 'Real Numbers', pdfFile: 'iemh101.pdf', bookPath: '/book/1', subtopics: [] },
      ]);
      mockTopicsByPdfFile.mockRejectedValueOnce(new Error('Qdrant down'));

      const res = await request(app).get('/teacher/syllabus/current').query({ grade: 'Grade 9', subject: 'Mathematics', curriculum: 'CBSE' });

      expect(res.status).toBe(200);
      expect(res.body.units[0]).toEqual(expect.objectContaining({ unitNo: 1, pending: true }));
    });
  });
});

describe('GET /teacher/syllabus/topic/:topicId/resources', () => {
  test('success -> returns resolved resources', async () => {
    mockResolveAllResources.mockResolvedValueOnce({ read: {}, listen: {}, practice: {} });

    const res = await request(app).get('/teacher/syllabus/topic/topic-1/resources');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true, topicId: 'topic-1', resources: { read: {}, listen: {}, practice: {} } });
    expect(mockResolveAllResources).toHaveBeenCalledWith({ topicId: 'topic-1' });
  });

  test('a resolver failure -> 500 with a generic error, no internals leaked', async () => {
    mockResolveAllResources.mockRejectedValueOnce(new Error('Supabase connection string invalid: postgres://user:pass@host'));

    const res = await request(app).get('/teacher/syllabus/topic/topic-1/resources');

    expect(res.status).toBe(500);
    expect(res.body.error).toBe('Could not resolve topic resources.');
    expect(res.body.error).not.toContain('postgres://');
  });
});

describe('GET /teacher/syllabus/topic-by-name/resources (Bug #8)', () => {
  test('missing any required query param -> 400', async () => {
    const res = await request(app).get('/teacher/syllabus/topic-by-name/resources').query({ curriculum: 'NCERT', grade: 'Grade 9' });
    expect(res.status).toBe(400);
    expect(mockResolveResourcesByTopicName).not.toHaveBeenCalled();
  });

  test('success -> returns resolved resources, resolved by name not id', async () => {
    mockResolveResourcesByTopicName.mockResolvedValueOnce([{ resourceType: 'AI_EXPLANATION', status: 'READY' }]);

    const res = await request(app).get('/teacher/syllabus/topic-by-name/resources').query({
      curriculum: 'NCERT', grade: 'Grade 9', subject: 'English', topic: 'Ability Beyond Disability',
    });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true, resources: [{ resourceType: 'AI_EXPLANATION', status: 'READY' }] });
    expect(mockResolveResourcesByTopicName).toHaveBeenCalledWith({
      curriculum: 'NCERT', grade: 'Grade 9', subject: 'English', topic: 'Ability Beyond Disability',
    });
  });

  // Regression: the real frontend always sends curriculum="CBSE" (see
  // SubjectSyllabusScreen.tsx) — this route must pass it through unmodified;
  // the CBSE->NCERT translation happens one layer down, inside
  // services/qdrant.js's toQdrantCurriculum(), not at this route (see
  // qdrant-resolveTopicContent.unit.test.js for that mapping's coverage).
  test('a real curriculum="CBSE" query (what the frontend actually sends) is passed through as-is to the resolver', async () => {
    mockResolveResourcesByTopicName.mockResolvedValueOnce([{ resourceType: 'AI_EXPLANATION', status: 'READY' }]);

    const res = await request(app).get('/teacher/syllabus/topic-by-name/resources').query({
      curriculum: 'CBSE', grade: 'Grade 11', subject: 'Accountancy', topic: 'Transaction in Accounting',
    });

    expect(res.status).toBe(200);
    expect(mockResolveResourcesByTopicName).toHaveBeenCalledWith({
      curriculum: 'CBSE', grade: 'Grade 11', subject: 'Accountancy', topic: 'Transaction in Accounting',
    });
  });

  test('a resolver failure -> 500 with a generic error, no internals leaked', async () => {
    mockResolveResourcesByTopicName.mockRejectedValueOnce(new Error('Qdrant connection refused at 10.0.0.5'));

    const res = await request(app).get('/teacher/syllabus/topic-by-name/resources').query({
      curriculum: 'NCERT', grade: 'Grade 9', subject: 'English', topic: 'X',
    });

    expect(res.status).toBe(500);
    expect(res.body.error).toBe('Could not resolve topic resources.');
    expect(res.body.error).not.toContain('10.0.0.5');
  });

  // AI enrichment pilot merge behavior (Learn tab left-side structured
  // content) — see routes/syllabus.js and services/curriculum/enrichment.js.
  describe('AI enrichment merge onto AI_EXPLANATION', () => {
    test('enrichment blocks/whatYoullLearn/contentType are merged onto the AI_EXPLANATION payload, existing fields preserved', async () => {
      mockResolveResourcesByTopicName.mockResolvedValueOnce([
        { resourceType: 'AI_EXPLANATION', status: 'READY', payload: { intro: 'raw intro text', body: [], pdfFile: 'keac101.pdf' } },
        { resourceType: 'IMAGES', status: 'COMING_SOON' },
      ]);
      mockGetOrGenerateEnrichment.mockResolvedValueOnce({
        whatYoullLearn: ['What relevant information means'],
        blocks: [{ type: 'explanation', text: 'Simplified explanation.' }],
        contentType: 'theory',
      });

      const res = await request(app).get('/teacher/syllabus/topic-by-name/resources').query({
        curriculum: 'CBSE', grade: 'Grade 11', subject: 'Accountancy', topic: 'Relevance of Information',
      });

      const explanation = res.body.resources.find((r) => r.resourceType === 'AI_EXPLANATION');
      expect(explanation.payload.intro).toBe('raw intro text'); // backward-compat field untouched
      expect(explanation.payload.pdfFile).toBe('keac101.pdf');
      expect(explanation.payload.blocks).toEqual([{ type: 'explanation', text: 'Simplified explanation.' }]);
      expect(explanation.payload.whatYoullLearn).toEqual(['What relevant information means']);
      expect(explanation.payload.contentType).toBe('theory');
    });

    // Regression: existing DB-backed/Grade-6 topics and any topic where
    // enrichment isn't available yet must render exactly as before this
    // pilot — no blocks field, no crash, no empty-section artifacts.
    test('no enrichment available -> AI_EXPLANATION payload is completely unchanged from the resolver', async () => {
      mockResolveResourcesByTopicName.mockResolvedValueOnce([
        { resourceType: 'AI_EXPLANATION', status: 'READY', payload: { intro: 'raw intro text', body: [] } },
      ]);
      mockGetOrGenerateEnrichment.mockResolvedValueOnce(null);

      const res = await request(app).get('/teacher/syllabus/topic-by-name/resources').query({
        curriculum: 'CBSE', grade: 'Grade 9', subject: 'English', topic: 'Ability Beyond Disability',
      });

      const explanation = res.body.resources.find((r) => r.resourceType === 'AI_EXPLANATION');
      expect(explanation.payload).toEqual({ intro: 'raw intro text', body: [] });
    });

    test('an enrichment failure (throws) never breaks the response — same as a resolver-level degrade', async () => {
      mockResolveResourcesByTopicName.mockResolvedValueOnce([
        { resourceType: 'AI_EXPLANATION', status: 'READY', payload: { intro: 'raw intro text', body: [] } },
      ]);
      mockGetOrGenerateEnrichment.mockRejectedValueOnce(new Error('Groq quota exceeded'));

      const res = await request(app).get('/teacher/syllabus/topic-by-name/resources').query({
        curriculum: 'CBSE', grade: 'Grade 11', subject: 'Accountancy', topic: 'Relevance of Information',
      });

      expect(res.status).toBe(200);
      const explanation = res.body.resources.find((r) => r.resourceType === 'AI_EXPLANATION');
      expect(explanation.payload).toEqual({ intro: 'raw intro text', body: [] });
    });

    test('a NOT-READY AI_EXPLANATION (e.g. COMING_SOON) never triggers an enrichment call', async () => {
      mockResolveResourcesByTopicName.mockResolvedValueOnce([
        { resourceType: 'AI_EXPLANATION', status: 'COMING_SOON', payload: null },
      ]);

      await request(app).get('/teacher/syllabus/topic-by-name/resources').query({
        curriculum: 'CBSE', grade: 'Grade 11', subject: 'Accountancy', topic: 'Nonexistent',
      });

      expect(mockGetOrGenerateEnrichment).not.toHaveBeenCalled();
    });

    test('ICSE topic with no linked material: the AI lesson makes it READY', async () => {
      mockResolveResourcesByTopicName.mockResolvedValueOnce([
        { resourceType: 'AI_EXPLANATION', status: 'COMING_SOON', sourceTier: 'PLACEHOLDER', payload: null },
      ]);
      mockGetOrGenerateEnrichment.mockResolvedValueOnce({ whatYoullLearn: ['The poem'], blocks: [{ type: 'explanation', text: 'Auden wrote…' }], contentType: 'language' });

      const res = await request(app).get('/teacher/syllabus/topic-by-name/resources').query({
        curriculum: 'ICSE', grade: 'Grade 9', subject: 'English', topic: 'The Night Mail – W.H. Auden',
      });

      expect(mockGetOrGenerateEnrichment).toHaveBeenCalledWith({ curriculum: 'ICSE', grade: 'Grade 9', subject: 'English', topic: 'The Night Mail – W.H. Auden' });
      expect(res.body.resources[0]).toMatchObject({ status: 'READY', sourceTier: 'ORIGINAL_AI', payload: { blocks: [{ type: 'explanation', text: 'Auden wrote…' }] } });
    });

    test('ICSE topic with no linked material and no AI lesson yet stays Coming soon', async () => {
      mockResolveResourcesByTopicName.mockResolvedValueOnce([
        { resourceType: 'AI_EXPLANATION', status: 'COMING_SOON', sourceTier: 'PLACEHOLDER', payload: null },
      ]);
      mockGetOrGenerateEnrichment.mockResolvedValueOnce(null);

      const res = await request(app).get('/teacher/syllabus/topic-by-name/resources').query({
        curriculum: 'ICSE', grade: 'Grade 9', subject: 'English', topic: 'The Night Mail – W.H. Auden',
      });

      expect(res.body.resources[0]).toMatchObject({ status: 'COMING_SOON', payload: null });
    });

    // ICSE Listen, like CBSE: a narrated script (lines + the study-book page) with the lesson's own visuals.
    test('ICSE topic with study material: Listen script read by the Narrator at the study-book section, with its table', async () => {
      mockResolveResourcesByTopicName.mockResolvedValueOnce([
        { resourceType: 'AI_EXPLANATION', status: 'READY', sourceTier: 'MAPPED_OER', payload: { intro: 'स्वर: वे वर्ण।', body: ['भाग'] } },
      ]);
      mockGetOrGenerateEnrichment.mockResolvedValueOnce({
        whatYoullLearn: ['स्वर'],
        contentType: 'language',
        blocks: [
          { type: 'overview', text: 'क्या आप जानते हैं?' },
          { type: 'explanation', text: 'स्वर अपने-आप बोले जाते हैं। जैसे अ, आ।' },
          { type: 'table', caption: 'हिंदी स्वर', headers: ['स्वर'], rows: [['अ'], ['आ']] },
        ],
      });

      const res = await request(app).get('/teacher/syllabus/topic-by-name/resources').query({
        curriculum: 'ICSE', grade: 'Grade 1', subject: 'Hindi', topic: 'स्वर (Vowels)',
      });

      const p = res.body.resources[0].payload;
      expect(p.bookUrl).toMatch(/\/icse\/book\?grade=Grade\+1&subject=Hindi&chapter=1$/);
      expect(p.pdfPage).toBe(1);
      expect(p.listenScript).toEqual([
        { card: null, heading: 'परिचय', text: 'क्या आप जानते हैं?', lines: [{ speaker: 'Narrator', text: 'क्या आप जानते हैं?', page: 1 }] },
        {
          card: null,
          heading: 'आइए समझें',
          text: 'स्वर अपने-आप बोले जाते हैं। जैसे अ, आ।',
          lines: [{ speaker: 'Narrator', text: 'स्वर अपने-आप बोले जाते हैं।', page: 1 }, { speaker: 'Narrator', text: 'जैसे अ, आ।', page: 1 }],
          visual: { kind: 'table', title: 'हिंदी स्वर', headers: ['#', 'स्वर'], rows: [['1', 'अ'], ['2', 'आ']] },
        },
      ]);
    });

    test('ICSE: a saved Listen script is kept, never rebuilt', async () => {
      const saved = [{ card: null, heading: 'Saved', text: 'Saved line.', lines: [{ speaker: 'Narrator', text: 'Saved line.' }] }];
      mockResolveResourcesByTopicName.mockResolvedValueOnce([
        { resourceType: 'AI_EXPLANATION', status: 'READY', payload: { intro: 'x', body: [] } },
      ]);
      mockGetOrGenerateEnrichment.mockResolvedValueOnce({ whatYoullLearn: ['x'], blocks: [{ type: 'explanation', text: 'Other.' }], listenScript: saved });

      const res = await request(app).get('/teacher/syllabus/topic-by-name/resources').query({
        curriculum: 'ICSE', grade: 'Grade 1', subject: 'Hindi', topic: 'स्वर (Vowels)',
      });

      expect(res.body.resources[0].payload.listenScript).toEqual(saved);
    });

    test('ISC science: the open (CC BY) textbook chapter is the book once its PDF is in storage', async () => {
      const oldUrl = process.env.SUPABASE_URL;
      process.env.SUPABASE_URL = 'https://proj.supabase.co';
      require('../../services/iscOpenBooks')._listed.clear();
      syllabusRoute.__resetEnrichState();
      mockStorageList.mockResolvedValueOnce({ data: [{ name: 'chapter-10.pdf' }], error: null });
      mockResolveResourcesByTopicName.mockResolvedValueOnce([
        { resourceType: 'AI_EXPLANATION', status: 'READY', payload: { intro: 'Fluids flow.', body: [] } },
      ]);
      mockGetOrGenerateEnrichment.mockResolvedValueOnce(null);

      const res = await request(app).get('/teacher/syllabus/topic-by-name/resources').query({
        curriculum: 'ICSE', grade: 'Grade 11', subject: 'Physics', topic: 'Mechanical Properties of Fluids',
      });
      process.env.SUPABASE_URL = oldUrl;

      const p = res.body.resources[0].payload;
      expect(mockStorageList).toHaveBeenCalledWith('grade11/physics', { limit: 1000 });
      expect(p.bookUrl).toBe('https://proj.supabase.co/storage/v1/object/public/isc-books/grade11/physics/chapter-10.pdf');
      expect(p.bookTitle).toBe('OpenStax College Physics, ch. 11, 12 · CC BY 4.0 · free at openstax.org');
      expect(p.bookCredit).toMatch(/^Chapters 11, 12 of College Physics by .*CC BY 4\.0/);
      expect(p.bookCreditUrl).toBe('https://openstax.org/details/books/college-physics');
      expect(p.pdfPage).toBe(1);
    });

    test('ISC science: the open book\'s figures about the topic go into Learn and onto the See It board, with credit', async () => {
      const oldUrl = process.env.SUPABASE_URL;
      process.env.SUPABASE_URL = 'https://proj.supabase.co';
      require('../../services/iscOpenBooks')._listed.clear();
      require('../../services/iscBookFigures')._manifests.clear();
      syllabusRoute.__resetEnrichState();
      mockStorageList.mockImplementation(async (folder) => ({
        data: folder === 'grade11/physics' ? [{ name: 'chapter-10.pdf' }] : folder === 'figures/physics' ? [{ name: 'ch-11.json' }] : [],
        error: null,
      }));
      const manifest = {
        book: 'physics',
        chapter: 11,
        figures: [
          { file: 'figures/physics/ch-11/11-2.jpg', figure: '11.2', caption: 'A fluid exerts pressure on every wall of its container.', page: 3 },
          { file: 'figures/physics/ch-11/11-9.jpg', figure: '11.9', caption: 'A stamp on an envelope.', page: 9 },
        ],
      };
      mockStorageDownload.mockImplementation(async (p) => (p === 'figures/physics/ch-11.json'
        ? { data: { text: async () => JSON.stringify(manifest) }, error: null }
        : { data: null, error: { message: 'not found' } }));
      mockLearnWithVisuals.mockImplementationOnce(jest.requireActual('../../services/curriculum/unitContentSections').learnWithVisuals);
      mockResolveResourcesByTopicName.mockResolvedValueOnce([
        { resourceType: 'AI_EXPLANATION', status: 'READY', payload: { intro: 'Fluids flow.', body: [] } },
      ]);
      mockGetOrGenerateEnrichment.mockResolvedValueOnce({
        whatYoullLearn: ['Pressure in fluids'],
        blocks: [
          { type: 'overview', text: 'Fluids push on walls.' },
          { type: 'explanation', text: 'Pressure is force per area.' },
        ],
      });

      const res = await request(app).get('/teacher/syllabus/topic-by-name/resources').query({
        curriculum: 'ICSE', grade: 'Grade 11', subject: 'Physics', topic: 'Mechanical Properties of Fluids',
      });
      process.env.SUPABASE_URL = oldUrl;
      mockStorageList.mockReset();
      mockStorageList.mockResolvedValue({ data: [], error: null });
      mockStorageDownload.mockReset();

      const p = res.body.resources[0].payload;
      const picture = {
        type: 'image',
        url: 'https://proj.supabase.co/storage/v1/object/public/isc-books/figures/physics/ch-11/11-2.jpg',
        caption: 'Figure 11.2: A fluid exerts pressure on every wall of its container. (OpenStax College Physics, CC BY 4.0)',
      };
      expect(p.blocks).toEqual([
        { type: 'overview', text: 'Fluids push on walls.' },
        picture,
        { type: 'explanation', text: 'Pressure is force per area.' },
      ]);
      expect(p.listenScript.some((s) => s.visual && s.visual.kind === 'image' && s.visual.url === picture.url)).toBe(true);
    });

    test('ICSE Class 9 Physics: pictures come from the whole open book, matched with the chapter title', async () => {
      const oldUrl = process.env.SUPABASE_URL;
      process.env.SUPABASE_URL = 'https://proj.supabase.co';
      require('../../services/iscOpenBooks')._listed.clear();
      require('../../services/iscBookFigures')._manifests.clear();
      syllabusRoute.__resetEnrichState();
      mockStorageList.mockImplementation(async (folder) => ({ data: folder === 'figures/physics' ? [{ name: 'ch-25.json' }, { name: 'ch-11.json' }] : [], error: null }));
      const lists = {
        'figures/physics/ch-25.json': { figures: [{ file: 'figures/physics/ch-25/25-4.jpg', figure: '25.4', caption: 'The law of reflection states that the angle of reflection equals the angle of incidence.' }] },
        'figures/physics/ch-11.json': { figures: Array.from({ length: 30 }, (_, i) => ({ file: `f${i}.jpg`, figure: `11.${i}`, caption: `Pressure in fluid number ${i}.` })) },
      };
      mockStorageDownload.mockImplementation(async (p) => ({ data: { text: async () => JSON.stringify(lists[p]) }, error: null }));
      mockLearnWithVisuals.mockImplementationOnce(jest.requireActual('../../services/curriculum/unitContentSections').learnWithVisuals);
      mockResolveResourcesByTopicName.mockResolvedValueOnce([
        { resourceType: 'AI_EXPLANATION', status: 'READY', payload: { intro: 'Light bounces.', body: [] } },
      ]);
      mockGetOrGenerateEnrichment.mockResolvedValueOnce({
        whatYoullLearn: ['The laws of reflection'],
        blocks: [{ type: 'overview', text: 'Light bounces off mirrors.' }, { type: 'explanation', text: 'Angles are equal.' }],
      });

      const res = await request(app).get('/teacher/syllabus/topic-by-name/resources').query({
        curriculum: 'ICSE', grade: 'Grade 9', subject: 'Physics', topic: 'Laws Reflection',
      });
      process.env.SUPABASE_URL = oldUrl;
      mockStorageList.mockReset();
      mockStorageList.mockResolvedValue({ data: [], error: null });
      mockStorageDownload.mockReset();

      const p = res.body.resources[0].payload;
      expect(p.bookTitle).toBe('Physics · ICSE study book');
      expect(p.blocks[1]).toEqual({
        type: 'image',
        url: 'https://proj.supabase.co/storage/v1/object/public/isc-books/figures/physics/ch-25/25-4.jpg',
        caption: 'Figure 25.4: The law of reflection states that the angle of reflection equals the angle of incidence. (OpenStax College Physics, CC BY 4.0)',
      });
      expect(p.listenScript.some((s) => s.visual && s.visual.kind === 'image')).toBe(true);
    });

    test('ICSE Class 7 lesson with only its introduction: pictures go to the Learn gallery (figures) and the Listen board', async () => {
      const oldUrl = process.env.SUPABASE_URL;
      process.env.SUPABASE_URL = 'https://proj.supabase.co';
      require('../../services/iscOpenBooks')._listed.clear();
      require('../../services/iscBookFigures')._manifests.clear();
      syllabusRoute.__resetEnrichState();
      mockStorageList.mockImplementation(async (folder) => ({ data: folder === 'figures/biology' ? [{ name: 'ch-32.json' }, { name: 'ch-11.json' }] : [], error: null }));
      const lists = {
        'figures/biology/ch-32.json': { figures: [{ file: 'figures/biology/ch-32/32-20.jpg', figure: '32.20', caption: 'The structures of dicot and monocot seeds are shown.' }] },
        'figures/biology/ch-11.json': { figures: Array.from({ length: 30 }, (_, i) => ({ file: `f${i}.jpg`, figure: `11.${i}`, caption: `Meiosis picture number ${i}.` })) },
      };
      mockStorageDownload.mockImplementation(async (p) => ({ data: { text: async () => JSON.stringify(lists[p]) }, error: null }));
      mockResolveResourcesByTopicName.mockResolvedValueOnce([
        { resourceType: 'AI_EXPLANATION', status: 'READY', payload: { intro: 'Monocots have one cotyledon; dicots have two.', body: [] } },
      ]);
      mockGetOrGenerateEnrichment.mockResolvedValueOnce(null);

      const res = await request(app).get('/teacher/syllabus/topic-by-name/resources').query({
        curriculum: 'ICSE', grade: 'Grade 7', subject: 'Biology', topic: 'Monocot Dicot',
      });
      process.env.SUPABASE_URL = oldUrl;
      mockStorageList.mockReset();
      mockStorageList.mockResolvedValue({ data: [], error: null });
      mockStorageDownload.mockReset();

      const p = res.body.resources[0].payload;
      const picture = {
        url: 'https://proj.supabase.co/storage/v1/object/public/isc-books/figures/biology/ch-32/32-20.jpg',
        caption: 'Figure 32.20: The structures of dicot and monocot seeds are shown. (OpenStax Biology, CC BY 4.0)',
      };
      expect(p.blocks).toBeUndefined();
      expect(p.figures).toEqual([picture]);
      expect(p.listenScript[0].visual).toEqual({ kind: 'image', ...picture });
    });

    test('ISC science without its PDF in storage keeps the ICSE study book', async () => {
      const oldUrl = process.env.SUPABASE_URL;
      process.env.SUPABASE_URL = 'https://proj.supabase.co';
      require('../../services/iscOpenBooks')._listed.clear();
      syllabusRoute.__resetEnrichState();
      mockResolveResourcesByTopicName.mockResolvedValueOnce([
        { resourceType: 'AI_EXPLANATION', status: 'READY', payload: { intro: 'Fluids flow.', body: [] } },
      ]);
      mockGetOrGenerateEnrichment.mockResolvedValueOnce(null);

      const res = await request(app).get('/teacher/syllabus/topic-by-name/resources').query({
        curriculum: 'ICSE', grade: 'Grade 11', subject: 'Physics', topic: 'Mechanical Properties of Fluids',
      });
      process.env.SUPABASE_URL = oldUrl;

      const p = res.body.resources[0].payload;
      expect(p.bookUrl).toMatch(/\/icse\/book\?grade=Grade\+11&subject=Physics&chapter=10$/);
      expect(p.bookTitle).toBe('Physics · ICSE study book');
      expect(p).not.toHaveProperty('bookCredit');
    });

    test('CBSE lessons are untouched: no Listen script is built for them', async () => {
      mockResolveResourcesByTopicName.mockResolvedValueOnce([
        { resourceType: 'AI_EXPLANATION', status: 'READY', payload: { intro: 'raw intro text', body: [] } },
      ]);
      mockGetOrGenerateEnrichment.mockResolvedValueOnce({ whatYoullLearn: ['x'], blocks: [{ type: 'explanation', text: 'Simplified.' }], contentType: 'theory' });

      const res = await request(app).get('/teacher/syllabus/topic-by-name/resources').query({
        curriculum: 'CBSE', grade: 'Grade 11', subject: 'Accountancy', topic: 'Meaning of Accounting',
      });

      expect(res.body.resources[0].payload.blocks).toEqual([{ type: 'explanation', text: 'Simplified.' }]);
      expect(res.body.resources[0].payload).not.toHaveProperty('listenScript');
    });
  });
});

describe('topic-by-name enrichment time budget', () => {
  const q = (topic) => ({ curriculum: 'NCERT', grade: 'Grade 8', subject: 'Science', topic });
  const ready = () => [{ resourceType: 'AI_EXPLANATION', status: 'READY', payload: { intro: 'plain text' } }];
  const get = (topic) => request(app).get('/teacher/syllabus/topic-by-name/resources').query(q(topic));

  beforeEach(() => {
    syllabusRoute.__resetEnrichState();
    mockGetCachedEnrichment.mockResolvedValue(null);
    mockResolveResourcesByTopicName.mockImplementation(async () => ready());
  });

  test('a slow AI generation does not hold the response: plain lesson comes back within the budget', async () => {
    let finishAi;
    mockGetOrGenerateEnrichment.mockImplementation(() => new Promise((resolve) => { finishAi = resolve; }));

    const res = await get('slow-topic'); // AI never finishes before this returns
    expect(res.status).toBe(200);
    expect(res.body.resources[0].payload).toEqual({ intro: 'plain text' });
    finishAi(null);
  });

  test('while the first opener is still waiting on the AI, the next student is not made to wait again', async () => {
    let finishAi;
    mockGetOrGenerateEnrichment.mockImplementation(() => new Promise((resolve) => { finishAi = resolve; }));

    await get('shared-topic'); // first opener: waits the budget then gets plain text
    const timers = jest.spyOn(global, 'setTimeout');
    const res = await get('shared-topic');
    const budgetWaits = timers.mock.calls.filter(([, ms]) => ms === Number(process.env.ENRICH_WAIT_MS));
    timers.mockRestore();
    expect(budgetWaits).toHaveLength(0);
    expect(res.body.resources[0].payload).toEqual({ intro: 'plain text' });
    expect(mockGetOrGenerateEnrichment).toHaveBeenCalledTimes(1);
    finishAi(null);
  });

  test('after a failed generation the same topic is not retried straight away', async () => {
    mockGetOrGenerateEnrichment.mockResolvedValue(null);

    await get('failing-topic');
    await get('failing-topic');
    expect(mockGetOrGenerateEnrichment).toHaveBeenCalledTimes(1);
  });

  test('a thrown AI error still returns the plain lesson', async () => {
    mockGetOrGenerateEnrichment.mockRejectedValue(new Error('groq exhausted'));

    const res = await get('throwing-topic');
    expect(res.status).toBe(200);
    expect(res.body.resources[0].payload).toEqual({ intro: 'plain text' });
  });

  test('a fast generation still returns the rich blocks', async () => {
    mockGetOrGenerateEnrichment.mockResolvedValue({ whatYoullLearn: ['a'], blocks: [{ type: 'table' }], contentType: 'theory' });

    const res = await get('fast-topic');
    expect(res.body.resources[0].payload.blocks).toEqual([{ type: 'table' }]);
  });

  test('a saved lesson with a target book page passes pdfPage through so the viewer opens there', async () => {
    mockGetOrGenerateEnrichment.mockResolvedValue({ whatYoullLearn: ['a'], blocks: [{ type: 'table' }], contentType: 'theory', pdfPage: 35 });

    const res = await get('paged-topic');
    expect(res.body.resources[0].payload.pdfPage).toBe(35);
  });

  test('a saved narration script is passed through for the Listen tab', async () => {
    const listenScript = [{ card: null, heading: 'Introduction', text: 'Hello.' }, { card: 0, heading: 'Action', text: 'First card.' }];
    mockGetOrGenerateEnrichment.mockResolvedValue({ whatYoullLearn: ['a'], blocks: [{ type: 'table' }], contentType: 'theory', listenScript });

    const res = await get('scripted-topic');
    expect(res.body.resources[0].payload.listenScript).toEqual(listenScript);
  });

  test('a saved Maths AI Tutor is passed through; an empty one is left out', async () => {
    const mathTutor = { examples: [{ problem: 'Find 7 squared.', steps: [{ say: 'Multiply 7 by 7.', show: '7 x 7 = 49' }], answer: '49' }] };
    mockGetOrGenerateEnrichment.mockResolvedValue({ whatYoullLearn: ['a'], blocks: [{ type: 'table' }], contentType: 'theory', mathTutor });
    let res = await get('tutor-topic');
    expect(res.body.resources[0].payload.mathTutor).toEqual(mathTutor);

    mockGetOrGenerateEnrichment.mockResolvedValue({ whatYoullLearn: ['a'], blocks: [{ type: 'table' }], contentType: 'theory', mathTutor: { examples: [] } });
    res = await get('no-tutor-topic');
    expect('mathTutor' in res.body.resources[0].payload).toBe(false);
  });

  test('a Maths topic without its own tutor gets its unit section tutor, and the book opens at that section', async () => {
    mockResolveResourcesByTopicName.mockResolvedValue([{ resourceType: 'AI_EXPLANATION', status: 'READY', payload: { intro: 'i', body: [], pdfFile: 'hegp101.pdf' } }]);
    mockGetOrGenerateEnrichment.mockResolvedValue(null);
    const examples = [{ problem: 'Consider √81.', steps: [{ say: 'Take away 1.', show: '81 − 1 = 80' }], answer: '9' }];
    mockMathTutorForTopic.mockResolvedValue({ intro: 'We learn square roots.', examples, section: '1.1 Square Numbers', pdfPage: 3 });

    const res = await request(app).get('/teacher/syllabus/topic-by-name/resources').query({ curriculum: 'CBSE', grade: 'Grade 8', subject: 'Mathematics', topic: 'Square Roots' });
    expect(mockMathTutorForTopic).toHaveBeenCalledWith('hegp101.pdf', 'Square Roots');
    expect(res.body.resources[0].payload.mathTutor).toEqual({ intro: 'We learn square roots.', examples, section: '1.1 Square Numbers' });
    expect(res.body.resources[0].payload.pdfPage).toBe(3);
  });

  test('a non-Maths topic with pre-built section content gets Learn, Listen and a quiz without waiting on a live LLM', async () => {
    mockResolveResourcesByTopicName.mockResolvedValue([{ resourceType: 'AI_EXPLANATION', status: 'READY', payload: { intro: 'i', body: [], pdfFile: 'hhbk101.pdf' } }]);
    mockGetCachedEnrichment.mockResolvedValue(null);
    const learn = { whatYoullLearn: ['a'], blocks: [{ type: 'overview', text: 'x' }] };
    const listen = [{ card: null, heading: 'h', text: 't', lines: [{ speaker: 'Narrator', text: 't', page: 1 }] }];
    const quiz = [{ question: 'q', options: ['a', 'b', 'c', 'd'], correctIndex: 0 }];
    mockUnitContentForTopic.mockResolvedValue({ section: 'S', pdfPage: 2, lang: 'hi', learn, listen, quiz });

    const res = await request(app).get('/teacher/syllabus/topic-by-name/resources').query({ curriculum: 'CBSE', grade: 'Grade 8', subject: 'Hindi', topic: 'Fort' });
    const p = res.body.resources[0].payload;
    expect(mockGetOrGenerateEnrichment).not.toHaveBeenCalled();
    expect(p.blocks).toEqual(learn.blocks);
    expect(p.listenScript).toEqual(listen);
    expect(p.practiceQuiz).toEqual(quiz);
    expect(p).toMatchObject({ pdfPage: 2, lang: 'hi', section: 'S' });
  });

  test('a saved topic lesson keeps priority over section content', async () => {
    mockResolveResourcesByTopicName.mockResolvedValue([{ resourceType: 'AI_EXPLANATION', status: 'READY', payload: { intro: 'i', body: [], pdfFile: 'hepr101.pdf' } }]);
    const own = [{ card: null, heading: 'Scene I', text: 'play' }];
    mockGetCachedEnrichment.mockResolvedValue({ whatYoullLearn: ['mine'], blocks: [{ type: 'table' }], contentType: 'theory', listenScript: own });
    mockUnitContentForTopic.mockResolvedValue({ section: 'S', pdfPage: 2, lang: 'en', learn: { whatYoullLearn: ['x'], blocks: [{ type: 'overview', text: 'x' }] }, listen: [{ heading: 'other' }], quiz: [] });

    const res = await request(app).get('/teacher/syllabus/topic-by-name/resources').query({ curriculum: 'CBSE', grade: 'Grade 8', subject: 'English', topic: 'Camel' });
    const p = res.body.resources[0].payload;
    expect(p.blocks).toEqual([{ type: 'table' }]);
    expect(p.listenScript).toEqual(own);
    expect('practiceQuiz' in p).toBe(false);
  });

  test('opening a built book section serves its content even when the old topic index does not know it', async () => {
    mockResolveResourcesByTopicName.mockResolvedValue([]);
    mockGetCachedEnrichment.mockResolvedValue(null);
    const learn = { whatYoullLearn: ['किले में जीवन'], blocks: [{ type: 'overview', text: 'x' }] };
    mockSectionByTitle.mockResolvedValue({ pdfFile: 'hhbk101.pdf', pdfPage: 1, section: 'अहमदनगर का किला', lang: 'hi', learn, listen: [{ heading: 'h', text: 't', lines: [] }], quiz: [{ question: 'q', options: ['a', 'b', 'c', 'd'], correctIndex: 0 }] });

    const res = await request(app).get('/teacher/syllabus/topic-by-name/resources').query({ curriculum: 'CBSE', grade: 'Grade 8', subject: 'Hindi', topic: 'अहमदनगर का किला' });
    const ex = res.body.resources.find((r) => r.resourceType === 'AI_EXPLANATION');
    expect(ex.status).toBe('READY');
    expect(ex.payload).toMatchObject({ pdfFile: 'hhbk101.pdf', blocks: learn.blocks, lang: 'hi', pdfPage: 1 });
    expect(ex.payload.practiceQuiz).toHaveLength(1);
    expect(mockGetOrGenerateEnrichment).not.toHaveBeenCalled();
  });

  test('a built Maths section opens with its tutor and Learn built from the same book examples', async () => {
    mockResolveResourcesByTopicName.mockResolvedValue([]);
    mockGetCachedEnrichment.mockResolvedValue(null);
    const tutor = { intro: 'i', keyIdea: 'k', examples: [{ problem: 'p', steps: [{ say: 's', show: '1 + 1 = 2' }], answer: '2' }] };
    mockSectionByTitle.mockResolvedValue({ pdfFile: 'hegp101.pdf', pdfPage: 3, section: '1.1 Square Numbers', lang: 'en', learn: { whatYoullLearn: ['k'], blocks: [{ type: 'overview', text: 'i' }] }, listen: [], quiz: [], mathTutor: tutor });

    const res = await request(app).get('/teacher/syllabus/topic-by-name/resources').query({ curriculum: 'CBSE', grade: 'Grade 8', subject: 'Mathematics', topic: '1.1 Square Numbers' });
    const p = res.body.resources.find((r) => r.resourceType === 'AI_EXPLANATION').payload;
    expect(p.mathTutor).toEqual(tutor);
    expect(p.blocks).toEqual([{ type: 'overview', text: 'i' }]);
    expect(p.pdfPage).toBe(3);
    expect(mockGetOrGenerateEnrichment).not.toHaveBeenCalled();
  });

  const bookPic = (id, page) => ({ type: 'image', url: `https://res.cloudinary.com/x/image/upload/v1/aivorah/book-images/${id}.png`, caption: `From the book, page ${page}.` });

  test('a saved topic lesson still shows every picture the book has on the section pages', async () => {
    mockResolveResourcesByTopicName.mockResolvedValue([{ resourceType: 'AI_EXPLANATION', status: 'READY', payload: { intro: 'i', body: [], pdfFile: 'hecu102.pdf' } }]);
    mockGetCachedEnrichment.mockResolvedValue({ whatYoullLearn: ['mine'], blocks: [{ type: 'overview', text: 'a' }, { type: 'explanation', text: 'b' }], contentType: 'theory' });
    const pics = [bookPic('hecu102-p3-0', 3), bookPic('hecu102-p4-1', 4), bookPic('hecu102-p5-0', 5)];
    mockUnitContentForTopic.mockResolvedValue({ section: 'S', pdfPage: 3, lang: 'en', learn: { whatYoullLearn: ['x'], blocks: [{ type: 'overview', text: 'x' }, ...pics] }, listen: [], quiz: [] });

    const res = await request(app).get('/teacher/syllabus/topic-by-name/resources').query({ curriculum: 'CBSE', grade: 'Grade 8', subject: 'Science', topic: 'What Is a Cell' });
    const p = res.body.resources[0].payload;
    expect(p.blocks).toEqual([{ type: 'overview', text: 'a' }, pics[0], { type: 'explanation', text: 'b' }, pics[1], pics[2]]);
  });

  test('a built Maths section shows the pictures saved on its tutor in Learn', async () => {
    mockResolveResourcesByTopicName.mockResolvedValue([]);
    mockGetCachedEnrichment.mockResolvedValue(null);
    const pic = bookPic('hegp101-p4-0', 4);
    const tutor = { intro: 'i', keyIdea: 'k', examples: [], bookImages: [{ url: pic.url, caption: pic.caption, page: 4 }] };
    mockSectionByTitle.mockResolvedValue({ pdfFile: 'hegp101.pdf', pdfPage: 3, section: '1.1 Square Numbers', lang: 'en', learn: { whatYoullLearn: ['k'], blocks: [{ type: 'overview', text: 'i' }, pic] }, listen: [], quiz: [], mathTutor: tutor });

    const res = await request(app).get('/teacher/syllabus/topic-by-name/resources').query({ curriculum: 'CBSE', grade: 'Grade 8', subject: 'Mathematics', topic: '1.1 Square Numbers' });
    const p = res.body.resources.find((r) => r.resourceType === 'AI_EXPLANATION').payload;
    expect(p.blocks).toEqual([{ type: 'overview', text: 'i' }, pic]);
  });

  test('a Maths topic matched to a section tutor with pictures gets them as the Learn gallery when it has no blocks', async () => {
    mockResolveResourcesByTopicName.mockResolvedValue([{ resourceType: 'AI_EXPLANATION', status: 'READY', payload: { intro: 'i', body: [], pdfFile: 'hegp101.pdf' } }]);
    mockGetOrGenerateEnrichment.mockResolvedValue(null);
    const pic = bookPic('hegp101-p4-0', 4);
    mockMathTutorForTopic.mockResolvedValue({ intro: 'i', examples: [{ problem: 'p', steps: [], answer: '1' }], section: '1.1', pdfPage: 3, bookImages: [{ url: pic.url, caption: pic.caption, page: 4 }] });

    const res = await request(app).get('/teacher/syllabus/topic-by-name/resources').query({ curriculum: 'CBSE', grade: 'Grade 8', subject: 'Mathematics', topic: 'Square Roots' });
    expect(res.body.resources[0].payload.figures).toEqual([{ url: pic.url, caption: pic.caption }]);
  });

  test('non-Maths topics never look up a section tutor', async () => {
    mockResolveResourcesByTopicName.mockResolvedValue([{ resourceType: 'AI_EXPLANATION', status: 'READY', payload: { intro: 'i', body: [], pdfFile: 'hepr101.pdf' } }]);
    mockGetOrGenerateEnrichment.mockResolvedValue(null);
    await request(app).get('/teacher/syllabus/topic-by-name/resources').query({ curriculum: 'CBSE', grade: 'Grade 8', subject: 'English', topic: 'Camel' });
    expect(mockMathTutorForTopic).not.toHaveBeenCalled();
  });

  test('no narration script leaves the payload without one (Listen keeps its existing behaviour)', async () => {
    mockGetOrGenerateEnrichment.mockResolvedValue({ whatYoullLearn: ['a'], blocks: [{ type: 'table' }], contentType: 'theory', listenScript: [] });

    const res = await get('unscripted-topic');
    expect('listenScript' in res.body.resources[0].payload).toBe(false);
  });

  test('no pdfPage in the saved lesson leaves the payload without one (viewer falls back to page 1)', async () => {
    mockGetOrGenerateEnrichment.mockResolvedValue({ whatYoullLearn: ['a'], blocks: [{ type: 'table' }], contentType: 'theory' });

    const res = await get('unpaged-topic');
    expect('pdfPage' in res.body.resources[0].payload).toBe(false);
  });

  test('after 3 failures in a row the AI is skipped for other topics, but already-saved rich lessons still show', async () => {
    mockGetOrGenerateEnrichment.mockResolvedValue(null);
    await get('t1'); await get('t2'); await get('t3'); // trips the breaker
    mockGetOrGenerateEnrichment.mockClear();
    mockGetCachedEnrichment.mockImplementation(async ({ topic }) => (topic === 'saved-topic'
      ? { structured_content: { whatYoullLearn: ['w'], blocks: [{ type: 'table' }] }, content_type: 'theory' }
      : null));

    const saved = await get('saved-topic');
    const fresh = await get('brand-new-topic');
    expect(mockGetOrGenerateEnrichment).not.toHaveBeenCalled();
    expect(saved.body.resources[0].payload.blocks).toEqual([{ type: 'table' }]);
    expect(fresh.body.resources[0].payload).toEqual({ intro: 'plain text' });
  });
});
