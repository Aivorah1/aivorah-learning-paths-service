const express = require('express');

const { requireStudentAuth } = require('../middleware/auth');
const { lessonSpeechFor } = require('../services/readAloud/tts');

// Learning Path "Listen" tab: one lesson sentence at a time, spoken in the lesson voice (EL_VOICE_LISTEN).
// The app falls back to the browser voice when this answers with an error.
const router = express.Router();
router.use(requireStudentAuth);

const MAX_CHARS = 1200;
const WINDOW_MS = 60 * 60 * 1000;
const MAX_PER_WINDOW = 600; // a long lesson is ~100 lines; cached lines are free but still counted
const usage = new Map();

function overLimit(studentId, now = Date.now()) {
  const entry = usage.get(studentId);
  if (!entry || now - entry.start > WINDOW_MS) {
    usage.set(studentId, { start: now, count: 1 });
    return false;
  }
  entry.count += 1;
  return entry.count > MAX_PER_WINDOW;
}

router.post('/speech', async (req, res) => {
  const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
  if (!text) return res.status(400).json({ error: 'text required' });
  if (text.length > MAX_CHARS) return res.status(400).json({ error: `text is longer than ${MAX_CHARS} characters` });
  if (overLimit(req.auth.studentId)) return res.status(429).json({ error: 'Too many narration requests, try again later' });
  try {
    res.json(await lessonSpeechFor(text));
  } catch (err) {
    console.error('[lesson-narration/speech]', err.message);
    res.status(503).json({ error: err.message });
  }
});

router._resetUsage = () => usage.clear();

module.exports = router;
