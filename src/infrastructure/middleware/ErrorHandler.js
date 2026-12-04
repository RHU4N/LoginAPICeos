/**
 * Middleware de tratamento de erros.
 *
 * Toda resposta de erro usa o mesmo formato (ver src/errors/httpErrors.js):
 * { success: false, error: { code, message, statusCode, ...detalhes } }.
 */

const { AppError } = require("../../errors/AppError");
const { codeForStatus, errorBody } = require("../../errors/httpErrors");
const environment = require("../../config/environment");

// Erros do body-parser (JSON malformado, corpo grande demais, codificação não suportada).
const PARSER_ERRORS = {
  "entity.parse.failed": [400, "INVALID_JSON", "O corpo da requisição contém JSON inválido."],
  "entity.too.large": [413, "PAYLOAD_TOO_LARGE", "O corpo da requisição é grande demais."],
  "encoding.unsupported": [415, "UNSUPPORTED_MEDIA_TYPE", "Codificação do corpo não suportada."],
  "charset.unsupported": [415, "UNSUPPORTED_MEDIA_TYPE", "Conjunto de caracteres não suportado."],
};

// Banco indisponível é falha temporária do servidor (503), não erro do cliente.
const DATABASE_UNAVAILABLE = new Set([
  "MongoServerSelectionError",
  "MongoNetworkError",
  "MongoNetworkTimeoutError",
  "MongooseServerSelectionError",
  "MongoNotConnectedError",
]);

const isParserError = (err) => err && typeof err.type === "string" && Object.hasOwn(PARSER_ERRORS, err.type);
const isInvalidJson = (err) =>
  err?.type === "entity.parse.failed" || (err instanceof SyntaxError && err.status === 400 && "body" in err);

/**
 * Converte qualquer erro em [status, corpo]. Exportado para os testes.
 */
function toErrorResponse(err) {
  if (err instanceof AppError) return [err.statusCode, err.toJSON()];

  if (isInvalidJson(err)) return [400, errorBody(400, ...PARSER_ERRORS["entity.parse.failed"].slice(1))];
  if (isParserError(err)) {
    const [status, code, message] = PARSER_ERRORS[err.type];
    return [status, errorBody(status, code, message)];
  }

  if (DATABASE_UNAVAILABLE.has(err?.name)) {
    return [503, errorBody(503, "SERVICE_UNAVAILABLE", "Serviço temporariamente indisponível. Tente novamente em instantes.")];
  }

  // Validação do Mongoose: mesmo status (400) e código das validações da API.
  if (err?.name === "ValidationError" && err.errors) {
    const details = Object.values(err.errors).map((e) => e.message);
    const field = Object.keys(err.errors)[0];
    return [400, errorBody(400, "VALIDATION_ERROR", "Dados inválidos.", { ...(field && { field }), details })];
  }

  if (err?.name === "CastError") return [400, errorBody(400, "INVALID_ID", "ID inválido.")];

  if (err?.code === 11000) {
    const field = Object.keys(err.keyPattern || {})[0];
    return [409, errorBody(409, "DUPLICATE_FIELD", field ? `O campo ${field} já está em uso.` : "Registro duplicado.", field ? { field } : {})];
  }

  if (err?.name === "TokenExpiredError") return [401, errorBody(401, "TOKEN_EXPIRED", "Sessão expirada. Entre novamente.")];
  if (err?.name === "JsonWebTokenError" || err?.name === "NotBeforeError") {
    return [401, errorBody(401, "INVALID_TOKEN", "Token inválido.")];
  }

  // Erros legados com statusCode/status HTTP válido não devem virar 500.
  const status = Number.isInteger(err?.statusCode) ? err.statusCode : err?.status;
  if (Number.isInteger(status) && status >= 400 && status < 600) {
    const message = status >= 500 ? "Ocorreu um erro interno. Tente novamente mais tarde." : err.message || "Não foi possível concluir a solicitação.";
    return [status, errorBody(status, err.errorCode || codeForStatus(status), message)];
  }

  return [500, errorBody(500, "INTERNAL_SERVER_ERROR", "Ocorreu um erro interno. Tente novamente mais tarde.")];
}

function errorHandler(err, req, res, next) {
  if (res.headersSent) return next(err);

  if (req.originalUrl?.startsWith("/iot/internal/")) {
    // Nem erros de parser (que carregam body), nem erros do driver entram nos logs.
    // Para a fila, qualquer falha que não seja do cliente é transitória (503 = tentar de novo).
    const invalidJson = isInvalidJson(err);
    const status = err instanceof AppError ? err.statusCode : invalidJson ? 400 : 503;
    const code = err instanceof AppError ? err.errorCode : invalidJson ? "INVALID_JSON" : "IOT_STORAGE_UNAVAILABLE";
    const message = err instanceof AppError ? err.message : invalidJson ? "JSON inválido." : "Persistência IoT indisponível.";
    console.error(JSON.stringify({ etapa: "ingestao", resultado: "falha", tipoErro: code, status }));
    return res.status(status).json(errorBody(status, code, message));
  }

  const [status, body] = toErrorResponse(err);

  // Log sem dados sensíveis: em produção, só o tipo e a mensagem; corpo da requisição nunca.
  if (status >= 500) {
    if (environment.isDevelopment()) console.error("❌ Erro:", err);
    else console.error(`❌ ${err?.name || "Error"}: ${err?.message || ""}`);
  }

  // Não revelar se um e-mail está cadastrado, se a senha está incorreta ou
  // se a conta está inativa. A distinção permanece no domínio e não sai pela API.
  // Erros de validação (400) e de bloqueio/rate limit (429) são preservados.
  if (req.originalUrl?.split("?")[0] === "/auth/login" && status === 401 && body.error.code !== "USER_BLOCKED") {
    return res.status(401).json(errorBody(401, "INVALID_CREDENTIALS", "E-mail ou senha inválidos."));
  }

  return res.status(status).json(body);
}

module.exports = errorHandler;
module.exports.toErrorResponse = toErrorResponse;
