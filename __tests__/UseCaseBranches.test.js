// Ramos dos casos de uso com repositórios/serviços falsos (sem banco).
jest.mock('../src/infrastructure/middleware/BruteForceMiddleware', () => ({
  reserveLoginAttempt: jest.fn(() => true),
  releaseLoginAttempt: jest.fn(),
  resetAttempts: jest.fn(),
  reserveSharedLoginAttempt: jest.fn(async () => 0),
  releaseSharedLoginAttempt: jest.fn(async () => {}),
  resetSharedLoginAttempts: jest.fn(async () => {}),
}));

const brute = require('../src/infrastructure/middleware/BruteForceMiddleware');
const UserUseCases = require('../src/application/use_cases/UserUseCases');
const ChangePasswordUseCase = require('../src/application/use_cases/ChangePasswordUseCase');
const RefreshTokenUseCase = require('../src/application/use_cases/RefreshTokenUseCase');
const LoginUseCase = require('../src/application/use_cases/LoginUseCase');
const CustomFunctionUseCases = require('../src/application/use_cases/CustomFunctionUseCases');
const FavoriteUseCases = require('../src/application/use_cases/FavoriteUseCases');
const UserRepository = require('../src/domain/repositories/UserRepository');
const { UserErrors, UserNotFoundError, MissingFieldsError } = require('../src/application/errors/UserErrors');
const AuthErrors = require('../src/application/errors/AuthErrors');
const { TokenExpiredError, InvalidTokenError } = require('../src/errors/AppError');

const repo = (over = {}) => ({
  findAll: jest.fn(async () => ['u']),
  findByEmail: jest.fn(async () => null),
  findById: jest.fn(async () => ({ id: '1', email: 'a@b.com' })),
  findByIdWithPassword: jest.fn(async () => ({ id: '1' })),
  create: jest.fn(async (d) => d),
  update: jest.fn(async (id, d) => d),
  delete: jest.fn(async () => true),
  addHistorico: jest.fn(async () => 'h'),
  getHistorico: jest.fn(async () => []),
  clearHistorico: jest.fn(async () => []),
  deleteHistoricoItem: jest.fn(async () => []),
  ...over,
});
const hasher = (over = {}) => ({ isStrong: () => true, getRequirements: () => 'req', hash: async () => 'hash', compare: async () => true, ...over });

describe('UserUseCases', () => {
  test('consultas exigem identificadores', async () => {
    const uc = new UserUseCases(repo(), hasher());
    await expect(uc.getAllUsers()).resolves.toEqual(['u']);
    await expect(uc.getUserByEmail()).rejects.toThrow('Email é obrigatório');
    await expect(uc.getUserById()).rejects.toThrow('ID é obrigatório');
    await expect(new UserUseCases(repo({ findById: async () => null })).getUserById('x')).rejects.toBeInstanceOf(UserNotFoundError);
    await expect(uc.getUserByIdWithPassword()).rejects.toThrow('ID é obrigatório');
    await expect(uc.deleteUser()).rejects.toThrow('ID é obrigatório');
    await expect(uc.deleteUser('1')).resolves.toBe(true);
  });

  test('registerUser', async () => {
    const uc = new UserUseCases(repo(), hasher());
    await expect(uc.registerUser({})).rejects.toBeInstanceOf(MissingFieldsError);
    await expect(new UserUseCases(repo({ findByEmail: async () => ({}) }), hasher()).registerUser({ nome: 'a', email: 'e', senha: 's' })).rejects.toThrow();
    await expect(new UserUseCases(repo(), hasher({ isStrong: () => false })).registerUser({ nome: 'a', email: 'e', senha: 's' })).rejects.toThrow('Senha fraca. Requisitos: req');
    await expect(uc.registerUser({ nome: 'a', email: ' E@X.COM ', senha: 's', telefone: '1', assinante: true }))
      .resolves.toMatchObject({ email: 'e@x.com', telefone: '1', assinante: true });
    const semTelefone = await uc.registerUser({ nome: 'a', email: 'e@x.com', senha: 's' });
    expect(semTelefone).not.toHaveProperty('telefone');
    expect(semTelefone.assinante).toBe(false);
  });

  test('updateUser ignora campos sensíveis e checa e-mail duplicado', async () => {
    const r = repo();
    const uc = new UserUseCases(r, hasher());
    await expect(uc.updateUser()).rejects.toThrow('ID é obrigatório');
    const updated = await uc.updateUser('1', { nome: 'n', senhaHash: 'x', role: 'ADMIN', email: 'a@b.com' });
    expect(updated).not.toHaveProperty('senhaHash');
    expect(updated).not.toHaveProperty('role');
    await uc.updateUser('1', { email: 'novo@b.com' });
    expect(r.findByEmail).toHaveBeenCalledWith('novo@b.com');
    await expect(new UserUseCases(repo({ findByEmail: async () => ({}) })).updateUser('1', { email: 'outro@b.com' })).rejects.toThrow();
  });

  test('histórico', async () => {
    const uc = new UserUseCases(repo(), hasher());
    await expect(uc.addHistorico()).rejects.toThrow('obrigatórios');
    await expect(uc.addHistorico('u')).rejects.toThrow('obrigatórios');
    await expect(uc.addHistorico('u', {})).resolves.toBe('h');
    await expect(uc.getHistorico()).rejects.toThrow('userId é obrigatório');
    await expect(uc.getHistorico('u')).resolves.toEqual([]);
    await expect(uc.clearHistorico()).rejects.toThrow('userId é obrigatório');
    await expect(uc.clearHistorico('u')).resolves.toEqual([]);
    await expect(uc.deleteHistoricoItem('u')).rejects.toThrow('historicoId são obrigatórios');
    await expect(uc.deleteHistoricoItem()).rejects.toThrow('historicoId são obrigatórios');
    await expect(uc.deleteHistoricoItem('u', 'h')).resolves.toEqual([]);
  });

  test('UserRepository abstrato', async () => {
    const base = new UserRepository();
    for (const m of ['findAll', 'findById', 'findByIdWithPassword', 'findByEmail', 'create', 'update', 'delete', 'addHistorico', 'getHistorico', 'clearHistorico', 'deleteHistoricoItem']) {
      await expect(base[m]()).rejects.toThrow('Not implemented');
    }
  });
});

describe('erros de domínio', () => {
  test('UserErrors e AuthErrors', () => {
    expect(new UserErrors('m').statusCode).toBe(400);
    expect(new UserNotFoundError().message).toBe('Usuário não encontrado');
    expect(new MissingFieldsError().statusCode).toBe(400);
    expect(new AuthErrors.AuthError('m').statusCode).toBe(401);
    expect(new AuthErrors.MissingCredentialsError().statusCode).toBe(400);
  });
});

describe('ChangePasswordUseCase', () => {
  const user = () => ({ senhaHash: 'h', save: jest.fn() });

  test('fluxos de erro e sucesso', async () => {
    const users = { getUserByIdWithPassword: jest.fn(async () => user()) };
    await expect(new ChangePasswordUseCase(users, hasher()).execute()).rejects.toThrow('Todos os campos');
    await expect(new ChangePasswordUseCase({ getUserByIdWithPassword: async () => null }, hasher()).execute('u', 'a', 'b')).rejects.toThrow('Usuário');
    const compare = jest.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    await expect(new ChangePasswordUseCase(users, hasher({ compare, isStrong: () => false })).execute('u', 'a', 'b')).rejects.toThrow('Nova senha fraca');
    const u = user();
    const ok = new ChangePasswordUseCase({ getUserByIdWithPassword: async () => u }, hasher({ compare: jest.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false) }));
    await expect(ok.execute('u', 'a', 'b')).resolves.toEqual({ message: 'Senha alterada com sucesso' });
    expect(u).toMatchObject({ senhaHash: 'hash', tokenVersion: 1 });
    const u2 = { ...user(), tokenVersion: 4 };
    await new ChangePasswordUseCase({ getUserByIdWithPassword: async () => u2 }, hasher({ compare: jest.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false) })).execute('u', 'a', 'b');
    expect(u2.tokenVersion).toBe(5);
  });
});

describe('RefreshTokenUseCase', () => {
  const tokens = (decoded) => ({ verifyRefreshToken: () => decoded, generateTokenPair: jest.fn(() => ({ accessToken: 'a', refreshToken: 'r' })) });

  test('valida token, usuário e versão', async () => {
    await expect(new RefreshTokenUseCase({}, {}).execute()).rejects.toThrow('obrigatório');
    const inativo = { getUserByIdWithPassword: async () => ({ ativo: false }) };
    await expect(new RefreshTokenUseCase(inativo, tokens({ id: '1' })).execute('t')).rejects.toBeInstanceOf(InvalidTokenError);
    const versao = { getUserByIdWithPassword: async () => ({ tokenVersion: 2 }) };
    await expect(new RefreshTokenUseCase(versao, tokens({ id: '1', tokenVersion: 1 })).execute('t')).rejects.toBeInstanceOf(InvalidTokenError);
    const expired = { verifyRefreshToken: () => { throw new TokenExpiredError(); } };
    await expect(new RefreshTokenUseCase({}, expired).execute('t')).rejects.toBeInstanceOf(TokenExpiredError);
  });

  test('gira a versão e usa papel padrão', async () => {
    const user = { _id: 'u1', email: 'e', save: jest.fn() };
    const provider = tokens({ id: 'u1' });
    const result = await new RefreshTokenUseCase({ getUserByIdWithPassword: async () => user }, provider).execute('t');
    expect(result).toMatchObject({ accessToken: 'a', expiresIn: '15m' });
    expect(provider.generateTokenPair).toHaveBeenCalledWith('u1', 'e', 1, 'USER');
    const admin = { _id: 'u2', email: 'e', tokenVersion: 3, role: 'ADMIN', save: jest.fn() };
    const p2 = tokens({ id: 'u2', tokenVersion: 3 });
    await new RefreshTokenUseCase({ getUserByIdWithPassword: async () => admin }, p2).execute('t');
    expect(p2.generateTokenPair).toHaveBeenCalledWith('u2', 'e', 4, 'ADMIN');
  });
});

describe('LoginUseCase', () => {
  afterEach(() => jest.clearAllMocks());

  test('bloqueio compartilhado devolve 429', async () => {
    brute.reserveSharedLoginAttempt.mockResolvedValueOnce(3);
    await expect(new LoginUseCase({}, {}, {}).execute('a@b', 'pw')).rejects.toMatchObject({ statusCode: 429, errorCode: 'BRUTE_FORCE_LOCKED' });
  });

  test('erro que não é de credencial libera a reserva', async () => {
    const uc = new LoginUseCase({ getUserByEmail: async () => { throw new Error('db'); } }, hasher(), {});
    await expect(uc.execute('a@b', 'pw')).rejects.toThrow('db');
    expect(brute.releaseLoginAttempt).toHaveBeenCalledWith('a@b');
    expect(brute.releaseSharedLoginAttempt).toHaveBeenCalledWith('a@b');
  });

  test('dummyHash é refeito depois de falhar', async () => {
    const hash = jest.fn().mockRejectedValueOnce(new Error('bcrypt')).mockResolvedValue('dummy');
    const uc = new LoginUseCase({ getUserByEmail: async () => null }, { hash, compare: async () => false }, {});
    await expect(uc.execute('a@b', 'pw')).rejects.toThrow('bcrypt');
    await expect(uc.execute('a@b', 'pw')).rejects.toBeInstanceOf(AuthErrors.UserNotFoundError);
    expect(hash).toHaveBeenCalledTimes(2);
  });

  test('adaptador sem documento Mongoose usa generate', async () => {
    const user = { _id: 'u1', senhaHash: 'h', ativo: true };
    const generate = jest.fn(() => 'token');
    await expect(new LoginUseCase({ getUserByEmail: async () => user }, hasher(), { generate }).execute('a@b', 'pw')).resolves.toBe('token');
  });

  test('id do usuário cai para o próprio _id quando toString é vazio', async () => {
    const _id = { toString: () => '' };
    const user = { _id, senhaHash: 'h', ativo: true, save: jest.fn() };
    const provider = { generateTokenPair: () => ({ accessToken: 'a', refreshToken: 'r' }) };
    const ok = await new LoginUseCase({ getUserByEmail: async () => user }, hasher(), provider).execute('a@b', 'pw');
    expect(ok.user.id).toBe(_id);
  });
});

describe('CustomFunctionUseCases', () => {
  const item = { _id: 'f1', nome: 'Dobro', categoria: 'matematica', formula: '2*x', parametros: [{ nome: 'x' }], usos: 2 };

  test('update mantém fórmula atual quando só parâmetros mudam', async () => {
    const repository = { findOwned: async () => item, updateOwned: jest.fn(async (id, u, data) => data) };
    const uc = new CustomFunctionUseCases(repository);
    await expect(uc.update('u', 'f1', { parametros: [{ nome: 'x' }] })).resolves.toEqual({ parametros: [{ nome: 'x' }] });
  });

  test('validateFormula recusa payload inválido e usa parâmetros padrão', () => {
    const uc = new CustomFunctionUseCases({});
    expect(() => uc.validateFormula(null)).toThrow('Dados inválidos');
    expect(() => uc.validateFormula([])).toThrow('Dados inválidos');
    expect(() => uc.validateFormula('x')).toThrow('Dados inválidos');
    expect(uc.validateFormula({ formula: '1+1' })).toBeDefined();
    expect(() => uc.validateFormula()).toThrow();
  });

  test('execute com valores padrão, sem parâmetros, sem incrementUsage e com id', async () => {
    const semParametros = { id: 'f2', nome: 'Um', categoria: 'outro', formula: '1+1' };
    const uc = new CustomFunctionUseCases({ findOwned: async () => semParametros });
    await expect(uc.execute('u', 'f2')).resolves.toMatchObject({ id: 'f2', usos: 1, resultado: 2 });
    const uc2 = new CustomFunctionUseCases({ findOwned: async () => item, incrementUsage: async () => ({}) });
    await expect(uc2.execute('u', 'f1', { x: 3 })).resolves.toMatchObject({ id: 'f1', usos: 3, resultado: 6 });
  });
});

describe('FavoriteUseCases', () => {
  test('propaga erro que não é duplicidade', async () => {
    const uc = new FavoriteUseCases({ create: async () => { throw new Error('db'); } });
    await expect(uc.create('u', {})).rejects.toThrow('db');
  });
});
