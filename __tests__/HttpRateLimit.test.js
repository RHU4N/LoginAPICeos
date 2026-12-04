/**
 * Limite de requisições por IP (complementa o bloqueio por e-mail do login).
 * Os limites são reduzidos por variável de ambiente ANTES de carregar o app.
 */
process.env.HTTP_RATE_LIMIT_MAX = "5";
process.env.AUTH_RATE_LIMIT_MAX = "2";
process.env.HTTP_RATE_LIMIT_WINDOW_MS = "60000";

const request = require("supertest");
const app = require("../index");

describe("Rate limiting HTTP por IP", () => {
  test("rotas de autenticação respondem 429 no padrão da API após o limite", async () => {
    const statuses = [];
    let last;
    for (let i = 0; i < 3; i += 1) {
      last = await request(app).post("/auth/login").set("Origin", "http://localhost:3000").send({});
      statuses.push(last.status);
    }
    expect(statuses.slice(0, 2)).not.toContain(429);
    expect(last.status).toBe(429);
    expect(last.body).toEqual({
      success: false,
      error: { code: "RATE_LIMITED", message: expect.any(String), statusCode: 429 },
    });
    expect(last.headers["retry-after"]).toBeDefined();
    // O navegador só lê o 429 (e mostra "aguarde") se a resposta tiver CORS.
    expect(last.headers["access-control-allow-origin"]).toBe("http://localhost:3000");
  });

  test("o limite geral também vale para as demais rotas", async () => {
    let last;
    for (let i = 0; i < 6; i += 1) last = await request(app).get("/");
    expect(last.status).toBe(429);
    expect(last.body.error.code).toBe("RATE_LIMITED");
  });

  test("/health fica fora do limite (sonda do App Service)", async () => {
    for (let i = 0; i < 8; i += 1) {
      const res = await request(app).get("/health");
      expect(res.status).not.toBe(429);
    }
  });
});

describe("Chave do limite por IP", () => {
  const { clientKey } = require("../src/infrastructure/middleware/RateLimitMiddleware");

  test("remove a porta que o proxy do App Service pode incluir", () => {
    expect(clientKey({ ip: "203.0.113.5:4444" })).toBe("203.0.113.5");
    expect(clientKey({ ip: "203.0.113.5:5555" })).toBe(clientKey({ ip: "203.0.113.5" }));
    expect(clientKey({ ip: "[2001:db8::1]:443" })).toBe(clientKey({ ip: "2001:db8::1" }));
  });

  test("IPv6 sem porta é agrupado por sub-rede e IPv4 distintos não colidem", () => {
    expect(clientKey({ ip: "2001:db8:0:1::1" })).toBe(clientKey({ ip: "2001:db8:0:1::2" }));
    expect(clientKey({ ip: "203.0.113.5" })).not.toBe(clientKey({ ip: "203.0.113.6" }));
  });

  test("conexões do mesmo IP com portas diferentes somam no mesmo contador", async () => {
    const express = require("express");
    const { createRateLimiters } = require("../src/infrastructure/middleware/RateLimitMiddleware");
    const mini = express();
    mini.set("trust proxy", 1);
    mini.use(createRateLimiters({ HTTP_RATE_LIMIT_MAX: "2" }).globalLimiter);
    mini.get("/", (_req, res) => res.json({ ok: true }));
    const call = (port) => request(mini).get("/").set("X-Forwarded-For", `198.51.100.7:${port}`);
    expect((await call(1001)).status).toBe(200);
    expect((await call(1002)).status).toBe(200);
    expect((await call(1003)).status).toBe(429);
  });
});
