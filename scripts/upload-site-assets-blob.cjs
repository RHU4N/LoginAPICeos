// Envia as 12 ilustrações permitidas para o Blob privado da Vercel e confere o SHA-256.
// Uso: node scripts/upload-site-assets-blob.cjs <pasta> [--overwrite]
// Credencial no ambiente (BLOB_READ_WRITE_TOKEN ou OIDC + BLOB_STORE_ID), nunca em argumento.
const fs = require("node:fs/promises");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { TYPES, MAX_BYTES, BLOB_PREFIX } = require("../src/infrastructure/storage/SiteAssets");

const sha256 = (buffer) => createHash("sha256").update(buffer).digest("hex");

async function remoteHash(blob, pathname) {
  const result = await blob.get(pathname, { access: "private", useCache: false });
  if (!result) return null;
  return sha256(Buffer.from(await new Response(result.stream).arrayBuffer()));
}

async function uploadSiteAssets(directory, { blob = require("@vercel/blob"), overwrite = false, log = console.log } = {}) {
  // Valida os 12 arquivos antes de enviar qualquer um.
  const files = [];
  for (const name of Object.keys(TYPES)) {
    const body = await fs.readFile(path.join(directory, name)).catch(() => null);
    if (!body || !body.length || body.length > MAX_BYTES) throw new Error(`Arquivo ausente ou de tamanho inválido: ${name}`);
    files.push({ name, body, hash: sha256(body) });
  }
  const summary = { uploaded: 0, unchanged: 0 };
  for (const { name, body, hash } of files) {
    const pathname = BLOB_PREFIX + name;
    const current = await remoteHash(blob, pathname);
    if (current === hash) {
      summary.unchanged++;
      log(`Sem mudança: ${name}`);
      continue;
    }
    if (current && !overwrite) throw new Error(`Conteúdo diferente já existe (use --overwrite): ${name}`);
    await blob.put(pathname, body, {
      access: "private",
      addRandomSuffix: false,
      allowOverwrite: overwrite,
      contentType: TYPES[name],
    });
    if ((await remoteHash(blob, pathname)) !== hash) throw new Error(`SHA-256 divergente após o envio: ${name}`);
    summary.uploaded++;
    log(`Enviado e conferido: ${name} (${hash})`);
  }
  return summary;
}

module.exports = { uploadSiteAssets };

if (require.main === module) {
  const [directory, flag] = process.argv.slice(2);
  if (!directory || (flag && flag !== "--overwrite")) {
    console.error("Uso: node scripts/upload-site-assets-blob.cjs <pasta> [--overwrite]");
    process.exit(2);
  }
  uploadSiteAssets(directory, { overwrite: flag === "--overwrite" })
    .then(({ uploaded, unchanged }) => console.log(`Concluído: ${uploaded} enviados, ${unchanged} sem mudança.`))
    .catch((error) => {
      // Mensagens próprias acima; erros do provedor saem só pelo tipo.
      console.error(error.constructor === Error ? error.message : `Falha no armazenamento (${error.name}).`);
      process.exitCode = 1;
    });
}
