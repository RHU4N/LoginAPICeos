/**
 * LoginUseCase - Lógica de autenticação (login)
 */

const { randomBytes } = require("crypto");
const {
  UserNotFoundError,
  InvalidPasswordError,
} = require("../errors/AuthErrors");
const {
  reserveLoginAttempt,
  releaseLoginAttempt,
  resetAttempts,
  reserveSharedLoginAttempt,
  releaseSharedLoginAttempt,
  resetSharedLoginAttempts,
} = require("../../infrastructure/middleware/BruteForceMiddleware");
const {
  AppError,
  ValidationError,
  AuthenticationError,
  UserBlockedError,
} = require("../../errors/AppError");

class LoginUseCase {
  constructor(userUseCases, passwordHasher, tokenProvider) {
    this.userUseCases = userUseCases;
    this.passwordHasher = passwordHasher;
    this.tokenProvider = tokenProvider;
  }

  /**
   * Hash bcrypt de uma senha aleatória, com o mesmo custo dos hashes reais.
   * Gerado uma vez por instância; nunca corresponde a nenhuma senha digitada.
   */
  dummyHash() {
    if (!this.dummyHashPromise) {
      this.dummyHashPromise =
        typeof this.passwordHasher.hash === "function"
          ? this.passwordHasher.hash(randomBytes(24).toString("base64url"))
          : Promise.resolve(null);
      // Se falhar, a próxima tentativa gera de novo.
      this.dummyHashPromise.catch(() => {
        this.dummyHashPromise = null;
      });
    }
    return this.dummyHashPromise;
  }

  /**
   * Executar login
   */
  async execute(email, senha) {
    if (!email || !senha) {
      throw new ValidationError("E-mail e senha são obrigatórios");
    }

    // Reserva atômica da tentativa ANTES de qualquer operação assíncrona:
    // tentativas simultâneas não escapam do limite durante o bcrypt.
    if (!reserveLoginAttempt(email)) {
      throw new UserBlockedError();
    }
    // Mesma reserva no contador compartilhado: o limite vale para o conjunto
    // das instâncias do App Service, não para cada uma.
    const minutosBloqueio = await reserveSharedLoginAttempt(email);
    if (minutosBloqueio) {
      // Mesmo formato do bloqueio do middleware (429 BRUTE_FORCE_LOCKED).
      throw new AppError(
        `Muitas tentativas. Tente novamente em ${minutosBloqueio} minuto(s).`,
        429,
        "BRUTE_FORCE_LOCKED",
      );
    }

    // A reserva conta como tentativa falha, exceto em erros que não são
    // credencial inválida (ex.: banco indisponível), que são devolvidos.
    let credentialFailure = false;
    const failCredential = (error) => {
      credentialFailure = true;
      return error;
    };

    let user;
    try {
      // Buscar usuário
      user = await this.userUseCases.getUserByEmail(email);

      // O bcrypt roda em todos os casos (inclusive e-mail inexistente ou conta
      // inativa) para que o tempo de resposta não revele se o e-mail existe.
      const storedHash = user ? user.senhaHash || user.senha : await this.dummyHash();
      const senhaValida = await this.passwordHasher.compare(senha, storedHash);

      if (!user) {
        throw failCredential(new UserNotFoundError());
      }

      // Verificar se usuário está ativo
      if (user.ativo === false) {
        throw failCredential(
          new AuthenticationError("Esta conta está inativa", "USER_INACTIVE"),
        );
      }

      if (!senhaValida) {
        throw failCredential(new InvalidPasswordError());
      }
    } catch (error) {
      if (!credentialFailure) {
        releaseLoginAttempt(email);
        await releaseSharedLoginAttempt(email);
      }
      throw error;
    }

    // Login bem-sucedido
    resetAttempts(email);
    await resetSharedLoginAttempts(email);

    // Gerar tokens
    // Atualizar último login
    // Mantém compatibilidade com adaptadores de teste sem documento Mongoose.
    if (typeof user.save !== "function" && typeof this.tokenProvider.generate === "function") {
      return this.tokenProvider.generate({ id: user._id });
    }
    user.ultimoLogin = new Date();
    user.tentativasLogin = 0;
    await user.save();

    const { accessToken, refreshToken } = this.tokenProvider.generateTokenPair(
      user._id.toString(), user.email, user.tokenVersion || 0, user.role || "USER",
    );

    return {
      accessToken,
      refreshToken,
      user: {
        id: user.id || user._id?.toString?.() || user._id,
        nome: user.nome,
        email: user.email,
        telefone: user.telefone,
        assinante: user.assinante,
        ativo: user.ativo,
      },
    };
  }
}

module.exports = LoginUseCase;
