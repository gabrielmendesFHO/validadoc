import assert from "node:assert/strict";
import test from "node:test";
import { atualizarFiltrosFila, destinoAuditoria, lerFiltrosFila, retornoAuditoria } from "../src/lib/filaAuditoria.js";

test("o link da auditoria restaura a busca, categoria, edital e página da fila", () => {
  const fila = "/fila-auditoria?categoria=ATENCAO&processo_id=7&pagina=3";
  const auditoria = new URL(destinoAuditoria(52, fila), "https://portal.example");
  assert.equal(auditoria.pathname, "/auditoria/52");
  const retorno = retornoAuditoria(auditoria.searchParams.get("retorno"));
  assert.equal(retorno, fila);
  assert.deepEqual(lerFiltrosFila(new URL(retorno, auditoria.origin).searchParams, "João"), {
    busca: "João", categoria: "ATENCAO", processo_id: "7", pagina: 3,
  });
});

test("trocar edital preserva os outros filtros e reinicia a paginação", () => {
  const params = new URLSearchParams("categoria=PRONTAS&processo_id=7&pagina=3");
  const atualizados = atualizarFiltrosFila(params, { processo_id: "8" });
  assert.equal(atualizados.toString(), "categoria=PRONTAS&processo_id=8");
  assert.equal(atualizarFiltrosFila(atualizados, { pagina: 2 }).get("pagina"), "2");
});

test("parâmetros inválidos não são enviados à API", () => {
  assert.deepEqual(lerFiltrosFila(new URLSearchParams("categoria=OUTRA&processo_id=-1&pagina=1.5")), {
    busca: "", categoria: "", processo_id: "", pagina: 1,
  });
  assert.equal(lerFiltrosFila(new URLSearchParams(), "a".repeat(101)).busca.length, 100);
});

test("o retorno de auditoria aceita os dois destinos internos", () => {
  assert.equal(retornoAuditoria("/dashboard?resumo=todas&inscricao=52"), "/dashboard?resumo=todas&inscricao=52");
  for (const destino of ["//externo.example/fila-auditoria", "/fila-auditoria/../login", "/dashboard-extra", "/login"]) {
    assert.equal(retornoAuditoria(destino), null);
  }
});
