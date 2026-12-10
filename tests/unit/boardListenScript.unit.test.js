const { boardListenScript, _sentences } = require('../../services/curriculum/boardListenScript');

// Shapes taken from live ICSE lessons (Grade 1 Hindi "स्वर (Vowels)", Grade 1 Computer Studies "What is a Computer?").
const hindi = {
  intro: 'स्वर: वे वर्ण जो अपने-आप बोले जाते हैं।',
  body: ['raw study text'],
  blocks: [
    { type: 'overview', text: 'क्या आप जानते हैं कौन से अक्षर बिना किसी मदद के बोले जाते हैं?' },
    { type: 'explanation', text: 'स्वर वे वर्ण हैं जो अपने‑आप बोले जाते हैं। जैसे अ, आ, इ।' },
    { type: 'example', text: 'जब आप माँ को बुलाते हैं, तो पहला अक्षर ‘अ’ एक स्वर है।' },
    { type: 'table', caption: 'हिंदी स्वर', headers: ['स्वर'], rows: [['अ'], ['आ'], ['इ']] },
    { type: 'activity', text: 'स्वर‑कार्ड और चित्र मिलाने का खेल खेलें।' },
    { type: 'key_terms', items: [{ term: 'स्वर', definition: 'वे वर्ण जो अपने‑आप बोले जाते हैं।' }] },
    { type: 'key_points', items: ['क्या स्वर अपने‑आप बोले जाते हैं?', 'क्या अ, इ, उ सभी स्वर हैं?'] },
  ],
};

const computer = {
  intro: 'A computer is a machine.',
  blocks: [
    { type: 'overview', text: 'Do you know how a computer helps you at home?' },
    { type: 'explanation', text: 'A computer is a machine. It follows our instructions.' },
    { type: 'explanation', text: 'It works very fast.' },
    { type: 'process', title: 'How we use it', steps: ['Switch it on', 'Use the mouse', 'Switch it off'] },
    { type: 'comparison', title: 'Computer vs Other Machines', items: [
      { name: 'Computer', description: 'Works on our instructions.' },
      { name: 'Machine', description: 'Helps us do work.' },
    ] },
    { type: 'key_points', items: ['A computer is a machine', 'It is fast'] },
  ],
};

describe('boardListenScript', () => {
  test('every Learn block is read by the Narrator, one line per sentence, at the lesson\'s book page', () => {
    const script = boardListenScript(computer, { subject: 'Computer Studies', page: 3 });
    expect(script.map((s) => s.heading)).toEqual([
      'Introduction', 'Let us learn', 'Let us learn 2', 'Step by step', 'Compare', 'Remember',
    ]);
    expect(script[1]).toMatchObject({
      card: null,
      text: 'A computer is a machine. It follows our instructions.',
      lines: [
        { speaker: 'Narrator', text: 'A computer is a machine.', page: 3 },
        { speaker: 'Narrator', text: 'It follows our instructions.', page: 3 },
      ],
    });
    expect(script.every((s) => s.lines.every((l) => l.speaker === 'Narrator' && l.page === 3))).toBe(true);
  });

  test('the lesson\'s own steps and comparisons become the See It visuals', () => {
    const script = boardListenScript(computer, { subject: 'Computer Studies' });
    expect(script.find((s) => s.heading === 'Step by step').visual).toEqual({
      kind: 'flow', title: 'How we use it', steps: ['Switch it on', 'Use the mouse', 'Switch it off'],
    });
    expect(script.find((s) => s.heading === 'Compare').visual).toEqual({
      kind: 'compare', title: 'Computer vs Other Machines',
      columns: [{ label: 'Computer', points: ['Works on our instructions.'] }, { label: 'Machine', points: ['Helps us do work.'] }],
    });
    // Without a page (no study book) lines carry none.
    expect(script[0].lines[0]).not.toHaveProperty('page');
  });

  test('a Hindi lesson gets Hindi headings, splits at the danda, and its table illustrates the scene before it', () => {
    const script = boardListenScript(hindi, { subject: 'Hindi', page: 1 });
    expect(script.map((s) => s.heading)).toEqual(['परिचय', 'आइए समझें', 'उदाहरण', 'स्वयं करके देखें', 'मुख्य शब्द', 'सोचिए']);
    expect(script[1].lines.map((l) => l.text)).toEqual(['स्वर वे वर्ण हैं जो अपने‑आप बोले जाते हैं।', 'जैसे अ, आ, इ।']);
    // A one-column list is numbered so the board can draw it.
    expect(script[2].visual).toEqual({ kind: 'table', title: 'हिंदी स्वर', headers: ['#', 'स्वर'], rows: [['1', 'अ'], ['2', 'आ'], ['3', 'इ']] });
    expect(script.filter((s) => s.visual)).toHaveLength(1);
  });

  test('a comparison of more than three items is drawn as a table, as in the Learn tab', () => {
    const items = ['A', 'B', 'C', 'D'].map((name) => ({ name, description: `${name} desc` }));
    const [scene] = boardListenScript({ blocks: [{ type: 'comparison', title: 'Letters', items }] });
    expect(scene.visual).toEqual({
      kind: 'table', title: 'Letters', headers: ['Letters', 'What it means'],
      rows: [['A', 'A desc'], ['B', 'B desc'], ['C', 'C desc'], ['D', 'D desc']],
    });
  });

  test('a lesson with no diagram shows its key words as a table', () => {
    const blocks = hindi.blocks.filter((b) => b.type !== 'table');
    const script = boardListenScript({ blocks }, { subject: 'Hindi' });
    expect(script.find((s) => s.heading === 'मुख्य शब्द').visual).toEqual({
      kind: 'table', title: 'मुख्य शब्द', headers: ['शब्द', 'अर्थ'], rows: [['स्वर', 'वे वर्ण जो अपने‑आप बोले जाते हैं।']],
    });
  });

  test('a table before anything is said goes with the first scene', () => {
    const script = boardListenScript({ blocks: [
      { type: 'table', headers: ['A', 'B'], rows: [['1', '2']] },
      { type: 'explanation', text: 'Read the table.' },
    ] });
    expect(script).toHaveLength(1);
    expect(script[0].visual).toEqual({ kind: 'table', headers: ['A', 'B'], rows: [['1', '2']] });
  });

  test('no overview block: the lesson opens with its introduction', () => {
    const script = boardListenScript({ intro: 'First. Second.', blocks: [{ type: 'explanation', text: 'Body.' }] });
    expect(script.map((s) => s.heading)).toEqual(['Introduction', 'Let us learn']);
    expect(script[0].lines.map((l) => l.text)).toEqual(['First.', 'Second.']);
  });

  test('no Learn blocks yet: the study material\'s introduction and parts are read instead', () => {
    const script = boardListenScript({ intro: 'Intro line.', body: ['Part one.', 'Part two.'] }, { page: 2 });
    expect(script.map((s) => s.heading)).toEqual(['Introduction', 'Let us learn 1', 'Let us learn 2']);
    expect(script[2].lines).toEqual([{ speaker: 'Narrator', text: 'Part two.', page: 2 }]);
  });

  test('malformed or empty blocks are skipped; nothing to read gives []', () => {
    expect(boardListenScript({ blocks: [null, { type: 'explanation', text: '  ' }, { type: 'unknown', text: 'x' }] })).toEqual([]);
    expect(boardListenScript(null)).toEqual([]);
    // A broken visual is dropped, the words still read.
    const script = boardListenScript({ blocks: [{ type: 'process', steps: ['Only one'] }] });
    expect(script).toEqual([{ card: null, heading: 'Step by step', text: 'Only one.', lines: [{ speaker: 'Narrator', text: 'Only one.' }] }]);
  });

  test('sentences split on full stops, question marks, dandas and line breaks', () => {
    expect(_sentences('One. Two? तीन। चार\nFive')).toEqual(['One.', 'Two?', 'तीन।', 'चार', 'Five']);
  });
});
