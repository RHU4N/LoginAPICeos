const { CreateUserDTO } = require("../src/dto");

const valid = {
  nome: "Aluno Teste",
  email: "aluno@test.invalid",
  senha: "Senha#2026",
  confirmaSenha: "Senha#2026",
  telefone: "11999999999",
};

describe("CreateUserDTO — validação de e-mail", () => {
  test("aceita e-mail válido", () => {
    expect(() => new CreateUserDTO(valid).validate()).not.toThrow();
  });

  test.each([
    ["sem domínio", "aluno@"],
    ["sem ponto no domínio", "aluno@test"],
    ["objeto no lugar de string", { $ne: null }],
    ["maior que 254 caracteres", `${"a".repeat(250)}@x.io`],
  ])("rejeita e-mail %s", (_name, email) => {
    expect(() => new CreateUserDTO({ ...valid, email }).validate()).toThrow("Email inválido");
  });

  test("rejeita rapidamente um e-mail gigante (sem retrocesso polinomial na regex)", () => {
    const email = "a@" + ".".repeat(200000) + "@";
    const start = Date.now();
    expect(() => new CreateUserDTO({ ...valid, email }).validate()).toThrow("Email inválido");
    expect(Date.now() - start).toBeLessThan(200);
  });
});
