import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, before, test } from "node:test";

const frontendUrl = process.env.ANALYST_TEST_URL;
const apiUrl = process.env.ANALYST_TEST_API_URL || "http://127.0.0.1:8000";
const skip = frontendUrl ? false : "Configure ANALYST_TEST_URL para executar os testes no navegador.";
let browser;

before(async () => {
  if (skip) return;
  const require = createRequire(import.meta.url);
  const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");
  browser = await chromium.launch({ executablePath: process.env.BROWSER_EXECUTABLE });
});
after(async () => { await browser?.close(); });

async function abrirPagina(t, responder) {
  const page = await browser.newPage();
  t.after(() => page.close());
  page.setDefaultTimeout(3000);
  await page.addInitScript(() => {
    localStorage.setItem("access_token", "token-ficticio");
    localStorage.setItem("usuario", JSON.stringify({ nome_completo: "Analista Fictício", perfil: "ANALISTA" }));
  });
  const headers = {
    "access-control-allow-origin": new URL(frontendUrl).origin,
    "access-control-allow-headers": "*",
    "access-control-allow-methods": "GET, POST, PUT, OPTIONS",
  };
  await page.route(`${apiUrl}/**`, async route => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers });
    return responder(new URL(request.url()), request, (json, status = 200) => route.fulfill({ headers, json, status }));
  });
  return page;
}

const candidato = { nome_completo: "Bruno Fictício", cpf: null, email: "bruno@example.invalid" };
const processo = { id: 7, nome: "Edital fictício", edital: "2026.2", renda_per_capita_limite: 300 };
const inscricao = { id: 52, status_funil: "PRONTO_AUDITORIA", status_geral: "PENDENTE", parecer: null, inconsistencias: [], renda_per_capita_calculada: 0 };
const documento = { id: 12, categoria: "RG", pessoa: candidato.nome_completo, membro_id: null,
  vigente: true, obrigatorio: true, status_processamento: "CONCLUIDO", status_auditoria: "PENDENTE",
  nome_arquivo: "rg.png", mime_type: "image/png", arquivo_url: "/documentos/12/arquivo",
  parecer_ia: "Primeira conferência.", dados_extraidos: { nome: candidato.nome_completo } };
const outroDocumento = { ...documento, id: 14, categoria: "HOLERITE", nome_arquivo: "holerite.png", arquivo_url: "/documentos/14/arquivo" };

function lista(nome) {
  return { itens: [{ inscricao_id: 52, candidato: nome, email: candidato.email, status_funil: inscricao.status_funil,
    acessou: true, com_dificuldade: false, ausente: false, documentos_com_erro: 0, ultimo_acesso: null }],
  pagina: 1, por_pagina: 100, total: 1 };
}

test("o painel mantém o resultado mais recente quando a busca anterior termina depois", { skip }, async t => {
  let liberarRespostaAntiga;
  const respostaAntiga = new Promise(resolve => { liberarRespostaAntiga = resolve; });
  const page = await abrirPagina(t, async (url, _request, enviar) => {
    if (url.pathname === "/dashboard/metricas") return enviar({ total: 1, por_status: {}, concluidas: 0, com_dificuldade: 0, prontas_auditoria: 1 });
    if (url.pathname === "/dashboard/fila") return enviar({ itens: [], total: 0, editais: [], contadores: {} });
    if (url.pathname === "/inscricoes/dashboard/candidatos") {
      const busca = url.searchParams.get("busca");
      if (busca === "anterior") {
        await respostaAntiga;
        return enviar(lista("Resultado anterior"));
      }
      return enviar(lista(busca === "recente" ? "Resultado recente" : candidato.nome_completo));
    }
    return enviar({}, 404);
  });
  await page.goto(`${frontendUrl}/dashboard`);
  const busca = page.getByRole("textbox", { name: "Buscar candidato ou inscrição" });
  await page.getByRole("row", { name: /Bruno Fictício/ }).waitFor();
  try {
    await Promise.all([
      page.waitForRequest(request => new URL(request.url()).searchParams.get("busca") === "anterior"),
      busca.fill("anterior"),
    ]);
    await busca.fill("recente");
    await page.getByRole("row", { name: /Resultado recente/ }).waitFor();
  } finally {
    liberarRespostaAntiga();
  }
  // Aguarda o navegador terminar a requisição anterior, com sucesso ou cancelamento.
  await page.waitForFunction(() => performance.getEntriesByType("resource").some(entry => entry.name.includes("busca=anterior")));
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await page.getByRole("row", { name: /Resultado recente/ }).count(), 1);
  assert.equal(await page.getByRole("row", { name: /Resultado anterior/ }).count(), 0);
});

test("o detalhe de inscrição abre os documentos na auditoria", { skip }, async t => {
  const page = await abrirPagina(t, (url, _request, enviar) => {
    if (url.pathname === "/inscricoes/52/detalhe") return enviar({ inscricao, processo,
      candidato: { ...candidato, nome: candidato.nome_completo }, membros: [], documentos_enviados: [] });
    if (url.pathname === "/auditoria/52") return enviar({ inscricao, processo, candidato, membros: [], documentos: [] });
    return enviar({}, 404);
  });
  await page.goto(`${frontendUrl}/detalhe/52`);
  await page.getByRole("button", { name: "Documentos", exact: true }).click();
  await page.getByText("Ver todos os documentos", { exact: true }).click();
  await page.getByRole("heading", { name: "Auditoria documental" }).waitFor();
  assert.equal(new URL(page.url()).pathname, "/auditoria/52");
});

test("a identidade validada avança o histórico para a etapa familiar", { skip }, async t => {
  const page = await abrirPagina(t, (url, _request, enviar) => {
    if (url.pathname === "/inscricoes/52/detalhe") return enviar({ inscricao: { ...inscricao, status_funil: "KYC_VALIDADO" },
      processo, candidato: { ...candidato, nome: candidato.nome_completo }, membros: [], documentos_enviados: [] });
    return enviar({}, 404);
  });
  await page.goto(`${frontendUrl}/detalhe/52`);
  await page.getByRole("button", { name: "Histórico" }).click();
  const etapas = page.locator(".horizontal-steps");
  assert.deepEqual(await etapas.locator(".complete span").allTextContents(), ["Pré-cadastro", "KYC"]);
  assert.deepEqual(await etapas.locator(".current span").allTextContents(), ["Família"]);
});

test("o detalhe mostra o valor de renda per capita quando a renda é zero", { skip }, async t => {
  const page = await abrirPagina(t, (url, _request, enviar) => {
    if (url.pathname === "/inscricoes/52/detalhe") return enviar({ inscricao, processo,
      candidato: { ...candidato, nome: candidato.nome_completo }, membros: [], documentos_enviados: [] });
    return enviar({}, 404);
  });
  await page.goto(`${frontendUrl}/detalhe/52`);
  await page.getByText(/Renda Per Capita Calculada: R\$\s*0/).waitFor();
});

test("a reconsulta da auditoria atualiza os dados do documento selecionado", { skip }, async t => {
  let conferido = false;
  const page = await abrirPagina(t, (url, request, enviar) => {
    if (url.pathname === "/auditoria/52") {
      const documentos = conferido ? [{ ...documento, parecer_ia: "Leitura atualizada." }] : [documento];
      return enviar({ inscricao, processo, candidato, membros: [], documentos });
    }
    if (url.pathname === "/inscricoes/52/auditar" && request.method() === "POST") {
      conferido = true;
      return enviar({ status_geral: "PENDENTE", parecer: null });
    }
    return enviar({}, 404);
  });
  await page.goto(`${frontendUrl}/auditoria/52?documento=12`);
  await page.getByText("Primeira conferência.", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Executar conferência automática" }).click();
  await page.getByText("Leitura atualizada.", { exact: true }).waitFor();
  assert.equal(await page.getByText("Primeira conferência.", { exact: true }).count(), 0);
});

test("a devolução de um comprovante preserva a seleção feita enquanto a resposta está pendente", { skip }, async t => {
  let liberarRespostaDevolucao;
  const respostaDevolucao = new Promise(resolve => { liberarRespostaDevolucao = resolve; });
  let documentoDevolvido;
  const page = await abrirPagina(t, async (url, request, enviar) => {
    if (url.pathname === "/auditoria/52") return enviar({ inscricao, processo, candidato, membros: [], documentos: [documento, outroDocumento] });
    if (url.pathname === "/inscricoes/52/devolver-para-correcao" && request.method() === "POST") {
      documentoDevolvido = request.postDataJSON().documento_id;
      await respostaDevolucao;
      return enviar({ status_funil: "DOCS_PENDENTES", status_geral: "CORRECAO_SOLICITADA", parecer: "Corrija a imagem do RG." });
    }
    return enviar({}, 404);
  });
  await page.goto(`${frontendUrl}/auditoria/52?documento=12`);
  await page.getByText("Solicitar correção ao candidato", { exact: true }).click();
  await page.getByLabel("Orientação ao candidato").fill("Corrija a imagem do RG.");
  try {
    await Promise.all([
      page.waitForRequest(request => request.method() === "POST" && request.url().endsWith("/devolver-para-correcao")),
      page.getByRole("button", { name: "Devolver para correção" }).click(),
    ]);
    await page.getByRole("button", { name: /Holerite/ }).click();
  } finally {
    liberarRespostaDevolucao();
  }
  await page.getByText("Correção solicitada. Aguardando o candidato concluir o reenvio.", { exact: true }).waitFor();
  assert.equal(documentoDevolvido, 12);
  assert.equal(await page.getByRole("button", { name: /Holerite/, pressed: true }).count(), 1);
});

test("a orientação de correção não acompanha a troca de comprovante", { skip }, async t => {
  const page = await abrirPagina(t, (url, _request, enviar) => {
    if (url.pathname === "/auditoria/52") return enviar({ inscricao, processo, candidato, membros: [], documentos: [documento, outroDocumento] });
    return enviar({}, 404);
  });
  await page.goto(`${frontendUrl}/auditoria/52?documento=12`);
  await page.getByText("Solicitar correção ao candidato", { exact: true }).click();
  const orientacao = page.getByLabel("Orientação ao candidato");
  await orientacao.fill("Corrija a imagem do RG.");
  await page.getByRole("button", { name: /Holerite/ }).click();
  assert.equal(await orientacao.inputValue(), "");
  assert.equal(await page.getByRole("button", { name: "Devolver para correção" }).isDisabled(), true);
});

test("o resumo só permite voltar quando a página está além do fim da lista", { skip }, async t => {
  const page = await abrirPagina(t, (url, _request, enviar) => {
    if (url.pathname === "/dashboard/metricas") return enviar({ total: 1, por_status: {}, concluidas: 0, com_dificuldade: 0, prontas_auditoria: 1 });
    if (url.pathname === "/dashboard/fila") return enviar({ itens: [], total: 0, editais: [], contadores: {} });
    if (url.pathname === "/inscricoes/dashboard/candidatos") {
      const pagina = Number(url.searchParams.get("pagina") || 1);
      return enviar({ ...lista(candidato.nome_completo), itens: pagina === 1 ? lista(candidato.nome_completo).itens : [], pagina, por_pagina: 20 });
    }
    return enviar({}, 404);
  });
  await page.goto(`${frontendUrl}/dashboard?resumo=todas&resumo_pagina=2`);
  const dialogo = page.getByRole("dialog");
  await dialogo.getByText("Nenhuma inscrição encontrada.").waitFor();
  assert.equal(await dialogo.getByRole("button", { name: "Próxima página do resumo" }).isDisabled(), true);
  await dialogo.getByRole("button", { name: "Voltar à primeira página" }).click();
  await dialogo.getByRole("button", { name: /Ver resumo de Bruno Fictício/ }).waitFor();
});

test("a busca de candidatos aceita até o limite de cem caracteres da API", { skip }, async t => {
  const page = await abrirPagina(t, (url, _request, enviar) => {
    if (url.pathname === "/dashboard/metricas") return enviar({ total: 1, por_status: {}, concluidas: 0, com_dificuldade: 0, prontas_auditoria: 1 });
    if (url.pathname === "/dashboard/fila") return enviar({ itens: [], total: 0, editais: [], contadores: {} });
    if (url.pathname === "/inscricoes/dashboard/candidatos") return enviar(lista(candidato.nome_completo));
    return enviar({}, 404);
  });
  await page.goto(`${frontendUrl}/dashboard`);
  const busca = page.getByRole("textbox", { name: "Buscar candidato ou inscrição" });
  await busca.fill("a".repeat(101));
  assert.equal((await busca.inputValue()).length, 100);
});

test("o resumo mostra a correção solicitada e a orientação ao candidato", { skip }, async t => {
  const orientacao = "Envie novamente o RG com a margem visível.";
  const page = await abrirPagina(t, (url, _request, enviar) => {
    if (url.pathname === "/dashboard/metricas") return enviar({ total: 1, por_status: {}, concluidas: 0, com_dificuldade: 0, prontas_auditoria: 0 });
    if (url.pathname === "/dashboard/fila") return enviar({ itens: [], total: 0, editais: [], contadores: {} });
    if (url.pathname === "/inscricoes/dashboard/candidatos") return enviar(lista(candidato.nome_completo));
    if (url.pathname === "/dashboard/inscricoes/52/resumo") return enviar({
      inscricao_id: 52, candidato: candidato.nome_completo, email: candidato.email, status_funil: "DOCS_PENDENTES",
      com_dificuldade: false, alertas_dificuldade: 0, pessoas: [{
        membro_id: null, nome: candidato.nome_completo, tipo: "Titular",
        documentos: [{ id: 12, solicitado_id: 1, categoria: "RG", obrigatorio: true,
          status: "CORRECAO_SOLICITADA", status_auditoria: "POSSIVEL_DIVERGENCIA", motivo: orientacao }],
      }],
    });
    return enviar({}, 404);
  });
  await page.goto(`${frontendUrl}/dashboard?resumo=todas&inscricao=52`);
  const dialogo = page.getByRole("dialog");
  await dialogo.getByText(orientacao, { exact: true }).waitFor();
  const status = dialogo.getByText("Correção solicitada", { exact: true });
  assert.equal(await status.count(), 1);
  assert.equal(await status.evaluate(elemento => elemento.classList.contains("warning")), true);
});

test("a auditoria consulta envios anteriores e registra o parecer da inscrição", { skip }, async t => {
  let parecerEnviado;
  const envioAnterior = { ...documento, id: 11, vigente: false, nome_arquivo: "rg-anterior.png",
    arquivo_url: "/documentos/11/arquivo", status_processamento: "REJEITADO", parecer_ia: "Envio anterior ilegível." };
  const page = await abrirPagina(t, (url, request, enviar) => {
    if (url.pathname === "/auditoria/52") return enviar({ inscricao, processo, candidato, membros: [], documentos: [documento, envioAnterior] });
    if (url.pathname === "/auditoria/52/parecer" && request.method() === "PUT") {
      parecerEnviado = request.postDataJSON();
      return enviar({ inscricao_id: 52, decisao: "APROVAR", status_geral: "APTO", status_funil: "CONCLUIDO",
        parecer: parecerEnviado.justificativa, analista_id: 1 });
    }
    return enviar({}, 404);
  });
  await page.goto(`${frontendUrl}/auditoria/52`);
  await page.getByRole("button", { name: /rg-anterior.png/ }).click();
  await page.getByText("Envio anterior ilegível.", { exact: true }).waitFor();
  await page.getByText("Solicitar correção ao candidato", { exact: true }).click();
  await page.getByText("Selecione na lista a versão atual de um comprovante obrigatório já processado.").waitFor();
  await page.getByRole("button", { name: "Aprovar", exact: true }).click();
  await page.getByRole("textbox", { name: /Justificativa/ }).fill("Documentos vigentes conferidos.");
  await page.getByRole("button", { name: "Salvar parecer" }).click();
  await page.getByRole("status").filter({ hasText: "Parecer salvo. Resultado: Apto." }).waitFor();
  assert.deepEqual(parecerEnviado, { decisao: "APROVAR", justificativa: "Documentos vigentes conferidos." });
});
