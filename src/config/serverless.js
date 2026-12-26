/**
 * Adaptador serverless (Vercel). Faz o que startServer() faz no processo longo: conecta ao
 * MongoDB e garante os índices, uma vez por instância (cold start), sem abrir porta.
 */
const cors = require("cors");
const { errorBody } = require("../errors/httpErrors");

function createEnsureReady({ connect, createIndexes }) {
  let ready;
  return () => {
    ready ||= (async () => {
      await connect();
      await createIndexes();
    })().catch((error) => {
      ready = undefined; // A próxima requisição tenta novamente.
      throw error;
    });
    return ready;
  };
}

// Rotas que respondem sem banco, como no servidor tradicional.
const needsDatabase = (method, path) =>
  method !== "OPTIONS" && path !== "/" && path !== "/health" && !path.startsWith("/assets/");

function createHandler({ app, ensureReady, corsOptions }) {
  const withCors = cors(corsOptions);
  return async function handler(req, res) {
    const path = req.url.split("?")[0];
    if (needsDatabase(req.method, path)) {
      try {
        await ensureReady();
      } catch (error) {
        // Só o tipo do erro: a mensagem do driver pode conter host do cluster.
        console.error(JSON.stringify({ etapa: "inicializacao", resultado: "falha", tipoErro: error.name }));
        // /ready segue para a aplicação, que responde NOT_READY.
        if (path !== "/ready") {
          return withCors(req, res, () => {
            res.statusCode = 503;
            res.setHeader("Content-Type", "application/json; charset=utf-8");
            res.setHeader("Cache-Control", "no-store");
            res.end(JSON.stringify(errorBody(503, "SERVICE_UNAVAILABLE", "Serviço temporariamente indisponível. Tente novamente em instantes.")));
          });
        }
      }
    }
    return app(req, res);
  };
}

module.exports = { createHandler, createEnsureReady, needsDatabase };
