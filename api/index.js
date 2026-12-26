/**
 * Entrada da Vercel Function: todas as rotas chegam aqui pelo rewrite do vercel.json.
 * Azure, Docker e local continuam usando index.js diretamente.
 */
// Antes de carregar a aplicação: vale mesmo sem as variáveis de sistema expostas no projeto.
process.env.VERCEL ||= "1";
process.env.NODE_ENV ||= "production";

const app = require("../index");
const mongoose = require("mongoose");
const { attachDatabasePool } = require("@vercel/functions");
const { connectDatabase } = require("../src/config/database");
const authConfig = require("../src/config/auth");
const { createHandler, createEnsureReady } = require("../src/config/serverless");

const ensureReady = createEnsureReady({
  async connect() {
    const connection = await connectDatabase();
    // Fecha conexões ociosas antes de a instância ser suspensa.
    attachDatabasePool(connection.getClient());
  },
  async createIndexes() {
    // Somente índices aditivos, os mesmos do startServer().
    for (const model of Object.values(require("../src/domain/entities/IoTPlatform"))) await model.createIndexes();
  },
});

module.exports = createHandler({ app, ensureReady, corsOptions: authConfig.cors });
