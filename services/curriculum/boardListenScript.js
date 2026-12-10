/**
 * services/curriculum/boardListenScript.js — the Listen script for an ICSE lesson.
 *
 * CBSE lessons get their Listen script ([{ card, heading, text, lines, visual? }]) built ahead of time from the
 * NCERT book (unit_content_sections). ICSE has no such script, so the app fell back to reading the raw study-material
 * text with an empty right-hand board. This builds the same shape from the lesson's own Learn blocks, with no LLM:
 *   - each block the Learn tab shows becomes a scene, read line by line by the Narrator;
 *   - every line carries the lesson's study-book page (its section in /icse/book), so Book Follow-Along opens there;
 *   - the lesson's own tables, steps, comparisons, timelines, causes and images become the scene's "See It" visual.
 * Nothing is added that the lesson doesn't already say.
 */

const str = (v) => typeof v === 'string' && v.trim().length > 0;
const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();
const withStop = (s) => (/[.!?…।॥:]$/.test(s) ? s : `${s}.`);

const LABELS = {
  en: {
    intro: 'Introduction', learn: 'Let us learn', example: 'Example', steps: 'Step by step', compare: 'Compare',
    activity: 'Try this yourself', mistake: 'Be careful', terms: 'Key words', vocab: 'New words', points: 'Remember',
    questions: 'Think about it', formula: 'Formula', worked: 'Worked example', timeline: 'Timeline',
    cause: 'Cause and effect', caseStudy: 'Case study', book: 'From the book', tip: 'Tip', word: 'Word', meaning: 'Meaning',
  },
  hi: {
    intro: 'परिचय', learn: 'आइए समझें', example: 'उदाहरण', steps: 'क्रम से', compare: 'तुलना',
    activity: 'स्वयं करके देखें', mistake: 'ध्यान दें', terms: 'मुख्य शब्द', vocab: 'नए शब्द', points: 'याद रखें',
    questions: 'सोचिए', formula: 'सूत्र', worked: 'हल किया हुआ उदाहरण', timeline: 'समय-रेखा',
    cause: 'कारण और परिणाम', caseStudy: 'केस स्टडी', book: 'पुस्तक से', tip: 'सुझाव', word: 'शब्द', meaning: 'अर्थ',
  },
};

// Hindi/Sanskrit lessons (Devanagari text) get Hindi headings; everything else English.
function langOf(blocks, subject) {
  if (/hindi|sanskrit/i.test(String(subject || ''))) return 'hi';
  const text = JSON.stringify(blocks);
  const deva = (text.match(/[ऀ-ॿ]/g) || []).length;
  const latin = (text.match(/[A-Za-z]/g) || []).length;
  return deva > latin ? 'hi' : 'en';
}

// One spoken line per sentence (Latin and Devanagari full stops) and per line break.
function sentences(text) {
  return String(text || '')
    .split(/\n+/)
    .flatMap((part) => part.split(/(?<=[.!?…।॥])\s+/))
    .map(clean)
    .filter(Boolean);
}

// A block's own picture/diagram, in the shape the app's scene board draws (see the app's parseSceneVisual).
function visualOf(b) {
  const title = str(b.title) ? { title: clean(b.title) } : str(b.caption) ? { title: clean(b.caption) } : {};
  switch (b.type) {
    case 'table': {
      const headers = (b.headers || []).filter(str).map(clean);
      const rows = (b.rows || []).filter(Array.isArray).slice(0, 30).map((r) => r.map((c) => (str(c) ? clean(c) : '')));
      if (!headers.length || !rows.length) return null;
      // The board draws tables of two or more columns: a single list (e.g. the vowels) is numbered.
      return headers.length === 1
        ? { kind: 'table', headers: ['#', headers[0]], rows: rows.map((r, i) => [String(i + 1), r[0] || '']), ...title }
        : { kind: 'table', headers, rows, ...title };
    }
    case 'process': {
      const steps = (b.steps || []).filter(str).map(clean).slice(0, 7);
      return steps.length >= 2 ? { kind: 'flow', steps, ...title } : null;
    }
    case 'comparison': {
      // Same rule as the app's Learn tab (blockVisual.ts): two or three side by side, more as a table.
      const items = (b.items || []).filter((i) => str(i?.name) && str(i?.description));
      if (items.length >= 2 && items.length <= 3) {
        return { kind: 'compare', columns: items.map((i) => ({ label: clean(i.name), points: [clean(i.description)] })), ...title };
      }
      return items.length > 3
        ? { kind: 'table', headers: [str(b.title) ? clean(b.title) : 'Item', 'What it means'], rows: items.slice(0, 30).map((i) => [clean(i.name), clean(i.description)]), ...title }
        : null;
    }
    case 'timeline': {
      const events = (b.events || []).filter((e) => str(e?.date) && str(e?.description)).slice(0, 7)
        .map((e) => ({ when: clean(e.date), what: clean(e.description) }));
      return events.length >= 2 ? { kind: 'timeline', events, ...title } : null;
    }
    case 'cause_and_effect': {
      const pairs = (b.items || []).filter((i) => str(i?.cause) && str(i?.effect)).slice(0, 4)
        .map((i) => ({ cause: clean(i.cause), effect: clean(i.effect) }));
      return pairs.length ? { kind: 'cause_effect', pairs, ...title } : null;
    }
    case 'image':
    case 'visual_representation':
      return str(b.url) && /^https:\/\//.test(b.url) ? { kind: 'image', url: b.url, ...(str(b.caption) ? { caption: clean(b.caption) } : {}), ...title } : null;
    default:
      return null;
  }
}

// What a block says aloud, under which heading. Blocks that are only a picture (table, image) say nothing.
function sceneOf(b) {
  const items = Array.isArray(b.items) ? b.items : [];
  switch (b.type) {
    case 'overview': return { key: 'intro', text: b.text };
    case 'explanation': return { key: 'learn', text: b.text };
    case 'example': return { key: 'example', text: b.text };
    case 'activity': return { key: 'activity', text: b.text };
    case 'common_mistake': return { key: 'mistake', text: b.text };
    case 'tip': return { key: 'tip', text: b.text };
    case 'case_study': return { key: 'caseStudy', heading: str(b.title) ? clean(b.title) : undefined, text: b.text };
    case 'poem_line':
    case 'prose_excerpt':
      return { key: 'book', text: [b.sourceText, b.explanation].filter(str).map((s) => withStop(clean(s))).join('\n') };
    case 'process':
      return { key: 'steps', text: [str(b.title) ? withStop(clean(b.title)) : '', ...(b.steps || []).filter(str).map((s) => withStop(clean(s)))].filter(Boolean).join('\n') };
    case 'comparison':
      return { key: 'compare', text: items.filter((i) => str(i?.name) && str(i?.description)).map((i) => withStop(`${clean(i.name)}: ${clean(i.description)}`)).join('\n') };
    case 'timeline':
      return { key: 'timeline', text: (b.events || []).filter((e) => str(e?.date) && str(e?.description)).map((e) => withStop(`${clean(e.date)}: ${clean(e.description)}`)).join('\n') };
    case 'cause_and_effect':
      return { key: 'cause', text: items.filter((i) => str(i?.cause) && str(i?.effect)).map((i) => `${withStop(clean(i.cause))}\n${withStop(clean(i.effect))}`).join('\n') };
    case 'key_terms':
      return { key: 'terms', text: items.filter((i) => str(i?.term) && str(i?.definition)).map((i) => withStop(`${clean(i.term)}: ${clean(i.definition)}`)).join('\n') };
    case 'vocabulary':
      return { key: 'vocab', text: items.filter((i) => str(i?.term) && str(i?.meaning)).map((i) => withStop(`${clean(i.term)}: ${clean(i.meaning)}`)).join('\n') };
    case 'key_points': {
      const pts = items.filter(str).map(clean);
      return { key: pts.length && pts.every((p) => /[?？]$/.test(p)) ? 'questions' : 'points', text: pts.map(withStop).join('\n') };
    }
    case 'formula':
      return { key: 'formula', text: str(b.name) && str(b.expression) ? withStop(`${clean(b.name)}: ${clean(b.expression)}`) : '' };
    case 'worked_example': {
      const steps = (b.steps || []).map((s) => clean(s.action || s.explanation || '')).filter(Boolean);
      return { key: 'worked', text: [b.problem, ...steps, b.finalAnswer].filter(str).map((s) => withStop(clean(s))).join('\n') };
    }
    default: return null;
  }
}

/**
 * Listen script for a lesson's Learn blocks.
 * @param {{ blocks?: object[], whatYoullLearn?: string[], intro?: string }} payload  the AI_EXPLANATION payload
 * @param {{ subject?: string, page?: number }} opts  page: the lesson's study-book page (its section), when it has one
 * @returns {{ card: null, heading: string, text: string, lines: object[], visual?: object }[]}  [] when there is nothing to read
 */
function boardListenScript(payload, opts = {}) {
  const blocks = (Array.isArray(payload?.blocks) ? payload.blocks : []).filter((b) => b && typeof b === 'object');
  const L = LABELS[langOf(blocks, opts.subject)];
  const page = Number.isInteger(opts.page) && opts.page > 0 ? opts.page : undefined;
  const scenes = [];
  const used = new Map();
  let pending = null; // a picture that came before any spoken scene

  for (const b of blocks) {
    const visual = visualOf(b);
    const said = sceneOf(b);
    const lines = said ? sentences(said.text) : [];
    if (lines.length) {
      let heading = said.heading || L[said.key];
      const n = (used.get(heading) || 0) + 1;
      used.set(heading, n);
      if (n > 1) heading = `${heading} ${n}`;
      const scene = {
        card: null,
        heading,
        text: lines.join(' '),
        lines: lines.map((text) => ({ speaker: 'Narrator', text, ...(page ? { page } : {}) })),
      };
      if (visual) scene.visual = visual;
      else if (pending) { scene.visual = pending; pending = null; }
      scenes.push(scene);
    } else if (visual) {
      // A table or picture on its own illustrates the scene just read; at the start it waits for the first one.
      const last = scenes[scenes.length - 1];
      if (last && !last.visual) last.visual = visual;
      else pending = pending || visual;
    }
  }

  const plain = (heading, text) => {
    const lines = sentences(text);
    return lines.length ? { card: null, heading, text: lines.join(' '), lines: lines.map((t) => ({ speaker: 'Narrator', text: t, ...(page ? { page } : {}) })) } : null;
  };

  // No overview block: open with the lesson's own introduction.
  if (scenes.length && !blocks.some((b) => b.type === 'overview') && str(payload?.intro)) {
    const intro = plain(L.intro, payload.intro);
    if (intro) scenes.unshift(intro);
  }

  // No Learn blocks yet (the AI lesson isn't ready): read the study material's own introduction and parts.
  if (!scenes.length) {
    const parts = [plain(L.intro, payload?.intro), ...(Array.isArray(payload?.body) ? payload.body : []).filter(str).map((t, i) => plain(`${L.learn} ${i + 1}`, t))];
    scenes.push(...parts.filter(Boolean));
  }

  // A lesson with no diagram at all still gets one: its key words, as a table.
  if (scenes.length && !scenes.some((s) => s.visual)) {
    const terms = blocks.find((b) => b.type === 'key_terms' && Array.isArray(b.items) && b.items.some((i) => str(i?.term) && str(i?.definition)));
    const scene = scenes.find((s) => s.heading === L.terms);
    if (terms && scene) {
      scene.visual = {
        kind: 'table',
        title: L.terms,
        headers: [L.word, L.meaning],
        rows: terms.items.filter((i) => str(i?.term) && str(i?.definition)).slice(0, 30).map((i) => [clean(i.term), clean(i.definition)]),
      };
    }
  }

  return scenes;
}

module.exports = { boardListenScript, _sentences: sentences, _visualOf: visualOf };
