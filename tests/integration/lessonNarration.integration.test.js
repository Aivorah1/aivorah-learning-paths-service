jest.mock('../../middleware/auth', () => ({
  requireStudentAuth: (req, res, next) => {
    if (!req.headers.authorization) return res.status(401).json({ error: 'Missing or malformed Authorization header' });
    req.auth = { uid: 'uid1', email: 'student@school.com', studentId: req.headers.authorization.slice(7) };
    next();
  },
}));
jest.mock('../../services/readAloud/tts', () => ({ lessonSpeechFor: jest.fn() }));

const express = require('express');
const request = require('supertest');
const route = require('../../routes/lessonNarration');
const { lessonSpeechFor } = require('../../services/readAloud/tts');

const app = express();
app.use(express.json());
app.use('/lesson-narration', route);

beforeEach(() => {
  jest.clearAllMocks();
  route._resetUsage();
});

describe('POST /lesson-narration/speech', () => {
  test('needs a signed-in student', async () => {
    expect((await request(app).post('/lesson-narration/speech').send({ text: 'x' })).status).toBe(401);
  });

  test('returns the lesson voice audio for a line', async () => {
    lessonSpeechFor.mockResolvedValueOnce({ audioUrl: 'https://cdn/a.mp3', wordTimings: [], cached: true });
    const res = await request(app).post('/lesson-narration/speech').set('Authorization', 'Bearer s1').send({ text: '  Plants grow.  ' });
    expect(res.status).toBe(200);
    expect(res.body.audioUrl).toBe('https://cdn/a.mp3');
    expect(lessonSpeechFor).toHaveBeenCalledWith('Plants grow.');
  });

  test('rejects empty or overlong text', async () => {
    const auth = { Authorization: 'Bearer s1' };
    expect((await request(app).post('/lesson-narration/speech').set(auth).send({})).status).toBe(400);
    expect((await request(app).post('/lesson-narration/speech').set(auth).send({ text: 5 })).status).toBe(400);
    expect((await request(app).post('/lesson-narration/speech').set(auth).send({ text: 'a'.repeat(1201) })).status).toBe(400);
    expect(lessonSpeechFor).not.toHaveBeenCalled();
  });

  test('answers 503 when narration is not configured, so the app uses the browser voice', async () => {
    lessonSpeechFor.mockRejectedValueOnce(new Error('Lesson narration voice is not configured'));
    const res = await request(app).post('/lesson-narration/speech').set('Authorization', 'Bearer s1').send({ text: 'Hi.' });
    expect(res.status).toBe(503);
    expect(res.body.error).toMatch(/not configured/);
  });

  test('limits each student to 600 lines an hour', async () => {
    lessonSpeechFor.mockResolvedValue({ audioUrl: 'u', wordTimings: null, cached: true });
    for (let i = 0; i < 600; i++) await request(app).post('/lesson-narration/speech').set('Authorization', 'Bearer s2').send({ text: 'Hi.' });
    expect((await request(app).post('/lesson-narration/speech').set('Authorization', 'Bearer s2').send({ text: 'Hi.' })).status).toBe(429);
    expect((await request(app).post('/lesson-narration/speech').set('Authorization', 'Bearer s3').send({ text: 'Hi.' })).status).toBe(200);
  });
});
