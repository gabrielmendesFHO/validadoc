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

const candidato = {
  inscricao_id: 52, candidato: "Bruno Fictício", email: "bruno@example.invalid",
  processo_id: 7, processo: "Bolsa fictícia", status_funil: "PRONTO_AUDITORIA",
  categoria: "ATENCAO", motivo: "REVISAO_MANUAL", responsavel: "ANALISTA",
  ultima_atividade: "2026-10-05T11:00:00",
};
const editais = [{ id: 7, nome: "Bolsa fictícia" }];
const inscricoes = Array.from({ length: 21 }, (_, indice) => ({ ...candidato, inscricao_id: 32 + indice }));

async function simularApi(page) {
  const state = { falharFila: false, consultas: [] };
  const headers = { "access-control-allow-origin": new URL(frontendUrl).origin, "access-control-allow-headers": "*" };
  await page.route(`${apiUrl}/**`, async route => {
    const request = route.request();
    const { pathname, searchParams } = new URL(request.url());
    const enviar = (json, status = 200) => route.fulfill({ headers, json, status });
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers });

    if (pathname === "/dashboard/fila") {
      state.consultas.push(Object.fromEntries(searchParams));
      if (state.falharFila) return enviar({ detail: "Falha sintética." }, 503);
      const pagina = Number(searchParams.get("pagina") || 1);
      const por_pagina = Number(searchParams.get("por_pagina") || 20);
      const processo = searchParams.get("processo_id");
      const categoria = searchParams.get("categoria");
      const busca = searchParams.get("busca")?.toLowerCase() || "";
      const doEdital = inscricoes.filter(item => !processo || String(item.processo_id) === processo);
      const filtradas = doEdital.filter(item => (!categoria || item.categoria === categoria)
        && item.candidato.toLowerCase().includes(busca));
      return enviar({
        itens: filtradas.slice((pagina - 1) * por_pagina, pagina * por_pagina),
        total: filtradas.length, pagina, por_pagina, editais,
        contadores: { PRONTAS: 0, ATENCAO: doEdital.length, AGUARDANDO_CANDIDATO: 0 },
      });
    }
    if (pathname === "/dashboard/metricas") {
      return enviar({ total: 21, por_status: { PRONTO_AUDITORIA: 21 }, com_dificuldade: 0, prontas_auditoria: 21, concluidas: 0 });
    }
    if (pathname === "/inscricoes/dashboard/candidatos") {
      const itens = searchParams.get("busca") === "52" ? [candidato] : [];
      return enviar({ itens, total: itens.length, pagina: 1, por_pagina: 20 });
    }
    if (pathname === "/dashboard/inscricoes/52/resumo") {
      return enviar({
        inscricao_id: 52, candidato: candidato.candidato, email: candidato.email,
        status_funil: candidato.status_funil, com_dificuldade: true, alertas_dificuldade: 0,
        pessoas: [{ membro_id: null, nome: candidato.candidato, tipo: "Titular", documentos: [
          { id: 12, solicitado_id: 1, categoria: "RG", obrigatorio: true, status: "CONCLUIDO", motivo: "Revisão necessária." },
        ] }],
      });
    }
    if (pathname === "/auditoria/52") {
      return enviar({
        inscricao: { id: 52, status_funil: candidato.status_funil, status_geral: "REVISAO_MANUAL", inconsistencias: [] },
        candidato: { nome_completo: candidato.candidato }, membros: [],
        documentos: [{
          id: 12, categoria: "RG", pessoa: candidato.candidato, status_processamento: "CONCLUIDO",
          nome_arquivo: "rg.png", mime_type: "image/png", arquivo_url: "/documentos/12/arquivo",
        }],
      });
    }
    if (pathname === "/documentos/12/arquivo") {
      return route.fulfill({ headers, contentType: "image/png",
        body: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGMAAQAABQABDQottAAAAABJRU5ErkJggg==", "base64") });
    }
    return enviar({ detail: "Rota sem fixture." }, 404);
  });
  return state;
}

async function novaPagina(perfil) {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  page.setDefaultTimeout(8000);
  await page.addInitScript(perfilSessao => {
    localStorage.setItem("access_token", "fixture");
    localStorage.setItem("usuario", JSON.stringify({ perfil: perfilSessao, nome_completo: "Pessoa Analista" }));
  }, perfil);
  return page;
}

test("a fila de 390 px mantém os filtros e a busca privada ao retornar da auditoria e do resumo", { skip }, async () => {
  const page = await novaPagina("ANALISTA");
  try {
    const state = await simularApi(page);
    await page.goto(new URL("/dashboard", frontendUrl).href, { waitUntil: "domcontentloaded", timeout: 30000 });
    await page.getByRole("heading", { name: "Visão geral do processo seletivo" }).waitFor();
    assert.equal(await page.getByRole("link", { name: "Pré-cadastro" }).count(), 0);
    const edital = page.getByLabel("Filtrar fila por edital");
    await edital.selectOption("7");
    const contador = page.getByRole("link", { name: /Precisam de atenção/ });
    await contador.getByText("21", { exact: true }).waitFor();
    assert.equal(await page.locator(".fila-preview").evaluate(preview => Boolean(
      preview.compareDocumentPosition(document.querySelector(".bi-chart-grid")) & Node.DOCUMENT_POSITION_FOLLOWING,
    )), true);
    await contador.click();
    const busca = page.getByRole("textbox", { name: "Buscar candidato ou inscrição" });
    await busca.fill("Bruno Fictício");
    const revisar = page.getByRole("link", { name: "Revisar inscrição de Bruno Fictício" });
    await revisar.first().waitFor();
    await page.getByRole("button", { name: "Próxima página da fila" }).click();
    await page.getByText("Página 2", { exact: true }).waitFor();
    await revisar.click();
    await page.getByRole("heading", { name: "Auditoria documental" }).waitFor();
    await page.getByRole("button", { name: "Voltar para a fila" }).click();
    await revisar.waitFor();
    assert.equal(await busca.inputValue(), "Bruno Fictício");
    assert.deepEqual(state.consultas.at(-1), {
      busca: "Bruno Fictício", categoria: "ATENCAO", processo_id: "7", pagina: "2", por_pagina: "20",
    });
    assert.equal(new URL(page.url()).searchParams.has("busca"), false);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);

    await page.getByRole("button", { name: "Ver resumo de Bruno Fictício" }).click();
    const resumo = page.getByRole("dialog");
    await resumo.getByRole("link", { name: /Abrir RG/ }).click();
    await page.locator('.audit-document-option[aria-pressed="true"]').waitFor();
    await page.getByRole("button", { name: "Voltar ao resumo" }).click();
    await resumo.getByText("Revisão necessária.", { exact: true }).waitFor();
    await resumo.getByRole("button", { name: "Fechar resumo" }).click();
    await page.getByText("Página 2", { exact: true }).waitFor();
    assert.equal(await busca.inputValue(), "Bruno Fictício");
    assert.equal(await edital.inputValue(), "7");
  } finally {
    await page.close();
  }
});

test("uma falha na fila permite tentar de novo e só mostra vazio após a resposta", { skip }, async () => {
  const page = await novaPagina("ADMIN");
  try {
    const state = await simularApi(page);
    state.falharFila = true;
    await page.goto(new URL("/fila-auditoria", frontendUrl).href, { waitUntil: "domcontentloaded", timeout: 30000 });
    await page.getByRole("link", { name: "Pré-cadastro" }).waitFor();
    await page.getByText("Carregando fila...", { exact: true }).waitFor();
    await page.getByRole("alert").getByText("Falha sintética.").waitFor();
    assert.equal(await page.getByText(/Nenhuma inscrição encontrada/).count(), 0);
    state.falharFila = false;
    await page.getByRole("button", { name: "Tentar novamente" }).click();
    await page.getByRole("list", { name: "Inscrições da fila" }).waitFor();
    await page.getByRole("textbox", { name: "Buscar candidato ou inscrição" }).fill("Sem resultados");
    await page.getByText(/Nenhuma inscrição encontrada/).waitFor();
  } finally {
    await page.close();
  }
});
