# Integração com a mensageria CEOS

O serviço existente recebe eventos da Azure Function `processar_medicao_ceos` em
`POST /iot/internal/measurements`. A API Express continua em processo separado da
Function App. As rotas REST `/iot/measurements` permanecem autenticadas por JWT.

## Configuração

- `CEOS_SERVICE_KEY`: segredo aleatório com ao menos 32 caracteres, igual ao da
  Function App. Enviar em `x-ceos-service-key`; não aceitar JWT de usuário nesta rota.
- `CEOS_DEVICE_OWNERS`: objeto JSON controlado pelo operador, com `deviceId` como
  chave e ObjectId ou e-mail de uma conta cadastrada como valor. Exemplo:
  `{"wokwi-esp32-001":"usuario@example.com"}`. Nunca aceitar `userId` do payload.
- `TRUST_PROXY_HOPS`: configurar `1` somente atrás do proxy confiável do Render.
  Em produção, a rota interna exige `req.secure`. HTTP local serve apenas aos testes.
- `MONGO_URI` e `MONGODB_DATABASE`: manter os valores do serviço existente.

`GET /iot/internal/health`, com a mesma chave, verifica os proprietários ativos e
garante a disponibilidade do índice único antes de retornar `data.ready=true`.
O endpoint não devolve e-mails, IDs de usuários ou credenciais. Não habilitar o
Consumer se esta verificação falhar.

## Contrato e persistência

O contrato v1 completo e uma amostra estão em
`src/application/contracts/IoTEventContract.js` e `tests/fixtures/event-v1.json`.
São quatro medições de dois sensores físicos (DHT22 e BMP180). Temperatura usa
`C`, conforme o DTO existente; umidade `%`; pressão `hPa`. O campo `timestamp`
representa o recebimento, identificado por `timestampOrigin=receivedAt`.

O UseCase valida o evento completo antes da primeira gravação e resolve a conta
confiável no banco. O Repository faz upsert atômico por `eventId:sensorId` e exige
o índice único esparso existente em `idempotencyKey`. A chave legada do transporte
fica em `metadata.sourceIdempotencyKey`; a chave canônica evita duplicatas entre
eventos legados e novos. Reentregas retornam os mesmos IDs. Alterar o conteúdo de
uma medição mantendo a chave retorna 409. Falhas parciais retornam 503: o retry
completa as medições faltantes sem transações MongoDB.

A coleção real é determinada pelo Mongoose: `iot-measurements`, uma coleção
comum. Não converter para time series: esta estratégia exige índice único e
upsert. Não usar `syncIndexes`, apagar coleções ou reconstruir o banco.
O TTL já existente elimina dados após 90 dias: a garantia de idempotência acompanha
essa retenção; não reprocessar eventos fora da janela sem análise específica.

Sucesso: HTTP 200, `success=true`, `data.eventId`, `data.deviceId`, `data.persisted=4`
e `data.measurements` com quatro recibos `{id,idempotencyKey}`. O 200 só ocorre
depois de todas as gravações confirmadas com write concern majority.
Erros: 400 contrato/JSON; 401 serviço; 403 HTTPS/dispositivo/proprietário;
409 conflito de conteúdo; 503 configuração, índice ou banco indisponível.

## Validação

```powershell
npm ci
npm run lint
npm test -- --silent
npm run test:integration
```

A suíte de integração inicia um MongoDB local descartável (MongoDB Memory Server),
usa o Repository real e consulta as rotas JWT existentes. Cobre cinco entregas
concorrentes, persistência parcial, conflito, isolamento, health interno e chaves
legadas. Nunca utiliza o MongoDB Atlas de produção para limpeza ou falhas injetadas.
O teste com Azure Functions host e Azurite está em `ceos-mensageria/functions`.

## Falhas definitivas (dead-letters)

`POST /iot/internal/dead-letters` (chave de serviço) substitui a fila `poison`. Corpo:
`{source, eventId?, errorCode, attempts, payload}`; `payload` até 64 KB. Grava em `iot-dead-letters` por 30 dias,
sem chaves sensíveis (como `deviceToken`), uma vez por `eventId` (ou hash do conteúdo): `201` novo, `200` repetido.
Registros ligados a um usuário são apagados com a conta.

## Associação de dispositivos por código temporário

Fluxo padrão desde 28/11/2026 (o cadastro manual com `provisioningToken` continua disponível para desenvolvimento):

| Passo | Quem | Endpoint | Autenticação |
|---|---|---|---|
| 1 | Dispositivo sem credencial | `POST /iot/device/claim` (sensores, capacidades, modelo, hardwareId) → `pairingCode` `XXXX-XXXX`, `claimId`, `pollSecret` | nenhuma; limite por IP |
| 2 | Usuário (Web/Mobile) | `POST /iot/claims/lookup {code}` → dados do equipamento e dispositivos da própria conta que podem ser reconectados | JWT |
| 3 | Usuário | `POST /iot/claims/confirm {code, nome, deviceId?}` → novo dispositivo ou reconexão (mesmo `deviceId`, histórico preservado) | JWT |
| 4 | Dispositivo | `POST /iot/device/claim/poll {claimId, pollSecret}` → `PENDING` ou, uma única vez, `deviceId` + `deviceToken` | `pollSecret` |

Regras: código de 8 caracteres sem 0/O/1/I/L, válido por 10 min, uso único; código e `pollSecret` só como hash
(`iot-device-claims`, removidos por TTL). Não existe lista global de dispositivos: o código é o único meio de
identificar o equipamento. Reconexão só para dispositivos da mesma conta e com os mesmos sensores; a credencial
anterior deixa de valer na confirmação. "Desconectar" (`/revoke`) e "Remover" (`/unlink`) preservam o histórico.

**Dispositivo reconhecido após reiniciar.** O `deviceToken` fica só na RAM do firmware; depois de reiniciar, o
equipamento mostra um novo código. Se o `hardwareId` enviado pelo próprio equipamento (o MAC, no firmware atual) for
igual ao de um dispositivo da mesma conta, o `lookup` devolve `recognizedDeviceId` e marca `recognized: true` nesse
item de `reconnectable` (que vem primeiro). Web e Mobile pré-selecionam a reconexão: o usuário digita o código e
confirma, sem escolher nada. O `hardwareId` não autentica (um aparelho pode declarar qualquer valor) e só é
comparado dentro da conta de quem digitou o código; ele é gravado com `select: false` e não volta nas respostas.
Dispositivos antigos, sem `hardwareId`, passam a ser reconhecidos após a primeira reconexão.

`GET /iot/devices` passa a informar `ultimaMedicao` e `conexao`: `CONECTADO`, `AGUARDANDO_MEDICOES`,
`DESCONECTADO` (sem contato há mais de `CEOS_IOT_ONLINE_SECONDS`, padrão 600), `AGUARDANDO_PAREAMENTO`,
`REVOGADO` ou `HISTORICO`. Testes: `tests/integration/iot-claims.integration.cjs`.

## Segurança e publicação

O histórico Git contém URIs MongoDB com autenticação em commits antigos, inclusive
`345b22d`, `6256501` e `4628410`. Rotacionar os usuários/senhas MongoDB relacionados,
revogar acessos antigos e atualizar os segredos do serviço. Os valores não são
reproduzidos aqui. A limpeza atual não revoga credenciais expostas no histórico.
Não reescrever branches compartilhadas durante esta entrega.

O serviço Render existente é `srv-d12shlruibrs73fiv2jg`, branch `master`.
Publicar primeiro o Backend, validar o health interno e depois publicar a Function
App existente, inicialmente com Consumer desabilitado. Rollback de código deve
usar um deploy anterior ou revert via PR; manter dados e índices, sem exclusões.
