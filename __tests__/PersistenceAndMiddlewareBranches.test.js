// Entidades e repositórios (MongoMemoryServer), limites de tentativas, swagger, IoTUseCases legado e index.js.
const { randomBytes, randomUUID } = require('node:crypto');
const { MongoMemoryServer } = require('mongodb-memory-server');
const mongoose = require('mongoose');

jest.setTimeout(120000);

const User = require('../src/domain/entities/User');
const Historico = require('../src/domain/entities/Historico');
const Favorite = require('../src/domain/entities/Favorite');
const CustomFunction = require('../src/domain/entities/CustomFunction');
const UserRepositoryImpl = require('../src/infrastructure/repositories/UserRepositoryImpl');
const FavoriteRepositoryImpl = require('../src/infrastructure/repositories/FavoriteRepositoryImpl');
const CustomFunctionRepositoryImpl = require('../src/infrastructure/repositories/CustomFunctionRepositoryImpl');
const IoTMeasurementRepositoryImpl = require('../src/infrastructure/repositories/IoTMeasurementRepositoryImpl');
const IoTMeasurement = require('../src/domain/entities/IoTMeasurement');
const { Rate } = require('../src/domain/entities/IoTPlatform');
const sharedCounter = require('../src/infrastructure/middleware/SharedCounter');

let mongo;
beforeAll(async () => {
  mongo = await MongoMemoryServer.create({ instance: { launchTimeout: 90000 } });
  await mongoose.connect(mongo.getUri(), { dbName: `ceos_test_persist_${randomBytes(4).toString('hex')}` });
});
afterAll(async () => { await mongoose.disconnect(); await mongo.stop(); });
afterEach(() => jest.restoreAllMocks());

describe('entidades', () => {
  test('User: toJSON, hooks e métodos de bloqueio', async () => {
    const user = await User.create({ nome: 'Ana Souza', email: `${randomUUID()}@ceos.test`, senhaHash: 'h'.repeat(60), tokenVersion: 2 });
    const json = user.toJSON();
    expect(json).not.toHaveProperty('senhaHash');
    expect(json).not.toHaveProperty('tokenVersion');
    expect(user.isBlocked()).toBeFalsy();
    user.blockUser(60000);
    expect(user.isBlocked()).toBe(true);
    user.bloqueadoAte = new Date(Date.now() - 1000);
    expect(user.isBlocked()).toBe(false);
    user.incrementLoginAttempts();
    user.incrementLoginAttempts();
    expect(user.tentativasLogin).toBe(2);
    user.resetLoginAttempts();
    expect(user.tentativasLogin).toBe(0);
    user.tentativasLogin = undefined;
    user.incrementLoginAttempts();
    expect(user.tentativasLogin).toBe(1);
    const query = User.findOneAndUpdate({ _id: user._id }, { nome: 'Ana' });
    for (const hook of User.schema.s.hooks._pres.get('findByIdAndUpdate') || []) {
      await new Promise((resolve) => hook.fn.call(query, resolve));
    }
    expect(query.getUpdate().$set || query.getUpdate()).toHaveProperty('atualizadoEm');
  });

  test('toJSON de Historico, Favorite e CustomFunction e hook de CustomFunction', async () => {
    const userId = new mongoose.Types.ObjectId();
    const h = new Historico({ userId, tipo: 't', valores: 'v', resultado: '1' });
    expect(h.toJSON()).not.toHaveProperty('__v');
    const f = new Favorite({ userId, resourceId: 'r', resourceType: 'calculation', nome: 'n' });
    expect(f.toJSON()).not.toHaveProperty('__v');
    const cf = new CustomFunction({ userId, nome: 'Dobro', formula: '2*x', categoria: 'matematica' });
    expect(cf.toJSON()).not.toHaveProperty('__v');
    const query = CustomFunction.findOneAndUpdate({ _id: cf._id }, { nome: 'x' });
    for (const hook of CustomFunction.schema.s.hooks._pres.get('findByIdAndUpdate') || []) {
      await new Promise((resolve) => hook.fn.call(query, resolve));
    }
    expect(query.getUpdate().$set || query.getUpdate()).toHaveProperty('atualizadoEm');
  });
});

describe('repositórios', () => {
  test('UserRepositoryImpl: ids inválidos, listagem, atualização e histórico', async () => {
    const repo = new UserRepositoryImpl();
    for (const m of ['findById', 'findByIdWithPassword', 'update', 'delete', 'addHistorico']) {
      await expect(repo[m]('invalido', {})).resolves.toBeNull();
    }
    for (const m of ['getHistorico', 'clearHistorico']) await expect(repo[m]('invalido')).resolves.toEqual([]);
    await expect(repo.deleteHistoricoItem('invalido', 'x')).resolves.toEqual([]);
    await expect(repo.deleteHistoricoItem(new mongoose.Types.ObjectId(), 'x')).resolves.toEqual([]);
    await expect(repo.findByEmail('')).resolves.toBeNull();
    const user = await repo.create({ nome: 'Bia Lima', email: `${randomUUID()}@ceos.test`, senhaHash: 'h'.repeat(60) });
    expect((await repo.findAll()).length).toBeGreaterThan(0);
    expect((await repo.update(user._id, { nome: 'Bia Souza' })).nome).toBe('Bia Souza');
    const h = await repo.addHistorico(user._id, { tipo: 't', valores: 'v', resultado: '1' });
    await repo.addHistorico(user._id, { tipo: 't2', valores: 'v', resultado: '2' });
    expect(await repo.deleteHistoricoItem(user._id, h._id)).toHaveLength(1);
    await expect(repo.clearHistorico(user._id)).resolves.toEqual([]);
  });

  test('Favorite e CustomFunction: ids inválidos e busca do dono', async () => {
    const userId = new mongoose.Types.ObjectId();
    const fav = new FavoriteRepositoryImpl();
    await expect(fav.findOwned('invalido', userId)).resolves.toBeNull();
    const created = await fav.create({ userId, resourceId: 'r1', resourceType: 'calculation', nome: 'n' });
    expect((await fav.findOwned(created._id, userId)).resourceId).toBe('r1');
    const cf = new CustomFunctionRepositoryImpl();
    await expect(cf.findOwned('invalido', userId)).resolves.toBeNull();
    await expect(cf.updateOwned('invalido', userId, {})).resolves.toBeNull();
    await expect(cf.deleteOwned('invalido', userId)).resolves.toEqual(expect.objectContaining({ deletedCount: 0 }));
  });

  test('IoTMeasurementRepositoryImpl: falha do índice, corrida 11000 e erro sem documento', async () => {
    const repo = new IoTMeasurementRepositoryImpl();
    jest.spyOn(IoTMeasurement.collection, 'createIndex').mockRejectedValueOnce(new Error('índice'));
    await expect(repo.ensureIdempotencyIndex()).rejects.toThrow('índice');
    expect(repo.indexReady).toBeUndefined();
    IoTMeasurement.collection.createIndex.mockRestore();
    const data = { userId: new mongoose.Types.ObjectId(), deviceId: 'd', sensorId: 's', sensorTipo: 't', valor: 1, unidade: 'C', timestamp: new Date('2026-01-01T00:00:00Z'), idempotencyKey: `k-${randomUUID()}` };
    await repo.upsertFromEvent(data);
    const dup = Object.assign(new Error('dup'), { code: 11000 });
    jest.spyOn(IoTMeasurement, 'findOneAndUpdate').mockRejectedValueOnce(dup);
    await expect(repo.upsertFromEvent(data)).resolves.toBeDefined();
    IoTMeasurement.findOneAndUpdate.mockRejectedValueOnce(dup);
    await expect(repo.upsertFromEvent({ ...data, idempotencyKey: `k-${randomUUID()}` })).rejects.toBe(dup);
    IoTMeasurement.findOneAndUpdate.mockRejectedValueOnce(new Error('outro'));
    await expect(repo.upsertFromEvent(data)).rejects.toThrow('outro');
  });

  test('SharedCounter: repete em 11000 e propaga outros erros', async () => {
    const original = Rate.findOneAndUpdate.bind(Rate);
    jest.spyOn(Rate, 'findOneAndUpdate').mockRejectedValueOnce(Object.assign(new Error('dup'), { code: 11000 })).mockImplementation(original);
    await expect(sharedCounter.hit(`k-${randomUUID()}`, 60000)).resolves.toMatchObject({ count: 1 });
    Rate.findOneAndUpdate.mockReset();
    Rate.findOneAndUpdate.mockRejectedValueOnce(new Error('db'));
    await expect(sharedCounter.hit('k', 60000)).rejects.toThrow('db');
  });
});

describe('limites de tentativas', () => {
  const brute = require('../src/infrastructure/middleware/BruteForceMiddleware');
  const authConfig = require('../src/config/auth');

  test('BruteForceStore: liberação, janela expirada, tempo restante e limpeza', () => {
    const store = new brute.BruteForceStore();
    store.releaseAttempt('ninguem@ceos.test');
    store.reserveAttempt('a@ceos.test');
    store.reserveAttempt('a@ceos.test');
    store.releaseAttempt('a@ceos.test');
    store.releaseAttempt('a@ceos.test');
    expect(store.attempts.size).toBe(0);
    expect(store.getRemainingLockTime('ninguem@ceos.test')).toBe(0);
    store.recordAttempt('b@ceos.test');
    const record = store.attempts.get('login:b@ceos.test');
    record.firstAttempt -= authConfig.bruteForce.windowMs + 1;
    expect(store.recordAttempt('b@ceos.test')).toEqual({ attempts: 1, isBlocked: false });
    store.attempts.get('login:b@ceos.test').firstAttempt -= authConfig.bruteForce.windowMs + 1;
    expect(store.getRemainingLockTime('b@ceos.test')).toBe(0);
    store.recordAttempt('c@ceos.test');
    store.recordAttempt('d@ceos.test');
    store.attempts.get('login:c@ceos.test').firstAttempt -= authConfig.bruteForce.windowMs + 1;
    store.cleanup();
    expect([...store.attempts.keys()]).toEqual(['login:d@ceos.test']);
    expect(brute.normalizeEmail(undefined)).toBe('');
  });

  test('funções exportadas e limpeza periódica', () => {
    jest.useFakeTimers();
    let isolated;
    jest.isolateModules(() => { isolated = require('../src/infrastructure/middleware/BruteForceMiddleware'); });
    isolated.reserveLoginAttempt('e@ceos.test');
    isolated.releaseLoginAttempt('e@ceos.test');
    expect(isolated.isAccountBlocked('e@ceos.test')).toBe(false);
    jest.advanceTimersByTime(5 * 60 * 1000);
    jest.useRealTimers();
  });

  test('contador compartilhado: desconectado, abaixo e acima do limite, erro e liberação', async () => {
    const connected = jest.spyOn(sharedCounter, 'isConnected');
    connected.mockReturnValue(false);
    await expect(brute.reserveSharedLoginAttempt('x@ceos.test')).resolves.toBe(0);
    await expect(brute.releaseSharedLoginAttempt('x@ceos.test')).resolves.toBeUndefined();
    await expect(brute.resetSharedLoginAttempts('x@ceos.test')).resolves.toBeUndefined();
    connected.mockReturnValue(true);
    const hit = jest.spyOn(sharedCounter, 'hit');
    hit.mockResolvedValueOnce({ count: 1, resetTime: new Date(Date.now() + 60000) });
    await expect(brute.reserveSharedLoginAttempt('x@ceos.test')).resolves.toBe(0);
    hit.mockResolvedValueOnce({ count: authConfig.bruteForce.maxAttempts + 2, resetTime: new Date(Date.now() + 120000) });
    await expect(brute.reserveSharedLoginAttempt('x@ceos.test')).resolves.toBeGreaterThanOrEqual(1);
    hit.mockRejectedValueOnce(new Error('db'));
    await expect(brute.reserveSharedLoginAttempt('x@ceos.test')).resolves.toBe(0);
    hit.mockRejectedValueOnce(new Error('db'));
    await expect(brute.releaseSharedLoginAttempt('x@ceos.test')).resolves.toBeUndefined();
    jest.spyOn(sharedCounter, 'reset').mockRejectedValueOnce(new Error('db'));
    await expect(brute.resetSharedLoginAttempts('x@ceos.test')).resolves.toBeUndefined();
  });

  test('SharedStore: decremento e reset com e sem banco, encerramento e chave por IP', async () => {
    const { SharedStore, clientKey } = require('../src/infrastructure/middleware/RateLimitMiddleware');
    const store = new SharedStore('teste');
    store.init({ windowMs: 60000 });
    const connected = jest.spyOn(sharedCounter, 'isConnected');
    const hit = jest.spyOn(sharedCounter, 'hit');
    connected.mockReturnValue(true);
    hit.mockResolvedValueOnce({ count: 0 });
    await store.decrement('k');
    hit.mockRejectedValueOnce(new Error('db'));
    await store.decrement('k');
    jest.spyOn(sharedCounter, 'reset').mockRejectedValueOnce(new Error('db'));
    await store.resetKey('k');
    connected.mockReturnValue(false);
    await store.decrement('k');
    await store.resetKey('k');
    store.shutdown();
    expect(typeof clientKey({ socket: { remoteAddress: '10.0.0.1' } })).toBe('string');
    expect(typeof clientKey({})).toBe('string');
  });
});

describe('swagger', () => {
  test('filtra operações internas, remove caminhos vazios e monta /docs', () => {
    let swagger;
    jest.isolateModules(() => {
      jest.doMock('swagger-jsdoc', () => () => ({ paths: { '/a': { get: { 'x-internal': true } }, '/b': { get: {}, post: { 'x-internal': true }, put: null }, '/c': null } }));
      swagger = require('../swagger/swaggerDocs');
    });
    const app = { use: jest.fn() };
    swagger.setupSwagger(app);
    expect(app.use).toHaveBeenCalledWith('/docs', expect.anything(), expect.anything());
    let empty;
    jest.isolateModules(() => {
      jest.doMock('swagger-jsdoc', () => () => ({}));
      empty = require('../swagger/swaggerDocs');
    });
    empty.setupSwagger({ use: jest.fn() });
  });
});

describe('IoTUseCases (contrato v1 legado)', () => {
  const IoTUseCases = require('../src/application/use_cases/IoTUseCases');
  const { FIELDS } = require('../src/application/contracts/IoTEventContract');
  const eventId = randomUUID();
  const receivedAt = new Date().toISOString().replace(/\.\d{3}Z$/, '.000Z');
  const event = {
    schemaVersion: 1, eventId, deviceId: 'esp32-legado', receivedAt,
    measurements: Object.entries(FIELDS).map(([field, [sensorId, physicalSensorId, sensorTipo, unidade]], i) => ({
      sensorId, physicalSensorId, sensorTipo, unidade, valor: i, timestamp: receivedAt, timestampOrigin: 'receivedAt', idempotencyKey: `${eventId}:${sensorId}`,
    })),
  };
  const repo = { upsertFromEvent: jest.fn(async (d) => ({ _id: 'm', ...d })), ensureIdempotencyIndex: jest.fn(async () => true), list: jest.fn() };

  test('mapeamento ausente, dono inválido, falha ao buscar dono e busca padrão por e-mail', async () => {
    const findDevice = async () => null;
    await expect(new IoTUseCases(repo, { owners: () => undefined, findDevice }).ingestEvent(event)).rejects.toMatchObject({ errorCode: 'DEVICE_UNAUTHORIZED' });
    await expect(new IoTUseCases(repo, { owners: () => JSON.stringify({ 'esp32-legado': 'nao-e-id' }), findDevice }).ingestEvent(event)).rejects.toMatchObject({ errorCode: 'DEVICE_UNAUTHORIZED' });
    await expect(new IoTUseCases(repo, { owners: () => JSON.stringify({ 'esp32-legado': 'dono@ceos.test' }), findDevice, findOwner: async () => { throw new Error('db'); } }).ingestEvent(event)).rejects.toMatchObject({ errorCode: 'IOT_STORAGE_UNAVAILABLE' });
    const findOne = jest.spyOn(User, 'findOne').mockResolvedValueOnce(null);
    await expect(new IoTUseCases(repo, { owners: () => JSON.stringify({ 'esp32-legado': 'DONO@ceos.test' }), findDevice }).ingestEvent(event)).rejects.toBeDefined();
    expect(findOne).toHaveBeenCalledWith({ email: 'dono@ceos.test' });
  });

  test('readiness: configuração vazia, nula, inválida, dono indisponível e índice', async () => {
    const ready = (owners, extra = {}) => new IoTUseCases(repo, { owners, findOwner: async () => ({ ativo: true }), ...extra }).readiness();
    await expect(ready(() => undefined)).rejects.toMatchObject({ errorCode: 'IOT_NOT_CONFIGURED' });
    await expect(ready(() => 'null')).rejects.toMatchObject({ errorCode: 'IOT_NOT_CONFIGURED' });
    await expect(ready(() => '{x')).rejects.toMatchObject({ errorCode: 'IOT_NOT_CONFIGURED' });
    await expect(ready(() => JSON.stringify({ '-ruim': 'a@b.c' }))).rejects.toMatchObject({ errorCode: 'IOT_NOT_CONFIGURED' });
    await expect(ready(() => JSON.stringify({ d1: 5 }))).rejects.toMatchObject({ errorCode: 'IOT_NOT_CONFIGURED' });
    await expect(ready(() => JSON.stringify({ d1: 'a@b.c' }), { findOwner: async () => { throw new Error('db'); } })).rejects.toMatchObject({ errorCode: 'IOT_STORAGE_UNAVAILABLE' });
    await expect(ready(() => JSON.stringify({ d1: 'a@b.c' }), { findOwner: async () => null })).rejects.toMatchObject({ errorCode: 'IOT_OWNER_UNAVAILABLE' });
    await expect(ready(() => JSON.stringify({ d1: 'a@b.c' }), { findOwner: async () => ({ ativo: false }) })).rejects.toMatchObject({ errorCode: 'IOT_OWNER_UNAVAILABLE' });
    repo.ensureIdempotencyIndex.mockRejectedValueOnce(new Error('índice'));
    await expect(ready(() => JSON.stringify({ d1: 'a@b.c' }))).rejects.toMatchObject({ errorCode: 'IOT_INDEX_UNAVAILABLE' });
    await expect(ready(() => JSON.stringify({ d1: 'a@b.c' }))).resolves.toMatchObject({ ready: true, devices: ['d1'] });
  });

  test('list: período parcial e ordem crescente', () => {
    const uc = new IoTUseCases(repo);
    uc.list('u', { startDate: '2026-01-01', page: 1, limit: 10, order: 'asc' });
    expect(repo.list).toHaveBeenLastCalledWith({ userId: 'u', timestamp: { $gte: new Date('2026-01-01') } }, 1, 10, 'asc');
    uc.list('u', { endDate: '2026-01-02', page: 1, limit: 10 });
    expect(repo.list.mock.calls.at(-1)[0].timestamp).toEqual({ $lte: new Date('2026-01-02') });
  });
});

describe('index.js', () => {
  const ORIGINAL_ENV = { ...process.env };
  afterEach(() => { process.env = { ...ORIGINAL_ENV }; });

  test('modo desenvolvimento registra requisições e Swagger habilitado', async () => {
    process.env = { ...ORIGINAL_ENV, NODE_ENV: 'development', ENABLE_SWAGGER: 'true', MONGO_URI: '' };
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    let app;
    jest.isolateModules(() => { app = require('../index'); });
    const request = require('supertest');
    await request(app).get('/').expect(200);
    expect(console.log).toHaveBeenCalledWith(expect.stringMatching(/GET \//));
  });

  test('startServer conecta, cria índices e escuta; falha encerra o processo', async () => {
    process.env = { ...ORIGINAL_ENV, NODE_ENV: 'test' };
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});
    const exit = jest.spyOn(process, 'exit').mockImplementation(() => {});
    const connectDatabase = jest.fn().mockResolvedValueOnce().mockRejectedValueOnce(new Error('sem banco'));
    const createIndexes = jest.fn(async () => {});
    let app;
    jest.isolateModules(() => {
      jest.doMock('../src/config/database', () => ({ connectDatabase }));
      jest.doMock('../src/domain/entities/IoTPlatform', () => ({ Device: { createIndexes } }));
      app = require('../index');
    });
    const listen = jest.spyOn(app, 'listen').mockImplementation((port, cb) => { cb(); return {}; });
    await app.startServer();
    expect(createIndexes).toHaveBeenCalled();
    expect(listen).toHaveBeenCalled();
    await app.startServer();
    expect(exit).toHaveBeenCalledWith(1);
  });
});
