/**
 * Contadores de limite compartilhados entre as instâncias da API, guardados no
 * MongoDB que a aplicação já usa (coleção de contadores com TTL "iot-rate-limits").
 *
 * Janela fixa: a chave inclui o tamanho e o índice da janela; o documento expira
 * sozinho (TTL) depois de duas janelas. Sem conexão com o banco, quem chama
 * usa o contador em memória (testes unitários e queda momentânea do MongoDB).
 */
const mongoose = require("mongoose");
const { Rate } = require("../../domain/entities/IoTPlatform");

const isConnected = () => mongoose.connection.readyState === 1;

function windowOf(windowMs, now = Date.now()) {
  const index = Math.floor(now / windowMs);
  return { index, resetTime: new Date((index + 1) * windowMs) };
}

const idOf = (key, windowMs, index) => `shared:${key}:${windowMs}:${index}`;

/** Soma `by` ao contador da janela atual e devolve o total (operação atômica). */
async function hit(key, windowMs, by = 1) {
  const { index, resetTime } = windowOf(windowMs);
  try {
    const doc = await Rate.findOneAndUpdate(
      { _id: idOf(key, windowMs, index) },
      { $inc: { count: by }, $setOnInsert: { expiresAt: new Date((index + 2) * windowMs) } },
      { upsert: true, new: true },
    );
    return { count: doc.count, resetTime };
  } catch (error) {
    // Dois upserts simultâneos da mesma chave: o segundo repete e incrementa.
    if (error.code === 11000) return hit(key, windowMs, by);
    throw error;
  }
}

/** Zera o contador da janela atual. */
async function reset(key, windowMs) {
  const { index } = windowOf(windowMs);
  await Rate.deleteOne({ _id: idOf(key, windowMs, index) });
}

module.exports = { isConnected, hit, reset };
