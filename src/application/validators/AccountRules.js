// Regras de conta (cadastro, perfil e troca de senha): fonte da verdade do CEOS.
// Web e Mobile repetem as mesmas regras apenas para dar retorno imediato; a API decide.
// Política de senha baseada no NIST SP 800-63B: tamanho mínimo, sem regras de composição
// arbitrárias, espaços e Unicode permitidos (gerenciadores de senha funcionam), e uma
// pequena lista de senhas óbvias recusadas. O teto de 72 bytes vem do bcrypt, que ignora
// o que passar disso.
const { ValidationError } = require("../../errors/AppError");

const RULES = Object.freeze({
  nameMin: 3,
  nameMax: 100,
  emailMax: 254,
  passwordMin: 8,
  passwordMax: 64,
  passwordMaxBytes: 72,
  phoneMinDigits: 10,
  phoneMaxDigits: 13,
});

const COMMON_PASSWORDS = new Set([
  "12345678", "123456789", "1234567890", "87654321", "11111111", "00000000",
  "12341234", "abc12345", "abcd1234", "abcdefgh", "qwerty12", "qwerty123",
  "password", "password1", "senha123", "senha1234", "iloveyou", "ceos1234",
]);

// Formato prático de e-mail; o limite de tamanho vem ANTES da regex para evitar retrocesso.
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const fail = (field, message) => {
  throw new ValidationError(message, field);
};
const length = (value) => [...value].length; // conta caracteres Unicode, não unidades UTF-16

function normalizeName(value) {
  return typeof value === "string" ? value.normalize("NFC").trim().replace(/\s+/g, " ") : "";
}

function normalizeEmail(value) {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

function validateName(value) {
  const nome = normalizeName(value);
  if (!nome) fail("nome", "Informe seu nome.");
  if (length(nome) < RULES.nameMin) fail("nome", `O nome deve ter pelo menos ${RULES.nameMin} caracteres.`);
  if (length(nome) > RULES.nameMax) fail("nome", `O nome deve ter no máximo ${RULES.nameMax} caracteres.`);
  return nome;
}

function validateEmail(value) {
  if (value !== undefined && value !== null && typeof value !== "string")
    fail("email", "Email inválido. Use o formato nome@exemplo.com.");
  const email = normalizeEmail(value);
  if (!email) fail("email", "Informe seu e-mail.");
  if (email.length > RULES.emailMax || !EMAIL.test(email))
    fail("email", "Email inválido. Use o formato nome@exemplo.com.");
  return email;
}

// Telefone é opcional: o CEOS não usa o número para nenhuma função.
function validatePhone(value) {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") fail("telefone", "Telefone inválido.");
  const telefone = value.trim();
  if (!telefone) return "";
  const digits = telefone.replace(/\D/g, "");
  if (!/^[\d\s()+.-]+$/.test(telefone) || digits.length < RULES.phoneMinDigits || digits.length > RULES.phoneMaxDigits)
    fail("telefone", "Telefone inválido. Use DDD e número, por exemplo (11) 91234-5678.");
  return telefone;
}

// Devolve a mensagem do primeiro problema ou null. Não altera a senha (espaços são válidos).
function passwordProblem(senha, { email } = {}) {
  if (typeof senha !== "string" || senha.length === 0) return "Informe uma senha.";
  if (length(senha) < RULES.passwordMin) return `A senha deve ter pelo menos ${RULES.passwordMin} caracteres.`;
  if (length(senha) > RULES.passwordMax) return `A senha deve ter no máximo ${RULES.passwordMax} caracteres.`;
  if (Buffer.byteLength(senha, "utf8") > RULES.passwordMaxBytes)
    return "A senha é longa demais. Use menos símbolos especiais ou emojis.";
  if (!senha.trim()) return "A senha não pode conter apenas espaços.";
  const lower = senha.toLowerCase();
  if (COMMON_PASSWORDS.has(lower) || /^(.)\1+$/.test(senha))
    return "Essa senha é muito fácil de adivinhar. Escolha outra.";
  if (email && lower === normalizeEmail(email)) return "A senha não pode ser igual ao e-mail.";
  return null;
}

function validatePassword(senha, context, field = "senha") {
  const problem = passwordProblem(senha, context);
  if (problem) fail(field, problem);
  return senha;
}

const passwordRequirements = () =>
  `Use de ${RULES.passwordMin} a ${RULES.passwordMax} caracteres. Pode ser uma frase; espaços, acentos e símbolos são aceitos.`;

module.exports = {
  RULES,
  normalizeName,
  normalizeEmail,
  validateName,
  validateEmail,
  validatePhone,
  validatePassword,
  passwordProblem,
  passwordRequirements,
};
