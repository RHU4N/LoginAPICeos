/**
 * Gerenciador centralizado de configurações de ambiente
 * Valida e exporta todas as variáveis de ambiente necessárias
 */

const requiredEnvVars = [
  "NODE_ENV",
  "PORT",
  "MONGO_URI",
  "MONGODB_DATABASE",
  "JWT_SECRET",
];

// Encerra o processo; na Vercel (serverless) apenas falha a inicialização da função.
function abort(message) {
  console.error(message);
  if (process.env.VERCEL) throw new Error("Configuração de ambiente inválida");
  process.exit(1);
}

// Validar variáveis obrigatórias (a Vercel não usa porta HTTP própria)
const missingVars = requiredEnvVars.filter(
  (varName) => !process.env[varName] && varName !== "NODE_ENV" && !(varName === "PORT" && process.env.VERCEL),
);

if (missingVars.length > 0 && process.env.NODE_ENV === "production") {
  abort(`❌ ERRO CRÍTICO: Variáveis de ambiente obrigatórias não definidas: ${missingVars.join(", ")}`);
}

const environment = {
  // Ambiente de execução
  NODE_ENV: process.env.NODE_ENV || "development",
  isDevelopment: () => environment.NODE_ENV === "development",
  isTest: () => environment.NODE_ENV === "test",
  isProduction: () => environment.NODE_ENV === "production",

  // Validação: Produção NUNCA pode usar banco de testes
  validateProdEnvironment: () => {
    if (
      environment.isProduction() &&
      environment.MONGODB_DATABASE?.includes("test")
    ) {
      abort("❌ SEGURANÇA CRÍTICA: Produção não pode usar banco de testes!");
    }
  },

  // Porta HTTP
  PORT: parseInt(process.env.PORT, 10) || 8081,

  // MongoDB
  MONGO_URI: process.env.MONGO_URI || "",
  MONGODB_DATABASE: process.env.MONGODB_DATABASE || "ceos_dev",

  // JWT
  JWT_SECRET: process.env.JWT_SECRET || "dev_secret_change_in_prod",
  JWT_EXPIRY_ACCESS: process.env.JWT_EXPIRY_ACCESS || "15m",
  JWT_EXPIRY_REFRESH: process.env.JWT_EXPIRY_REFRESH || "7d",

  // Segurança
  BCRYPT_ROUNDS: parseInt(process.env.BCRYPT_ROUNDS, 10) || 10,
  RATE_LIMIT_WINDOW_MS:
    parseInt(process.env.RATE_LIMIT_WINDOW_MS, 10) || 15 * 60 * 1000, // 15 min
  RATE_LIMIT_MAX_ATTEMPTS:
    parseInt(process.env.RATE_LIMIT_MAX_ATTEMPTS, 10) || 5,
  LOGIN_LOCK_DURATION_MS:
    parseInt(process.env.LOGIN_LOCK_DURATION_MS, 10) || 30 * 60 * 1000, // 30 min

  // Cookies (segurança)
  COOKIE_SECURE: process.env.NODE_ENV === "production",
  COOKIE_HTTP_ONLY: true,
  // Vercel e Render usam domínios distintos em produção.
  COOKIE_SAME_SITE: process.env.NODE_ENV === "production" ? "none" : "strict",

  // CORS
  CORS_ORIGIN: process.env.CORS_ORIGIN || "http://localhost:3000",
  // Explicit additional origins only, e.g. the reviewed migration Preview URL.
  CORS_ORIGINS: (process.env.CORS_ORIGINS || "").split(",").map(origin => origin.trim()).filter(Boolean),

  // A documentação interativa é útil localmente, mas não deve ficar pública
  // em produção sem uma proteção adicional.
  ENABLE_SWAGGER:
    process.env.ENABLE_SWAGGER === undefined
      ? (process.env.NODE_ENV || "development") === "development"
      : process.env.ENABLE_SWAGGER === "true",

  // Logs
  LOG_LEVEL:
    process.env.LOG_LEVEL ||
    ((process.env.NODE_ENV || "development") === "development" ? "debug" : "info"),
};

// Validar produção
environment.validateProdEnvironment();

// Avisos para desenvolvimento
if (environment.isDevelopment()) {
  console.warn("⚠️  Desenvolvendo em modo DEV — não use valores de produção");
}

module.exports = environment;
