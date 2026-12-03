import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";

const frontendUrl = process.env.CANDIDATE_TEST_URL;

async function candidato(t, fase, run) {
  const require = createRequire(import.meta.url);
  const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");
  const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || "msedge" });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page.setDefaultTimeout(6000);
  await page.addInitScript(() => {
    localStorage.setItem("access_token", "token-sintetico");
    localStorage.setItem("usuario", JSON.stringify({ nome_completo: "Pessoa Candidata", perfil: "CANDIDATO" }));
  });
  const state = { fase, documento: "PENDENTE", mutacoes: [] };
  const apiOrigin = process.env.CANDIDATE_TEST_API_URL || "http://127.0.0.1:8000";
  await page.route(apiOrigin + "/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const method = request.method();
    const headers = {
      "access-control-allow-origin": new URL(frontendUrl).origin,
      "access-control-allow-headers": "authorization, content-type",
    };
    const respond = (json) => route.fulfill({ headers, json });
    if (method === "OPTIONS") return route.fulfill({ headers, status: 204 });
    if (method !== "GET") state.mutacoes.push(path);
    switch (path) {
      case "/inscricoes/minha":
        return respond({ id: 42, status_funil: state.fase });
      case "/inscricoes/minha/jornada":
        return respond({ status_funil: state.fase, status_geral: state.fase === "CONCLUIDO" ? "NAO_APTO" : "PENDENTE", parecer: "Parecer de teste.", proximo_destino: "/upload" });
      case "/inscricoes/42/kyc":
        return respond({ status_funil: state.fase, documentos: [{ solicitado_id: 1, nome_documento: "RG", status: state.documento }] });
      case "/documentos/upload":
        state.documento = "CONCLUIDO";
        state.fase = "FAMILIA_PENDENTE";
        return respond({ status: "PROCESSANDO_IA" });
      case "/inscricoes/42/membros":
        return respond([{ id: 51, nome_completo: "Pessoa Familiar", parentesco: "Mãe" }]);
      case "/inscricoes/42/checklist": {
        const itens = [
          { solicitado_id: 1, rotulo: "Frente", status: "ENVIADO", mensagem_feedback: "Documento legível." },
          { solicitado_id: 2, rotulo: "Verso", status: "ERRO", mensagem_feedback: "O serviço de leitura está sobrecarregado." },
          { solicitado_id: 3, status: "PROCESSANDO" },
          { solicitado_id: 4, status: "REJEITADO", mensagem_feedback: "Não foi encontrado um CPF legível." },
          { solicitado_id: 5, status: "ATENCAO", mensagem_feedback: "A equipe vai conferir a data de emissão." },
        ];
        return respond({ candidato: { checklist: [{ titulo: "Identidade", itens }] }, membros: [] });
      }
      default:
        return route.fulfill({ headers, status: 404 });
    }
  });
  await run(page, state);
}

function abrir(page, path) {
  return page.goto(new URL(path, frontendUrl).href);
}

test("a validação do RG confirma o sucesso na etapa familiar", { skip: !frontendUrl }, async (t) => {
  await candidato(t, "KYC_PENDENTE", async (page, state) => {
    await abrir(page, "/kyc");
    await page.getByRole("option", { name: "RG — frente" }).waitFor({ state: "attached" });
    await page.locator('input[type="file"]').setInputFiles({ name: "rg-ficticio.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4") });
    await page.getByRole("button", { name: "Validar documento" }).click();
    await page.waitForURL("**/familia");
    await page.getByRole("status").filter({ hasText: "Identidade validada com sucesso" }).waitFor();
    assert.deepEqual(state.mutacoes, ["/documentos/upload"]);
  });
});

test("o checklist distingue processamento, conclusão, rejeição, erro e aviso com texto e motivo", { skip: !frontendUrl }, async (t) => {
  await candidato(t, "DOCS_PENDENTES", async (page) => {
    await abrir(page, "/dashboard");
    const documentos = page.locator(".person-documents");
    await documentos.getByRole("status").filter({ hasText: /Processando documento/ }).waitFor();
    await documentos.getByRole("status").filter({ hasText: /Documento validado.*Documento legível/ }).waitFor();
    await documentos.getByRole("status").filter({ hasText: /Documento rejeitado.*CPF legível/ }).waitFor();
    await documentos.getByRole("status").filter({ hasText: /Erro na leitura.*sobrecarregado/ }).waitFor();
    await documentos.getByRole("status").filter({ hasText: /Requer atenção.*data de emissão/ }).waitFor();
    assert.equal(await documentos.locator('input[type="file"]:disabled').count(), 1);
    assert.equal(await documentos.locator('input[type="file"]:enabled').count(), 4);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
  });
});

test("o resultado não apto é destacado e mantém a consulta de família e comprovantes", { skip: !frontendUrl }, async (t) => {
  await candidato(t, "CONCLUIDO", async (page, state) => {
    await abrir(page, "/acompanhamento");
    await page.locator(".error-alert").getByText("Não apto", { exact: true }).waitFor();
    await page.getByText("Parecer de teste.", { exact: true }).waitFor();
    await page.getByRole("link", { name: "Familiares" }).click();
    await page.getByText("Pessoa Familiar", { exact: true }).waitFor();
    assert.equal(await page.getByRole("button", { name: /Editar|Excluir|Ir para Envio/ }).count(), 0);
    assert.equal(await page.getByText("Adicionar membro", { exact: false }).count(), 0);
    await page.getByRole("link", { name: "Comprovantes" }).click();
    await page.getByText("Documentos por pessoa", { exact: true }).waitFor();
    await page.getByText("Documento legível.", { exact: true }).waitFor();
    assert.equal(await page.locator('input[type="file"]').count(), 0);
    assert.equal(await page.getByRole("button", { name: "Concluir envio de documentos" }).count(), 0);
    await page.addInitScript(() => {
      window.seletorKycLiberado = false;
      new MutationObserver(() => {
        if (document.querySelector(".upload-dropzone:not(:disabled)")) window.seletorKycLiberado = true;
      }).observe(document, { attributes: true, childList: true, subtree: true });
    });
    await abrir(page, "/kyc");
    await page.waitForURL("**/acompanhamento");
    assert.equal(await page.evaluate(() => window.seletorKycLiberado), false);
    assert.deepEqual(state.mutacoes, []);
  });
});
