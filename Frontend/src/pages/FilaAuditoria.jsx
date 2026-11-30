import { ChevronLeft, ChevronRight, Search } from "lucide-react";
import { useLocation, useSearchParams } from "react-router-dom";
import DashboardDrawer from "../components/DashboardDrawer";
import { FiltroEdital, ListaFila } from "../components/FilaOperacional";
import { AnalystLayout } from "../components/PortalLayouts";
import useFilaOperacional from "../hooks/useFilaOperacional";
import { atualizarFiltrosFila, CATEGORIAS_FILA, lerFiltrosFila } from "../lib/filaAuditoria";
import "./Dashboard.css";

const RESUMO = { titulo: "Inscrição na fila", descricao: "Consulte as pessoas e os documentos da inscrição.", dificuldade: false };
const ROTULOS_ETAPA = {
  PRE_CADASTRADO: "Pré-cadastro", KYC_PENDENTE: "KYC pendente", KYC_VALIDADO: "KYC validado",
  FAMILIA_PENDENTE: "Grupo familiar", DOCS_PENDENTES: "Documentos", PRONTO_AUDITORIA: "Pronto para auditoria",
};

export default function FilaAuditoria({ usuario, onLogout }) {
  const location = useLocation();
  const [params, setParams] = useSearchParams();
  const filtros = lerFiltrosFila(params, location.state?.filaBusca);
  const consulta = useFilaOperacional(filtros);
  const { busca, categoria, processo_id, pagina } = filtros;
  const { dados, editais } = consulta;
  const inicio = dados?.itens.length ? (pagina - 1) * dados.por_pagina + 1 : 0;
  const fim = dados?.itens.length ? inicio + dados.itens.length - 1 : 0;
  const temFiltro = Boolean(busca || categoria || processo_id);

  function atualizar(alteracoes) {
    const digitando = Object.hasOwn(alteracoes, "busca");
    const novaBusca = digitando ? alteracoes.busca : busca;
    setParams(anteriores => atualizarFiltrosFila(anteriores, alteracoes), {
      replace: digitando,
      state: { ...location.state, filaBusca: novaBusca },
    });
  }

  function abrirResumo(inscricaoId) {
    const proximos = new URLSearchParams(params);
    proximos.set("resumo", "todas");
    proximos.set("inscricao", String(inscricaoId));
    setParams(proximos, { state: { ...location.state, resumoBusca: String(inscricaoId) } });
  }

  function fecharResumo() {
    const proximos = new URLSearchParams(params);
    for (const campo of ["resumo", "resumo_busca", "resumo_pagina", "inscricao"]) proximos.delete(campo);
    setParams(proximos, { replace: true, state: { filaBusca: busca } });
  }

  return <AnalystLayout usuario={usuario} onLogout={onLogout}>
    <div className="analyst-page fila-pagina">
      <header>
        <div><p className="eyebrow">AUDITORIA</p><h1>Fila de atenção e auditoria</h1>
          <p className="muted">Veja o motivo da espera e quem deve agir em cada inscrição.</p>
        </div>
        {dados && <span className="status-chip">{dados.total} {dados.total === 1 ? "inscrição" : "inscrições"}</span>}
      </header>
      <div className="table-tools fila-filtros">
        <label className="fila-busca"><Search size={17} aria-hidden="true"/>
          <input aria-label="Buscar candidato ou inscrição" value={busca} maxLength={100}
            onChange={event => atualizar({ busca: event.target.value })} placeholder="Buscar candidato ou nº da inscrição"/>
        </label>
        <label className="fila-edital"><span>Categoria</span>
          <select aria-label="Filtrar fila por categoria" value={categoria} onChange={event => atualizar({ categoria: event.target.value })}>
            <option value="">Todas as categorias</option>
            {CATEGORIAS_FILA.map(item => <option key={item.id} value={item.id}>{item.rotulo}</option>)}
          </select>
        </label>
        <FiltroEdital editais={editais} processo={processo_id} onChange={valor => atualizar({ processo_id: valor })}/>
      </div>
      <section className="data-panel fila-painel" aria-label="Resultados da fila" aria-busy={consulta.carregando}>
        <ListaFila consulta={consulta} abrirResumo={abrirResumo}
          vazio={pagina > 1 && dados?.total > 0 ? "Nenhuma inscrição nesta página." : temFiltro ? "Nenhuma inscrição encontrada para os filtros selecionados." : "Nenhuma inscrição encontrada na fila."}
          acaoVazio={pagina > 1 && dados?.total > 0
            ? <button type="button" className="secondary-button" onClick={() => atualizar({ pagina: 1 })}>Voltar à primeira página</button>
            : temFiltro && <button type="button" className="secondary-button"
              onClick={() => atualizar({ busca: "", categoria: "", processo_id: "" })}>Limpar filtros</button>}/>
        {dados && dados.itens.length > 0 && <footer>
          <span>Mostrando {inicio}–{fim} de {dados.total} inscrições</span>
          <div className="queue-pagination">
            <button type="button" aria-label="Página anterior da fila" disabled={pagina === 1} onClick={() => atualizar({ pagina: pagina - 1 })}><ChevronLeft size={16}/></button>
            <span>Página {pagina}</span>
            <button type="button" aria-label="Próxima página da fila" disabled={fim >= dados.total} onClick={() => atualizar({ pagina: pagina + 1 })}><ChevronRight size={16}/></button>
          </div>
        </footer>}
      </section>
    </div>
    {params.get("resumo") === "todas" && <DashboardDrawer selecao={RESUMO} rotulosStatus={ROTULOS_ETAPA} onClose={fecharResumo}/>}
  </AnalystLayout>;
}
