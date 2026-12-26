// Entrada da Vercel (api/index.js), despacho sob demanda e dead-letters. Banco: MongoMemoryServer.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { randomBytes, randomUUID } = require("node:crypto");
const { MongoMemoryServer } = require("mongodb-memory-server");
const mongoose = require("mongoose");
const request = require("supertest");

process.env.VERCEL = "1";
process.env.NODE_ENV = "test";
process.env.JWT_SECRET = randomBytes(48).toString("hex");
process.env.CEOS_SERVICE_KEY = randomBytes(32).toString("hex");
process.env.CEOS_IOT_COMMANDS_ENABLED = "true";
process.env.CEOS_IOT_DISPATCH_MODE = "inline";

let mongo, handler, models, User, user, other, token;
const auth = (r) => r.set("Authorization", `Bearer ${token}`);
const service = (r) => r.set("x-ceos-service-key", process.env.CEOS_SERVICE_KEY);

before(async () => {
  mongo = await MongoMemoryServer.create({ instance: { launchTimeout: 90000 } });
  process.env.MONGO_URI = mongo.getUri();
  process.env.MONGODB_DATABASE = "ceos_test_serverless_" + randomBytes(6).toString("hex");
  handler = require("../../api/index");
  models = require("../../src/domain/entities/IoTPlatform");
  User = require("../../src/domain/entities/User");
}, { timeout: 180000 });

after(async () => {
  await mongoose.disconnect().catch(() => {});
  if (mongo) await mongo.stop();
});

test("cold start: a primeira requisição conecta e cria os índices", async () => {
  assert.equal(mongoose.connection.readyState, 0);
  await request(handler).get("/health").expect(200);
  assert.equal(mongoose.connection.readyState, 0);
  const all = await Promise.all([request(handler).get("/ready"), request(handler).get("/iot/devices")]);
  assert.equal(all[0].status, 200);
  assert.equal(all[1].status, 401);
  const indexes = await models.DeadLetter.collection.indexes();
  assert.ok(indexes.some((i) => i.expireAfterSeconds === 30 * 86400));
  assert.ok(indexes.some((i) => i.unique && i.key.key));

  [user, other] = await User.create([
    { nome: "Conta A", email: "a@test.invalid", senhaHash: "x".repeat(60) },
    { nome: "Conta B", email: "b@test.invalid", senhaHash: "x".repeat(60) },
  ]);
  const Jwt = require("../../src/infrastructure/providers/JwtTokenProvider");
  token = new Jwt().generateTokenPair(String(user._id), user.email, 0).accessToken;
});

const newRequest = (fields) => models.ReadRequest.create({
  requestId: randomUUID(), userId: user._id, idempotencyKey: randomUUID(), queuedAt: new Date(),
  expiresAt: new Date(Date.now() + 300000), ...fields,
});
const newDevice = (deviceId, ownerId = user._id) => models.Device.create({
  ownerId, deviceId, status: "ACTIVE", sensores: [{ sensorId: "t", nome: "T", tipo: "temperature", unidade: "C" }],
  capacidades: { supportsPush: true, supportsOnDemand: true, supportsCommandPolling: true },
});

test("sem timer: leituras expiram, notificam e recuperam lease ao consultar", async () => {
  await newDevice("dev-1");
  await newDevice("dev-2");
  const expired = await newRequest({ deviceId: "dev-1", status: "WAITING_FOR_DEVICE", activeDevice: "dev-1", activeSlot: 1, expiresAt: new Date(Date.now() - 1000) });
  const stuck = await newRequest({ deviceId: "dev-2", status: "PROCESSING", resultEventId: randomUUID(), leaseUntil: new Date(Date.now() - 1000), activeDevice: "dev-2", activeSlot: 2 });
  const foreign = await newRequest({ userId: other._id, deviceId: "dev-9", status: "QUEUED", expiresAt: new Date(Date.now() - 1000) });

  const count = await auth(request(handler).get("/notifications/unread-count")).expect(200);
  assert.equal(count.body.data.count, 1);
  assert.equal((await models.ReadRequest.findById(expired._id)).status, "EXPIRED");
  assert.equal((await models.ReadRequest.findById(stuck._id)).status, "WAITING_FOR_DEVICE");
  // Somente o próprio usuário é processado; o restante fica para o dono (ou o endpoint interno).
  assert.equal((await models.ReadRequest.findById(foreign._id)).status, "QUEUED");

  // Notificação perdida entre o estado terminal e o upsert é reparada.
  await models.Notification.deleteMany({});
  const list = await auth(request(handler).get("/notifications")).expect(200);
  assert.equal(list.body.data.items.length, 1);
});

test("criar pedido: 202 QUEUED, e a consulta seguinte já o mostra aguardando o dispositivo", async () => {
  const created = await auth(request(handler).post("/iot/devices/dev-1/requests")).set("Idempotency-Key", randomUUID()).expect(202);
  assert.equal(created.body.data.status, "QUEUED");
  const read = await auth(request(handler).get(`/iot/requests/${created.body.data.requestId}`)).expect(200);
  assert.equal(read.body.data.status, "WAITING_FOR_DEVICE");
});

test("polling do dispositivo despacha o pedido QUEUED", async () => {
  await newDevice("dev-3");
  await newRequest({ deviceId: "dev-3", status: "QUEUED", activeDevice: "dev-3", activeSlot: 4 });
  const { IoTPlatform } = require("../../src/application/use_cases/IoTPlatform");
  const commands = await new IoTPlatform().commands({ deviceId: "dev-3", ownerId: user._id });
  assert.equal(commands.length, 1);
});

test("dead-letters: autenticado, idempotente, sem segredos, limitado e apagado com a conta", async () => {
  const eventId = randomUUID();
  const body = {
    source: "ingestao", eventId, errorCode: "IOT_STORAGE_UNAVAILABLE", attempts: 5,
    payload: { event: { deviceId: "dev-1" }, deviceToken: "SEGREDO1", raw: Buffer.from(JSON.stringify({ deviceToken: "SEGREDO2", ok: 1 })).toString("base64") },
  };
  await request(handler).post("/iot/internal/dead-letters").send(body).expect(401);
  await service(request(handler).post("/iot/internal/dead-letters")).send(body).expect(201);
  const again = await service(request(handler).post("/iot/internal/dead-letters")).send(body).expect(200);
  assert.equal(again.body.data.duplicate, true);
  const stored = await models.DeadLetter.findOne({ eventId }).lean();
  assert.equal(String(stored.ownerId), String(user._id));
  assert.doesNotMatch(stored.payload, /SEGREDO|deviceToken/);
  assert.match(stored.payload, /"ok":1/);

  // Sem eventId, a idempotência usa o hash do conteúdo.
  const anonymous = { source: "ingestao", errorCode: "INVALID_JSON", attempts: 5, payload: "nao-e-json" };
  await service(request(handler).post("/iot/internal/dead-letters")).send(anonymous).expect(201);
  await service(request(handler).post("/iot/internal/dead-letters")).send(anonymous).expect(200);
  await service(request(handler).post("/iot/internal/dead-letters")).send({ ...anonymous, attempts: "5" }).expect(400);
  await service(request(handler).post("/iot/internal/dead-letters")).send({ ...anonymous, payload: "x".repeat(70000) }).expect(413);

  await auth(request(handler).delete(`/users/${user._id}`)).expect((r) => assert.ok([200, 204].includes(r.status)));
  assert.equal(await models.DeadLetter.countDocuments({ ownerId: user._id }), 0);
  assert.equal(await models.DeadLetter.countDocuments(), 1);
});
