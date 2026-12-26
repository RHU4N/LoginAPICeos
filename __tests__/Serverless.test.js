const express = require('express');
const request = require('supertest');
const { createHandler, createEnsureReady } = require('../src/config/serverless');
const trustProxySetting = require('../src/config/trustProxy');

const app = express();
app.use((req, res) => res.json({ url: req.url }));
const corsOptions = { origin: (origin, done) => done(null, origin === 'https://web.test'), credentials: true };
const serve = (ensureReady) => express().use(createHandler({ app, ensureReady, corsOptions }));

test('connects once per instance and retries after a failed cold start', async () => {
  const connect = jest.fn().mockRejectedValueOnce(new Error('down')).mockResolvedValue();
  const createIndexes = jest.fn().mockResolvedValue();
  const ensureReady = createEnsureReady({ connect, createIndexes });
  await expect(ensureReady()).rejects.toThrow('down');
  await Promise.all([ensureReady(), ensureReady()]);
  await ensureReady();
  expect(connect).toHaveBeenCalledTimes(2);
  expect(createIndexes).toHaveBeenCalledTimes(1);
});

test('database outage is a readable 503; liveness, preflight and assets skip the database', async () => {
  const ensureReady = jest.fn().mockRejectedValue(new Error('mongodb+srv://user:pass@host'));
  const handler = serve(ensureReady);
  const res = await request(handler).post('/auth/login').set('Origin', 'https://web.test').expect(503);
  expect(res.body.error.code).toBe('SERVICE_UNAVAILABLE');
  expect(res.headers['access-control-allow-origin']).toBe('https://web.test');
  expect(JSON.stringify(res.body)).not.toContain('pass');
  ensureReady.mockClear();
  await request(handler).get('/health').expect(200);
  await request(handler).options('/auth/login').expect(200);
  await request(handler).get('/assets/site/logo.png?v=1').expect(200);
  expect(ensureReady).not.toHaveBeenCalled();
  // /ready reaches the application, which reports NOT_READY itself.
  await request(handler).get('/ready').expect(200);
});

test('the original path reaches Express', async () => {
  const res = await request(serve(async () => {})).get('/iot/devices?x=1').expect(200);
  expect(res.body.url).toBe('/iot/devices?x=1');
});

test('Vercel: one trusted hop gives the client IP and HTTPS', async () => {
  const probe = express();
  probe.set('trust proxy', trustProxySetting({ VERCEL: '1' }));
  probe.get('/', (req, res) => res.json({ secure: req.secure, ip: req.ip }));
  const res = await request(probe).get('/').set('X-Forwarded-Proto', 'https').set('X-Forwarded-For', '203.0.113.7');
  expect(res.body).toEqual({ secure: true, ip: '203.0.113.7' });
  expect(trustProxySetting({ VERCEL: '1', TRUST_PROXY_HOPS: '0' })).toBe(false);
});

test("dead-letter descarta segredos codificados em base64 mesmo sem JSON válido", () => {
  const { sanitize } = require("../src/application/use_cases/IoTDeadLetters");
  const header = Buffer.from("Authorization: Bearer exemplo-ficticio").toString("base64");
  const broken = Buffer.from('{"deviceToken":"exemplo-ficticio",').toString("base64");
  expect(sanitize(header)).toBe("[redigido]");
  expect(sanitize({ raw: broken }).raw).toBe("[redigido]");
  expect(sanitize("wokwi-esp32-001")).toBe("wokwi-esp32-001");
});
