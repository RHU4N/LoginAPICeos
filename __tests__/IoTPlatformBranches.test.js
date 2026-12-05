// Ramos raros do IoTPlatform (concorrência, migração legada, replays) contra MongoMemoryServer.
const { randomUUID, randomBytes } = require('node:crypto');
const { MongoMemoryServer } = require('mongodb-memory-server');
const mongoose = require('mongoose');
const {
  IoTPlatform, text, connectionState, deviceSpec, hash,
} = require('../src/application/use_cases/IoTPlatform');
const { Device, ReadRequest, Notification, Ingress, Rate } = require('../src/domain/entities/IoTPlatform');
const User = require('../src/domain/entities/User');
const Measurement = require('../src/domain/entities/IoTMeasurement');

jest.setTimeout(120000);

let mongo;
const platform = new IoTPlatform();
const env = { ...process.env };
const sensores = [{ sensorId: 'temp', nome: 'Temperatura', tipo: 'temperatura', unidade: 'C' }];
const capacidades = { supportsPush: true, supportsOnDemand: true, supportsCommandPolling: true };
const dup = () => Object.assign(new Error('dup'), { code: 11000 });

async function newUser(extra = {}) {
  const _id = new mongoose.Types.ObjectId();
  await User.collection.insertOne({ _id, nome: 'Ana', email: `${_id}@ceos.test`, senha: 'x', ativo: true, ...extra });
  return _id;
}

async function activeDevice(ownerId, extra = {}) {
  const token = randomBytes(32).toString('base64url');
  const device = await Device.create({
    ownerId, deviceId: `dev-${randomUUID()}`, nome: 'D', sensores, capacidades,
    status: 'ACTIVE', credentialHash: hash(token), ultimoContato: new Date(), ...extra,
  });
  return { device, token };
}

beforeAll(async () => {
  mongo = await MongoMemoryServer.create({ instance: { launchTimeout: 90000 } });
  await mongoose.connect(mongo.getUri(), { dbName: `ceos_test_iotplat_${randomBytes(4).toString('hex')}` });
  await Promise.all([Device, ReadRequest, Notification, Ingress, Rate].map((m) => m.createIndexes()));
});

afterEach(() => {
  jest.restoreAllMocks();
  process.env = { ...env };
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});

describe('funções puras', () => {
  test('text usa limites padrão e recusa texto inválido', () => {
    expect(text(' a ')).toBe('a');
    expect(() => text('x'.repeat(121))).toThrow('Texto inválido');
    expect(() => text(1)).toThrow('Texto inválido');
  });

  test('deviceSpec', () => {
    expect(() => deviceSpec({ sensores: [null] })).toThrow('Sensor inválido');
    expect(() => deviceSpec({ sensores: [{ sensorId: 1, tipo: 't' }] })).toThrow('Sensor inválido');
    expect(() => deviceSpec({ sensores: [{ sensorId: 's', tipo: 1 }] })).toThrow('Sensor inválido');
    expect(() => deviceSpec({ sensores: [{ sensorId: '-s', tipo: 't' }] })).toThrow('Sensor inválido');
    expect(() => deviceSpec({ sensores: [{ sensorId: 's', tipo: '-t' }] })).toThrow('Sensor inválido');
    expect(() => deviceSpec({ sensores: [sensores[0], sensores[0]], capacidades })).toThrow('Sensores duplicados');
    expect(() => deviceSpec({ sensores })).toThrow('HTTP push');
  });

  test('connectionState usa relógio e ambiente padrão', () => {
    expect(connectionState({ status: 'UNLINKED' })).toBe('DESCONECTADO');
    expect(connectionState({ status: 'ACTIVE', ultimoContato: new Date().toISOString() }, null)).toBe('AGUARDANDO_MEDICOES');
  });
});

describe('rate', () => {
  test('repete após corrida de upsert (11000) e propaga outros erros', async () => {
    const original = Rate.findOneAndUpdate.bind(Rate);
    jest.spyOn(Rate, 'findOneAndUpdate').mockRejectedValueOnce(dup()).mockImplementation(original);
    await expect(platform.rate(`k-${randomUUID()}`)).resolves.toBeUndefined();
    Rate.findOneAndUpdate.mockReset();
    Rate.findOneAndUpdate.mockRejectedValue(new Error('db'));
    await expect(platform.rate('k2')).rejects.toThrow('db');
  });
});

describe('dispositivos', () => {
  test('owned recusa id inválido e register respeita limite de 30', async () => {
    await expect(platform.owned(new mongoose.Types.ObjectId(), ['x'])).rejects.toThrow('Dispositivo não encontrado');
    jest.spyOn(Device, 'countDocuments').mockResolvedValue(30);
    await expect(platform.register(new mongoose.Types.ObjectId(), {})).rejects.toThrow('Limite de dispositivos');
  });

  test('edit altera só a descrição', async () => {
    const owner = await newUser();
    const { device } = await activeDevice(owner);
    const edited = await platform.edit(owner, device.deviceId, { descricao: ' nova ' });
    expect(edited).toMatchObject({ nome: 'D', descricao: 'nova' });
  });

  test('credentials recusa desvinculado e encerra leituras ativas ao revogar', async () => {
    const owner = await newUser();
    const { device: unlinked } = await activeDevice(owner, { status: 'UNLINKED' });
    await expect(platform.credentials(owner, unlinked.deviceId, 'REVOKE')).rejects.toThrow('desvinculado');
    const { device } = await activeDevice(owner);
    const requestId = randomUUID();
    await ReadRequest.create({ requestId, idempotencyKey: randomUUID(), userId: owner, deviceId: device.deviceId, status: 'QUEUED', expiresAt: new Date(Date.now() + 60000) });
    await platform.credentials(owner, device.deviceId, 'REVOKE');
    expect((await ReadRequest.findOne({ requestId })).errorCode).toBe('DEVICE_REVOKED');
  });
});

describe('migração legada', () => {
  test('erros de configuração e posse', async () => {
    const owner = await newUser({ email: 'dono@ceos.test' });
    await expect(platform.migrateLegacy(owner, 'x')).rejects.toThrow('desabilitada');
    process.env.CEOS_IOT_LEGACY_MIGRATION_ENABLED = 'true';
    await expect(platform.migrateLegacy(owner, ['x'])).rejects.toThrow('Dispositivo inválido');
    delete process.env.CEOS_DEVICE_OWNERS;
    await expect(platform.migrateLegacy(owner, 'legacy-1')).rejects.toThrow('não encontrado');
    process.env.CEOS_DEVICE_OWNERS = '{quebrado';
    await expect(platform.migrateLegacy(owner, 'legacy-1')).rejects.toThrow('Mapeamento indisponível');
    process.env.CEOS_DEVICE_OWNERS = JSON.stringify({ 'legacy-1': 5 });
    await expect(platform.migrateLegacy(owner, 'legacy-1')).rejects.toThrow('não encontrado');
  });

  test('mapeamento por e-mail e dispositivo já migrado', async () => {
    const owner = await newUser({ email: 'mapeado@ceos.test' });
    process.env.CEOS_IOT_LEGACY_MIGRATION_ENABLED = 'true';
    process.env.CEOS_DEVICE_OWNERS = JSON.stringify({ 'legacy-mail': 'MAPEADO@ceos.test' });
    const result = await platform.migrateLegacy(owner, 'legacy-mail');
    expect(result.device.legacy).toBe(true);
    await expect(platform.migrateLegacy(owner, 'legacy-mail')).rejects.toThrow('já migrado');
  });
});

describe('notificações e estados terminais', () => {
  test('notify ignora estados não terminais, engole duplicidade e propaga outros erros', async () => {
    await expect(platform.notify({ status: 'QUEUED' })).resolves.toBeUndefined();
    jest.spyOn(Notification, 'updateOne').mockRejectedValueOnce(dup());
    await expect(platform.notify({ status: 'FAILED', requestId: 'r', userId: new mongoose.Types.ObjectId() })).resolves.toBeUndefined();
    Notification.updateOne.mockRejectedValueOnce(new Error('db'));
    await expect(platform.notify({ status: 'EXPIRED', requestId: 'r' })).rejects.toThrow('db');
  });

  test('terminal grava resultEventId e devolve null quando não há leitura ativa', async () => {
    const owner = await newUser();
    const requestId = randomUUID();
    await ReadRequest.create({ requestId, idempotencyKey: randomUUID(), userId: owner, deviceId: 'd', status: 'PROCESSING', expiresAt: new Date(Date.now() + 60000) });
    const r = await platform.terminal(requestId, 'COMPLETED', undefined, 'evt-1');
    expect(r.resultEventId).toBe('evt-1');
    await expect(platform.terminal(randomUUID(), 'FAILED')).resolves.toBeNull();
  });

  test('dispatch falha pedidos de dispositivo inativo e reabre processamento interrompido', async () => {
    const owner = await newUser();
    const queued = randomUUID();
    const interrupted = randomUUID();
    const { device } = await activeDevice(owner);
    await ReadRequest.create({ requestId: queued, idempotencyKey: randomUUID(), userId: owner, deviceId: 'inexistente', status: 'QUEUED', expiresAt: new Date(Date.now() + 60000) });
    await ReadRequest.create({
      requestId: interrupted, idempotencyKey: randomUUID(), userId: owner, deviceId: device.deviceId, status: 'PROCESSING',
      resultEventId: randomUUID(), leaseUntil: new Date(Date.now() - 1000), expiresAt: new Date(Date.now() + 60000),
    });
    await platform.dispatch();
    expect((await ReadRequest.findOne({ requestId: queued })).errorCode).toBe('DEVICE_REVOKED');
    expect((await ReadRequest.findOne({ requestId: interrupted })).status).toBe('WAITING_FOR_DEVICE');
  });
});

describe('request (READ_ONCE)', () => {
  async function setup() {
    const owner = await newUser();
    const { device } = await activeDevice(owner);
    process.env.CEOS_IOT_COMMANDS_ENABLED = 'true';
    return { owner, device };
  }

  test('validações e chaves reutilizadas', async () => {
    const { owner, device } = await setup();
    await expect(platform.request(owner, device.deviceId, 'x')).rejects.toThrow('Idempotency-Key');
    const key = randomUUID();
    await ReadRequest.create({ requestId: randomUUID(), userId: owner, deviceId: 'outro', idempotencyKey: key, status: 'COMPLETED' });
    await expect(platform.request(owner, device.deviceId, key)).rejects.toThrow('outro dispositivo');
    process.env.CEOS_IOT_COMMANDS_ENABLED = 'false';
    await expect(platform.request(owner, device.deviceId, randomUUID())).rejects.toThrow('não foram habilitadas');
  });

  test('corrida na criação: chave concorrente de outro dispositivo, mesma chave e erro inesperado', async () => {
    const { owner, device } = await setup();
    const key = randomUUID();
    const findOne = jest.spyOn(ReadRequest, 'findOne');
    jest.spyOn(ReadRequest, 'create').mockRejectedValue(dup());
    findOne.mockResolvedValueOnce(null).mockResolvedValueOnce({ deviceId: 'outro' });
    await expect(platform.request(owner, device.deviceId, key)).rejects.toThrow('outro dispositivo');
    findOne.mockResolvedValueOnce(null).mockResolvedValueOnce({ deviceId: device.deviceId, toObject: () => ({ requestId: 'r1' }) });
    await expect(platform.request(owner, device.deviceId, key)).resolves.toEqual({ requestId: 'r1' });
    ReadRequest.create.mockRejectedValue(new Error('db'));
    findOne.mockResolvedValueOnce(null);
    await expect(platform.request(owner, device.deviceId, key)).rejects.toThrow('db');
  });

  test('ack com erro do dispositivo e lease inválido', async () => {
    const { owner, device } = await setup();
    await expect(platform.ack({ deviceId: device.deviceId, ownerId: owner }, randomUUID(), { leaseToken: 'x', errorCode: 'E' }))
      .rejects.toThrow('Lease inválido');
  });
});

describe('prepare, authorizedEvent e complete', () => {
  async function setup() {
    const owner = await newUser();
    const { device, token } = await activeDevice(owner);
    return { owner, device, token };
  }
  const body = (device, extra = {}) => ({ deviceId: device.deviceId, eventId: randomUUID(), measurements: [{ sensorId: 'temp', valor: 20 }], ...extra });

  test('recusa evento já persistido, medição inválida e horário de coleta inválido', async () => {
    const { device, token } = await setup();
    const b = body(device);
    jest.spyOn(Measurement, 'exists').mockResolvedValueOnce(true);
    await expect(platform.prepare(b, token)).rejects.toThrow('recibo de ingresso expirado');
    await expect(platform.prepare(body(device, { measurements: [null] }), token)).rejects.toThrow('Medição inválida');
    for (const collectedAt of [1, 'ontem', new Date(Date.now() + 3600000).toISOString(), new Date(Date.now() - 2 * 86400000).toISOString()]) {
      await expect(platform.prepare(body(device, { measurements: [{ sensorId: 'temp', valor: 1, collectedAt }] }), token)).rejects.toThrow('Horário de coleta');
    }
    await expect(platform.prepare(body(device, { requestId: randomUUID(), leaseToken: 1 }), token)).rejects.toThrow('Resultado incompleto');
    await expect(platform.prepare(body(device, { requestId: 'x', leaseToken: 'l' }), token)).rejects.toThrow('Resultado incompleto');
  });

  test('corrida na gravação do recibo: replay idêntico e conflitante', async () => {
    const { device, token } = await setup();
    const b = body(device);
    const findOne = jest.spyOn(Ingress, 'findOne');
    jest.spyOn(Ingress, 'create').mockRejectedValue(dup());
    const event = await platform.prepare(b, token).catch((e) => e);
    expect(event).toBeInstanceOf(Error);
    findOne.mockReset();
    const { digest } = require('../src/application/use_cases/IoTPlatform');
    findOne.mockResolvedValueOnce(null).mockResolvedValueOnce({ inputHash: digest(b), deviceId: device.deviceId, event: { ok: 1 } });
    await expect(platform.prepare(b, token)).resolves.toEqual({ ok: 1 });
    findOne.mockResolvedValueOnce(null).mockResolvedValueOnce({ inputHash: 'outro', deviceId: device.deviceId });
    await expect(platform.prepare(b, token)).rejects.toThrow('Replay conflitante');
    findOne.mockResolvedValueOnce(null).mockResolvedValueOnce({ inputHash: digest(b), deviceId: 'outro' });
    await expect(platform.prepare(b, token)).rejects.toThrow('Replay conflitante');
    Ingress.create.mockRejectedValue(new Error('db'));
    findOne.mockResolvedValueOnce(null);
    await expect(platform.prepare(b, token)).rejects.toThrow('db');
  });

  test('authorizedEvent recusa dispositivo revogado e solicitação inválida', async () => {
    const { device, token } = await setup();
    const event = await platform.prepare(body(device), token);
    await Device.updateOne({ _id: device._id }, { $set: { status: 'REVOKED' } });
    await expect(platform.authorizedEvent(event)).rejects.toThrow('Dispositivo revogado');

    const { device: d2, token: t2 } = await setup();
    const withRequest = await platform.prepare(body(d2), t2);
    const forged = { ...withRequest, requestId: randomUUID() };
    await Ingress.updateOne({ eventId: forged.eventId }, { $set: { event: forged } });
    await expect(platform.authorizedEvent(forged)).rejects.toThrow('Solicitação inválida');
  });

  test('complete falha quando a solicitação não pode ser concluída', async () => {
    await expect(platform.complete({ requestId: randomUUID(), eventId: randomUUID() })).rejects.toThrow('não pôde ser concluída');
  });
});

describe('listDevices', () => {
  test('inventário histórico: legado, arquivado de outro dono e userId não-ObjectId', async () => {
    const owner = await newUser();
    const other = await newUser();
    await Device.create({ ownerId: other, deviceId: 'arquivado-alheio', nome: 'Alheio', status: 'UNLINKED' });
    const base = { sensorId: 'temp', sensorTipo: 'temperatura', valor: 1, unidade: 'C', timestamp: new Date(), criadoEm: new Date() };
    await Measurement.collection.insertMany([
      { ...base, userId: owner, deviceId: 'legado-sem-cadastro' },
      { ...base, userId: owner, deviceId: 'arquivado-alheio' },
    ]);
    const list = await platform.listDevices(owner);
    expect(list.find((d) => d.deviceId === 'legado-sem-cadastro')).toMatchObject({ status: 'LEGACY', nome: 'legado-sem-cadastro', historyOnly: false });
    expect(list.find((d) => d.deviceId === 'arquivado-alheio')).toMatchObject({ status: 'ARCHIVED', nome: 'arquivado-alheio (histórico)' });
    // userId que não é ObjectId (ex.: id legado em string) segue sem conversão até a agregação.
    jest.spyOn(Device, 'find').mockReturnValue({ sort: () => ({ limit: async () => [] }) });
    jest.spyOn(Measurement, 'distinct').mockResolvedValue([]);
    const aggregate = jest.spyOn(Measurement, 'aggregate').mockResolvedValue([]);
    await expect(platform.listDevices('nao-e-objectid')).resolves.toEqual([]);
    expect(aggregate.mock.calls[0][0][0].$match.userId).toBe('nao-e-objectid');
  });
});
