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
 * Contadores: o limite geral fica em memória (por instância; protege contra
 * rajadas sem custo de banco). O limite das rotas de credenciais é compartilhado
 * entre as instâncias pelo MongoDB (SharedCounter), com volta para a memória
 * quando o banco não está conectado.
 */
const { rateLimit, ipKeyGenerator, MemoryStore } = require("express-rate-limit");
const sharedCounter = require("./SharedCounter");

/** Store do express-rate-limit compartilhado entre instâncias (MongoDB). */
class SharedStore {
  constructor(prefix) {
    this.prefix = prefix;
    this.memory = new MemoryStore();
    this.localKeys = false;
  }

  init(options) {
    this.windowMs = options.windowMs;
    this.memory.init(options);
  }

  async increment(key) {
    if (sharedCounter.isConnected()) {
      try {
        const { count, resetTime } = await sharedCounter.hit(`${this.prefix}:${key}`, this.windowMs);
        return { totalHits: count, resetTime };
      } catch {
        // Falha do banco: segue com o contador local em vez de derrubar a rota.
      }
    }
    return this.memory.increment(key);
  }

  async decrement(key) {
    if (sharedCounter.isConnected()) {
      try {
        await sharedCounter.hit(`${this.prefix}:${key}`, this.windowMs, -1);
        return;
      } catch {
        // idem
      }
    }
    await this.memory.decrement(key);
  }

  async resetKey(key) {
    await this.memory.resetKey(key);
    if (sharedCounter.isConnected()) {
      await sharedCounter.reset(`${this.prefix}:${key}`, this.windowMs).catch(() => {});
    }
  }

  shutdown() {
    this.memory.shutdown();
  }
}

// O proxy do App Service pode encaminhar "ip:porta" no X-Forwarded-For. Sem
// remover a porta, cada conexão viraria uma chave nova e o limite não valeria.
function clientKey(req) {
  let ip = String(req.ip || req.socket?.remoteAddress || "");
  const bracketed = /^\[([^\]]+)\](?::\d+)?$/.exec(ip);
  if (bracketed) ip = bracketed[1];
  else if (/^\d{1,3}(\.\d{1,3}){3}:\d+$/.test(ip)) ip = ip.slice(0, ip.lastIndexOf(":"));
  // Agrupa IPv6 por sub-rede /56, como recomenda a biblioteca.
  return ipKeyGenerator(ip);
}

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
    keyGenerator: clientKey,
    // A validação de req.ip é feita pela normalização acima.
    validate: { ip: false },
  };

  return {
    // Todas as rotas, exceto as sondas de saúde do App Service.
    globalLimiter: rateLimit({
      ...common,
      limit: positiveInt(env.HTTP_RATE_LIMIT_MAX, 1200),
      skip: (req) => req.path === "/health" || req.path === "/ready",
    }),
    // Login, cadastro, renovação de sessão e troca de senha (compartilhado entre instâncias).
    authLimiter: rateLimit({
      ...common,
      limit: positiveInt(env.AUTH_RATE_LIMIT_MAX, 100),
      store: new SharedStore("http-auth"),
    }),
  };
}

module.exports = { createRateLimiters, clientKey, SharedStore };
