const { CreateUserDTO, UpdateUserDTO, ChangePasswordDTO, LoginDTO } = require("../src/dto");
const { passwordProblem, RULES } = require("../src/application/validators/AccountRules");
const { ValidationError } = require("../src/errors/AppError");

const base = {
  nome: "Aluno Teste",
  email: "aluno@test.invalid",
  senha: "uma frase secreta",
  confirmaSenha: "uma frase secreta",
};

function errorOf(fn) {
  try {
    fn();
  } catch (error) {
    return error;
  }
  throw new Error("esperava ValidationError");
}

describe("Política de senha (NIST 800-63B)", () => {
  // Antes eram recusadas por exigirem maiúscula, número e um dos símbolos !@#$%^&*.
  test.each([
    ["frase sem maiúscula, número ou símbolo", "uma frase secreta"],
    ["símbolo fora da lista antiga", "Correta?Cavalo-2026"],
    ["acentos e espaços", "pão de queijo mineiro"],
    ["gerada por gerenciador", "vT9#qL2$wX8!mN4&"],
    ["exatamente 64 caracteres", "a1".repeat(32)],
  ])("aceita %s", (_name, senha) => {
    expect(passwordProblem(senha)).toBeNull();
  });

  test.each([
    ["curta", "abc1234", "pelo menos 8"],
    ["longa", "a".repeat(RULES.passwordMax) + "b", "no máximo 64"],
    ["acima de 72 bytes (limite do bcrypt)", "😀".repeat(19), "longa demais"],
    ["somente espaços", "          ", "apenas espaços"],
    ["comum", "12345678", "fácil de adivinhar"],
    ["caractere repetido", "zzzzzzzzzz", "fácil de adivinhar"],
  ])("recusa senha %s", (_name, senha, message) => {
    expect(passwordProblem(senha)).toContain(message);
  });

  test("recusa senha igual ao e-mail, sem diferenciar maiúsculas", () => {
    expect(passwordProblem("Aluno@Test.invalid", { email: "aluno@test.invalid" })).toContain("igual ao e-mail");
  });
});

describe("CreateUserDTO", () => {
  test("normaliza nome e e-mail e dispensa telefone", () => {
    const dto = new CreateUserDTO({ ...base, nome: "  Ana   Maria  ", email: " Ana@Example.COM " });
    dto.validate();
    expect(dto.nome).toBe("Ana Maria");
    expect(dto.email).toBe("ana@example.com");
    expect(dto.telefone).toBeUndefined();
  });

  test("aceita nomes com acentos e caracteres Unicode", () => {
    const dto = new CreateUserDTO({ ...base, nome: "João D'Ávila Ñúñez" });
    expect(() => dto.validate()).not.toThrow();
  });

  test("nome só com espaços indica o campo", () => {
    const error = errorOf(() => new CreateUserDTO({ ...base, nome: "    " }).validate());
    expect(error).toBeInstanceOf(ValidationError);
    expect(error.field).toBe("nome");
    expect(error.toJSON().error.field).toBe("nome");
  });

  test("confirmação diferente aponta para confirmaSenha", () => {
    const error = errorOf(() => new CreateUserDTO({ ...base, confirmaSenha: "outra coisa" }).validate());
    expect(error.field).toBe("confirmaSenha");
  });

  test.each(["(11) 91234-5678", "+55 11 91234-5678", "1132345678"])("aceita telefone %s", (telefone) => {
    const dto = new CreateUserDTO({ ...base, telefone });
    dto.validate();
    expect(dto.telefone).toBe(telefone);
  });

  test.each(["123", "abc defg hij", "1".repeat(20)])("recusa telefone %s", (telefone) => {
    expect(errorOf(() => new CreateUserDTO({ ...base, telefone }).validate()).field).toBe("telefone");
  });
});

describe("UpdateUserDTO, ChangePasswordDTO e LoginDTO", () => {
  test("perfil: atualiza só o que foi enviado e normaliza o nome", () => {
    const dto = new UpdateUserDTO({ nome: "  Ana  Lima " });
    dto.validate();
    expect(dto).toEqual({ nome: "Ana Lima" });
  });

  test("perfil: telefone vazio apaga o número", () => {
    const dto = new UpdateUserDTO({ telefone: "  " });
    dto.validate();
    expect(dto).toEqual({ telefone: "" });
  });

  test("troca de senha segue a mesma política", () => {
    expect(() => new ChangePasswordDTO("atual", "uma frase nova", "uma frase nova").validate()).not.toThrow();
    expect(errorOf(() => new ChangePasswordDTO("atual", "curta", "curta").validate()).field).toBe("novaSenha");
  });

  test("login ignora espaços e maiúsculas no e-mail", () => {
    const dto = new LoginDTO(" Aluno@Test.Invalid ", "qualquer");
    dto.validate();
    expect(dto.email).toBe("aluno@test.invalid");
  });
});
