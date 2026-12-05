// Associação por código (IoTClaims) e rotas da plataforma IoT: corridas, limites e corpos ausentes.
const { randomBytes, randomUUID } = require('node:crypto');
const express = require('express');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const { MongoMemoryServer } = require('mongodb-memory-server');
const mongoose = require('mongoose');

jest.setTimeout(120000);

const { IoTClaims } = require('../src/application/use_cases/IoTClaims');
const { IoTPlatform } = require('../src/application/use_cases/IoTPlatform');
const { Claim, Device, ReadRequest } = require('../src/domain/entities/IoTPlatform');
const User = require('../src/domain/entities/User');

const sensores = [{ sensorId: 'temp', nome: 'Temperatura', tipo: 'temperatura', unidade: 'C' }];
const capacidades = { supportsPush: true, supportsOnDemand: true, supportsCommandPolling: true };
const dup = () => Object.assign(new Error('dup'), { code: 11000 });

let mongo;
const platform = new IoTPlatform();
const claims = new IoTClaims(platform);
const ORIGINAL_ENV = { ...process.env };

async function newUser(extra = {}) {
  const _id = new mongoose.Types.ObjectId();
  await User.collection.insertOne({ _id, nome: 'Ana', email: `${_id}@ceos.test`, senhaHash: 'h'.repeat(60), ativo: true, ...extra });
  return _id;
}

beforeAll(async () => {
  mongo = await MongoMemoryServer.create({ instance: { launchTimeout: 90000 } });
  await mongoose.connect(mongo.getUri(), { dbName: `ceos_test_claims_${randomBytes(4).toString('hex')}` });
  await Promise.all([Claim, Device, ReadRequest].map((m) => m.createIndexes()));
});
afterAll(async () => { await mongoose.disconnect(); await mongo.stop(); });
afterEach(() => { jest.restoreAllMocks(); process.env = { ...ORIGINAL_ENV }; });

describe('IoTClaims', () => {
  test('start: dados informados, limite do ambiente, colisões de código e erro inesperado', async () => {
    process.env.CEOS_IOT_CLAIM_START_LIMIT = '50';
    const started = await claims.start({ sensores, capacidades, nome: 'Estação', tipoDispositivo: 'esp32', fabricante: 'Espressif', modelo: 'S3', hardwareId: 'aa:bb' }, `ip-${randomUUID()}`);
    expect(started.pairingCode).toMatch(/^.{4}-.{4}$/);
    jest.spyOn(Claim, 'create').mockRejectedValue(dup());
    await expect(claims.start({ sensores, capacidades }, `ip-${randomUUID()}`)).rejects.toMatchObject({ errorCode: 'IOT_CLAIM_UNAVAILABLE' });
    Claim.create.mockRejectedValue(new Error('db'));
    await expect(claims.start({ sensores, capacidades }, `ip-${randomUUID()}`)).rejects.toThrow('db');
  });

  async function pendingClaim(extra = {}) {
    return claims.start({ sensores, capacidades, ...extra }, `ip-${randomUUID()}`);
  }

  test('confirm: novo dispositivo com nome, limite de dispositivos e código consumido na corrida', async () => {
    const owner = await newUser();
    const a = await pendingClaim();
    const created = await claims.confirm(owner, { code: a.pairingCode, nome: 'Meu ESP', descricao: 'Sala' });
    expect(created).toMatchObject({ reconnected: false, device: { nome: 'Meu ESP' } });
    jest.spyOn(Device, 'countDocuments').mockResolvedValueOnce(30);
    const b = await pendingClaim();
    await expect(claims.confirm(owner, { code: b.pairingCode })).rejects.toThrow('Limite de dispositivos');
    jest.spyOn(Claim, 'findOneAndUpdate').mockResolvedValueOnce(null);
    await expect(claims.confirm(owner, { code: b.pairingCode })).rejects.toMatchObject({ errorCode: 'IOT_CLAIM_INVALID' });
    expect(await Device.countDocuments({ ownerId: owner, status: 'PROVISIONING' })).toBe(1);
  });

  test('confirm: reconexão recusa desvinculado, troca nome e encerra leituras; corrida sem dispositivo criado', async () => {
    const owner = await newUser();
    await Device.create({ ownerId: owner, deviceId: 'antigo-1', nome: 'Antigo', status: 'UNLINKED', sensores, capacidades });
    const a = await pendingClaim();
    await expect(claims.confirm(owner, { code: a.pairingCode, deviceId: 'antigo-1' })).rejects.toThrow('desvinculado');
    await Device.create({ ownerId: owner, deviceId: 'antigo-2', nome: 'Antigo 2', status: 'ACTIVE', sensores, capacidades });
    await ReadRequest.create({ requestId: randomUUID(), idempotencyKey: randomUUID(), userId: owner, deviceId: 'antigo-2', status: 'QUEUED', expiresAt: new Date(Date.now() + 60000) });
    const result = await claims.confirm(owner, { code: a.pairingCode, deviceId: 'antigo-2', nome: 'Renomeado' });
    expect(result).toMatchObject({ reconnected: true, device: { nome: 'Renomeado' } });
    const b = await pendingClaim();
    jest.spyOn(Claim, 'findOneAndUpdate').mockResolvedValueOnce(null);
    await expect(claims.confirm(owner, { code: b.pairingCode, deviceId: 'antigo-2' })).rejects.toMatchObject({ errorCode: 'IOT_CLAIM_INVALID' });
  });

  test('poll: credencial inválida, consumo concorrente, dono inativo e associação cancelada', async () => {
    await expect(claims.poll({})).rejects.toMatchObject({ errorCode: 'IOT_CLAIM_UNAUTHORIZED' });
    await expect(claims.poll({ claimId: 'x', pollSecret: 'curto' })).rejects.toMatchObject({ errorCode: 'IOT_CLAIM_UNAUTHORIZED' });
    const approve = async (ownerExtra) => {
      const owner = await newUser(ownerExtra);
      const s = await pendingClaim();
      await claims.confirm(owner, { code: s.pairingCode });
      return { owner, s };
    };
    const one = await approve();
    jest.spyOn(Claim, 'findOneAndUpdate').mockResolvedValueOnce(null);
    await expect(claims.poll({ claimId: one.s.claimId, pollSecret: one.s.pollSecret })).rejects.toMatchObject({ errorCode: 'IOT_CLAIM_EXPIRED' });
    Claim.findOneAndUpdate.mockRestore();
    const inactive = await approve({ ativo: false });
    await expect(claims.poll({ claimId: inactive.s.claimId, pollSecret: inactive.s.pollSecret })).rejects.toMatchObject({ errorCode: 'IOT_CLAIM_UNAUTHORIZED' });
    const cancelled = await approve();
    await Device.updateMany({ ownerId: cancelled.owner }, { $set: { status: 'UNLINKED' } });
    await expect(claims.poll({ claimId: cancelled.s.claimId, pollSecret: cancelled.s.pollSecret })).rejects.toMatchObject({ errorCode: 'IOT_CLAIM_CANCELLED' });
  });
});

describe('IoTPlatform (casos restantes)', () => {
  test('request reaproveita a mesma chave e dispatch mantém processamento com recibo', async () => {
    const owner = await newUser();
    await Device.create({ ownerId: owner, deviceId: 'dev-r', nome: 'R', status: 'ACTIVE', sensores, capacidades });
    process.env.CEOS_IOT_COMMANDS_ENABLED = 'true';
    const key = randomUUID();
    const first = await platform.request(owner, 'dev-r', key);
    const again = await platform.request(owner, 'dev-r', key);
    expect(again.requestId).toBe(first.requestId);
    const { Ingress } = require('../src/domain/entities/IoTPlatform');
    const eventId = randomUUID();
    await Ingress.create({ eventId, deviceId: 'dev-r', ownerId: owner, credentialVersion: 1, inputHash: 'h', event: {}, expiresAt: new Date(Date.now() + 60000) });
    await ReadRequest.updateOne({ requestId: first.requestId }, { $set: { status: 'PROCESSING', resultEventId: eventId, leaseUntil: new Date(Date.now() - 1000) } });
    await platform.dispatch();
    expect((await ReadRequest.findOne({ requestId: first.requestId })).status).toBe('PROCESSING');
  });

  test('repositórios: atualização com id inválido e listagem crescente', async () => {
    const CustomFunctionRepositoryImpl = require('../src/infrastructure/repositories/CustomFunctionRepositoryImpl');
    await expect(new CustomFunctionRepositoryImpl().updateOwned('invalido', new mongoose.Types.ObjectId(), {})).resolves.toBeNull();
    await expect(new CustomFunctionRepositoryImpl().incrementUsage('invalido', new mongoose.Types.ObjectId())).resolves.toBeNull();
    const IoTMeasurementRepositoryImpl = require('../src/infrastructure/repositories/IoTMeasurementRepositoryImpl');
    await expect(new IoTMeasurementRepositoryImpl().list({ userId: new mongoose.Types.ObjectId() }, 1, 10, 'asc')).resolves.toEqual({ items: [], total: 0 });
  });

  test('CustomFunctionController.create repassa erro do caso de uso', async () => {
    const Controller = require('../src/interfaces/controllers/CustomFunctionController');
    const next = jest.fn();
    await new Controller({ create: async () => { throw new Error('db'); } }).create({ userId: 'u', body: { nome: 'Dobro', categoria: 'matematica', formula: '2*x', parametros: [{ nome: 'x' }] } }, { status: jest.fn(), json: jest.fn() }, next);
    expect(next).toHaveBeenCalledWith(expect.any(Error));
  });
});

describe('rotas da plataforma IoT', () => {
  const authConfig = require('../src/config/auth');
  let app;
  let ownerId;
  const token = () => jwt.sign({ id: String(ownerId), tokenType: 'access', tokenVersion: 0 }, authConfig.jwt.secret, { issuer: 'ceos-api' });

  beforeAll(async () => {
    ownerId = await newUser();
    const { router } = require('../src/interfaces/routes/IoTPlatformRoutes');
    const errorHandler = require('../src/infrastructure/middleware/ErrorHandler');
    app = express();
    app.use(express.json());
    app.use('/iot', router);
    app.use(errorHandler);
  });

  test('produção exige HTTPS', async () => {
    process.env.NODE_ENV = 'production';
    const res = await request(app).get('/iot/requests');
    expect(res.status).toBe(403);
  });

  test('corpos ausentes viram objeto vazio nas rotas', async () => {
    const calls = {};
    const capture = (name) => jest.fn(async (...args) => { calls[name] = args; return { ok: 1, reconnected: name === 'confirm' }; });
    jest.spyOn(IoTPlatform.prototype, 'rate').mockResolvedValue();
    jest.spyOn(IoTPlatform.prototype, 'pair').mockImplementation(capture('pair'));
    jest.spyOn(IoTPlatform.prototype, 'register').mockImplementation(capture('register'));
    jest.spyOn(IoTPlatform.prototype, 'edit').mockImplementation(capture('edit'));
    jest.spyOn(IoTPlatform.prototype, 'ack').mockImplementation(capture('ack'));
    jest.spyOn(IoTPlatform.prototype, 'prepare').mockImplementation(capture('prepare'));
    jest.spyOn(IoTPlatform.prototype, 'authenticate').mockResolvedValue({ deviceId: 'd' });
    jest.spyOn(IoTClaims.prototype, 'start').mockImplementation(capture('start'));
    jest.spyOn(IoTClaims.prototype, 'poll').mockImplementation(capture('poll'));
    jest.spyOn(IoTClaims.prototype, 'confirm').mockImplementation(capture('confirm'));
    process.env.CEOS_SERVICE_KEY = 's'.repeat(40);
    const auth = { Authorization: `Bearer ${token()}` };
    await request(app).post('/iot/device/pair').expect(200);
    await request(app).post('/iot/device/claim').expect(201);
    await request(app).post('/iot/device/claim/poll').expect(200);
    await request(app).post('/iot/claims/confirm').set(auth).expect(200);
    await request(app).post(`/iot/device/commands/${randomUUID()}/ack`).set('x-ceos-device-id', 'd').expect(200);
    await request(app).post('/iot/internal/prepare').set('x-ceos-service-key', process.env.CEOS_SERVICE_KEY).expect(200);
    await request(app).post('/iot/devices').set(auth).expect(201);
    await request(app).patch('/iot/devices/d1').set(auth).expect(200);
    expect(calls.pair[0]).toEqual({});
    expect(calls.prepare[0]).toEqual({});
    expect(calls.edit[2]).toEqual({});
  });

  test('autenticação do dispositivo falha e listagens de solicitações', async () => {
    jest.spyOn(IoTPlatform.prototype, 'rate').mockRejectedValueOnce(Object.assign(new Error('muitas'), { statusCode: 429 })).mockRejectedValueOnce(Object.assign(new Error('muitas'), { statusCode: 429 }));
    await request(app).get('/iot/device/commands').expect(429);
    await request(app).post('/iot/device/pair').expect(429);
    const auth = { Authorization: `Bearer ${token()}` };
    await Device.create({ ownerId, deviceId: 'dev-list', nome: 'L', status: 'ACTIVE', sensores, capacidades });
    await ReadRequest.create({ requestId: randomUUID(), idempotencyKey: randomUUID(), userId: ownerId, deviceId: 'dev-list', status: 'COMPLETED' });
    const all = await request(app).get('/iot/requests?deviceId=dev-list').set(auth).expect(200);
    expect(all.body.data.items).toHaveLength(1);
    await request(app).get('/iot/requests?deviceId=1&deviceId=2').set(auth).expect(200);
    const byDevice = await request(app).get('/iot/devices/dev-list/requests?page=1&limit=5').set(auth).expect(200);
    expect(byDevice.body.data.pagination.limit).toBe(5);
  });
});
