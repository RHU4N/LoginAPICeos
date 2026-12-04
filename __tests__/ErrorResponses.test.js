// Padronização de erros: formato único, código coerente com o status e falhas de banco como 503.
const { AppError, NotFoundError, CustomFunctionNotFoundError, IoTMeasurementNotFoundError } = require("../src/errors/AppError");
const { codeForStatus, toErrorCode, errorBody } = require("../src/errors/httpErrors");
const errorHandler = require("../src/infrastructure/middleware/ErrorHandler");
const { toErrorResponse } = errorHandler;

function fakeRes() {
  return {
    statusCode: 0, body: null, headers: {}, headersSent: false,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
    set(name, value) { this.headers[name.toLowerCase()] = value; return this; },
  };
}

describe("formato de erro", () => {
  test("errorBody sempre traz code, message e statusCode", () => {
    expect(errorBody(404, undefined, "Não achei")).toEqual({
      success: false,
      error: { code: "NOT_FOUND", message: "Não achei", statusCode: 404 },
    });
  });

  test("código padrão por status", () => {
    expect(codeForStatus(401)).toBe("UNAUTHORIZED");
    expect(codeForStatus(409)).toBe("CONFLICT");
    expect(codeForStatus(503)).toBe("SERVICE_UNAVAILABLE");
    expect(codeForStatus(418)).toBe("REQUEST_ERROR");
    expect(codeForStatus(599)).toBe("INTERNAL_SERVER_ERROR");
  });

  test("AppError sem código usa o código do status, não INTERNAL_ERROR", () => {
    expect(new AppError("Dispositivo não encontrado.", 404).errorCode).toBe("NOT_FOUND");
    expect(new AppError("Indisponível", 409).errorCode).toBe("CONFLICT");
    expect(new AppError("x").errorCode).toBe("INTERNAL_SERVER_ERROR");
    expect(new AppError("x", 400, "IOT_INVALID_INPUT").errorCode).toBe("IOT_INVALID_INPUT");
  });

  test("códigos de recurso não encontrado são ASCII", () => {
    expect(toErrorCode("Função Personalizada")).toBe("FUNCAO_PERSONALIZADA");
    expect(new CustomFunctionNotFoundError().errorCode).toBe("FUNCAO_PERSONALIZADA_NOT_FOUND");
    expect(new IoTMeasurementNotFoundError().errorCode).toBe("MEDICAO_IOT_NOT_FOUND");
    expect(new NotFoundError("Usuário").errorCode).toBe("USUARIO_NOT_FOUND");
  });
});

describe("toErrorResponse", () => {
  const cases = [
    ["JSON malformado", Object.assign(new SyntaxError("Unexpected token"), { status: 400, body: "{", type: "entity.parse.failed" }), 400, "INVALID_JSON"],
    ["corpo grande demais", Object.assign(new Error("request entity too large"), { status: 413, statusCode: 413, type: "entity.too.large" }), 413, "PAYLOAD_TOO_LARGE"],
    ["charset não suportado", Object.assign(new Error("unsupported charset"), { status: 415, type: "charset.unsupported" }), 415, "UNSUPPORTED_MEDIA_TYPE"],
    ["MongoDB fora do ar", Object.assign(new Error("connect ECONNREFUSED"), { name: "MongoServerSelectionError" }), 503, "SERVICE_UNAVAILABLE"],
    ["validação do Mongoose", Object.assign(new Error("x"), { name: "ValidationError", errors: { nome: { message: "Nome obrigatório" } } }), 400, "VALIDATION_ERROR"],
    ["ID inválido", Object.assign(new Error("x"), { name: "CastError" }), 400, "INVALID_ID"],
    ["chave duplicada", Object.assign(new Error("dup"), { code: 11000, keyPattern: { email: 1 } }), 409, "DUPLICATE_FIELD"],
    ["JWT expirado", Object.assign(new Error("jwt expired"), { name: "TokenExpiredError" }), 401, "TOKEN_EXPIRED"],
    ["JWT inválido", Object.assign(new Error("invalid signature"), { name: "JsonWebTokenError" }), 401, "INVALID_TOKEN"],
    ["erro legado 403", Object.assign(new Error("Proibido"), { statusCode: 403 }), 403, "FORBIDDEN"],
    ["erro desconhecido", new Error("segredo interno"), 500, "INTERNAL_SERVER_ERROR"],
  ];
  test.each(cases)("%s", (_name, err, status, code) => {
    const [s, body] = toErrorResponse(err);
    expect(s).toBe(status);
    expect(body.success).toBe(false);
    expect(body.error.code).toBe(code);
    expect(body.error.statusCode).toBe(status);
    expect(typeof body.error.message).toBe("string");
  });

  test("erros 5xx não expõem a mensagem interna", () => {
    expect(toErrorResponse(new Error("segredo interno"))[1].error.message).not.toMatch(/segredo/);
    expect(toErrorResponse(Object.assign(new Error("stack do driver"), { statusCode: 502 }))[1].error.message).not.toMatch(/driver/);
  });

  test("validação do Mongoose informa o campo", () => {
    const err = Object.assign(new Error("x"), { name: "ValidationError", errors: { email: { message: "E-mail inválido" } } });
    expect(toErrorResponse(err)[1].error).toMatchObject({ field: "email", details: ["E-mail inválido"] });
  });
});

describe("errorHandler", () => {
  const silence = () => jest.spyOn(console, "error").mockImplementation(() => {});

  test("login com 401 não revela o motivo", () => {
    const spy = silence();
    const res = fakeRes();
    errorHandler(new AppError("Senha inválida", 401, "INVALID_PASSWORD"), { originalUrl: "/auth/login" }, res, jest.fn());
    expect(res.statusCode).toBe(401);
    expect(res.body.error).toEqual({ code: "INVALID_CREDENTIALS", message: "E-mail ou senha inválidos.", statusCode: 401 });
    spy.mockRestore();
  });

  test("ingestão interna: falha de banco é 503 transitória", () => {
    const spy = silence();
    const res = fakeRes();
    errorHandler(new Error("driver"), { originalUrl: "/iot/internal/measurements" }, res, jest.fn());
    expect(res.statusCode).toBe(503);
    expect(res.body.error).toMatchObject({ code: "IOT_STORAGE_UNAVAILABLE", statusCode: 503 });
    spy.mockRestore();
  });

  test("resposta já enviada delega ao Express", () => {
    const next = jest.fn();
    const err = new Error("tarde");
    errorHandler(err, { originalUrl: "/x" }, { headersSent: true }, next);
    expect(next).toHaveBeenCalledWith(err);
  });
});

describe("AuthMiddleware", () => {
  const ORIGINAL = process.env.JWT_SECRET;
  beforeAll(() => { process.env.JWT_SECRET = "segredo-de-teste-auth-middleware-32b"; });
  afterAll(() => { process.env.JWT_SECRET = ORIGINAL; });
  afterEach(() => jest.restoreAllMocks());

  function setup() {
    jest.resetModules();
    process.env.JWT_SECRET = "segredo-de-teste-auth-middleware-32b";
    const User = require("../src/domain/entities/User");
    const Jwt = require("../src/infrastructure/providers/JwtTokenProvider");
    const auth = require("../src/infrastructure/middleware/AuthMiddleware");
    const token = new Jwt().generateAccessToken({ id: "507f1f77bcf86cd799439011", tokenVersion: 0, tokenType: "access" });
    return { User, auth, token };
  }

  test("sem token: 401 NO_TOKEN no formato padrão", async () => {
    const { auth } = setup();
    const res = fakeRes();
    await auth({ headers: {}, cookies: {} }, res, jest.fn());
    expect(res.statusCode).toBe(401);
    expect(res.body.error).toEqual({ code: "NO_TOKEN", message: "Token não fornecido", statusCode: 401 });
  });

  test("banco indisponível não vira 401: segue para o ErrorHandler", async () => {
    const { User, auth, token } = setup();
    const dbError = Object.assign(new Error("timeout"), { name: "MongoServerSelectionError" });
    jest.spyOn(User, "findById").mockReturnValue({ select: () => Promise.reject(dbError) });
    const res = fakeRes();
    const next = jest.fn();
    await auth({ headers: {}, cookies: { accessToken: token } }, res, next);
    expect(next).toHaveBeenCalledWith(dbError);
    expect(res.statusCode).toBe(0);
    expect(toErrorResponse(dbError)[0]).toBe(503);
  });

  test("usuário inativo: 401 INVALID_TOKEN", async () => {
    const { User, auth, token } = setup();
    jest.spyOn(User, "findById").mockReturnValue({ select: () => Promise.resolve({ _id: "507f1f77bcf86cd799439011", ativo: false }) });
    const res = fakeRes();
    await auth({ headers: {}, cookies: { accessToken: token } }, res, jest.fn());
    expect(res.statusCode).toBe(401);
    expect(res.body.error.code).toBe("INVALID_TOKEN");
  });

  test("token válido: segue com userId", async () => {
    const { User, auth, token } = setup();
    jest.spyOn(User, "findById").mockReturnValue({ select: () => Promise.resolve({ _id: "507f1f77bcf86cd799439011", email: "a@b.co", tokenVersion: 0 }) });
    const req = { headers: {}, cookies: { accessToken: token } };
    const next = jest.fn();
    await auth(req, fakeRes(), next);
    expect(next).toHaveBeenCalledWith();
    expect(req.userId).toBe("507f1f77bcf86cd799439011");
  });
});
