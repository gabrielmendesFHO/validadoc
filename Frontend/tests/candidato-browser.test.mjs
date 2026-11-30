import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, before, test } from "node:test";

const frontendUrl = process.env.CANDIDATE_TEST_URL;
const apiUrl = process.env.CANDIDATE_TEST_API_URL || "http://127.0.0.1:8000";
let browser;

before(async () => {
  if (!frontendUrl) return;
  const require = createRequire(import.meta.url);
  const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");
  browser = await chromium.launch({
    ...(process.env.BROWSER_EXECUTABLE ? { executablePath: process.env.BROWSER_EXECUTABLE } : {}),
  });
});

after(async () => { await browser?.close(); });

function candidatoTeste(name, run) {
  test(name, { skip: frontendUrl ? false : "Configure CANDIDATE_TEST_URL para executar os testes no navegador." }, async () => {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    page.setDefaultTimeout(4000);
    try {
      await page.addInitScript(() => {
        localStorage.setItem("access_token", "fixture");
        localStorage.setItem("usuario", JSON.stringify({ nome_completo: "Pessoa Candidata", perfil: "CANDIDATO" }));
      });
      await run(page);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
    } finally {
      await page.close();
    }
  });
}

const destinos = { PRE_CADASTRADO: "/kyc", KYC_PENDENTE: "/kyc", FAMILIA_PENDENTE: "/familia", DOCS_PENDENTES: "/upload" };
const item = (solicitado_id, status, extra = {}) => ({ solicitado_id, status, obrigatorio: true, ...extra });
const grupo = (titulo, documento) => ({ titulo, itens: [documento] });

async function simularApi(page, initialStatus, options = {}) {
  const state = { status: initialStatus, mutations: [], checklistReads: 0 };
  const headers = { "access-control-allow-origin": new URL(frontendUrl).origin, "access-control-allow-headers": "*" };
  await page.route(`${apiUrl}/**`, async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const method = request.method();
    const respond = (json) => route.fulfill({ headers, json });
    if (method === "OPTIONS") return route.fulfill({ status: 204, headers });
    if (method !== "GET") state.mutations.push({ path, body: request.postData() });
    if (path === "/inscricoes/minha/jornada") {
      return respond({
        inscricao_id: 42,
        status_funil: state.status,
        status_geral: options.resultado || "PENDENTE",
        parecer: options.parecer,
        proximo_destino: destinos[state.status] || "/acompanhamento",
      });
    }
    if (path === "/inscricoes/minha") return respond({ id: 42 });
    if (path === "/inscricoes/42/membros") return respond(state.membros || [{ id: 51, nome_completo: "Pessoa Familiar", parentesco: "Mãe" }]);
    if (path === "/inscricoes/42/membros/51" && method === "DELETE") {
      await options.aguardarExclusao?.();
      state.membros = [];
      return respond({ message: "Membro familiar removido com sucesso." });
    }
    if (path === "/inscricoes/42/membros/extrair-documento") {
      await options.aguardarExtracao?.();
      return respond({ nome: "Pessoa do Documento", cpf: null, tipo_detectado: "RG" });
    }
    if (path === "/inscricoes/42/kyc") {
      if (options.statusKyc) state.status = options.statusKyc;
      return respond({
        documentos: options.documentosKyc || [{ solicitado_id: 1, nome_documento: "RG", status: "PENDENTE" }],
        status_funil: state.status,
      });
    }
    if (path === "/inscricoes/42/checklist") {
      state.checklistReads++;
      if (state.checklistReads === options.falhaAoConsultar) {
        return route.fulfill({ status: 503, headers, json: { detail: "Consulta temporariamente indisponível." } });
      }
      return respond({
        candidato: { nome_completo: "Pessoa Candidata", checklist: [grupo("Identidade", item(1, "ENVIADO", { documento_id: 10 }))] },
        membros: [{
          membro_id: 51,
          nome_completo: "Pessoa Familiar",
          checklist: [
            grupo("Comprovante de renda", options.comprovante?.(state) || item(2, "ENVIADO")),
            grupo("Declaração", item(3, "ATENCAO", { mensagem_feedback: "A equipe vai conferir a assinatura." })),
          ],
        }],
      });
    }
    if (path === "/documentos/upload") {
      if (options.aguardarUpload) {
        await options.aguardarUpload();
        return route.fulfill({ status: 503, headers, json: { detail: "Não foi possível receber o comprovante agora." } });
      }
      return respond({ status: "PROCESSANDO_IA" });
    }
    if (path === "/documentos/10/arquivo") return route.fulfill({ headers, contentType: "application/pdf", body: "%PDF-1.4" });
    if (path === "/inscricoes/42/documentos/concluir") {
      state.status = "PRONTO_AUDITORIA";
      return respond({ status_funil: state.status, mensagem: "Documentos enviados para auditoria." });
    }
    return route.fulfill({ status: 404, headers, json: { detail: `Rota sem fixture ${path}` } });
  });
  return state;
}

function ir(page, path) {
  return page.goto(new URL(path, frontendUrl).href);
}

async function visivel(locator) {
  await locator.waitFor({ state: "visible" });
}

candidatoTeste("a retomada da inscrição aponta a ação de identidade antes da linha do tempo", async (page) => {
  await simularApi(page, "PRE_CADASTRADO");
  await ir(page, "/acompanhamento");
  const acao = page.getByRole("link", { name: "Validar minha identidade" });
  await visivel(acao);
  const linhaDoTempo = await page.getByRole("heading", { name: "Linha do tempo" }).boundingBox();
  const { y, height } = await acao.boundingBox();
  assert.ok(y + height < linhaDoTempo.y && y + height <= 844);
  await acao.click();
  await visivel(page.getByRole("heading", { name: "Valide sua identidade" }));
  await visivel(page.getByText("Envie uma imagem legível da frente do RG."));
  await visivel(page.getByRole("button", { name: "Selecionar arquivo" }));
});

candidatoTeste("a inscrição encerrada mostra o resultado e preserva a consulta de comprovantes e família", async (page) => {
  const state = await simularApi(page, "CONCLUIDO", { resultado: "NAO_APTO", parecer: "Critério de renda acima do limite." });
  await ir(page, "/acompanhamento");
  await visivel(page.getByRole("heading", { name: "Inscrição não apta" }));
  await visivel(page.getByText("Critério de renda acima do limite."));
  assert.equal(await page.getByText("NAO_APTO", { exact: true }).count(), 0);
  await page.getByRole("link", { name: "Consultar comprovantes" }).click();
  await visivel(page.getByRole("heading", { name: "Comprovantes em consulta" }));
  assert.equal(await page.locator('input[type="file"]').count(), 0);
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Baixar Identidade" }).click();
  assert.match((await download).suggestedFilename(), /identidade\.pdf/i);
  await ir(page, "/familia");
  await visivel(page.getByText("Pessoa Familiar"));
  assert.equal(await page.getByRole("button", { name: /Editar|Excluir|Ir para Envio/ }).count(), 0);
  assert.equal(await page.getByText("Adicionar membro", { exact: true }).count(), 0);
  assert.deepEqual(state.mutations, []);
});

candidatoTeste("análise pela equipe suspende ações do candidato e explica a espera", async (page) => {
  const state = await simularApi(page, "PRONTO_AUDITORIA", { resultado: "REVISAO_MANUAL" });
  await ir(page, "/acompanhamento");
  await visivel(page.getByRole("heading", { name: "Em análise pela equipe" }));
  await page.getByRole("link", { name: "Consultar comprovantes" }).click();
  await visivel(page.getByRole("heading", { name: "Em análise pela equipe" }));
  assert.equal(await page.getByRole("button", { name: "Enviar para análise" }).count(), 0);
  assert.equal(await page.locator('input[type="file"]').count(), 0);
  await ir(page, "/familia");
  await visivel(page.getByText("Pessoa Familiar"));
  assert.equal(await page.getByRole("button", { name: /Editar|Excluir|Ir para Envio/ }).count(), 0);
  assert.deepEqual(state.mutations, []);
});

candidatoTeste("o reenvio corrige apenas o comprovante rejeitado e libera a confirmação após o processamento", async (page) => {
  const state = await simularApi(page, "DOCS_PENDENTES", {
    falhaAoConsultar: 3,
    comprovante: ({ mutations, checklistReads }) => {
      if (!mutations.length) return item(2, "REJEITADO", { mensagem_feedback: "Envie uma imagem que mostre o mês de referência." });
      return item(2, checklistReads < 3 ? "PROCESSANDO" : "ENVIADO");
    },
  });
  await ir(page, "/dashboard");
  const bloqueios = page.getByRole("region", { name: "Pendências obrigatórias" });
  await visivel(bloqueios.getByText("Pessoa Familiar"));
  await visivel(bloqueios.getByText("Envie uma imagem que mostre o mês de referência."));
  assert.equal(await page.getByRole("button", { name: "Enviar para análise" }).isDisabled(), true);
  const reenviar = bloqueios.getByRole("button", { name: "Reenviar Comprovante de renda" });
  const { y, height } = await reenviar.boundingBox();
  assert.ok(y + height <= 844, "O primeiro reenvio deve caber na tela inicial.");
  const chooser = page.waitForEvent("filechooser");
  await reenviar.click();
  await (await chooser).setFiles({ name: "comprovante.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4") });
  await visivel(bloqueios.getByText("Em processamento", { exact: true }));
  await bloqueios.waitFor({ state: "hidden", timeout: 10000 });
  await page.getByRole("button", { name: /Pessoa Familiar/ }).click();
  await visivel(page.getByText("Recebido para revisão", { exact: true }));
  await page.getByRole("button", { name: "Enviar para análise" }).click();
  await visivel(page.getByRole("status").getByText("Documentos enviados para análise."));
  await visivel(page.getByRole("heading", { name: "Em análise pela equipe" }));
  assert.deepEqual(state.mutations.map(({ path }) => path), ["/documentos/upload", "/inscricoes/42/documentos/concluir"]);
  assert.match(state.mutations[0].body, /name="membro_id"\r\n\r\n51/);
  assert.match(state.mutations[0].body, /name="solicitado_id"\r\n\r\n2/);
});

candidatoTeste("a validação de identidade em processamento se atualiza e libera o grupo familiar", async (page) => {
  const state = await simularApi(page, "KYC_PENDENTE", {
    documentosKyc: [{ solicitado_id: 1, nome_documento: "RG", status: "PROCESSANDO_IA" }],
  });
  await ir(page, "/kyc");
  await visivel(page.getByRole("status").getByText("Validando seu documento. A atualização aparece aqui."));
  assert.equal(await page.getByRole("button", { name: "Selecionar arquivo" }).count(), 0);
  state.status = "FAMILIA_PENDENTE";
  await page.getByRole("heading", { name: "Identidade validada" }).waitFor({ state: "visible", timeout: 10000 });
  await page.getByRole("link", { name: "Continuar para grupo familiar" }).click();
  await visivel(page.getByRole("heading", { name: "Membros da família" }));
  await visivel(page.getByRole("button", { name: "Adicionar membro" }));
  assert.deepEqual(state.mutations, []);
});

candidatoTeste("um reenvio em andamento bloqueia o mesmo comprovante e mantém o feedback se o envio falhar", async (page) => {
  const upload = Promise.withResolvers();
  const iniciouUpload = Promise.withResolvers();
  const motivoRecusa = "Envie uma imagem que mostre o mês de referência.";
  const state = await simularApi(page, "DOCS_PENDENTES", {
    comprovante: () => item(2, "REJEITADO", { mensagem_feedback: motivoRecusa }),
    aguardarUpload() {
      iniciouUpload.resolve();
      return upload.promise;
    },
  });
  try {
    await ir(page, "/dashboard");
    await page.getByRole("button", { name: /Pessoa Familiar/ }).click();
    const botoesReenviar = page.getByRole("button", { name: "Reenviar Comprovante de renda", exact: true });
    assert.equal(await botoesReenviar.count(), 2);
    const escolha = page.waitForEvent("filechooser");
    await botoesReenviar.first().click();
    await (await escolha).setFiles({ name: "comprovante.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4") });
    await iniciouUpload.promise;
    assert.equal(await botoesReenviar.first().isDisabled(), true);
    assert.equal(await botoesReenviar.last().isDisabled(), true);
    upload.resolve();
    await visivel(page.getByRole("alert").getByText("Não foi possível receber o comprovante agora."));
    const pendencias = page.getByRole("region", { name: "Pendências obrigatórias" });
    await visivel(pendencias.getByText(motivoRecusa));
    assert.equal(await botoesReenviar.first().isEnabled(), true);
    assert.deepEqual(state.mutations.map(({ path }) => path), ["/documentos/upload"]);
  } finally {
    upload.resolve();
  }
});

candidatoTeste("a equipe pode devolver a inscrição para correção com orientação visível", async (page) => {
  const parecer = "O comprovante de renda precisa mostrar o mês de referência.";
  await simularApi(page, "DOCS_PENDENTES", { resultado: "CORRECAO_SOLICITADA", parecer });
  await ir(page, "/acompanhamento");
  await visivel(page.getByRole("heading", { name: "Corrija os comprovantes solicitados" }));
  await visivel(page.getByText(parecer));
  await page.getByRole("link", { name: "Ver meus comprovantes" }).click();
  await visivel(page.getByText(parecer));
  await visivel(page.getByRole("button", { name: "Enviar para análise" }));
});

candidatoTeste("uma inscrição abandonada conserva a consulta sem oferecer retomada", async (page) => {
  await simularApi(page, "ABANDONO");
  await ir(page, "/acompanhamento");
  await visivel(page.getByRole("heading", { name: "Inscrição abandonada" }));
  assert.equal(await page.getByRole("link", { name: "Continuar minha inscrição" }).count(), 0);
  await page.getByRole("link", { name: "Consultar grupo familiar" }).click();
  await visivel(page.getByText("Pessoa Familiar"));
  assert.equal(await page.getByRole("button", { name: "Editar" }).count(), 0);
});

candidatoTeste("o KYC reconhece a aprovação registrada entre as consultas de jornada e identidade", async (page) => {
  const state = await simularApi(page, "KYC_PENDENTE", {
    statusKyc: "FAMILIA_PENDENTE",
    documentosKyc: [{ solicitado_id: 1, nome_documento: "RG", status: "CONCLUIDO" }],
  });
  await ir(page, "/kyc");
  await page.getByRole("link", { name: "Continuar para grupo familiar" }).click();
  await visivel(page.getByRole("heading", { name: "Membros da família" }));
  assert.deepEqual(state.mutations, []);
});

candidatoTeste("o acompanhamento usa a etapa retornada pelo KYC se a validação terminou entre consultas", async (page) => {
  await simularApi(page, "KYC_PENDENTE", {
    statusKyc: "FAMILIA_PENDENTE",
    documentosKyc: [{ solicitado_id: 1, nome_documento: "RG", status: "CONCLUIDO" }],
  });
  await ir(page, "/acompanhamento");
  await page.getByRole("link", { name: "Informar grupo familiar" }).click();
  await visivel(page.getByRole("heading", { name: "Membros da família" }));
});

candidatoTeste("o verso do RG não impede a retomada da validação de identidade", async (page) => {
  await simularApi(page, "KYC_PENDENTE", {
    documentosKyc: [
      { solicitado_id: 1, nome_documento: "RG", status: "PENDENTE" },
      { solicitado_id: 2, nome_documento: "RG_VERSO", status: "PROCESSANDO_IA" },
    ],
  });
  await ir(page, "/acompanhamento");
  await page.getByRole("link", { name: "Continuar validação" }).click();
  await visivel(page.getByRole("button", { name: "Selecionar arquivo" }));
});

candidatoTeste("a leitura do documento não pode preencher a ficha de outro membro", async (page) => {
  const extracao = Promise.withResolvers();
  const iniciouExtracao = Promise.withResolvers();
  await simularApi(page, "FAMILIA_PENDENTE", {
    aguardarExtracao() {
      iniciouExtracao.resolve();
      return extracao.promise;
    },
  });
  try {
    await ir(page, "/familia");
    await page.locator('input[type="file"]').setInputFiles({ name: "identidade.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4") });
    await iniciouExtracao.promise;
    const editar = page.getByRole("button", { name: "Editar", exact: true });
    assert.equal(await editar.isDisabled(), true);
    extracao.resolve();
    await visivel(page.getByText(/Nome identificado: Pessoa do Documento/));
    await editar.click();
    assert.equal(await page.locator('input[name="nome_completo"]').inputValue(), "Pessoa Familiar");
    assert.equal(await page.getByText(/Nome identificado: Pessoa do Documento/).count(), 0);
  } finally {
    extracao.resolve();
  }
});

candidatoTeste("a composição familiar espera a exclusão terminar antes de permitir confirmação", async (page) => {
  const exclusao = Promise.withResolvers();
  const iniciouExclusao = Promise.withResolvers();
  await simularApi(page, "FAMILIA_PENDENTE", {
    aguardarExclusao() {
      iniciouExclusao.resolve();
      return exclusao.promise;
    },
  });
  try {
    page.on("dialog", (dialog) => dialog.accept());
    await ir(page, "/familia");
    await page.getByRole("button", { name: "Excluir", exact: true }).click();
    await iniciouExclusao.promise;
    const confirmar = page.getByRole("button", { name: "Confirmar e ir para comprovantes" });
    assert.equal(await confirmar.isDisabled(), true);
    exclusao.resolve();
    await visivel(page.getByText("Nenhum membro cadastrado ainda."));
    assert.equal(await confirmar.isEnabled(), true);
  } finally {
    exclusao.resolve();
  }
});
