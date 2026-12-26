// Registro das mensagens IoT que esgotaram as tentativas (substitui a fila "poison" do Azure).
// Expira em 30 dias, é idempotente por eventId (ou hash do conteúdo) e nunca guarda segredos.
const mongoose = require("mongoose");
const { Device, Ingress, DeadLetter } = require("../../domain/entities/IoTPlatform");
const User = require("../../domain/entities/User");
const { digest, fail, ID } = require("./IoTPlatform");

const MAX_PAYLOAD_BYTES = 64 * 1024; // Mesmo limite de uma mensagem da Azure Storage Queue.
const SENSITIVE = /token|secret|password|senha|authorization|cookie|credentialhash|service.?key|api.?key/i;

const parseJson = (text) => {
  try {
    const value = JSON.parse(text);
    return value && typeof value === "object" ? value : undefined;
  } catch {
    return undefined;
  }
};

/** Remove chaves sensíveis em qualquer nível, inclusive em JSON embutido em texto ou base64. */
function sanitize(value, depth = 0) {
  if (depth > 12) return "[omitido]";
  if (Array.isArray(value)) return value.map((item) => sanitize(item, depth + 1));
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value)
        .filter(([key]) => !SENSITIVE.test(key))
        .map(([key, item]) => [key, sanitize(item, depth + 1)]),
    );
  if (typeof value !== "string") return value;
  const decoded = Buffer.from(value, "base64").toString("utf8");
  const embedded = parseJson(value) || parseJson(decoded);
  if (embedded) return sanitize(embedded, depth + 1);
  // Texto que não dá para interpretar e cita um segredo é descartado por inteiro.
  // Vale também para o texto codificado em base64 que não é JSON válido.
  return SENSITIVE.test(value) || SENSITIVE.test(decoded) ? "[redigido]" : value;
}

const shortText = (value, max) => typeof value === "string" && value.length > 0 && value.length <= max;

// Vincula ao dono pelos dados do servidor, para a exclusão de conta alcançar o registro.
async function ownerOf(eventId, deviceId) {
  const receipt = eventId && (await Ingress.findOne({ eventId: { $eq: String(eventId) } }).select("ownerId"));
  if (receipt) return receipt.ownerId;
  if (!deviceId) return undefined;
  const device = await Device.findOne({ deviceId: { $eq: String(deviceId) } }).select("ownerId");
  if (device) return device.ownerId;
  let configured;
  try {
    const mapping = JSON.parse(process.env.CEOS_DEVICE_OWNERS || "{}");
    configured = Object.hasOwn(mapping, deviceId) ? mapping[deviceId] : undefined;
  } catch {
    return undefined;
  }
  if (typeof configured !== "string") return undefined;
  const filter = configured.includes("@")
    ? { email: configured.toLowerCase() }
    : mongoose.isValidObjectId(configured) && { _id: configured };
  return filter ? (await User.findOne(filter).select("_id"))?._id : undefined;
}

class IoTDeadLetters {
  async record(body) {
    const { source, eventId, errorCode, attempts, payload } = body;
    if (
      !shortText(source, 64) ||
      !shortText(errorCode, 64) ||
      !Number.isInteger(attempts) ||
      attempts < 0 ||
      attempts > 10000 ||
      payload === undefined ||
      (eventId !== undefined && eventId !== null && !shortText(eventId, 128))
    )
      fail("Registro de falha inválido.");
    if (Buffer.byteLength(JSON.stringify(payload)) > MAX_PAYLOAD_BYTES)
      fail("Conteúdo grande demais.", 413, "PAYLOAD_TOO_LARGE");
    const safe = sanitize(payload);
    const candidate = safe?.deviceId ?? safe?.event?.deviceId;
    const deviceId = typeof candidate === "string" && ID.test(candidate) ? candidate : undefined;
    const key = eventId ? `event:${eventId}` : `payload:${digest(safe)}`;
    const ownerId = await ownerOf(eventId, deviceId);
    let duplicate;
    try {
      const result = await DeadLetter.updateOne(
        { key: { $eq: key } },
        {
          $setOnInsert: {
            source,
            ...(eventId && { eventId }),
            errorCode,
            attempts,
            payload: JSON.stringify(safe),
            ...(deviceId && { deviceId }),
            ...(ownerId && { ownerId }),
            createdAt: new Date(),
          },
        },
        { upsert: true },
      );
      duplicate = result.upsertedCount === 0;
    } catch (error) {
      if (error.code !== 11000) throw error;
      duplicate = true;
    }
    return { key, duplicate };
  }
}

module.exports = { IoTDeadLetters, sanitize, MAX_PAYLOAD_BYTES };
