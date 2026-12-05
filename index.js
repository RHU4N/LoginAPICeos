/**
 * LoginAPICeos - Ponto de entrada principal
 * Refatorado com nova arquitetura segura e escalável
 */

// DEVE SER A PRIMEIRA LINHA: carregar variáveis de ambiente
require("dotenv").config();

const express = require("express");
const bodyParser = require("body-parser");
const { sendError } = require("./src/errors/httpErrors");
const cors = require("cors");

// Importar configurações centralizadas
const environment = require("./src/config/environment");
const { connectDatabase } = require("./src/config/database");
const authConfig = require("./src/config/auth");
const errorHandler = require("./src/infrastructure/middleware/ErrorHandler");
const csrfMiddleware = require("./src/infrastructure/middleware/CsrfMiddleware");

// Criar app Express
const app = express();
app.set('trust proxy', require('./src/config/trustProxy')());
const port = process.env.PORT || 8081;
const successResponse = require('./src/interfaces/responses/successResponse');

app.disable("x-powered-by");
app.use((_req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "no-referrer");
  next();
});

// CORS antes de limites, CSRF e parser: assim 429, 403 e 400 (JSON inválido) também chegam
// legíveis ao navegador, em vez de aparecerem como falha de rede.
app.use(cors(authConfig.cors));

// Limite de requisições por IP: geral (exceto /health e /ready) e mais
// restrito nas rotas de credenciais. Limites em variáveis HTTP_RATE_LIMIT_*.
const { globalLimiter, authLimiter } = require("./src/infrastructure/middleware/RateLimitMiddleware").createRateLimiters();
app.use(globalLimiter);
app.use(["/auth/login", "/auth/refresh", "/auth/change-password"], authLimiter);
app.post("/users", authLimiter);

// Parser pequeno para cookies; evita depender de dados de autenticação no body.
app.use((req, _res, next) => {
  req.cookies = Object.fromEntries(
    (req.headers.cookie || "").split(";").filter(Boolean).map((part) => {
      const separator = part.indexOf("=");
      return [decodeURIComponent(part.slice(0, separator).trim()), decodeURIComponent(part.slice(separator + 1).trim())];
    }).filter(([name]) => name),
  );
  next();
});
app.use(csrfMiddleware);

// ============================================================================
// MIDDLEWARES GLOBAIS
// ============================================================================

// Body parser
// Nenhuma rota recebe arquivos: 1 MB cobre histórico, funções e IoT com folga e limita abuso.
app.use(bodyParser.json({ limit: "1mb" }));
app.use(bodyParser.urlencoded({ limit: "1mb", extended: true }));

// Log de requisições (desenvolvimento)
if (environment.isDevelopment()) {
  app.use((req, res, next) => {
    console.log(`[${new Date().toISOString()}] ${req.method} ${req.path}`);
    next();
  });
}

// Health checks: /health = liveness (probe do App Service, sem I/O); /ready = readiness (ping no MongoDB).
// /health não afirma que o banco foi verificado; use /ready em monitoramento externo.
app.use(require("./src/interfaces/routes/HealthRoutes").createHealthRouter({
  connection: require("mongoose").connection,
  environment: environment.NODE_ENV,
}));

// Raiz
app.get("/", (req, res) => {
  return successResponse(res, {
    service: "LoginAPICeos - API de Autenticação",
    status: "Estou aqui",
    version: "2.0.0",
    environment: environment.NODE_ENV,
  }, "API disponível");
});
// ============================================================================
// ROTAS
// ============================================================================

const authRoutes = require("./src/interfaces/routes/AuthRoutes");
const userRoutes = require("./src/interfaces/routes/UserRoutes");
const favoriteRoutes = require("./src/interfaces/routes/FavoriteRoutes");
const customFunctionRoutes = require("./src/interfaces/routes/CustomFunctionRoutes");
const iotRoutes = require("./src/interfaces/routes/IoTRoutes");
const historicoRoutes = require("./src/interfaces/routes/HistoricoRoutes");

app.use("/auth", authRoutes);
app.use("/assets/site", require('./src/interfaces/routes/SiteAssetRoutes')());
// Compatibilidade temporária para clientes antigos; a rota canônica é
// /historicos, cuja ownership é sempre determinada pelo JWT.
app.use("/users/historico", historicoRoutes);
app.use("/users", userRoutes);
app.use("/favorites", favoriteRoutes);
app.use("/custom-functions", customFunctionRoutes);
app.use("/iot", require('./src/interfaces/routes/IoTPlatformRoutes').router);
app.use("/notifications", require('./src/interfaces/routes/IoTPlatformRoutes').notifications);
app.use("/iot", iotRoutes);
app.use("/historicos", historicoRoutes);

// Swagger/API Docs: ativado localmente por padrão; desativado em produção.
if (environment.ENABLE_SWAGGER) {
  const { setupSwagger } = require("./swagger/swaggerDocs");
  setupSwagger(app);
}

// ============================================================================
// TRATAMENTO DE ERROS
// ============================================================================

// 404 - Rota não encontrada
app.use((req, res) => {
  sendError(res, 404, "NOT_FOUND", "Endpoint não encontrado");
});

// Handler de erros global
app.use(errorHandler);

// ============================================================================
// INICIALIZAÇÃO
// ============================================================================

/**
 * Conectar ao banco e iniciar servidor (apenas se executado direto)
 */
async function startServer() {
  try {
    // Conectar ao banco de dados
    await connectDatabase();
    // Additive indexes only. Required uniqueness must exist before accepting commands.
    for (const model of Object.values(require('./src/domain/entities/IoTPlatform'))) await model.createIndexes();

    // Iniciar server
    const port = environment.PORT;
    app.listen(port, () => {
      console.log(`\n✅ Servidor rodando na porta ${port}`);
      console.log(`🌍 Ambiente: ${environment.NODE_ENV}`);
      console.log(`📚 Documentação: http://localhost:${port}/docs\n`);
    });
  } catch (error) {
    console.error("❌ Erro ao iniciar servidor:", error.message);
    process.exit(1);
  }
}

// Iniciar apenas se for executado diretamente (não importado)
// Ponto de entrada (`node index.js`); nos testes, startServer é chamado diretamente.
/* istanbul ignore next */
if (require.main === module) {
  startServer();
}

module.exports = app;
module.exports.startServer = startServer;
