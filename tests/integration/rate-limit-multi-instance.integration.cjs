/**
 * Duas "instâncias" da API (dois apps Express com memória própria) sobre o MESMO
 * MongoDB, como as duas instâncias do App Service. Os limites de credenciais
 * precisam valer no conjunto, não por instância.
 */
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { randomBytes } = require("node:crypto");
const { MongoMemoryServer } = require("mongodb-memory-server");
const mongoose = require("mongoose");
const request = require("supertest");

process.env.NODE_ENV = "test";
process.env.JWT_SECRET = randomBytes(48).toString("hex");
process.env.CEOS_SERVICE_KEY = randomBytes(32).toString("hex");
process.env.BCRYPT_ROUNDS = "4";
process.env.RATE_LIMIT_MAX_ATTEMPTS = "5";
process.env.AUTH_RATE_LIMIT_MAX = "8";
process.env.HTTP_RATE_LIMIT_MAX = "10000";
process.env.TRUST_PROXY_HOPS = "1"; // cada teste usa um IP próprio via X-Forwarded-For

const raiz = path.resolve(__dirname, "../..");
const entidades = path.join(raiz, "src", "domain", "entities");
let mongo, appA, appB;

// Carrega uma nova cópia da API: middlewares, rotas e casos de uso com memória
// própria. As entidades Mongoose ficam em cache (um modelo só pode ser registrado uma vez).
function novaInstancia() {
  for (const arquivo of Object.keys(require.cache)) {
    if (arquivo.startsWith(raiz) && !arquivo.includes("node_modules") && !arquivo.startsWith(entidades)) {
      delete require.cache[arquivo];
    }
  }
  return require("../../index");
}

before(async () => {
  mongo = await MongoMemoryServer.create({ instance: { launchTimeout: 90000 } });
  process.env.MONGO_URI = mongo.getUri();
  process.env.MONGODB_DATABASE = "ceos_test_rl_" + randomBytes(6).toString("hex");
  await mongoose.connect(process.env.MONGO_URI, { dbName: process.env.MONGODB_DATABASE });
  appA = novaInstancia();
  appB = novaInstancia();
  assert.notEqual(appA, appB);
}, { timeout: 180000 });

after(async () => {
  await mongoose.disconnect().catch(() => {});
  if (mongo) await mongo.stop();
});

const tally = (statuses) => statuses.reduce((acc, s) => ({ ...acc, [s]: (acc[s] || 0) + 1 }), {});

test("falhas de login do mesmo e-mail somam entre as duas instâncias (6 aceitas, depois 429)", async () => {
  const statuses = [];
  for (let i = 0; i < 12; i += 1) {
    const app = i % 2 === 0 ? appA : appB;
    const res = await request(app).post("/auth/login")
      .set("X-Forwarded-For", "198.51.100.10")
      .send({ email: "multi-instancia@test.invalid", senha: "errada-" + i });
    statuses.push(res.status);
  }
  // Sem o contador compartilhado, cada instância aceitaria 6 falhas (12 x 401).
  assert.deepEqual(tally(statuses), { 401: 6, 429: 6 }, JSON.stringify(statuses));
  assert.deepEqual(statuses.slice(0, 6), [401, 401, 401, 401, 401, 401]);
});

test("limite por IP das rotas de credenciais soma entre as duas instâncias", async () => {
  const statuses = [];
  for (let i = 0; i < 12; i += 1) {
    const app = i % 2 === 0 ? appA : appB;
    const res = await request(app).post("/auth/login")
      .set("X-Forwarded-For", "198.51.100.20")
      .send({ email: `ip-${i}@test.invalid`, senha: "errada" });
    statuses.push(res.status);
  }
  // AUTH_RATE_LIMIT_MAX = 8 no conjunto (sem compartilhar: 8 por instância, nenhum 429).
  assert.deepEqual(tally(statuses), { 401: 8, 429: 4 }, JSON.stringify(statuses));
  const bloqueio = await request(appA).post("/auth/login")
    .set("X-Forwarded-For", "198.51.100.20").send({ email: "x@test.invalid", senha: "y" });
  assert.equal(bloqueio.body?.error?.code, "RATE_LIMITED");
});

test("IPs diferentes não compartilham o limite", async () => {
  const res = await request(appB).post("/auth/login")
    .set("X-Forwarded-For", "198.51.100.30").send({ email: "outro-ip@test.invalid", senha: "errada" });
  assert.equal(res.status, 401);
});
