// Executa no Jest (com cobertura) as suítes de integração escritas com node:test.
// As suítes continuam rodando também por `npm run test:integration` (node --test).
// MongoMemoryServer apenas: nenhuma suíte acessa banco hospedado.
const DEFAULT_TIMEOUT = 180000;

const timeoutOf = (options) =>
  options && typeof options === 'object' && Number.isFinite(options.timeout) ? options.timeout : DEFAULT_TIMEOUT;

// node:test aceita (nome, fn), (nome, opções, fn) e (fn, opções) em hooks.
function adaptTest(name, a, b) {
  const [options, fn] = typeof a === 'function' ? [b, a] : [a, b];
  if (options && (options.skip || options.todo)) return global.test.skip(name, () => {});
  return global.test(name, fn, timeoutOf(options));
}

const adaptHook = (hook) => (fn, options) => hook(fn, timeoutOf(options));

module.exports = function runNodeTestSuite(name) {
  jest.setTimeout(DEFAULT_TIMEOUT);
  jest.doMock('node:test', () => ({
    test: adaptTest,
    it: adaptTest,
    describe: global.describe,
    before: adaptHook(global.beforeAll),
    after: adaptHook(global.afterAll),
    beforeEach: adaptHook(global.beforeEach),
    afterEach: adaptHook(global.afterEach),
  }));
  require(`./${name}.integration.cjs`);
};
