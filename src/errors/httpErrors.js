// Formato único de erro da API: { success: false, error: { code, message, statusCode, ...extra } }.
// O código padrão de cada status HTTP é usado quando quem lança o erro não informa um mais específico.

const CODE_BY_STATUS = Object.freeze({
  400: "BAD_REQUEST",
  401: "UNAUTHORIZED",
  403: "FORBIDDEN",
  404: "NOT_FOUND",
  405: "METHOD_NOT_ALLOWED",
  409: "CONFLICT",
  413: "PAYLOAD_TOO_LARGE",
  415: "UNSUPPORTED_MEDIA_TYPE",
  422: "UNPROCESSABLE_ENTITY",
  429: "TOO_MANY_REQUESTS",
  500: "INTERNAL_SERVER_ERROR",
  502: "BAD_GATEWAY",
  503: "SERVICE_UNAVAILABLE",
});

const codeForStatus = (status) =>
  CODE_BY_STATUS[status] || (status >= 500 ? "INTERNAL_SERVER_ERROR" : "REQUEST_ERROR");

// "Função Personalizada" -> "FUNCAO_PERSONALIZADA": códigos estáveis, só ASCII.
const toErrorCode = (text) =>
  String(text)
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");

function errorBody(status, code, message, extra = {}) {
  return {
    success: false,
    error: { code: code || codeForStatus(status), message, statusCode: status, ...extra },
  };
}

function sendError(res, status, code, message, extra) {
  return res.status(status).json(errorBody(status, code, message, extra));
}

module.exports = { CODE_BY_STATUS, codeForStatus, toErrorCode, errorBody, sendError };
