/**
 * O tempo de resposta do login não deve revelar se um e-mail está cadastrado:
 * o bcrypt precisa rodar também quando o usuário não existe ou está inativo.
 */
const LoginUseCase = require("../src/application/use_cases/LoginUseCase");
const { UserNotFoundError } = require("../src/application/errors/AuthErrors");
const { resetAttempts } = require("../src/infrastructure/middleware/BruteForceMiddleware");

function setup(user) {
  const hasher = {
    hash: jest.fn().mockResolvedValue("$2b$10$hash-ficticio-de-mesmo-custo"),
    compare: jest.fn().mockResolvedValue(false),
  };
  const useCase = new LoginUseCase(
    { getUserByEmail: jest.fn().mockResolvedValue(user) },
    hasher,
    { generateTokenPair: jest.fn() },
  );
  return { hasher, useCase };
}

describe("LoginUseCase - paridade de tempo", () => {
  test("e-mail inexistente ainda executa uma comparação bcrypt com hash fictício", async () => {
    const email = "timing-missing@test.invalid";
    resetAttempts(email);
    const { hasher, useCase } = setup(null);

    await expect(useCase.execute(email, "Senha123!")).rejects.toThrow(UserNotFoundError);

    expect(hasher.compare).toHaveBeenCalledTimes(1);
    expect(hasher.compare).toHaveBeenCalledWith("Senha123!", "$2b$10$hash-ficticio-de-mesmo-custo");
    resetAttempts(email);
  });

  test("conta inativa também executa a comparação antes de recusar", async () => {
    const email = "timing-inactive@test.invalid";
    resetAttempts(email);
    const { hasher, useCase } = setup({ _id: "u1", email, senhaHash: "$2b$10$real", ativo: false });

    await expect(useCase.execute(email, "Senha123!")).rejects.toMatchObject({ errorCode: "USER_INACTIVE" });

    expect(hasher.compare).toHaveBeenCalledWith("Senha123!", "$2b$10$real");
    resetAttempts(email);
  });

  test("o hash fictício é gerado uma única vez e reutilizado", async () => {
    const { hasher, useCase } = setup(null);
    for (const email of ["timing-a@test.invalid", "timing-b@test.invalid"]) {
      resetAttempts(email);
      await expect(useCase.execute(email, "x")).rejects.toThrow(UserNotFoundError);
      resetAttempts(email);
    }
    expect(hasher.hash).toHaveBeenCalledTimes(1);
    expect(hasher.compare).toHaveBeenCalledTimes(2);
  });

  test("com o bcrypt real, e-mail inexistente leva tempo da mesma ordem que senha errada", async () => {
    const BcryptPasswordHasher = require("../src/infrastructure/providers/BcryptPasswordHasher");
    const real = new BcryptPasswordHasher();
    const senhaHash = await real.hash("SenhaCorreta1!");
    const known = { _id: "u2", email: "known@test.invalid", senhaHash, ativo: true };
    const useCase = new LoginUseCase(
      { getUserByEmail: jest.fn(async (email) => (email === known.email ? known : null)) },
      real,
      { generateTokenPair: jest.fn() },
    );
    const measure = async (email) => {
      resetAttempts(email);
      const start = process.hrtime.bigint();
      await useCase.execute(email, "SenhaErrada1!").catch(() => {});
      resetAttempts(email);
      return Number(process.hrtime.bigint() - start) / 1e6;
    };
    await measure("aquecimento@test.invalid"); // gera o hash fictício

    const missing = await measure("nao-existe@test.invalid");
    const wrong = await measure(known.email);

    // Antes da correção, o caminho "inexistente" não chamava o bcrypt e era dezenas de vezes mais rápido.
    expect(missing).toBeGreaterThan(wrong * 0.5);
  });
});
