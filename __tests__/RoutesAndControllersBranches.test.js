// Controllers e rotas: caminhos de erro (next), variações de corpo e middlewares de autorização.
// Sem banco: casos de uso falsos e métodos de controller substituídos por spies.
const express = require('express');
const request = require('supertest');

const res = () => {
  const r = {};
  r.status = jest.fn(() => r);
  r.json = jest.fn(() => r);
  r.send = jest.fn(() => r);
  r.set = jest.fn(() => r);
  r.cookie = jest.fn(() => r);
  r.clearCookie = jest.fn(() => r);
  r.sendStatus = jest.fn(() => r);
  r.type = jest.fn(() => r);
  return r;
};
const boom = () => Promise.reject(new Error('falhou'));
const handlerOf = (router, method, path) => {
  const layer = router.stack.find((l) => l.route && l.route.path === path && l.route.methods[method]);
  return layer.route.stack.map((s) => s.handle);
};

afterEach(() => jest.restoreAllMocks());

describe('controllers repassam erros ao ErrorHandler', () => {
  test('CustomFunctionController', async () => {
    const Controller = require('../src/interfaces/controllers/CustomFunctionController');
    const uc = { validateFormula: jest.fn(() => ({ valida: true })), list: boom, get: boom, execute: jest.fn(async () => ({ resultado: 1 })) };
    const c = new Controller(uc);
    const next = jest.fn();
    await c.validateFormula({}, res(), next);
    expect(uc.validateFormula).toHaveBeenCalledWith({});
    await c.list({ userId: 'u' }, res(), next);
    await c.get({ userId: 'u', params: { id: 'f' } }, res(), next);
    expect(next).toHaveBeenCalledTimes(2);
    await c.execute({ userId: 'u', params: { id: 'f' }, body: { x: 1 } }, res(), next);
    expect(uc.execute).toHaveBeenLastCalledWith('u', 'f', { x: 1 });
    await c.execute({ userId: 'u', params: { id: 'f' }, body: [1] }, res(), next);
    expect(uc.execute).toHaveBeenLastCalledWith('u', 'f', [1]);
    await c.execute({ userId: 'u', params: { id: 'f' }, body: null }, res(), next);
    expect(uc.execute).toHaveBeenLastCalledWith('u', 'f', null);
    await c.execute({ userId: 'u', params: { id: 'f' } }, res(), next);
    expect(uc.execute).toHaveBeenLastCalledWith('u', 'f', {});
  });

  test('FavoriteController, IoTController e UserController', async () => {
    const next = jest.fn();
    const Fav = require('../src/interfaces/controllers/FavoriteController');
    await new Fav({ list: boom }).list({ userId: 'u' }, res(), next);
    const IoT = require('../src/interfaces/controllers/IoTController');
    const iot = new IoT({ readiness: boom, create: boom, list: boom, get: boom });
    await iot.readiness({}, res(), next);
    await iot.create({ userId: 'u', body: { deviceId: 'd', sensorId: 's', sensorTipo: 't', valor: 1, unidade: 'C', timestamp: '2026' } }, res(), next);
    await iot.list({ userId: 'u', query: {} }, res(), next);
    await iot.get({ userId: 'u', params: { id: 'm' } }, res(), next);
    const okIoT = new IoT({ create: async (u, d) => ({ _id: 'm1', ...d }), list: async () => ({ items: [{ _id: 'm1' }], total: 1 }), get: async () => ({ _id: 'm1' }) });
    await okIoT.create({ userId: 'u', body: { deviceId: 'd', sensorId: 's', sensorTipo: 't', valor: 1, unidade: 'C', timestamp: '2026' } }, res(), next);
    await okIoT.list({ userId: 'u', query: { page: '1', limit: '10' } }, res(), next);
    await okIoT.get({ userId: 'u', params: { id: 'm1' } }, res(), next);
    const User = require('../src/interfaces/controllers/UserController');
    const user = new User({ getAllUsers: boom, getUserById: boom, registerUser: boom, updateUser: boom, deleteUser: boom });
    await user.getAll({}, res(), next);
    await user.getById({ params: { id: 'x' } }, res(), next);
    await user.create({ body: { nome: 'Ana Souza', email: 'ana@ceos.test', senha: 'frase bem segura', confirmaSenha: 'frase bem segura' } }, res(), next);
    await user.update({ params: { id: 'x' }, body: {} }, res(), next);
    await user.delete({ params: { id: 'x' } }, res(), next);
    expect(next).toHaveBeenCalledTimes(10);
  });

  test('HistoricoController: validação, paginação, exclusão e confirmação', async () => {
    const Historico = require('../src/interfaces/controllers/HistoricoController');
    expect(new Historico().userRepository).toBeDefined();
    const repo = { addHistorico: boom, getHistorico: jest.fn(async () => [{ _id: 'h1' }, { _id: 'h2' }]), deleteHistoricoItem: jest.fn(async () => [{ _id: 'h2' }]), clearHistorico: boom };
    const c = new Historico(repo);
    const next = jest.fn();
    await c.add({ userId: 'u', body: { tipo: 't', valores: null, resultado: 1 } }, res(), next);
    expect(next.mock.calls[0][0].message).toMatch('obrigatórios');
    await c.add({ userId: 'u', body: { tipo: 't', valores: 'v', resultado: 1 } }, res(), next);
    repo.getHistorico.mockRejectedValueOnce(new Error('x'));
    await c.list({ userId: 'u', query: {} }, res(), next);
    await c.delete({ userId: 'u', params: {} }, res(), next);
    expect(next.mock.calls.at(-1)[0].message).toMatch('ID do histórico');
    const r = res();
    await c.delete({ userId: 'u', params: { id: 'h1' } }, r, next);
    expect(r.status).toHaveBeenCalledWith(200);
    repo.deleteHistoricoItem.mockRejectedValueOnce(new Error('x'));
    await c.delete({ userId: 'u', params: { id: 'h1' } }, res(), next);
    const unconfirmed = res();
    await c.clear({ userId: 'u', query: {} }, unconfirmed, next);
    expect(unconfirmed.status).toHaveBeenCalledWith(400);
    await c.clear({ userId: 'u', query: { confirmed: 'true' } }, res(), next);
    expect(next).toHaveBeenCalledTimes(6);
  });

  test('AuthController: refresh sem token, logout, troca de senha e /me', async () => {
    const Auth = require('../src/interfaces/controllers/AuthController');
    const users = { getUserByIdWithPassword: jest.fn(), getUserById: boom };
    const c = new Auth({}, { execute: jest.fn() }, { userUseCases: users, execute: boom });
    const next = jest.fn();
    await c.refresh({ cookies: {}, body: {} }, res(), next);
    expect(next.mock.calls[0][0].errorCode).toBe('MISSING_REFRESH_TOKEN');
    await c.refresh({ body: undefined }, res(), next);
    const save = jest.fn();
    users.getUserByIdWithPassword.mockResolvedValueOnce({ save });
    const r = res();
    await c.logout({ userId: 'u' }, r, next);
    expect(r.clearCookie).toHaveBeenCalledTimes(2);
    users.getUserByIdWithPassword.mockRejectedValueOnce(new Error('db'));
    await c.logout({ userId: 'u' }, res(), next);
    await c.changePassword({ userId: 'u', body: { senhaAtual: 'a', novaSenha: 'frase bem segura', confirmaNovaSenha: 'frase bem segura' } }, res(), next);
    await c.getMe({}, res(), next);
    expect(next.mock.calls.at(-1)[0].errorCode).toBe('NOT_AUTHENTICATED');
    await c.getMe({ userId: 'u' }, res(), next);
    expect(next).toHaveBeenCalledTimes(6);
  });
});

describe('rotas', () => {
  test('UserRoutes: admin e dono/admin', () => {
    const router = require('../src/interfaces/routes/UserRoutes');
    const Controller = require('../src/interfaces/controllers/UserController');
    for (const m of ['getAll', 'getById', 'update', 'delete']) jest.spyOn(Controller.prototype, m).mockImplementation(() => 'ok');
    const [, admin, list] = handlerOf(router, 'get', '/');
    const next = jest.fn();
    admin({ userRole: 'ADMIN' }, res(), next);
    admin({ userRole: 'USER' }, res(), next);
    expect(next.mock.calls[1][0].statusCode).toBe(403);
    list({}, res(), next);
    const [, ownerOrAdmin, getById] = handlerOf(router, 'get', '/:id');
    ownerOrAdmin({ userRole: 'ADMIN', params: { id: 'x' } }, res(), next);
    ownerOrAdmin({ userId: 'x', params: { id: 'x' } }, res(), next);
    ownerOrAdmin({ userId: 'y', params: { id: 'x' } }, res(), next);
    expect(next.mock.calls.at(-1)[0].statusCode).toBe(403);
    getById({}, res(), next);
    handlerOf(router, 'patch', '/:id').at(-1)({}, res(), next);
    handlerOf(router, 'delete', '/:id').at(-1)({}, res(), next);
    expect(Controller.prototype.delete).toHaveBeenCalled();
  });

  test('IoTRoutes, AuthRoutes e HistoricoRoutes delegam ao controller', () => {
    const IoTController = require('../src/interfaces/controllers/IoTController');
    jest.spyOn(IoTController.prototype, 'list').mockImplementation(() => 'ok');
    const iotRouter = require('../src/interfaces/routes/IoTRoutes');
    const byDevice = { params: { deviceId: 'd1' }, query: {} };
    handlerOf(iotRouter, 'get', '/devices/:deviceId/measurements').at(-1)(byDevice, res(), jest.fn());
    expect(byDevice.query.deviceId).toBe('d1');
    const bySensor = { params: { sensorId: 's1' }, query: {} };
    handlerOf(iotRouter, 'get', '/sensors/:sensorId/measurements').at(-1)(bySensor, res(), jest.fn());
    expect(bySensor.query.sensorId).toBe('s1');

    const AuthController = require('../src/interfaces/controllers/AuthController');
    for (const m of ['logout', 'changePassword']) jest.spyOn(AuthController.prototype, m).mockImplementation(() => 'ok');
    const authRouter = require('../src/interfaces/routes/AuthRoutes');
    handlerOf(authRouter, 'post', '/logout').at(-1)({}, res(), jest.fn());
    handlerOf(authRouter, 'post', '/change-password').at(-1)({}, res(), jest.fn());
    expect(AuthController.prototype.changePassword).toHaveBeenCalled();

    const HistoricoController = require('../src/interfaces/controllers/HistoricoController');
    for (const m of ['delete', 'clear']) jest.spyOn(HistoricoController.prototype, m).mockImplementation(() => 'ok');
    const histRouter = require('../src/interfaces/routes/HistoricoRoutes');
    handlerOf(histRouter, 'delete', '/:id').at(-1)({}, res(), jest.fn());
    handlerOf(histRouter, 'delete', '/').at(-1)({}, res(), jest.fn());
    expect(HistoricoController.prototype.clear).toHaveBeenCalled();
  });

  test('SiteAssetRoutes: inexistente, sem ETag e 404 do armazenamento', async () => {
    const siteAssetRoutes = require('../src/interfaces/routes/SiteAssetRoutes');
    const read = jest.fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ type: 'image/png', body: Buffer.from('png') })
      .mockRejectedValueOnce(Object.assign(new Error('nf'), { statusCode: 404 }));
    const app = express().use('/a', siteAssetRoutes({ read }));
    await request(app).get('/a/logo.png').expect(404);
    const ok = await request(app).get('/a/logo.png').expect(200);
    expect(ok.headers.etag).toMatch(/^W\//);
    await request(app).get('/a/logo.png').expect(404);
  });

  test('HealthRoutes aceita criação sem opções e banco desconectado', async () => {
    const { createHealthRouter } = require('../src/interfaces/routes/HealthRoutes');
    const app = express().use(createHealthRouter());
    const ready = await request(app).get('/ready').expect(503);
    expect(ready.body.error || ready.body.data || ready.body).toBeDefined();
  });
});
