// Ramos raros do código da hospedagem gratuita (fila de falhas, despacho sob demanda, Blob e ambiente).
const express = require('express');
const request = require('supertest');
const { randomBytes } = require('node:crypto');
const { MongoMemoryServer } = require('mongodb-memory-server');
const mongoose = require('mongoose');
const { IoTDeadLetters } = require('../src/application/use_cases/IoTDeadLetters');
const { IoTPlatform } = require('../src/application/use_cases/IoTPlatform');
const { DeadLetter } = require('../src/domain/entities/IoTPlatform');
const User = require('../src/domain/entities/User');
const { createSiteAssets } = require('../src/infrastructure/storage/SiteAssets');

jest.setTimeout(120000);

let mongo;
const env = { ...process.env };
const deadLetters = new IoTDeadLetters();
const falha = (deviceId) => ({ source: 'fila', errorCode: 'X', attempts: 5, payload: { deviceId } });
const donoDe = async (key) => String((await DeadLetter.findOne({ key })).ownerId || '');

beforeAll(async () => {
  mongo = await MongoMemoryServer.create({ instance: { launchTimeout: 90000 } });
  await mongoose.connect(mongo.getUri(), { dbName: `ceos_test_porte_${randomBytes(4).toString('hex')}` });
  await DeadLetter.createIndexes();
});

afterEach(() => {
  jest.restoreAllMocks();
  process.env = { ...env };
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});

describe('IoTDeadLetters: dono pelo mapeamento de dispositivos', () => {
  test('acha o dono por e-mail ou id configurado e ignora configuração inválida', async () => {
    const _id = new mongoose.Types.ObjectId();
    await User.collection.insertOne({ _id, nome: 'Ana', email: 'ana@ceos.test', senha: 'x', ativo: true });
    process.env.CEOS_DEVICE_OWNERS = JSON.stringify({
      'por-email': 'ANA@ceos.test', 'por-id': String(_id), 'sem-texto': 7, torto: 'nada',
    });
    for (const [deviceId, dono] of [['por-email', String(_id)], ['por-id', String(_id)], ['sem-texto', ''], ['torto', ''], ['ausente', '']]) {
      const { key } = await deadLetters.record(falha(deviceId));
      expect(await donoDe(key)).toBe(dono);
    }
    process.env.CEOS_DEVICE_OWNERS = '{quebrado';
    expect((await deadLetters.record(falha('outro'))).duplicate).toBe(false);
  });

  test('corrida de gravação vira duplicata; outros erros sobem', async () => {
    jest.spyOn(DeadLetter, 'updateOne').mockRejectedValueOnce(Object.assign(new Error('dup'), { code: 11000 }));
    await expect(deadLetters.record(falha('a'))).resolves.toMatchObject({ duplicate: true });
    jest.spyOn(DeadLetter, 'updateOne').mockRejectedValueOnce(new Error('indisponível'));
    await expect(deadLetters.record(falha('b'))).rejects.toThrow('indisponível');
  });
});

test('falha no despacho sob demanda não derruba a consulta', async () => {
  process.env.CEOS_IOT_DISPATCH_MODE = 'inline';
  const platform = new IoTPlatform();
  jest.spyOn(platform, 'dispatch').mockRejectedValueOnce(new Error('fora do ar'));
  const log = jest.spyOn(console, 'error').mockImplementation(() => {});
  await expect(platform.dispatchInline({ userId: String(new mongoose.Types.ObjectId()) })).resolves.toBeUndefined();
  expect(log).toHaveBeenCalledWith(expect.stringContaining('despacho'));
});

test('registro de falha sem corpo é recusado', async () => {
  process.env.CEOS_SERVICE_KEY = randomBytes(32).toString('hex');
  const app = express();
  app.use('/iot', require('../src/interfaces/routes/IoTPlatformRoutes').router);
  app.use((err, _req, res, _next) => res.status(err.statusCode || 500).end());
  await request(app).post('/iot/internal/dead-letters').set('x-ceos-service-key', process.env.CEOS_SERVICE_KEY).expect(400);
});

test('Blob da Vercel usa o SDK por padrão e só lê a lista fixa', async () => {
  await expect(createSiteAssets({ provider: 'vercel-blob' })('segredo.txt')).resolves.toBeNull();
});

test('na Vercel, configuração incompleta falha a função sem encerrar o processo', () => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
  process.env.VERCEL = '1';
  process.env.NODE_ENV = 'production';
  delete process.env.JWT_SECRET;
  jest.isolateModules(() => {
    expect(() => require('../src/config/environment')).toThrow('Configuração de ambiente inválida');
  });
});

test('limpeza do conteúdo: listas, profundidade, texto ilegível e padrões', async () => {
  const { sanitize } = require('../src/application/use_cases/IoTDeadLetters');
  let fundo = 'x';
  for (let i = 0; i < 15; i += 1) fundo = [fundo];
  expect(JSON.stringify(sanitize(fundo))).toContain('[omitido]');
  expect(sanitize(['{quebrado', '"solto"', 1, null, 'senha: x'])).toEqual(['{quebrado', '"solto"', 1, null, '[redigido]']);
  delete process.env.CEOS_DEVICE_OWNERS;
  await expect(deadLetters.record({ ...falha('sem-mapa'), eventId: 'evento-sem-recibo' })).resolves.toMatchObject({ duplicate: false });
  await expect(deadLetters.record({ source: 'fila', errorCode: 'X', attempts: 1, payload: null })).resolves.toMatchObject({ duplicate: false });
  await expect(new IoTPlatform().dispatchInline()).resolves.toBeUndefined();
});

test('o recibo de ingestão define o dono da falha', async () => {
  const { Ingress } = require('../src/domain/entities/IoTPlatform');
  const ownerId = new mongoose.Types.ObjectId();
  jest.spyOn(Ingress, 'findOne').mockReturnValueOnce({ select: () => Promise.resolve({ ownerId }) });
  const { key } = await deadLetters.record({ ...falha('com-recibo'), eventId: 'evento-com-recibo' });
  expect(await donoDe(key)).toBe(String(ownerId));
});

test('serverless: DNS próprio só quando configurado; produção recusa banco de teste sem encerrar', async () => {
  const close = jest.fn();
  Object.assign(process.env, {
    VERCEL: '1', NODE_ENV: 'production', PORT: '8081', JWT_SECRET: 'x'.repeat(32),
    MONGO_URI: 'mongodb+srv://exemplo.invalid/', MONGODB_DATABASE: 'ceos_prod',
  });
  delete process.env.MONGODB_DNS_SERVER;
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
  let setServers;
  let promessa;
  jest.isolateModules(() => {
    const isolado = require('mongoose');
    jest.spyOn(isolado, 'connect').mockResolvedValue();
    Object.defineProperty(isolado, 'connection', { value: { db: { databaseName: 'ceos_test_x' }, close } });
    setServers = jest.spyOn(require('node:dns'), 'setServers').mockImplementation(() => {});
    promessa = require('../src/config/database').connectDatabase();
  });
  await expect(promessa).rejects.toThrow('Produção não pode usar banco de testes');
  expect(close).toHaveBeenCalled();
  expect(setServers).not.toHaveBeenCalled();
});
