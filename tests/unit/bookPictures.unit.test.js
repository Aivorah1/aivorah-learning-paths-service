jest.mock('../../services/supabase', () => ({ from: jest.fn() }));
const {
  picturesFromList, pictureId, idFromUrl, caption, missingPictures, placeBookPictures,
} = require('../../services/curriculum/bookPictures');
const { mathsLearnBlocks } = require('../../services/curriculum/bookSections');

const HEADER = 'page   num  type   width height color comp bpc  enc interp  object ID x-ppi y-ppi size ratio\n'
  + '--------------------------------------------------------------------------------------------\n';
const row = (page, num, type, w, h, color, obj) => `   ${page}   ${num} ${type}   ${w}  ${h}  ${color}    3   8  jpeg   no  ${obj}  0   300   300  100K 10%`;
const url = (id) => `https://res.cloudinary.com/x/image/upload/f_auto,q_auto,w_1000/v1/aivorah/book-images/${id}.png`;
const text = (n) => Array.from({ length: n }, (_, i) => ({ type: 'explanation', text: `t${i}` }));

describe('picturesFromList', () => {
  test('keeps every figure on a page, colour or black-and-white, in book order', () => {
    const list = HEADER + [
      row(5, 0, 'image', 900, 600, 'rgb', 11),
      row(5, 1, 'smask', 900, 600, 'gray', 12),
      row(5, 2, 'image', 640, 420, 'gray', 13),
      row(4, 3, 'image', 1200, 800, 'cmyk', 14),
    ].join('\n');
    expect(picturesFromList(list).map((p) => [p.page, p.idx])).toEqual([[4, 0], [5, 0], [5, 2]]);
  });

  test('drops icons, thin strips, repeated page decorations and the same image drawn twice', () => {
    const list = HEADER + [
      row(1, 0, 'image', 80, 80, 'rgb', 20), // icon
      row(1, 1, 'image', 2400, 120, 'rgb', 21), // strip
      row(1, 2, 'image', 600, 400, 'rgb', 30), // margin art on every page
      row(2, 3, 'image', 600, 400, 'rgb', 30),
      row(3, 4, 'image', 600, 400, 'rgb', 30),
      row(2, 5, 'image', 700, 500, 'rgb', 40), // a real figure...
      row(2, 6, 'image', 700, 500, 'rgb', 40), // ...drawn twice on its page
    ].join('\n');
    expect(picturesFromList(list).map((p) => [p.page, p.idx])).toEqual([[2, 1]]);
  });

  test('empty or junk output means no pictures', () => {
    expect(picturesFromList('')).toEqual([]);
    expect(picturesFromList(undefined)).toEqual([]);
    expect(picturesFromList(`${HEADER}Syntax Error: bad page`)).toEqual([]);
  });
});

test('picture names match the first version of the script and can be read back from a URL', () => {
  expect(pictureId('hecu102.pdf', { page: 7, idx: 2 })).toBe('hecu102-p7-2');
  expect(idFromUrl(url('hecu102-p7-2'))).toBe('hecu102-p7-2');
  expect(idFromUrl('https://example.com/other.png')).toBeNull();
});

test('captions follow the language of the book', () => {
  expect(caption('Science', 4)).toBe('From the book, page 4.');
  expect(caption('Hindi', 4)).toMatch(/पृष्ठ 4/);
  expect(caption('Urdu', 4)).toMatch(/صفحہ 4/);
});

test('missingPictures leaves out pictures the section already has', () => {
  const pics = [{ page: 3, idx: 0 }, { page: 4, idx: 1 }];
  expect(missingPictures('hecu102.pdf', pics, [{ type: 'image', url: url('hecu102-p3-0') }])).toEqual([{ page: 4, idx: 1 }]);
  expect(missingPictures('hecu102.pdf', pics, undefined)).toEqual(pics);
});

describe('placeBookPictures', () => {
  test('one picture after each text block, in book order, the rest at the end', () => {
    const added = ['b-p9-0', 'b-p3-1', 'b-p3-0', 'b-p5-0'].map((id) => ({ type: 'image', url: url(id), caption: id }));
    const out = placeBookPictures(text(2), added);
    expect(out.map((b) => b.caption || b.text)).toEqual(['t0', 'b-p3-0', 't1', 'b-p3-1', 'b-p5-0', 'b-p9-0']);
  });

  test('topping up re-places old and new pictures together without duplicates and keeps other visuals', () => {
    const diagram = { type: 'visual', visual: { kind: 'flow' } };
    const blocks = [{ type: 'overview', text: 'o' }, { type: 'image', url: url('b-p6-0') }, diagram, ...text(2)];
    const out = placeBookPictures(blocks, [{ type: 'image', url: url('b-p2-0') }, { type: 'image', url: url('b-p6-0') }]);
    expect(out.map((b) => (b.url ? idFromUrl(b.url) : b.type))).toEqual(['overview', 'b-p2-0', 'visual', 'explanation', 'b-p6-0', 'explanation']);
  });

  test('no pictures leaves the lesson unchanged', () => {
    const blocks = text(2);
    expect(placeBookPictures(blocks, [])).toBe(blocks);
  });
});

test('Maths lessons show the section pictures saved on the tutor', () => {
  const tutor = {
    intro: 'Squares', keyIdea: 'k',
    examples: [{ problem: 'p1', steps: [], answer: 'a' }, { problem: 'p2', steps: [], answer: 'b' }],
    bookImages: [{ url: url('hegp101-p4-0'), caption: 'From the book, page 4.', page: 4 }, { url: url('hegp101-p2-1'), caption: 'From the book, page 2.', page: 2 }],
  };
  const out = mathsLearnBlocks(tutor);
  expect(out.map((b) => b.type)).toEqual(['overview', 'image', 'key_points', 'image', 'worked_example', 'worked_example']);
  expect(out[1]).toEqual({ type: 'image', url: url('hegp101-p2-1'), caption: 'From the book, page 2.' });
  expect(mathsLearnBlocks({ intro: 'x' }).map((b) => b.type)).toEqual(['overview']);
});
