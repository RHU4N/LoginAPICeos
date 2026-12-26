const dto = require('../src/dto');

const VALID_FAVORITE = { resourceId: 'calc:area', resourceType: 'calculation', nome: 'Área' };

describe('metadata de favoritos', () => {
  const create = (metadata) => new dto.CreateFavoriteDTO({ ...VALID_FAVORITE, metadata }).validate();

  test('aceita valores planos, nulos, listas e objetos sem protótipo', () => {
    const bare = Object.create(null);
    bare.x = 1;
    expect(() => create({ a: null, b: 'x', c: 1, d: true, e: undefined, f: [1, { g: 2 }], h: bare })).not.toThrow();
  });

  test.each([
    [{ n: NaN }, 'não finito'],
    [{ n: Infinity }, 'não finito'],
    [{ f: () => 1 }, 'não serializável'],
    [{ d: new Date() }, 'objetos planos'],
    [null, 'objeto plano'],
    ['texto', 'objeto plano'],
    [[1], 'objeto plano'],
    [new Date(), 'objeto plano'],
    [{ texto: 'x'.repeat(3000) }, 'limite de 2KB'],
  ])('recusa %p', (metadata, message) => {
    expect(() => create(metadata)).toThrow(message);
  });

  test('recusa referência circular e chave reservada', () => {
    const circular = { a: {} };
    circular.a.self = circular;
    expect(() => create(circular)).toThrow('referência circular');
    const shared = [1];
    expect(() => create({ a: shared, b: shared })).toThrow('referência circular');
    expect(() => create(JSON.parse('{"__proto__": 1}'))).toThrow('chave reservada');
  });

  test('recusa metadata que muda ao serializar', () => {
    let reads = 0;
    const metadata = {};
    Object.defineProperty(metadata, 'x', {
      enumerable: true,
      get() { reads += 1; if (reads > 1) throw new Error('mudou'); return 1; },
    });
    expect(() => create(metadata)).toThrow('não é serializável');
  });
});

describe('CreateFavoriteDTO', () => {
  test('aceita payload não-objeto como vazio', () => {
    expect(new dto.CreateFavoriteDTO('x').resourceId).toBeUndefined();
    expect(new dto.CreateFavoriteDTO().resourceId).toBeUndefined();
  });

  test('converte ObjectId e valida campos', () => {
    const oid = { toHexString: () => 'a'.repeat(24) };
    const fav = new dto.CreateFavoriteDTO({ ...VALID_FAVORITE, resourceId: oid, descricao: '  d  ' });
    fav.validate();
    expect(fav.resourceId).toBe('a'.repeat(24));
    expect(fav.descricao).toBe('d');
    for (const resourceId of [undefined, 1, { toHexString: () => 'x' }, { toHexString: 1 }]) {
      expect(() => new dto.CreateFavoriteDTO({ ...VALID_FAVORITE, resourceId }).validate()).toThrow('resourceId é obrigatório');
    }
    expect(() => new dto.CreateFavoriteDTO({ ...VALID_FAVORITE, resourceId: '   ' }).validate()).toThrow('resourceId inválido');
    expect(() => new dto.CreateFavoriteDTO({ ...VALID_FAVORITE, resourceId: 'a b' }).validate()).toThrow('resourceId inválido');
    expect(() => new dto.CreateFavoriteDTO({ ...VALID_FAVORITE, resourceType: 'x' }).validate()).toThrow('resourceType');
    expect(() => new dto.CreateFavoriteDTO({ ...VALID_FAVORITE, resourceType: undefined }).validate()).toThrow('resourceType');
    expect(() => new dto.CreateFavoriteDTO({ ...VALID_FAVORITE, nome: 1 }).validate()).toThrow('Nome é obrigatório');
    expect(() => new dto.CreateFavoriteDTO({ ...VALID_FAVORITE, nome: '  ' }).validate()).toThrow('Nome é obrigatório');
    expect(() => new dto.CreateFavoriteDTO({ ...VALID_FAVORITE, nome: 'x'.repeat(121) }).validate()).toThrow('Nome é obrigatório');
    expect(() => new dto.CreateFavoriteDTO({ ...VALID_FAVORITE, descricao: 1 }).validate()).toThrow('Descrição deve ser uma string');
    expect(() => new dto.CreateFavoriteDTO({ ...VALID_FAVORITE, descricao: 'x'.repeat(501) }).validate()).toThrow('500');
  });

  test('FavoriteResponseDTO escolhe o id disponível', () => {
    expect(new dto.FavoriteResponseDTO({ _id: 1, resourceId: 'r' }).id).toBe('1');
    expect(new dto.FavoriteResponseDTO({ id: 2, resourceId: 'r' }).id).toBe('2');
    expect(new dto.FavoriteResponseDTO({ resourceId: 'r' }).id).toBeUndefined();
    expect(new dto.FavoriteResponseDTO({ resourceId: 'r', metadata: { a: 1 } }).metadata).toEqual({ a: 1 });
  });
});

describe('DTOs de autenticação e usuário', () => {
  test('LoginDTO', () => {
    expect(() => new dto.LoginDTO(undefined, 'x').validate()).toThrow('Email é obrigatório');
    expect(() => new dto.LoginDTO(1, 'x').validate()).toThrow('Email é obrigatório');
    expect(() => new dto.LoginDTO('a@b.com', '').validate()).toThrow('Senha é obrigatória');
    expect(() => new dto.LoginDTO('a@b.com', 1).validate()).toThrow('Senha é obrigatória');
  });

  test('RefreshTokenDTO', () => {
    expect(() => new dto.RefreshTokenDTO().validate()).toThrow('Refresh token');
    expect(() => new dto.RefreshTokenDTO(1).validate()).toThrow('Refresh token');
    expect(() => new dto.RefreshTokenDTO('t').validate()).not.toThrow();
  });

  test('ChangePasswordDTO', () => {
    expect(() => new dto.ChangePasswordDTO(undefined).validate()).toThrow('Senha atual');
    expect(() => new dto.ChangePasswordDTO(1).validate()).toThrow('Senha atual');
    expect(() => new dto.ChangePasswordDTO('atual', 'frase muito segura', 'outra').validate()).toThrow('não conferem');
  });

  test('UserResponseDTO e HistoricoResponseDTO aceitam _id sem toString', () => {
    const _id = Object.create(null);
    expect(new dto.UserResponseDTO({ _id }).id).toBe(_id);
    expect(new dto.HistoricoResponseDTO({ _id }).id).toBe(_id);
    expect(new dto.HistoricoResponseDTO({ _id: { toString: () => 'h1' } }).id).toBe('h1');
  });

  test('AddHistoricoDTO', () => {
    expect(() => new dto.AddHistoricoDTO({}).validate()).toThrow('Tipo é obrigatório');
    expect(() => new dto.AddHistoricoDTO({ tipo: 't' }).validate()).toThrow('Valores é obrigatório');
    expect(() => new dto.AddHistoricoDTO({ tipo: 't', valores: 'v', resultado: null }).validate()).toThrow('Resultado é obrigatório');
    expect(() => new dto.AddHistoricoDTO({ tipo: 't', valores: 'v' }).validate()).toThrow('Resultado é obrigatório');
    expect(() => new dto.AddHistoricoDTO({ tipo: 't', valores: 'v', resultado: 0 }).validate()).not.toThrow();
  });
});

describe('funções personalizadas', () => {
  const base = { nome: 'Dobro', categoria: 'matematica', formula: '2*x', parametros: [{ nome: 'x' }] };

  test('CreateCustomFunctionDTO aplica padrões e valida', () => {
    expect(new dto.CreateCustomFunctionDTO('x').nome).toBeUndefined();
    const vazio = new dto.CreateCustomFunctionDTO();
    expect(vazio).toMatchObject({ tipo: 'formula', parametros: [], tags: [], publica: false });
    expect(new dto.CreateCustomFunctionDTO({ ...base, descricao: 5 }).descricao).toBe(5);
    expect(() => new dto.CreateCustomFunctionDTO({ ...base, descricao: 5 }).validate()).toThrow('Descrição');
    const ok = new dto.CreateCustomFunctionDTO({ ...base, descricao: ' d ', tags: [' a ', ''], publica: true });
    ok.validate();
    expect(ok).toMatchObject({ descricao: 'd', tags: ['a'], publica: true });
    expect(() => new dto.CreateCustomFunctionDTO({ ...base, categoria: undefined }).validate()).toThrow('Categoria inválida');
    expect(() => new dto.CreateCustomFunctionDTO({ ...base, categoria: 'x' }).validate()).toThrow('Categoria inválida');
    expect(() => new dto.CreateCustomFunctionDTO({ ...base, publica: 'sim' }).validate()).toThrow('publica deve ser booleano');
    expect(() => new dto.CreateCustomFunctionDTO({ ...base, nome: 'ab' }).validate()).toThrow('Nome deve ter');
    expect(() => new dto.CreateCustomFunctionDTO({ ...base, nome: 'x'.repeat(101) }).validate()).toThrow('Nome deve ter');
    expect(() => new dto.CreateCustomFunctionDTO({ ...base, nome: 1 }).validate()).toThrow('Nome deve ter');
    expect(() => new dto.CreateCustomFunctionDTO({ ...base, tipo: ' ' }).validate()).toThrow('Tipo inválido');
    expect(() => new dto.CreateCustomFunctionDTO({ ...base, tipo: 1 }).validate()).toThrow('Tipo inválido');
    expect(() => new dto.CreateCustomFunctionDTO({ ...base, tipo: 'x'.repeat(61) }).validate()).toThrow('Tipo inválido');
    expect(() => new dto.CreateCustomFunctionDTO({ ...base, tags: 'a' }).validate()).toThrow('tags deve ser');
    expect(() => new dto.CreateCustomFunctionDTO({ ...base, tags: Array(21).fill('a') }).validate()).toThrow('tags deve ser');
    expect(() => new dto.CreateCustomFunctionDTO({ ...base, tags: [1] }).validate()).toThrow('Cada tag');
    expect(() => new dto.CreateCustomFunctionDTO({ ...base, tags: ['x'.repeat(41)] }).validate()).toThrow('Cada tag');
  });

  test('UpdateCustomFunctionDTO valida apenas campos enviados', () => {
    expect(new dto.UpdateCustomFunctionDTO('x').toUpdateData()).toEqual({});
    expect(new dto.UpdateCustomFunctionDTO().toUpdateData()).toEqual({});
    const full = new dto.UpdateCustomFunctionDTO({ ...base, descricao: ' d ', tipo: ' formula ', tags: ['t'], publica: false });
    full.validate();
    expect(full.toUpdateData()).toMatchObject({ nome: 'Dobro', descricao: 'd', tipo: 'formula', tags: ['t'], publica: false });
    const soFormula = new dto.UpdateCustomFunctionDTO({ formula: '1+1' });
    soFormula.validate();
    expect(soFormula.toUpdateData()).toEqual({ formula: '1+1' });
    expect(() => new dto.UpdateCustomFunctionDTO({ categoria: 'x' }).validate()).toThrow('Categoria inválida');
    expect(() => new dto.UpdateCustomFunctionDTO({ publica: 1 }).validate()).toThrow('publica deve ser booleano');
    expect(() => new dto.UpdateCustomFunctionDTO({ parametros: [{ nome: 'x' }] }).validate()).not.toThrow();
  });

  test('CustomFunctionResponseDTO', () => {
    expect(new dto.CustomFunctionResponseDTO({ _id: 1 })).toMatchObject({ id: '1', descricao: '', favoritos: 0, usos: 0 });
    expect(new dto.CustomFunctionResponseDTO({ id: 2, descricao: 'd', favoritos: 3, usos: 4 })).toMatchObject({ id: '2', descricao: 'd', favoritos: 3, usos: 4 });
    expect(new dto.CustomFunctionResponseDTO({}).id).toBeUndefined();
  });
});

describe('DTOs IoT', () => {
  const m = { deviceId: 'd', sensorId: 's', sensorTipo: 't', valor: 1, unidade: 'C', timestamp: '2026-01-01' };

  test('CreateIoTMeasurementDTO', () => {
    expect(() => new dto.CreateIoTMeasurementDTO(m).validate()).not.toThrow();
    for (const [key, value, msg] of [
      ['deviceId', '', 'deviceId'], ['sensorId', '', 'sensorId'], ['sensorTipo', '', 'sensorTipo'],
      ['valor', null, 'valor'], ['valor', undefined, 'valor'], ['valor', '1', 'valor'],
      ['unidade', '', 'unidade'], ['timestamp', '', 'timestamp'],
    ]) {
      expect(() => new dto.CreateIoTMeasurementDTO({ ...m, [key]: value }).validate()).toThrow(msg);
    }
  });

  test('IoTMeasurementResponseDTO', () => {
    expect(new dto.IoTMeasurementResponseDTO({ _id: 'x', ...m }).id).toBe('x');
  });

  test('QueryIoTDTO', () => {
    const q = (query) => new dto.QueryIoTDTO(query);
    expect(q({}).order).toBe('desc');
    expect(() => q({ page: '1', limit: '10', order: 'asc', deviceId: 'd', startDate: '2026-01-01', endDate: '2026-01-02' }).validate()).not.toThrow();
    const negative = q({});
    negative.page = 0;
    expect(() => negative.validate()).toThrow('page deve ser');
    expect(() => q({ deviceId: 1 }).validate()).toThrow('Filtro inválido');
    expect(() => q({ sensorId: 'x'.repeat(101) }).validate()).toThrow('Filtro inválido');
    expect(() => q({ order: 'x' }).validate()).toThrow('Ordenação inválida');
    expect(() => q({ startDate: 1 }).validate()).toThrow('Data inválida');
    expect(() => q({ endDate: 'ontem' }).validate()).toThrow('Data inválida');
    expect(() => q({ startDate: '2026-02-01', endDate: '2026-01-01' }).validate()).toThrow('Período inválido');
    const lim = q({});
    lim.limit = 0;
    expect(() => lim.validate()).toThrow('limit deve estar');
    lim.limit = 1001;
    expect(() => lim.validate()).toThrow('limit deve estar');
  });
});
