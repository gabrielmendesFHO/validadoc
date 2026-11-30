export const CATEGORIAS_FILA = [
  { id: "PRONTAS", rotulo: "Prontas para análise", descricao: "Conferir os documentos enviados" },
  { id: "ATENCAO", rotulo: "Precisam de atenção", descricao: "Revisar alertas e divergências" },
  { id: "AGUARDANDO_CANDIDATO", rotulo: "Aguardando candidato", descricao: "Acompanhar a próxima etapa do candidato" },
];

function inteiroPositivo(valor) {
  return /^\d+$/.test(valor ?? "") && Number.isSafeInteger(Number(valor)) && Number(valor) > 0;
}

export function lerFiltrosFila(params, busca) {
  const categoria = params.get("categoria");
  const processo = params.get("processo_id");
  const pagina = params.get("pagina");
  return {
    busca: typeof busca === "string" ? busca.slice(0, 100) : "",
    categoria: CATEGORIAS_FILA.some(item => item.id === categoria) ? categoria : "",
    processo_id: inteiroPositivo(processo) && Number(processo) <= 2_147_483_647 ? processo : "",
    pagina: inteiroPositivo(pagina) && Number(pagina) <= 2_147_483_647 ? Number(pagina) : 1,
  };
}

export function atualizarFiltrosFila(params, alteracoes) {
  const proximos = new URLSearchParams(params);
  if (!Object.hasOwn(alteracoes, "pagina")) proximos.delete("pagina");
  for (const campo of ["categoria", "processo_id", "pagina"]) {
    if (!Object.hasOwn(alteracoes, campo)) continue;
    const valor = alteracoes[campo];
    if (!valor || (campo === "pagina" && valor === 1)) proximos.delete(campo);
    else proximos.set(campo, String(valor));
  }
  return proximos;
}

export function destinoAuditoria(inscricaoId, retorno) {
  const params = new URLSearchParams({ retorno });
  return `/auditoria/${inscricaoId}?${params}`;
}

export function retornoAuditoria(destino) {
  return /^\/(?:dashboard|fila-auditoria)(?:\?|$)/.test(destino ?? "") ? destino : null;
}
