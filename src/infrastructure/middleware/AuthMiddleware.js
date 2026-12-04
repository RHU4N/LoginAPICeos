/**
 * Middleware de Autenticação
 * Valida o access token (cookie HttpOnly ou Authorization: Bearer) e extrai userId.
 *
 * Token ausente, malformado, expirado ou revogado: 401.
 * Falha ao consultar o banco: segue para o ErrorHandler (503/500). Assim uma queda do
 * MongoDB não é confundida com sessão inválida e o cliente não desloga o usuário.
 */

const JwtTokenProvider = require("../providers/JwtTokenProvider");
const User = require("../../domain/entities/User");
const { TokenExpiredError } = require("../../errors/AppError");
const { sendError } = require("../../errors/httpErrors");

const jwtProvider = new JwtTokenProvider();

async function authMiddleware(req, res, next) {
  const authHeader = req.headers["authorization"];
  const cookieToken = req.cookies?.accessToken;

  if (!authHeader && !cookieToken) {
    return sendError(res, 401, "NO_TOKEN", "Token não fornecido");
  }

  const parts = authHeader ? authHeader.split(" ") : null;
  if (authHeader && (parts.length !== 2 || parts[0] !== "Bearer")) {
    return sendError(res, 401, "INVALID_TOKEN_FORMAT", "Formato de token inválido. Use: Bearer <token>");
  }

  let decoded;
  try {
    decoded = jwtProvider.verifyAccessToken(cookieToken || parts[1]);
  } catch (error) {
    if (error instanceof TokenExpiredError) {
      return sendError(res, 401, "TOKEN_EXPIRED", "Token expirado. Faça refresh do token.");
    }
    return sendError(res, 401, "INVALID_TOKEN", "Token inválido");
  }

  let user;
  try {
    user = await User.findById(decoded.id).select("+tokenVersion +role +ativo");
  } catch (error) {
    if (error?.name === "CastError") return sendError(res, 401, "INVALID_TOKEN", "Token inválido");
    return next(error);
  }

  if (!user || user.ativo === false || (decoded.tokenVersion || 0) !== (user.tokenVersion || 0)) {
    return sendError(res, 401, "INVALID_TOKEN", "Token inválido");
  }

  req.userId = user._id.toString();
  req.userEmail = user.email;
  req.userRole = user.role || "USER";
  return next();
}

module.exports = authMiddleware;
