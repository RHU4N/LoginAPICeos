// Configuração por ambiente e utilitários de infraestrutura (sem banco hospedado).
const jwt = require('jsonwebtoken');

const ORIGINAL_ENV = { ...process.env };

function loadFresh(path, env = {}) {
  process.env = { ...ORIGINAL_ENV, ...env };
  for (const [k, v] of Object.entries(env)) if (v === undefined) delete process.env[k];
  let mod;
  jest.isolateModules(() => { mod = require(path); });
  return mod;
}

beforeEach(() => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  jest.restoreAllMocks();
  process.env = { ...ORIGINAL_ENV };
});

describe('environment', () => {
  test('produção sem variáveis obrigatórias encerra o processo', () => {
    const exit = jest.spyOn(process, 'exit').mockImplementation(() => {});
    loadFresh('../src/config/environment', { NODE_ENV: 'production', MONGO_URI: undefined, PORT: undefined });
    expect(exit).toHaveBeenCalledWith(1);
  });

  test('produção com banco de testes encerra o processo', () => {
    const exit = jest.spyOn(process, 'exit').mockImplementation(() => {});
    loadFresh('../src/config/environment', {
      NODE_ENV: 'production', PORT: '1', MONGO_URI: 'mongodb://x', MONGODB_DATABASE: 'ceos_test', JWT_SECRET: 'x'.repeat(40),
    });
    expect(exit).toHaveBeenCalledWith(1);
  });

  test('padrões de desenvolvimento e produção', () => {
    const dev = loadFresh('../src/config/environment', { NODE_ENV: undefined, ENABLE_SWAGGER: undefined, LOG_LEVEL: undefined, MONGODB_DATABASE: undefined });
    expect(dev).toMatchObject({ MONGODB_DATABASE: 'ceos_dev', NODE_ENV: 'development', ENABLE_SWAGGER: true, LOG_LEVEL: 'debug', COOKIE_SAME_SITE: 'strict' });
    expect(dev.isTest()).toBe(false);
    expect(console.warn).toHaveBeenCalled();
    const prod = loadFresh('../src/config/environment', {
      NODE_ENV: 'production', PORT: '1', MONGO_URI: 'mongodb://x', MONGODB_DATABASE: 'ceos', JWT_SECRET: 'x'.repeat(40),
      ENABLE_SWAGGER: 'true', LOG_LEVEL: undefined,
    });
    expect(prod).toMatchObject({ COOKIE_SAME_SITE: 'none', ENABLE_SWAGGER: true, LOG_LEVEL: 'info' });
  });
});

describe('auth config', () => {
  test('produção recusa segredo fraco e não libera origens locais', () => {
    const prod = { NODE_ENV: 'production', PORT: '1', MONGO_URI: 'mongodb://x', MONGODB_DATABASE: 'ceos', CORS_ORIGINS: 'nao-url,https://ok.example' };
    const weak = loadFresh('../src/config/auth', { ...prod, JWT_SECRET: 'curto' });
    expect(() => weak.jwt.validateSecret()).toThrow('não é seguro');
    expect(weak.isCorsOriginAllowed('http://127.0.0.1:3001')).toBe(false);
    expect(weak.isCorsOriginAllowed('https://ok.example')).toBe(true);
    const fallback = loadFresh('../src/config/auth', { ...prod, JWT_SECRET: 'dev_secret_change_in_prod' });
    expect(() => fallback.jwt.validateSecret()).toThrow('não é seguro');
    const strong = loadFresh('../src/config/auth', { ...prod, JWT_SECRET: 'x'.repeat(40) });
    expect(() => strong.jwt.validateSecret()).not.toThrow();
    expect(strong.password.getRequirements()).toMatch(/caracteres/);
  });
});

describe('database', () => {
  const mongoose = require('mongoose');

  test('exige MONGO_URI e repassa erro fora de produção', async () => {
    const db = loadFresh('../src/config/database', { NODE_ENV: 'test', MONGO_URI: undefined });
    await expect(db.connectDatabase()).rejects.toThrow('MONGO_URI');
  });

  function withMongoose(env, connected = { databaseName: 'ceos' }) {
    let db;
    let mg;
    process.env = { ...ORIGINAL_ENV, ...env };
    jest.isolateModules(() => {
      mg = require('mongoose');
      jest.spyOn(mg, 'connect').mockResolvedValue(mg);
      jest.spyOn(mg, 'disconnect').mockResolvedValue();
      Object.defineProperty(mg.connection, 'db', { configurable: true, get: () => connected });
      jest.spyOn(mg.connection, 'close').mockResolvedValue();
      db = require('../src/config/database');
    });
    return { db, mg };
  }

  test('conecta usando DNS próprio para mongodb+srv', async () => {
    const dns = require('node:dns');
    const setServers = jest.spyOn(dns, 'setServers').mockImplementation(() => {});
    const { db } = withMongoose({ NODE_ENV: 'test', MONGO_URI: 'mongodb+srv://cluster.example', MONGODB_DNS_SERVER: undefined });
    await expect(db.connectDatabase()).resolves.toBeDefined();
    expect(setServers).toHaveBeenCalledWith(['1.1.1.1']);
    process.env.MONGODB_DNS_SERVER = '8.8.8.8';
    await db.connectDatabase();
    expect(setServers).toHaveBeenLastCalledWith(['8.8.8.8']);
  });

  test('produção aborta ao conectar em banco de testes ou falhar', async () => {
    const exit = jest.spyOn(process, 'exit').mockImplementation(() => {});
    const prod = { NODE_ENV: 'production', PORT: '1', MONGO_URI: 'mongodb://x', MONGODB_DATABASE: 'ceos', JWT_SECRET: 'x'.repeat(40) };
    const { db } = withMongoose(prod, { databaseName: 'ceos_test' });
    await db.connectDatabase();
    expect(exit).toHaveBeenCalledWith(1);
    exit.mockClear();
    const ok = withMongoose(prod, { databaseName: 'ceos' });
    await ok.db.connectDatabase();
    expect(exit).not.toHaveBeenCalled();
    ok.mg.connect.mockRejectedValueOnce(new Error('down'));
    await expect(ok.db.connectDatabase()).rejects.toThrow('down');
    expect(exit).toHaveBeenCalledWith(1);
  });

  test('disconnect e clearDatabase', async () => {
    const { db, mg } = withMongoose({ NODE_ENV: 'test' });
    await expect(db.disconnectDatabase()).resolves.toBeUndefined();
    mg.disconnect.mockRejectedValueOnce(new Error('falha'));
    await expect(db.disconnectDatabase()).rejects.toThrow('falha');
    const deleteMany = jest.fn().mockResolvedValue();
    Object.defineProperty(mg.connection, 'collections', { configurable: true, value: { a: { deleteMany } } });
    await db.clearDatabase();
    expect(deleteMany).toHaveBeenCalledWith({});
    deleteMany.mockRejectedValueOnce(new Error('x'));
    await expect(db.clearDatabase()).rejects.toThrow('x');
    const dev = withMongoose({ NODE_ENV: 'development' });
    await expect(dev.db.clearDatabase()).rejects.toThrow('só pode ser chamado');
    expect(mongoose).toBeDefined();
  });

  test('db.js legado conecta fora de testes e encerra se falhar', async () => {
    const exit = jest.spyOn(process, 'exit').mockImplementation(() => {});
    let connection;
    process.env = { ...ORIGINAL_ENV, NODE_ENV: 'development', MONGO_URI: '' };
    jest.isolateModules(() => { connection = require('../src/infrastructure/db/db'); });
    await new Promise((r) => setImmediate(r));
    expect(connection).toBeDefined();
    expect(exit).toHaveBeenCalledWith(1);
    exit.mockClear();
    process.env.NODE_ENV = 'test';
    jest.isolateModules(() => { require('../src/infrastructure/db/db'); });
    await new Promise((r) => setImmediate(r));
    expect(exit).not.toHaveBeenCalled();
  });
});

describe('trustProxy', () => {
  test('Azure sem WEBSITE_HOSTNAME não confia no proxy', () => {
    const trust = require('../src/config/trustProxy');
    expect(trust({ WEBSITE_SITE_NAME: 'a', WEBSITE_INSTANCE_ID: 'b' })).toBe(false);
  });
});

describe('ErrorHandler', () => {
  const { toErrorResponse } = require('../src/infrastructure/middleware/ErrorHandler');
  const errorHandler = require('../src/infrastructure/middleware/ErrorHandler');
  const environment = require('../src/config/environment');
  const res = () => { const r = { headersSent: false }; r.status = jest.fn(() => r); r.json = jest.fn(() => r); return r; };

  test('casos de conversão', () => {
    const syntax = Object.assign(new SyntaxError('x'), { status: 400, body: '{' });
    expect(toErrorResponse(syntax)[0]).toBe(400);
    expect(toErrorResponse(Object.assign(new SyntaxError('x'), { status: 500 }))[0]).toBe(500);
    expect(toErrorResponse({ code: 11000 })[1].error.message).toBe('Registro duplicado.');
    expect(toErrorResponse({ code: 11000, keyPattern: { email: 1 } })[1].error.message).toMatch('email');
    expect(toErrorResponse({ statusCode: 418 })[1].error.message).toBe('Não foi possível concluir a solicitação.');
  });

  test('log de erro 500 em desenvolvimento e em produção', () => {
    const handler = errorHandler.errorHandler || errorHandler;
    jest.spyOn(environment, 'isDevelopment').mockReturnValue(true);
    handler(new Error('a'), { originalUrl: '/x' }, res(), jest.fn());
    expect(console.error).toHaveBeenCalledWith('❌ Erro:', expect.any(Error));
    environment.isDevelopment.mockReturnValue(false);
    handler(null, { originalUrl: '/x' }, res(), jest.fn());
    expect(console.error).toHaveBeenLastCalledWith('❌ Error: ');
  });
});

describe('AuthMiddleware', () => {
  const authConfig = require('../src/config/auth');
  const User = require('../src/domain/entities/User');
  const authMiddleware = require('../src/infrastructure/middleware/AuthMiddleware');
  const mw = authMiddleware.authMiddleware || authMiddleware;
  const res = () => { const r = {}; r.status = jest.fn(() => r); r.json = jest.fn(() => r); return r; };
  const sign = (payload, opts = {}) => jwt.sign({ tokenType: 'access', ...payload }, authConfig.jwt.secret, { issuer: 'ceos-api', ...opts });

  test('formato inválido, expirado, inválido e CastError', async () => {
    let r = res();
    await mw({ headers: { authorization: 'Token abc' } }, r, jest.fn());
    expect(r.json.mock.calls[0][0].error.code).toBe('INVALID_TOKEN_FORMAT');
    r = res();
    await mw({ headers: { authorization: `Bearer ${sign({ id: 'x' }, { expiresIn: -10 })}` } }, r, jest.fn());
    expect(r.json.mock.calls[0][0].error.code).toBe('TOKEN_EXPIRED');
    r = res();
    await mw({ headers: { authorization: 'Bearer lixo' } }, r, jest.fn());
    expect(r.json.mock.calls[0][0].error.code).toBe('INVALID_TOKEN');
    jest.spyOn(User, 'findById').mockReturnValue({ select: () => Promise.reject(Object.assign(new Error('c'), { name: 'CastError' })) });
    r = res();
    await mw({ headers: { authorization: `Bearer ${sign({ id: 'x' })}` } }, r, jest.fn());
    expect(r.json.mock.calls[0][0].error.code).toBe('INVALID_TOKEN');
  });
});

describe('AppError', () => {
  test('mensagens padrão', () => {
    const E = require('../src/errors/AppError');
    expect(new E.ValidationError().message).toBe('Dados inválidos');
    expect(new E.AuthenticationError().errorCode).toBe('INVALID_CREDENTIALS');
    expect(new E.TokenExpiredError().errorCode).toBe('TOKEN_EXPIRED');
    expect(new E.ForbiddenError().statusCode).toBe(403);
    expect(new E.InsufficientPermissionsError().statusCode).toBe(403);
    expect(new E.ConflictError().errorCode).toBe('CONFLICT');
    expect(new E.NotFoundError().message).toMatch('Recurso');
    expect(new E.InternalServerError().statusCode).toBe(500);
  });
});

describe('providers', () => {
  const BcryptPasswordHasher = require('../src/infrastructure/providers/BcryptPasswordHasher');
  const JwtTokenProvider = require('../src/infrastructure/providers/JwtTokenProvider');
  const bcrypt = require('bcrypt');

  test('BcryptPasswordHasher', async () => {
    const h = new BcryptPasswordHasher();
    await expect(h.hash('')).rejects.toThrow('Senha inválida');
    await expect(h.hash(5)).rejects.toThrow('Senha inválida');
    jest.spyOn(bcrypt, 'hash').mockRejectedValueOnce(new Error('x'));
    await expect(h.hash('frase segura')).rejects.toThrow('Erro ao hashear senha: x');
    await expect(h.compare('', 'h')).resolves.toBe(false);
    await expect(h.compare('a', '')).resolves.toBe(false);
    jest.spyOn(bcrypt, 'compare').mockRejectedValueOnce(new Error('y'));
    await expect(h.compare('a', 'h')).rejects.toThrow('Erro ao comparar senhas: y');
    expect(h.getRequirements()).toMatch(/caracteres/);
  });

  test('JwtTokenProvider expirado e decode', () => {
    const p = new JwtTokenProvider();
    const authConfig = require('../src/config/auth');
    const expired = (tokenType) => jwt.sign({ tokenType }, authConfig.jwt.secret, { issuer: 'ceos-api', expiresIn: -10 });
    expect(() => p.verifyAccessToken(expired('access'))).toThrow(require('../src/errors/AppError').TokenExpiredError);
    expect(() => p.verifyRefreshToken(expired('refresh'))).toThrow(require('../src/errors/AppError').TokenExpiredError);
    expect(p.decode(jwt.sign({ a: 1 }, 's'))).toMatchObject({ a: 1 });
  });
});

describe('SiteAssets', () => {
  test('valida configuração e cria cliente gerenciado', () => {
    let createSiteAssets;
    const getContainerClient = jest.fn(() => ({}));
    jest.isolateModules(() => {
      jest.doMock('@azure/storage-blob', () => ({ BlobServiceClient: jest.fn(() => ({ getContainerClient })) }));
      jest.doMock('@azure/identity', () => ({ ManagedIdentityCredential: jest.fn() }));
      ({ createSiteAssets } = require('../src/infrastructure/storage/SiteAssets'));
    });
    expect(() => createSiteAssets({ account: 'INVALIDO!' })).toThrow('Invalid site asset storage configuration');
    expect(() => createSiteAssets({ account: 'conta123', container: '-x' })).toThrow('Invalid site asset storage configuration');
    expect(typeof createSiteAssets({ account: 'conta123', container: 'ceos-files' })).toBe('function');
    expect(getContainerClient).toHaveBeenCalledWith('ceos-files');
  });
});
