const FormulaEvaluator = require('../src/application/services/FormulaEvaluator');
const FormulaValidator = require('../src/application/validators/FormulaValidator');
const AccountRules = require('../src/application/validators/AccountRules');
const validateIoTEvent = require('../src/application/validators/IoTEventValidator');
const contract = require('../src/application/contracts/IoTEventContract');
const { ValidationError } = require('../src/errors/AppError');

const x = [{ nome: 'x' }];

describe('FormulaEvaluator', () => {
  test('funções, operadores e normalização do resultado', () => {
    expect(FormulaEvaluator.evaluate('tan(0) + 2 - 1').resultado).toBe(1);
    expect(FormulaEvaluator.evaluate('+x', x, { x: 3 }).resultado).toBe(3);
    expect(Object.is(FormulaEvaluator.evaluate('0 - 0.000000000001').resultado, 0)).toBe(true);
    expect(FormulaEvaluator.parse('x+1').variables).toEqual(['x']);
    expect(FormulaEvaluator.validate('1+1')).toEqual({ valida: true, variaveisDetectadas: [] });
  });

  test('estouros numéricos', () => {
    expect(() => FormulaEvaluator.evaluate('exp(1000)')).toThrow('operação indefinida');
    expect(() => FormulaEvaluator.evaluate('pow(10, 400)')).toThrow('operação indefinida');
    expect(() => FormulaEvaluator.evaluate('9'.repeat(400))).toThrow('fora do intervalo');
    expect(() => FormulaEvaluator.evaluate('x / 0.0000001', x, { x: 1e308 })).toThrow('operação indefinida');
    expect(() => FormulaEvaluator.evaluate('x + x', x, { x: 1e308 })).toThrow('operação indefinida');
    expect(() => FormulaEvaluator.evaluate('(x + x) - (x + x)', x, { x: 1e308 })).toThrow('Resultado numérico inválido');
  });

  test('erros de sintaxe', () => {
    expect(() => FormulaEvaluator.parse('sqrt(1 2)')).toThrow('chamada de função');
    expect(() => FormulaEvaluator.parse('(1, 2)')).toThrow('Vírgula permitida apenas');
    expect(() => FormulaEvaluator.parse('(1 2)')).toThrow('desbalanceados');
    expect(() => FormulaEvaluator.parse(',1')).toThrow('Vírgula permitida apenas');
    expect(() => FormulaEvaluator.parse('(1+)')).toThrow('Token inesperado');
    expect(() => FormulaEvaluator.parse('1(2)')).toThrow('operandos sem operador');
  });

  test('lista de parâmetros e valores', () => {
    expect(() => FormulaEvaluator.validateParametersList('x')).toThrow('devem ser uma lista');
    expect(() => FormulaEvaluator.validateParametersList(Array.from({ length: 21 }, (_, i) => ({ nome: `p${i}` })))).toThrow('Máximo');
    expect(() => FormulaEvaluator.validateParametersList([null])).toThrow('Parâmetro inválido');
    expect(() => FormulaEvaluator.validateParametersList([[]])).toThrow('Parâmetro inválido');
    expect(() => FormulaEvaluator.validateParametersList([{ nome: '1x' }])).toThrow('Nome de parâmetro inválido');
    expect(() => FormulaEvaluator.validateParametersList([{ nome: 1 }])).toThrow('Nome de parâmetro inválido');
    expect(() => FormulaEvaluator.validate('y', x)).toThrow('Variável não declarada: y');
    expect(() => FormulaEvaluator.evaluate('y', x, { x: 1 })).toThrow('Variável não declarada: y');
    expect(() => FormulaEvaluator.evaluate('x', x, null)).toThrow('Valores devem ser um objeto');
    expect(() => FormulaEvaluator.evaluate('x', x, [])).toThrow('Valores devem ser um objeto');
    expect(() => FormulaEvaluator.evaluate('x', x, 'a')).toThrow('Valores devem ser um objeto');
  });
});

describe('FormulaValidator', () => {
  test('validação estrutural', () => {
    expect(FormulaValidator.validate('1+1')).toBe(true);
    expect(() => FormulaValidator.validateCharacters('')).toThrow('Fórmula é obrigatória');
    expect(() => FormulaValidator.validateCharacters(1)).toThrow('Fórmula é obrigatória');
    expect(() => FormulaValidator.validateCharacters('1'.repeat(501))).toThrow('excede o limite');
    expect(() => FormulaValidator.validateParentheses('('.repeat(26) + ')'.repeat(26))).toThrow('Parênteses inválidos');
    expect(() => FormulaValidator.validateParentheses(')(')).toThrow('Parênteses inválidos');
    expect(() => FormulaValidator.validateVariables('1+1')).not.toThrow();
  });
});

describe('AccountRules', () => {
  test('normalização e mensagens', () => {
    expect(AccountRules.normalizeName(1)).toBe('');
    expect(AccountRules.normalizeEmail(null)).toBe('');
    expect(() => AccountRules.validateName('ab')).toThrow('pelo menos 3');
    expect(() => AccountRules.validateName('a'.repeat(101))).toThrow('no máximo 100');
    expect(() => AccountRules.validateEmail('   ')).toThrow('Informe seu e-mail');
    expect(() => AccountRules.validatePhone(11)).toThrow('Telefone inválido');
    expect(AccountRules.passwordProblem(undefined)).toBe('Informe uma senha.');
    expect(AccountRules.passwordRequirements()).toMatch(/8 a 64/);
  });
});

describe('contrato de eventos IoT', () => {
  const eventId = '11111111-1111-4111-8111-111111111111';
  const receivedAt = '2026-01-01T00:00:00Z';
  const legacyMeasurements = Object.entries(contract.FIELDS).map(([field, [, physical, tipo, unidade]], i) => ({
    sensorId: physical, sensorTipo: tipo, unidade, valor: i, timestamp: receivedAt, idempotencyKey: `${eventId}:${field}`,
  }));
  const legacy = { schemaVersion: 1, eventId, deviceId: 'esp32', timestamp: receivedAt, measurements: legacyMeasurements };

  test('decodifica JSON, Buffer, Base64 e objetos', () => {
    const json = JSON.stringify(legacy);
    expect(contract.parseQueueEvent(json).receivedAt).toBe(receivedAt);
    expect(contract.parseQueueEvent(Buffer.from(json)).measurements[0].sensorId).toBe('dht22-temperatura');
    expect(contract.parseQueueEvent(Buffer.from(json).toString('base64')).eventId).toBe(eventId);
    const v1 = contract.parseQueueEvent(legacy);
    expect(contract.parseQueueEvent(v1)).toEqual(v1);
  });

  test('recusa JSON/Base64 inválido e medição legada incompatível', () => {
    expect(() => contract.parseQueueEvent('{não json')).toThrow('JSON inválido');
    expect(() => contract.parseQueueEvent('AAAA')).toThrow('JSON ou Base64 inválido');
    expect(() => contract.parseQueueEvent({ ...legacy, measurements: [null] })).toThrow('Medição legada incompatível');
    expect(() => contract.parseQueueEvent({ ...legacy, measurements: [{ ...legacyMeasurements[0], idempotencyKey: 'x' }] })).toThrow('Medição legada incompatível');
  });

  test('v1 aceita deviceId na medição quando coincide e v2 recusa campos ausentes', () => {
    const v1 = contract.parseQueueEvent(legacy);
    const withDevice = { ...v1, measurements: v1.measurements.map((m) => ({ ...m, deviceId: 'esp32' })) };
    expect(contract.validateEvent(withDevice)).toBe(withDevice);
    const v2 = { schemaVersion: 2, eventId, deviceId: 'esp32', receivedAt, credentialVersion: 1 };
    expect(() => contract.validateEvent({ ...v2, measurements: [{}] })).toThrow('Sensor inválido');
    expect(() => contract.validateEvent({ ...v2, measurements: [{ sensorId: 's' }] })).toThrow('Tipo ou unidade');
  });

  test('IoTEventValidator converte erro de contrato e propaga outros', () => {
    expect(() => validateIoTEvent(null)).toThrow(ValidationError);
    const explosive = {};
    Object.defineProperty(explosive, 'schemaVersion', { get() { throw new TypeError('boom'); } });
    expect(() => validateIoTEvent(explosive)).toThrow(TypeError);
  });
});
