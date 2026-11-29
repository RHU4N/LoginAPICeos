/**
 * Identificadores IoT precisam ser strings: RegExp.test converte arrays em
 * texto (["abc"] vira "abc"), então a regex sozinha aceitaria um array.
 * As recusas abaixo acontecem antes de qualquer consulta ao MongoDB.
 */
const { IoTPlatform } = require("../src/application/use_cases/IoTPlatform");
const { validateEvent } = require("../src/application/contracts/IoTEventContract");

const UUID = "8b2f6a3e-1c4d-4e5f-9a6b-7c8d9e0f1a2b";
const TOKEN = "a".repeat(43);

describe("IoT - identificadores tipados", () => {
  const platform = new IoTPlatform();

  test("pareamento recusa deviceId em array", async () => {
    await expect(platform.pair({ deviceId: ["esp32-01"], provisioningToken: TOKEN }))
      .rejects.toMatchObject({ statusCode: 401 });
  });

  test("autenticação do dispositivo recusa deviceId em array", async () => {
    await expect(platform.authenticate(["esp32-01"], TOKEN)).rejects.toMatchObject({ statusCode: 401 });
  });

  test("ack recusa requestId em array", async () => {
    await expect(platform.ack({}, [UUID], { leaseToken: "x" })).rejects.toMatchObject({ statusCode: 400 });
  });

  test("contrato v2 recusa eventId e requestId em array", () => {
    const base = {
      schemaVersion: 2, eventId: UUID, deviceId: "esp32-01", receivedAt: new Date().toISOString(),
      credentialVersion: 1, measurements: [],
    };
    expect(() => validateEvent({ ...base, eventId: [UUID] })).toThrow();
    expect(() => validateEvent({ ...base, requestId: [UUID] })).toThrow("requestId inválido.");
  });
});
