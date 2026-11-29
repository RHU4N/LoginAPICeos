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
      last = await request(app).post("/auth/login").send({});
      statuses.push(last.status);
    }
    expect(statuses.slice(0, 2)).not.toContain(429);
    expect(last.status).toBe(429);
    expect(last.body).toEqual({
      success: false,
      error: { code: "RATE_LIMITED", message: expect.any(String), statusCode: 429 },
    });
    expect(last.headers["retry-after"]).toBeDefined();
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
