// Smoke test ponta a ponta contra um ambiente publicado COM BANCO DE DESENVOLVIMENTO.
// Cria duas contas descartáveis e as apaga no final. Nunca rodar contra o banco de produção.
// Uso: LOGIN_URL=... IOT_URL=... MATH_URL=... WEB_ORIGIN=... CEOS_FUNCTION_KEY=... node scripts/smoke-hosted.cjs
const assert = require("node:assert/strict");
const { randomUUID, randomBytes } = require("node:crypto");

const { LOGIN_URL, IOT_URL, MATH_URL, WEB_ORIGIN, CEOS_FUNCTION_KEY } = process.env;
for (const [name, value] of Object.entries({ LOGIN_URL, IOT_URL, MATH_URL, WEB_ORIGIN })) {
  if (!value) throw new Error(`Defina ${name}.`);
}

const results = [];
const timings = [];
async function call(url, { method = "GET", body, headers = {} } = {}) {
  const started = Date.now();
  const response = await fetch(url, {
    method,
    headers: { ...(body !== undefined && { "Content-Type": "application/json" }), ...headers },
    ...(body !== undefined && { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(60000),
  });
  const text = await response.text();
  timings.push(Date.now() - started);
  let json = text;
  try { json = JSON.parse(text); } catch { /* corpo não JSON */ }
  return { status: response.status, headers: response.headers, body: json };
}
async function step(name, fn) {
  try { await fn(); results.push([true, name]); console.log(`ok   ${name}`); }
  catch (error) { results.push([false, name]); console.log(`FAIL ${name}: ${error.message.split("\n").slice(0, 3).join(" ")}`); }
}
const expectStatus = (response, ...status) =>
  assert.ok(status.includes(response.status), `status ${response.status} (esperado ${status.join("/")}) ${JSON.stringify(response.body?.error || response.body?.code || "")}`);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const run = randomBytes(5).toString("hex");
const account = (tag) => {
  const senha = `Smoke-${randomBytes(9).toString("base64url")}1a`;
  return { nome: `Smoke ${tag}`, email: `smoke.${tag}.${run}@example.com`, senha, confirmaSenha: senha, telefone: "11999990000" };
};
const users = { a: account("a"), b: account("b") };
const session = { a: {}, b: {} };
const bearer = (who) => ({ Authorization: `Bearer ${session[who].access}` });
const sensores = [
  ["dht22-temperatura", "Temp DHT22", "temperatura", "C"], ["dht22-umidade", "Umid DHT22", "umidade", "%"],
  ["bmp180-temperatura", "Temp BMP180", "temperatura", "C"], ["bmp180-pressao", "Pressão BMP180", "pressao", "hPa"],
].map(([sensorId, nome, tipo, unidade]) => ({ sensorId, nome, tipo, unidade }));
const capacidades = { supportsPush: true, supportsOnDemand: true, supportsCommandPolling: true, supportsMultipleSensors: true };
const values = { "dht22-temperatura": 24, "dht22-umidade": 40, "bmp180-temperatura": 24.4, "bmp180-pressao": 1013.2 };

async function main() {
  await step("saúde e prontidão da LoginAPI", async () => {
    expectStatus(await call(`${LOGIN_URL}/health`), 200);
    expectStatus(await call(`${LOGIN_URL}/ready`), 200);
  });
  await step("cadastro de duas contas", async () => {
    for (const who of ["a", "b"]) {
      const r = await call(`${LOGIN_URL}/users`, { method: "POST", body: users[who] });
      expectStatus(r, 201);
    }
  });
  await step("login Web (cookies HttpOnly) e Mobile (tokens)", async () => {
    const web = await call(`${LOGIN_URL}/auth/login`, { method: "POST", headers: { Origin: WEB_ORIGIN }, body: { email: users.a.email, senha: users.a.senha } });
    expectStatus(web, 200);
    const cookies = web.headers.getSetCookie();
    assert.ok(cookies.some((c) => c.startsWith("accessToken=") && /HttpOnly/i.test(c) && /Secure/i.test(c)));
    session.a.cookie = cookies.map((c) => c.split(";")[0]).join("; ");
    for (const who of ["a", "b"]) {
      const r = await call(`${LOGIN_URL}/auth/login`, { method: "POST", headers: { "X-CEOS-Client": "mobile" }, body: { email: users[who].email, senha: users[who].senha } });
      expectStatus(r, 200);
      Object.assign(session[who], { access: r.body.data.accessToken, refresh: r.body.data.refreshToken, id: r.body.data.user?.id || r.body.data.id });
    }
  });
  await step("senha errada recusada e rota sem token 401", async () => {
    expectStatus(await call(`${LOGIN_URL}/auth/login`, { method: "POST", body: { email: users.a.email, senha: "Errada-123456" } }), 401);
    expectStatus(await call(`${LOGIN_URL}/auth/me`), 401);
  });
  await step("/auth/me por cookie e por Bearer; refresh", async () => {
    expectStatus(await call(`${LOGIN_URL}/auth/me`, { headers: { Cookie: session.a.cookie, Origin: WEB_ORIGIN } }), 200);
    const me = await call(`${LOGIN_URL}/auth/me`, { headers: bearer("a") });
    expectStatus(me, 200);
    session.a.id ||= me.body.data.id || me.body.data.user?.id;
    session.b.id ||= (await call(`${LOGIN_URL}/auth/me`, { headers: bearer("b") })).body.data.id;
    const refreshed = await call(`${LOGIN_URL}/auth/refresh`, { method: "POST", headers: { "X-CEOS-Client": "mobile" }, body: { refreshToken: session.a.refresh } });
    expectStatus(refreshed, 200);
    // A renovação revoga o access token anterior (tokenVersion).
    Object.assign(session.a, { access: refreshed.body.data.accessToken, refresh: refreshed.body.data.refreshToken });
    const again = await call(`${LOGIN_URL}/auth/login`, { method: "POST", headers: { Origin: WEB_ORIGIN }, body: { email: users.a.email, senha: users.a.senha } });
    session.a.cookie = again.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  });
  await step("papéis: usuário comum não lista usuários nem lê outra conta", async () => {
    expectStatus(await call(`${LOGIN_URL}/users`, { headers: bearer("a") }), 403);
    expectStatus(await call(`${LOGIN_URL}/users/${session.a.id}`, { headers: bearer("b") }), 403);
  });
  await step("CORS: origem permitida e origem estranha", async () => {
    const ok = await call(`${LOGIN_URL}/auth/login`, { method: "OPTIONS", headers: { Origin: WEB_ORIGIN, "Access-Control-Request-Method": "POST" } });
    assert.equal(ok.headers.get("access-control-allow-origin"), WEB_ORIGIN);
    const bad = await call(`${LOGIN_URL}/auth/login`, { method: "OPTIONS", headers: { Origin: "https://evil.example", "Access-Control-Request-Method": "POST" } });
    assert.equal(bad.headers.get("access-control-allow-origin"), null);
  });
  await step("histórico: criar, listar, isolamento e apagar", async () => {
    const created = await call(`${LOGIN_URL}/historicos`, { method: "POST", headers: bearer("a"), body: { tipo: "funcao-linear", valores: "a=2, b=3, x=4", resultado: "11" } });
    expectStatus(created, 201);
    const list = await call(`${LOGIN_URL}/historicos`, { headers: bearer("a") });
    expectStatus(list, 200);
    assert.ok(JSON.stringify(list.body).includes(created.body.data.id));
    assert.ok(!JSON.stringify((await call(`${LOGIN_URL}/historicos`, { headers: bearer("b") })).body).includes(created.body.data.id));
    expectStatus(await call(`${LOGIN_URL}/historicos/${created.body.data.id}`, { method: "DELETE", headers: bearer("a") }), 200, 204);
    expectStatus(await call(`${LOGIN_URL}/historicos?confirmed=true`, { method: "DELETE", headers: bearer("a") }), 200, 204);
  });
  await step("favoritos: criar, listar, apagar", async () => {
    const created = await call(`${LOGIN_URL}/favorites`, { method: "POST", headers: bearer("a"), body: { resourceId: "funcao", resourceType: "calculation", nome: "Funções" } });
    expectStatus(created, 201);
    expectStatus(await call(`${LOGIN_URL}/favorites`, { headers: bearer("a") }), 200);
    expectStatus(await call(`${LOGIN_URL}/favorites/${created.body.data.id}`, { method: "DELETE", headers: bearer("a") }), 204);
  });
  await step("funções personalizadas: validar, criar, executar, editar, apagar", async () => {
    const body = { nome: "Dobro mais um", categoria: "matematica", formula: "2*x+1", parametros: [{ nome: "x", tipo: "number" }] };
    expectStatus(await call(`${LOGIN_URL}/custom-functions/validate`, { method: "POST", headers: bearer("a"), body }), 200);
    const created = await call(`${LOGIN_URL}/custom-functions`, { method: "POST", headers: bearer("a"), body });
    expectStatus(created, 201);
    const url = `${LOGIN_URL}/custom-functions/${created.body.data.id}`;
    const executed = await call(`${url}/execute`, { method: "POST", headers: bearer("a"), body: { valores: { x: 5 } } });
    expectStatus(executed, 200);
    assert.ok(JSON.stringify(executed.body.data).includes("11"));
    expectStatus(await call(url, { headers: bearer("b") }), 403, 404);
    expectStatus(await call(url, { method: "PATCH", headers: bearer("a"), body: { nome: "Dobro e um" } }), 200);
    expectStatus(await call(url, { method: "DELETE", headers: bearer("a") }), 200, 204);
  });
  await step("imagens do site servidas pelo armazenamento privado", async () => {
    const r = await fetch(`${LOGIN_URL}/assets/site/logo.png`);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get("content-type"), "image/png");
    assert.ok((await r.arrayBuffer()).byteLength > 1000);
  });

  const device = {};
  await step("IoT: cadastro e pareamento do dispositivo", async () => {
    const reg = await call(`${LOGIN_URL}/iot/devices`, { method: "POST", headers: bearer("a"), body: { nome: "Smoke ESP32", sensores, capacidades } });
    expectStatus(reg, 201);
    device.id = reg.body.data.device.deviceId;
    const pair = await call(`${LOGIN_URL}/iot/device/pair`, { method: "POST", body: { deviceId: device.id, provisioningToken: reg.body.data.provisioningToken } });
    expectStatus(pair, 200);
    device.token = pair.body.data.deviceToken;
  });
  await step("IoT: associação por código temporário", async () => {
    const start = await call(`${LOGIN_URL}/iot/device/claim`, { method: "POST", body: { nome: "Smoke claim", sensores, capacidades, hardwareId: `smoke-${run}` } });
    expectStatus(start, 201);
    expectStatus(await call(`${LOGIN_URL}/iot/claims/lookup`, { method: "POST", headers: bearer("a"), body: { code: start.body.data.pairingCode } }), 200);
    expectStatus(await call(`${LOGIN_URL}/iot/claims/confirm`, { method: "POST", headers: bearer("a"), body: { code: start.body.data.pairingCode } }), 201);
    const poll = await call(`${LOGIN_URL}/iot/device/claim/poll`, { method: "POST", body: { claimId: start.body.data.claimId, pollSecret: start.body.data.pollSecret } });
    expectStatus(poll, 200);
    assert.equal(poll.body.data.status, "APPROVED");
  });

  const event = { id: randomUUID() };
  await step("IoT: READ_ONCE -> produtor HTTP -> fila -> consumidor -> MongoDB", async () => {
    const deviceHeaders = { "x-ceos-device-id": device.id, Authorization: `Bearer ${device.token}` };
    const request = await call(`${LOGIN_URL}/iot/devices/${device.id}/requests`, { method: "POST", headers: { ...bearer("a"), "Idempotency-Key": randomUUID() }, body: {} });
    expectStatus(request, 202);
    const requestId = request.body.data.requestId;
    let command;
    for (let i = 0; i < 5 && !command; i++) {
      const commands = await call(`${LOGIN_URL}/iot/device/commands`, { headers: deviceHeaders });
      expectStatus(commands, 200);
      command = commands.body.data[0];
      if (!command) await sleep(2000);
    }
    assert.ok(command, "nenhum comando entregue ao dispositivo");
    expectStatus(await call(`${LOGIN_URL}/iot/device/commands/${requestId}/ack`, { method: "POST", headers: deviceHeaders, body: { leaseToken: command.leaseToken } }), 200);
    const collectedAt = new Date().toISOString();
    const body = { eventId: event.id, deviceId: device.id, requestId, leaseToken: command.leaseToken, measurements: sensores.map(({ sensorId }) => ({ sensorId, valor: values[sensorId], collectedAt })) };
    const started = Date.now();
    const publish = () => call(`${IOT_URL}/api/iot/measurements`, { method: "POST", headers: { Authorization: `Bearer ${device.token}` }, body });
    expectStatus(await publish(), 202);
    expectStatus(await publish(), 202); // reenvio do dispositivo: não pode duplicar
    let status;
    for (let i = 0; i < 45 && status !== "COMPLETED"; i++) {
      await sleep(2000);
      status = (await call(`${LOGIN_URL}/iot/requests/${requestId}`, { headers: bearer("a") })).body.data?.status;
    }
    assert.equal(status, "COMPLETED");
    console.log(`     fila -> persistência em ~${Math.round((Date.now() - started) / 1000)} s`);
  });
  await step("IoT: quatro medições, sem duplicatas, isoladas, com notificação", async () => {
    await sleep(3000);
    const own = await call(`${LOGIN_URL}/iot/events/${event.id}`, { headers: bearer("a") });
    expectStatus(own, 200);
    assert.equal(own.body.data.length, 4);
    expectStatus(await call(`${LOGIN_URL}/iot/events/${event.id}`, { headers: bearer("b") }), 404);
    expectStatus(await call(`${LOGIN_URL}/iot/devices/${device.id}/dashboard`, { headers: bearer("a") }), 200);
    const notes = await call(`${LOGIN_URL}/notifications`, { headers: bearer("a") });
    expectStatus(notes, 200);
    assert.ok(notes.body.data.items.some((n) => n.type === "IOT_READ_COMPLETED"));
  });
  await step("ponto de orvalho (MathAPI) com os valores do IoT", async () => {
    expectStatus(await call(`${MATH_URL}/termologia/ponto-de-orvalho`, { method: "POST", body: { temperatura: 24, umidadeRelativa: 40, origem: "iot" } }), 200);
  });
  await step("produtor recusa token inválido; rota legada exige chave", async () => {
    expectStatus(await call(`${IOT_URL}/api/iot/measurements`, { method: "POST", headers: { Authorization: "Bearer invalido" }, body: {} }), 401);
    expectStatus(await call(`${IOT_URL}/api/registrar-leitura`, { method: "POST", body: {} }), 401);
    if (CEOS_FUNCTION_KEY) expectStatus(await call(`${IOT_URL}/api/registrar-leitura`, { method: "POST", headers: { "x-functions-key": CEOS_FUNCTION_KEY }, body: {} }), 400);
  });
  await step("trocar senha e entrar com a nova", async () => {
    const nova = `Nova-${randomBytes(9).toString("base64url")}1a`;
    expectStatus(await call(`${LOGIN_URL}/auth/change-password`, { method: "POST", headers: bearer("b"), body: { senhaAtual: users.b.senha, novaSenha: nova, confirmaNovaSenha: nova } }), 200);
    const r = await call(`${LOGIN_URL}/auth/login`, { method: "POST", headers: { "X-CEOS-Client": "mobile" }, body: { email: users.b.email, senha: nova } });
    expectStatus(r, 200);
    session.b.access = r.body.data.accessToken;
  });
}

main()
  .finally(async () => {
    await step("limpeza: excluir as contas descartáveis", async () => {
      for (const who of ["a", "b"]) {
        if (!session[who].access) continue;
        expectStatus(await call(`${LOGIN_URL}/users/${session[who].id}`, { method: "DELETE", headers: bearer(who) }), 200, 204);
      }
    });
    const failed = results.filter(([ok]) => !ok).length;
    const sorted = [...timings].sort((a, b) => a - b);
    console.log(`\n${results.length - failed}/${results.length} etapas ok; ${sorted.length} requisições, mediana ${sorted[sorted.length >> 1]} ms, p95 ${sorted[Math.floor(sorted.length * 0.95)]} ms`);
    process.exitCode = failed ? 1 : 0;
  });
