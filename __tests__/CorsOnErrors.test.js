/**
 * Erros gerados antes das rotas (JSON inválido, CSRF) também precisam de CORS;
 * sem ele o navegador mostra "falha de rede" em vez da mensagem da API.
 */
const request = require("supertest");
const app = require("../index");

const ORIGIN = "http://localhost:3000";

describe("CORS nas respostas de erro", () => {
  test("JSON malformado: 400 INVALID_JSON legível pelo navegador", async () => {
    const res = await request(app)
      .post("/auth/login")
      .set("Origin", ORIGIN)
      .set("Content-Type", "application/json")
      .send("{mal");
    expect(res.status).toBe(400);
    expect(res.body.error).toEqual({ code: "INVALID_JSON", message: expect.any(String), statusCode: 400 });
    expect(res.headers["access-control-allow-origin"]).toBe(ORIGIN);
    expect(res.headers["access-control-allow-credentials"]).toBe("true");
  });

  test("rota inexistente: 404 NOT_FOUND com CORS", async () => {
    const res = await request(app).get("/nao-existe").set("Origin", ORIGIN);
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe("NOT_FOUND");
    expect(res.headers["access-control-allow-origin"]).toBe(ORIGIN);
  });

  test("origem não permitida continua sem CORS e o CSRF recusa com 403", async () => {
    const res = await request(app)
      .post("/auth/logout")
      .set("Origin", "https://evil.example")
      .set("Cookie", "accessToken=x")
      .send({});
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("CSRF_ORIGIN_DENIED");
    expect(res.headers["access-control-allow-origin"]).toBeUndefined();
  });
});
