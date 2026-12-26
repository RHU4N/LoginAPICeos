# LoginAPICeos — API de contas, dados do usuário e IoT do CEOS

API REST do **CEOS — Calculadora Universal** (projeto integrador da Fatec Cotia). Ela é responsável por:

- autenticação e autorização;
- histórico de cálculos, favoritos e funções personalizadas;
- dispositivos e medições IoT de cada usuário;
- entrega das ilustrações do site, guardadas num contêiner privado do Azure Blob Storage.

**Produção:** https://loginapi-ceos.azurewebsites.net/ (saúde em
[`/health`](https://loginapi-ceos.azurewebsites.net/health); as demais rotas exigem login).

## Papel no ecossistema CEOS

| Repositório | Função |
|---|---|
| [Ceos](https://github.com/RHU4N/Ceos) | Web (React). Acessa esta API pelo proxy `/api/login` da Vercel, com cookies HttpOnly |
| [CeosApp](https://github.com/RHU4N/CeosApp) | Android (Expo). Acessa esta API diretamente com `Authorization: Bearer` |
| **LoginAPICeos (este)** | Contas, dados do usuário, IoT e ilustrações |
| [MathAPI](https://github.com/RHU4N/MathAPI) | Cálculos (sem estado; não depende desta API) |
| [ceos-mensageria](https://github.com/RHU4N/ceos-mensageria) | Azure Functions que recebem as medições do ESP32, enfileiram e gravam por meio das rotas internas desta API |

## Funcionalidades

- **Autenticação JWT**:
  - access token curto (padrão de 15 min) e refresh token (padrão de 7 dias);
  - na Web, os tokens vão em cookies HttpOnly com proteção CSRF por origem;
  - no Mobile, com o cabeçalho `X-CEOS-Client: mobile`, o par de tokens volta no corpo da resposta.
- **Respostas de login que não revelam contas**: e-mail inexistente, senha incorreta e conta inativa recebem a
  mesma resposta (`401`, código `INVALID_CREDENTIALS`, mensagem "E-mail ou senha inválidos."). O bcrypt roda nos
  três casos (com um hash fictício quando o e-mail não existe), para o tempo de resposta também não revelar a conta.
- **Proteção contra força bruta** por e-mail: o limite de tentativas vale também para e-mails inexistentes. Ao
  ser atingido, a API responde `429` durante a janela de bloqueio. O contador vale para todas as instâncias da API.
- **Limite de requisições por IP** (`express-rate-limit`): 1200/min no geral e 100/min em login, cadastro,
  renovação e troca de senha, com resposta `429` (`RATE_LIMITED`). `/health` e `/ready` ficam de fora. Os valores
  são generosos porque a Web chega pelo rewrite da Vercel, e vários usuários podem compartilhar o mesmo IP.
- **Regras de conta** em um único módulo (`src/application/validators/AccountRules.js`), usado no cadastro, no
  perfil e na troca de senha. Web e Mobile repetem as mesmas regras só para dar retorno imediato:
  - nome: 3 a 100 caracteres, com espaços extras removidos; acentos e Unicode aceitos;
  - e-mail: espaços removidos e letras minúsculas, inclusive no login; até 254 caracteres;
  - senha (NIST SP 800-63B): 8 a 64 caracteres e até 72 bytes (limite do bcrypt), sem exigir maiúscula, número
    ou símbolo; frases, espaços e Unicode aceitos; senhas óbvias e senha igual ao e-mail são recusadas;
  - telefone: opcional (o CEOS não o usa); se informado, 10 a 13 dígitos;
  - erros de validação (`400`, `VALIDATION_ERROR`) trazem `error.field` com o campo a corrigir.
- **Autorização**: cada recurso é filtrado pelo dono; a listagem de usuários é restrita a administradores.
- **Histórico, favoritos e funções personalizadas**, com validação de fórmulas e execução no servidor.
- **Plataforma IoT**:
  - associação de dispositivo por código de 8 caracteres (válido por 10 min e de uso único; o código e o segredo
    do dispositivo são guardados só como hash);
  - credencial por dispositivo, com rotação, revogação e desvinculação;
  - pedidos de leitura assíncronos e notificações;
  - ingestão idempotente de medições pelas rotas internas, autenticadas por chave de serviço.
- **Ilustrações do site**: lidas de um contêiner privado do Azure Blob Storage com Managed Identity, sem chaves de
  acesso no código.

## Tecnologias

- Node.js 24 (ver `.nvmrc`) e Express 5
- MongoDB Atlas com Mongoose 8
- JSON Web Tokens (`jsonwebtoken`) e `bcrypt`
- Azure Blob Storage (`@azure/storage-blob` e `@azure/identity`)
- Swagger UI, apenas quando `ENABLE_SWAGGER=true`
- Jest, Supertest, `node:test` com MongoDB em memória (`mongodb-memory-server`), Newman e k6
- Docker; deploy no Azure App Service via GitHub Actions

## Arquitetura

O código segue camadas (Clean Architecture):

```text
src/
  interfaces/        rotas e controllers Express
  application/       casos de uso (login, histórico, favoritos, funções, IoT, associação por código)
  domain/            entidades e schemas Mongoose
  dto/               validação e formatação de entrada e saída
  infrastructure/    middlewares (auth, CSRF, brute force, chave de serviço, erros), JWT, bcrypt, Blob
  config/            ambiente, autenticação, CORS e banco
  errors/            AppError e erros de domínio
tests/
  unit/              testes Jest
  integration/       node:test com MongoDB em memória (IoT, associação, força bruta, paridade Web/Mobile)
  perf/              k6
postman/             coleção Newman usada no CI
docs/                banco de dados, IoT e rotação da chave de serviço
```

## Endpoints principais

| Grupo | Rotas |
|---|---|
| Saúde | `GET /health`, `GET /ready` (este último verifica o MongoDB) |
| Autenticação | `POST /auth/login`, `POST /auth/refresh`, `POST /auth/logout`, `POST /auth/change-password`, `GET /auth/me` |
| Usuários | `POST /users` (cadastro), `GET /users` (administrador), `GET`/`PATCH`/`DELETE /users/:id` (dono ou administrador) |
| Histórico | `POST`/`GET /historicos`, `DELETE /historicos/:id`, `DELETE /historicos` (alias: `/users/historico`) |
| Favoritos | `POST`/`GET /favorites`, `DELETE /favorites/:id` |
| Funções personalizadas | `POST /custom-functions/validate`, `POST`/`GET /custom-functions`, `GET`/`PATCH`/`DELETE /custom-functions/:id`, `POST /custom-functions/:id/execute` |
| IoT — usuário | `GET`/`POST /iot/devices`, `GET`/`PATCH /iot/devices/:deviceId`, `GET /iot/devices/:deviceId/dashboard`, `POST /iot/devices/:deviceId/{rotate,revoke,unlink}`, `POST`/`GET /iot/devices/:deviceId/requests`, `GET /iot/requests`, `GET /iot/measurements` |
| IoT — associação | `POST /iot/claims/lookup`, `POST /iot/claims/confirm` (usuário); `POST /iot/device/claim`, `POST /iot/device/claim/poll` (dispositivo) |
| IoT — dispositivo | `GET /iot/device/commands`, `POST /iot/device/commands/:requestId/ack` (credencial do dispositivo) |
| IoT — interno | `POST /iot/internal/measurements`, `GET /iot/internal/health`, `POST /iot/internal/prepare`, `POST /iot/internal/dispatch`, `POST /iot/internal/dead-letters` (somente com `CEOS_SERVICE_KEY`) |
| Notificações | `GET /notifications`, `GET /notifications/unread-count`, `PATCH /notifications/:id/read` |
| Ilustrações | `GET /assets/site/:name` (somente nomes de uma lista fixa) |

Erros seguem o envelope `{ "success": false, "error": { "code", "message", "statusCode" } }`, gerado em um só
lugar (`src/errors/httpErrors.js`). Erros de validação podem trazer `field`, o campo do formulário com problema.
Em produção, a resposta nunca inclui `stack`.

| Status | Quando |
|---|---|
| `200` | Leitura, atualização ou ação concluída (inclui reconectar um dispositivo existente em `/iot/claims/confirm`) |
| `201` | Recurso criado (`POST /users`, `/historicos`, `/favorites`, `/custom-functions`, novo dispositivo em `/iot/claims/confirm`) |
| `202` | Pedido aceito para processamento assíncrono (`POST /iot/devices/:deviceId/requests`) |
| `204` | Exclusão sem corpo (`DELETE /favorites/:id`, `/custom-functions/:id`) |
| `400` | Dados inválidos (`VALIDATION_ERROR`, `INVALID_JSON`, `INVALID_ID`) |
| `401` | Sem sessão, sessão expirada ou credencial inválida |
| `403` | Sem permissão, origem não permitida (CSRF) ou HTTP sem TLS em produção |
| `404` | Recurso ou rota inexistente (`NOT_FOUND`, `*_NOT_FOUND`) |
| `409` | Conflito de estado (e-mail já cadastrado, favorito repetido, dispositivo desvinculado) |
| `413` / `415` | Corpo maior que 1 MB / codificação não suportada |
| `429` | Limite de requisições ou de tentativas de login (com `Retry-After` no bloqueio de login) |
| `503` | Dependência indisponível, como o MongoDB: falha temporária, sem deslogar o usuário |
| `500` | Erro inesperado; a mensagem nunca expõe detalhes internos |

Ações que não são CRUD (login, logout, troca de senha, executar função, cancelar pedido, comandos do dispositivo)
usam `POST` em um sub-recurso, como é usual em APIs REST. As rotas usadas pelo firmware (`/iot/device/*`) não
mudam de contrato, para não exigir regravar os dispositivos.

## Pré-requisitos

- Node.js 24 e npm.
- Um MongoDB: um cluster Atlas próprio de desenvolvimento ou um MongoDB local. Os testes não precisam de banco
  externo.

## Instalação e execução local

```bash
git clone https://github.com/RHU4N/LoginAPICeos.git
cd LoginAPICeos
npm ci
cp .env.example .env     # no PowerShell: Copy-Item .env.example .env — depois preencha com valores próprios
npm run dev              # ou: npm start — http://localhost:8081
```

Principais variáveis (o [`.env.example`](.env.example) contém só valores fictícios):

| Variável | Descrição |
|---|---|
| `MONGO_URI`, `MONGODB_DATABASE` | Conexão e nome do banco (use um banco de desenvolvimento, nunca o de produção) |
| `JWT_SECRET` | Segredo de assinatura (32 caracteres ou mais; a API recusa valores fracos) |
| `JWT_EXPIRY_ACCESS`, `JWT_EXPIRY_REFRESH` | Validade dos tokens (padrão `15m` e `7d`) |
| `BCRYPT_ROUNDS`, `RATE_LIMIT_MAX_ATTEMPTS`, `RATE_LIMIT_WINDOW_MS`, `LOGIN_LOCK_DURATION_MS` | Custo do hash e limites de login |
| `CORS_ORIGIN`, `CORS_ORIGINS` | Origens permitidas (também usadas pela proteção CSRF). Em produção: `https://ceos-puce.vercel.app` |
| `CEOS_SERVICE_KEY` | Chave das rotas internas usadas pelas Azure Functions (32 caracteres ou mais); ver [docs/rotacao-ceos-service-key.md](docs/rotacao-ceos-service-key.md) |
| `AZURE_SITE_ASSETS_ACCOUNT`, `AZURE_SITE_ASSETS_CONTAINER` | Opcionais. Conta e contêiner das ilustrações (autenticação por Managed Identity) |
| `ENABLE_SWAGGER` | `true` ativa a documentação em `/docs` (desligada em produção) |

## Testes

```bash
npm run lint                         # verificação sintática
npm test                             # Jest (unitários e de controllers)
npm run test:integration             # node:test + MongoDB em memória
npm run test:integration:parity      # paridade Web (cookie) × Mobile (Bearer); usa a MathAPI ao lado ou remota
```

Resultados em 28/11/2026, todos aprovados:

- lint sem erros;
- Jest: 147 testes;
- integração: 40 testes;
- paridade: 3 testes.

Workflows ativos no GitHub Actions:

| Workflow | O que faz |
|---|---|
| `CI - loginAPI` | Testes, integração e Newman com MongoDB 6 |
| `CI - Persistência IoT` | Testes de persistência IoT |
| `Docker smoke` | Build e smoke da imagem Docker |
| `Performance - loginAPI (k6 benchmark)` | Sempre contra um servidor isolado no próprio job, nunca contra a produção |
| `Security - npm audit (loginAPI)`, `Security - Snyk (loginAPI)` | Auditoria de dependências |
| `CodeQL - Analysis (loginAPI)` | Análise estática de segurança |
| `Build and deploy Node.js app to Azure Web App - loginapi-ceos` | Deploy na Azure |

## Segurança

- Senhas com bcrypt; tokens assinados com segredo exigido em produção.
- Cookies HttpOnly na Web, CORS restrito à origem publicada e CSRF por verificação de `Origin` nas requisições
  com cookie.
- Respostas de login genéricas, com tempo equivalente; limite de tentativas por e-mail e de requisições por IP.
- Isolamento por usuário em histórico, favoritos, funções e dispositivos (testado na suíte de integração).
- Rotas internas com chave de serviço comparada em tempo constante.
- Credenciais de dispositivo e códigos de associação guardados apenas como hash.
- Swagger desligado em produção; erros 404 e 500 sem detalhes internos.
- Imagem Docker e dependências verificadas no CI.

Riscos conhecidos e pendências estão na seção [Limitações conhecidas](#limitações-conhecidas).

## Deploy

O push na branch `master` dispara o workflow de build e deploy no **Azure App Service** (`loginapi-ceos`). As
variáveis de produção ficam nas configurações do App Service, nunca no repositório.

### Vercel Functions (Hobby)

O mesmo código também roda na Vercel: [`api/index.js`](api/index.js) recebe todas as rotas (rewrite do
`vercel.json`), conecta ao MongoDB sob demanda, reaproveita a conexão e cria os índices IoT uma vez por instância.
Azure, Docker e execução local continuam usando `index.js`.

Variáveis do projeto na Vercel: as de produção acima (`PORT` não é necessária), mais `NODE_ENV=production`,
`NODEJS_HELPERS=0`, `CEOS_IOT_DISPATCH_MODE=inline` e, para as ilustrações, `SITE_ASSETS_PROVIDER=vercel-blob` com um
Blob store **privado** conectado. O Atlas precisa aceitar os IPs da Vercel, que não são fixos no plano Hobby.

Sem o timer da Azure Function, o modo `inline` expira pedidos, recupera leases e repara notificações quando o
dispositivo faz polling ou o usuário consulta pedidos e notificações. `POST /iot/internal/dispatch` continua
disponível. Ilustrações: `npm run assets:upload-blob -- <pasta>` envia os 12 arquivos permitidos e confere o SHA-256.

`render.yaml` é um artefato histórico do deploy antigo no Render. A produção atual é a Azure.

## Documentação complementar

- [docs/DATABASE.md](docs/DATABASE.md): coleções, índices e relacionamentos.
- [docs/IOT-MESSAGING.md](docs/IOT-MESSAGING.md): integração com a mensageria, contrato e testes.
- [docs/us42-iot.md](docs/us42-iot.md): plataforma IoT multiusuário.
- [docs/a02-private-blob.md](docs/a02-private-blob.md): ilustrações no Blob privado.

## Limitações conhecidas

- A recuperação de senha por e-mail não existe (só a troca de senha autenticada).
- O limite geral por IP (1200/min) fica em memória e vale por instância do App Service, que hoje tem duas. Os
  limites de credenciais (falhas de login por e-mail e 100/min por IP nas rotas de autenticação) são compartilhados
  entre as instâncias por contadores com TTL no MongoDB (`iot-rate-limits`). Se o banco estiver indisponível, valem
  os contadores em memória de cada instância.
- O cadastro (`POST /users`) informa quando o e-mail já existe. Evitar isso exigiria confirmação por e-mail, que o
  projeto não tem; o limite por IP reduz o uso dessa resposta para varredura.
- O histórico Git público contém duas URIs MongoDB antigas (2025) com credenciais. Ambas foram invalidadas em
  29/11/2026 (senha do usuário trocada e usuário do projeto antigo excluído), e os alertas do Secret Scanning foram
  encerrados como revogados. O histórico não foi reescrito.

## Equipe

Projeto Integrador VI — Fatec Cotia:

- Leonardo Torres
- Maurício Maia
- Rhuan Silva
- Vitor Bastos

Outras contribuições estão no
[histórico de contribuidores](https://github.com/RHU4N/LoginAPICeos/graphs/contributors).

## Licença

ISC, conforme o `package.json`.
