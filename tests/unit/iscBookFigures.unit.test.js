// Unit tests for services/iscBookFigures.js — finding "Figure N.M" pictures in pdftohtml output, choosing the ones a
// topic is about, and the Learn picture blocks (with the CC BY credit) built from the stored lists.

const mockList = jest.fn();
const mockDownload = jest.fn();
jest.mock('../../services/supabase', () => ({
  storage: { from: jest.fn(() => ({ list: (...a) => mockList(...a), download: (...a) => mockDownload(...a) })) },
}));

const figs = require('../../services/iscBookFigures');
const { _listed } = require('../../services/iscOpenBooks');

const page = (number, inner) => `<page number="${number}" position="absolute" top="0" left="0" height="792" width="612">\n${inner}\n</page>`;
const img = (top, left, width, height) => `<image top="${top}" left="${left}" width="${width}" height="${height}" src="p-${top}.png"/>`;
const txt = (top, left, width, text) => `<text top="${top}" left="${left}" width="${width}" height="11" font="1">${text}</text>`;

describe('storage layout', () => {
  test('one list and one folder of JPEGs per OpenStax chapter', () => {
    expect(figs.manifestPath('physics', 11)).toBe('figures/physics/ch-11.json');
    expect(figs.figureFile('physics', 11, '11.3')).toBe('figures/physics/ch-11/11-3.jpg');
    expect(figs.figureCredit({ publisher: 'OpenStax', title: 'Biology', licence: 'CC BY 4.0' })).toBe('OpenStax Biology, CC BY 4.0');
  });
});

describe('parsePdfXml', () => {
  test('reads pages, images and text, without tags or entities', () => {
    const xml = `<?xml version="1.0"?><pdf2xml>${page(5, `${img(72, 72, 468, 300)}\n${txt(380, 72, 300, '<b>Figure 11.3 </b>Pressure &amp; force &#8212; &lt;A&gt;')}`)}</pdf2xml>`;
    expect(figs.parsePdfXml(xml)).toEqual([{
      number: 5,
      width: 612,
      height: 792,
      images: [{ top: 72, left: 72, width: 468, height: 300 }],
      texts: [{ top: 380, left: 72, width: 300, height: 11, text: 'Figure 11.3 Pressure & force — <A>' }],
    }]);
  });

  test('nothing to read gives no pages', () => {
    expect(figs.parsePdfXml('')).toEqual([]);
    expect(figs.parsePdfXml(null)).toEqual([]);
  });
});

describe('figuresOnPage', () => {
  const one = (inner) => figs.figuresOnPage(figs.parsePdfXml(page(7, inner))[0]);

  test('a picture right above its caption is a figure, cropped to the picture with a small margin', () => {
    const out = one([
      img(100, 80, 400, 200),
      txt(310, 80, 420, 'Figure 11.3 A fluid presses on every wall of its container. Note the arrows.'),
    ].join('\n'));
    expect(out).toEqual([{
      figure: '11.3', chapter: 11, page: 7,
      caption: 'A fluid presses on every wall of its container.',
      box: { x: 76, y: 96, w: 408, h: 208 },
    }]);
  });

  test('the caption continues on the lines below it, up to its first full stop', () => {
    const out = one([
      img(100, 80, 400, 200),
      txt(310, 80, 420, 'FIGURE 2.4 The total displacement of a car going'),
      txt(323, 80, 300, 'east and then west is the sum of the two parts.'),
      txt(336, 80, 300, 'It is measured in metres.'),
    ].join('\n'));
    expect(out[0].caption).toBe('The total displacement of a car going east and then west is the sum of the two parts.');
  });

  test('the bold "Figure N.M" and the rest of its line may be separate pieces of text', () => {
    const out = one([
      img(100, 80, 400, 200),
      txt(310, 80, 52, '<b>Figure 1.1</b>'),
      txt(310, 136, 360, 'Galaxies are as immense as atoms are small; the same laws'),
      txt(323, 80, 420, 'of nature apply to both. (credit: NASA)'),
    ].join('\n'));
    expect(out[0].caption).toBe('Galaxies are as immense as atoms are small; the same laws of nature apply to both.');
  });

  test('a figure of several panels is cropped around all of them', () => {
    const out = one([img(100, 80, 190, 150), img(100, 300, 190, 150), txt(260, 80, 420, 'Figure 3.1 (a) Before. (b) After.')].join('\n'));
    expect(out[0].box).toEqual({ x: 76, y: 96, w: 418, h: 158 });
  });

  test('"Figure N.M" in the text with no picture right above it is not a figure', () => {
    expect(one([img(100, 80, 400, 100), txt(400, 80, 420, 'Figure 11.3 shows the arrows we drew before.')].join('\n'))).toEqual([]);
    expect(one(txt(400, 80, 420, 'Figure 11.4 shows nothing.'))).toEqual([]);
  });

  test('icons are not pictures, and a picture in the other column is not part of the figure', () => {
    expect(one([img(280, 80, 20, 20), txt(310, 80, 200, 'Figure 1.2 An icon only.')].join('\n'))).toEqual([]);
    const out = one([img(100, 330, 250, 180), img(150, 40, 250, 150), txt(310, 40, 250, 'Figure 1.3 Left column picture.')].join('\n'));
    expect(out).toHaveLength(1);
    expect(out[0].box).toEqual({ x: 36, y: 146, w: 258, h: 158 });
  });

  test('two figures on one page each get their own pictures', () => {
    const out = one([
      img(60, 80, 400, 150), txt(220, 80, 400, 'Figure 5.1 First.'),
      img(260, 80, 400, 150), txt(420, 80, 400, 'Figure 5.2 Second.'),
    ].join('\n'));
    expect(out.map((f) => [f.figure, f.box.y, f.box.h])).toEqual([['5.1', 56, 158], ['5.2', 256, 158]]);
  });
});

describe('chapterFigures', () => {
  test('keeps the chapter\'s own figures, each once, in page order', () => {
    const pages = figs.parsePdfXml([
      page(1, `${img(100, 80, 400, 200)}\n${txt(310, 80, 400, 'Figure 11.1 Opening picture.')}`),
      page(2, `${img(100, 80, 400, 200)}\n${txt(310, 80, 400, 'Figure 10.4 From another chapter.')}`),
      page(3, `${img(100, 80, 400, 200)}\n${txt(310, 80, 400, 'Figure 11.1 Opening picture again.')}`),
      page(4, `${img(100, 80, 400, 200)}\n${txt(310, 80, 400, 'Figure 11.2 Second.')}`),
    ].join('\n'));
    expect(figs.chapterFigures(pages, 11).map((f) => [f.figure, f.page])).toEqual([['11.1', 1], ['11.2', 4]]);
  });
});

describe('shortCaption', () => {
  test('first sentence, at most the given length', () => {
    expect(figs.shortCaption('A cell. (credit: someone)')).toBe('A cell.');
    expect(figs.shortCaption('pH 7.4 is neutral-ish. More.')).toBe('pH 7.4 is neutral-ish.');
    expect(figs.shortCaption('word '.repeat(60), 30)).toMatch(/^word( word)*…$/);
    expect(figs.shortCaption('word '.repeat(60), 30).length).toBeLessThanOrEqual(30);
  });
});

describe('pickFigures', () => {
  const list = [
    { figure: '11.1', caption: 'A dam holding back a lake.' },
    { figure: '11.2', caption: 'Pressure in a fluid acts on every wall.' },
    { figure: '11.3', caption: 'Atmospheric pressure measured with a barometer.' },
    { figure: '11.4', caption: 'Fluids flowing through a pipe.' },
  ];
  const payload = { whatYoullLearn: ['Pressure in fluids'], blocks: [{ type: 'key_terms', items: [{ term: 'Barometer' }] }, { type: 'explanation', text: 'Atmospheric pressure.' }] };

  test('captions about the topic first; one topic word or one lesson word alone is not enough', () => {
    expect(figs.pickFigures(list, 'Pressure in Fluids', payload).map((f) => f.figure)).toEqual(['11.2', '11.3']);
    expect(figs.pickFigures(list, 'Fluids', {})).toEqual([]);
    expect(figs.pickFigures(list, 'Fluids', { whatYoullLearn: ['How pipes carry water'] }).map((f) => f.figure)).toEqual(['11.4']);
    // Without a topic word, a caption needs four of the lesson's words.
    expect(figs.pickFigures(list, 'Archimedes Principle', payload)).toEqual([]);
    expect(figs.pickFigures(list, 'Archimedes Principle', { blocks: [{ text: 'Atmospheric pressure is measured with a barometer.' }] })
      .map((f) => f.figure)).toEqual(['11.3']);
    expect(figs.pickFigures(list, 'Archimedes Principle', {})).toEqual([]);
  });

  test('at most `max`, and nothing for no figures', () => {
    expect(figs.pickFigures(list, 'Pressure in Fluids', payload, 1).map((f) => f.figure)).toEqual(['11.2']);
    expect(figs.pickFigures([], 'x', payload)).toEqual([]);
    expect(figs.pickFigures(undefined, 'x', undefined)).toEqual([]);
  });

  test('lessonText reads what the lesson teaches, its key terms, titles and text', () => {
    expect(figs.lessonText({ whatYoullLearn: ['a'], blocks: [{ title: 'b', text: 'c', items: [{ term: 'd' }, { name: 'e' }] }, null] })).toBe('a b c d e');
  });
});

describe('pickBookFigures (ICSE Class 6-10: the whole book)', () => {
  // Filler captions make the test words rare, as they are among a real book's thousands of captions.
  const filler = Array.from({ length: 40 }, (_, i) => ({ figure: `9.${i}`, caption: `A filler caption about gravity number ${i}.` }));
  const book = [
    { figure: '25.4', caption: 'The law of reflection states that the angle of reflection equals the angle of incidence.' },
    { figure: '25.1', caption: 'Image seen as a result of reflection of light on a plane smooth surface.' },
    { figure: '1.2', caption: 'The flight formations of geese follow a law of nature.' },
    { figure: '35.11', caption: 'An action potential can be divided into five phases.' },
    ...filler,
  ];

  test('a caption needs two words of the topic or its chapter title; rare words count most', () => {
    expect(figs.pickBookFigures(book, 'Laws of Reflection', 'Reflection of Light', {}).map((f) => f.figure)).toEqual(['25.4', '25.1']);
    // One shared word ("law") is not enough, and neither are number words ("five").
    expect(figs.pickBookFigures(book, 'Ohms Law', 'Current Electricity', {})).toEqual([]);
    expect(figs.pickBookFigures(book, 'Five Steps of Nutrition', 'Human Body', {})).toEqual([]);
  });

  test('at most `max`; nothing without figures', () => {
    expect(figs.pickBookFigures(book, 'Laws of Reflection', 'Reflection of Light', {}, 1).map((f) => f.figure)).toEqual(['25.4']);
    expect(figs.pickBookFigures([], 'x', 'y', {})).toEqual([]);
    expect(figs.pickBookFigures(undefined, 'x', 'y', undefined)).toEqual([]);
  });
});

describe('figureBlocksFor', () => {
  const oldUrl = process.env.SUPABASE_URL;
  const manifest = {
    book: 'physics',
    chapter: 11,
    figures: [
      { file: 'figures/physics/ch-11/11-2.jpg', figure: '11.2', caption: 'Pressure in a fluid acts on every wall.', page: 3 },
      { file: 'figures/physics/ch-11/11-9.jpg', figure: '11.9', caption: 'A stamp.', page: 9 },
    ],
  };
  beforeEach(() => {
    process.env.SUPABASE_URL = 'https://proj.supabase.co';
    _listed.clear();
    figs._manifests.clear();
    mockList.mockReset();
    mockDownload.mockReset();
  });
  afterAll(() => { process.env.SUPABASE_URL = oldUrl; });

  test('the topic\'s figures from every OpenStax chapter of the ISC chapter, as Learn picture blocks with credit', async () => {
    mockList.mockResolvedValue({ data: [{ name: 'ch-11.json' }], error: null });
    mockDownload.mockResolvedValue({ data: { text: async () => JSON.stringify(manifest) }, error: null });
    const out = await figs.figureBlocksFor('Grade 11', 'Physics', 10, 'Pressure in Fluids', {});
    expect(mockList).toHaveBeenCalledWith('figures/physics', { limit: 1000 });
    expect(mockDownload).toHaveBeenCalledTimes(1); // ch-12 has no list in storage
    expect(mockDownload).toHaveBeenCalledWith('figures/physics/ch-11.json');
    expect(out).toEqual([{
      type: 'image',
      url: 'https://proj.supabase.co/storage/v1/object/public/isc-books/figures/physics/ch-11/11-2.jpg',
      caption: 'Figure 11.2: Pressure in a fluid acts on every wall. (OpenStax College Physics, CC BY 4.0)',
      alt_text: 'Pressure in a fluid acts on every wall.',
    }]);

    await figs.figureBlocksFor('Grade 11', 'Physics', 10, 'Pressure in Fluids', {});
    expect(mockDownload).toHaveBeenCalledTimes(1); // cached
  });

  test('ICSE Class 6-10: a science topic looks through every chapter list stored for its book', async () => {
    const lists = {
      'figures/physics/ch-25.json': { figures: [
        { file: 'figures/physics/ch-25/25-4.jpg', figure: '25.4', caption: 'The law of reflection states that the angle of reflection equals the angle of incidence.' },
      ] },
      'figures/physics/ch-11.json': { figures: Array.from({ length: 30 }, (_, i) => ({ file: `f${i}.jpg`, figure: `11.${i}`, caption: `Pressure in fluid number ${i}.` })) },
    };
    mockList.mockResolvedValue({ data: [{ name: 'ch-11.json' }, { name: 'ch-25.json' }, { name: 'ch-25' }], error: null });
    mockDownload.mockImplementation(async (p) => ({ data: { text: async () => JSON.stringify(lists[p]) }, error: null }));

    const out = await figs.figureBlocksFor('Grade 9', 'Physics', 7, 'Laws Reflection', {}, 3, 'Reflection of Light');
    expect(mockDownload.mock.calls.map((c) => c[0]).sort()).toEqual(['figures/physics/ch-11.json', 'figures/physics/ch-25.json']);
    expect(out).toEqual([{
      type: 'image',
      url: 'https://proj.supabase.co/storage/v1/object/public/isc-books/figures/physics/ch-25/25-4.jpg',
      caption: 'Figure 25.4: The law of reflection states that the angle of reflection equals the angle of incidence. (OpenStax College Physics, CC BY 4.0)',
      alt_text: 'The law of reflection states that the angle of reflection equals the angle of incidence.',
    }]);
  });

  test('subjects with no open book (Geography, Maths, English…) never look in storage', async () => {
    expect(await figs.figureBlocksFor('Grade 9', 'Geography', 1, 'Maps', {}, 3, 'Maps')).toEqual([]);
    expect(await figs.figureBlocksFor('Grade 6', 'Mathematics', 1, 'Numbers', {})).toEqual([]);
    expect(mockList).not.toHaveBeenCalled();
  });

  test('no pictures without a storage URL, a stored list or a readable list', async () => {
    mockList.mockResolvedValue({ data: [], error: null });
    expect(await figs.figureBlocksFor('Grade 10', 'Physics', 1, 'x', {})).toEqual([]);
    expect(await figs.figureBlocksFor('Grade 11', 'Physics', 10, 'Pressure in Fluids', {})).toEqual([]);
    expect(mockDownload).not.toHaveBeenCalled();

    figs._manifests.clear();
    _listed.clear();
    mockList.mockResolvedValue({ data: [{ name: 'ch-11.json' }], error: null });
    mockDownload.mockResolvedValue({ data: null, error: { message: 'gone' } });
    expect(await figs.figureBlocksFor('Grade 11', 'Physics', 10, 'Pressure in Fluids', {})).toEqual([]);

    process.env.SUPABASE_URL = '';
    expect(await figs.figureBlocksFor('Grade 11', 'Physics', 10, 'Pressure in Fluids', {})).toEqual([]);
  });
});
