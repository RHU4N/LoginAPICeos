/**
 * Limite de requisições por IP (complementa o bloqueio por e-mail do login).
 *
 * Padrão: 1200 req/min por IP no geral e 100 req/min nas rotas de credenciais.
 * Os limites são generosos de propósito: a Web acessa esta API pelo
 * rewrite da Vercel (/api/login), então vários usuários podem chegar pelo
 * mesmo IP de saída da Vercel. O objetivo é conter abuso e varreduras, não
 * limitar o uso normal. O IP vem de req.ip, que respeita o trust proxy
 * configurado em src/config/trustProxy.js (nunca o X-Forwarded-For bruto).
 *
 * Contadores em memória: valem por instância do App Service.
 */
const { rateLimit } = require("express-rate-limit");

const positiveInt = (value, fallback) => {
  const parsed = Number.parseInt(value, 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
};

function limitHandler(_req, res, _next, options) {
  res.status(options.statusCode).json({
    success: false,
    error: {
      code: "RATE_LIMITED",
      message: "Muitas requisições. Aguarde um instante e tente novamente.",
      statusCode: options.statusCode,
    },
  });
}

function createRateLimiters(env = process.env) {
  const windowMs = positiveInt(env.HTTP_RATE_LIMIT_WINDOW_MS, 60 * 1000);
  const common = {
    windowMs,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    handler: limitHandler,
  };

  return {
    // Todas as rotas, exceto as sondas de saúde do App Service.
    globalLimiter: rateLimit({
      ...common,
      limit: positiveInt(env.HTTP_RATE_LIMIT_MAX, 1200),
      skip: (req) => req.path === "/health" || req.path === "/ready",
    }),
    // Login, cadastro, renovação de sessão e troca de senha.
    authLimiter: rateLimit({
      ...common,
      limit: positiveInt(env.AUTH_RATE_LIMIT_MAX, 100),
    }),
  };
}

module.exports = { createRateLimiters };
