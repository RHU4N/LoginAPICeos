// Exclusão de conta (LGPD): apaga histórico, favoritos, funções e todos os dados IoT do usuário,
// sem tocar nos dados de outra conta. Banco: MongoMemoryServer.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { randomBytes } = require("node:crypto");
const { MongoMemoryServer } = require("mongodb-memory-server");
const mongoose = require("mongoose");
const request = require("supertest");

process.env.NODE_ENV = "test";
process.env.JWT_SECRET = randomBytes(48).toString("hex");
process.env.CEOS_SERVICE_KEY = randomBytes(32).toString("hex");

let mongo, app, User, models, tokenA, userA, userB;

before(async () => {
  mongo = await MongoMemoryServer.create({ instance: { launchTimeout: 90000 } });
  process.env.MONGO_URI = mongo.getUri();
  process.env.MONGODB_DATABASE = "ceos_test_account_delete_" + randomBytes(6).toString("hex");
  await mongoose.connect(process.env.MONGO_URI, { dbName: process.env.MONGODB_DATABASE });
  app = require("../../index");
  User = require("../../src/domain/entities/User");
  const iot = require("../../src/domain/entities/IoTPlatform");
  models = {
    Historico: [require("../../src/domain/entities/Historico"), "userId"],
    Favorite: [require("../../src/domain/entities/Favorite"), "userId"],
    CustomFunction: [require("../../src/domain/entities/CustomFunction"), "userId"],
    IoTMeasurement: [require("../../src/domain/entities/IoTMeasurement"), "userId"],
    ReadRequest: [iot.ReadRequest, "userId"],
    Notification: [iot.Notification, "userId"],
    Device: [iot.Device, "ownerId"],
    Claim: [iot.Claim, "ownerId"],
    Ingress: [iot.Ingress, "ownerId"],
  };
  userA = await User.create({ nome: "Conta A", email: "conta-a@test.invalid", senhaHash: "x".repeat(60) });
  userB = await User.create({ nome: "Conta B", email: "conta-b@test.invalid", senhaHash: "x".repeat(60) });
  // Documentos crus: o teste trata só de propriedade, não da validação de cada esquema.
  for (const [name, [Model, field]] of Object.entries(models)) {
    await Model.collection.insertMany([userA, userB].map((u, i) => ({
      [field]: u._id,
      marcador: `${name}-${i}`,
      // Campos com índice único recebem valores distintos.
      ...Object.fromEntries(["deviceId", "requestId", "notificationId", "relatedRequestId", "eventId", "claimId", "codeHash", "idempotencyKey"]
        .map((k) => [k, `${name}-${k}-${i}`])),
    })));
  }
  const JwtTokenProvider = require("../../src/infrastructure/providers/JwtTokenProvider");
  tokenA = new JwtTokenProvider().generateTokenPair(String(userA._id), userA.email, 0).accessToken;
}, { timeout: 180000 });

after(async () => {
  await mongoose.disconnect().catch(() => {});
  if (mongo) await mongo.stop();
});

test("excluir a conta apaga todos os dados do usuário e preserva os de outra conta", async () => {
  const res = await request(app).delete(`/users/${userA._id}`).set("Authorization", `Bearer ${tokenA}`);
  assert.ok([200, 204].includes(res.status), `status ${res.status}: ${JSON.stringify(res.body)}`);
  assert.equal(await User.countDocuments({ _id: userA._id }), 0);
  assert.equal(await User.countDocuments({ _id: userB._id }), 1);
  for (const [name, [Model, field]] of Object.entries(models)) {
    assert.equal(await Model.collection.countDocuments({ [field]: userA._id }), 0, `${name} da conta excluída`);
    assert.equal(await Model.collection.countDocuments({ [field]: userB._id }), 1, `${name} da outra conta`);
  }
});

test("token da conta excluída deixa de valer", async () => {
  const res = await request(app).get("/auth/me").set("Authorization", `Bearer ${tokenA}`);
  assert.equal(res.status, 401);
});
