import { AlertTriangle, CheckCircle2, Clock3, FileText, Loader2, RefreshCw, Search, UserPlus, UsersRound } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { Bar, BarChart, CartesianGrid, Cell, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import api from "../api/client";
import "./Dashboard.css";
import DashboardCandidato from "./DashboardCandidato";
import { AnalystLayout } from "../components/PortalLayouts";
import DashboardDrawer from "../components/DashboardDrawer";
import { ContadoresFila, FiltroEdital, ListaFila } from "../components/FilaOperacional";
import useFilaOperacional from "../hooks/useFilaOperacional";
import { atualizarFiltrosFila, lerFiltrosFila } from "../lib/filaAuditoria";

function Badge({ resultado }) { const classe = ["ENVIADO", "Aprovado", "Acessou", "Ativo"].includes(resultado) ? "status-approved" : ["REJEITADO", "Erro IA"].includes(resultado) ? "status-rejected" : ["Sem alertas", "Não acessou"].includes(resultado) ? "status-neutral" : resultado === "PROCESSANDO" ? "status-processing" : "status-warning"; return <span className={`status-badge ${classe}`}>{resultado === "ENVIADO" ? "Enviado" : resultado}</span>; }

const STATUS_LABELS = {
  PRE_CADASTRADO: "Pré-cadastro",
  KYC_PENDENTE: "KYC pendente",
  KYC_VALIDADO: "KYC validado",
  FAMILIA_PENDENTE: "Grupo familiar",
  DOCS_PENDENTES: "Documentos",
  PRONTO_AUDITORIA: "Pronto para auditoria",
  CONCLUIDO: "Concluído",
  ABANDONO: "Abandono",
};

const STATUS_COLORS = {
  PRE_CADASTRADO: "#66776e",
  KYC_PENDENTE: "#b88935",
  KYC_VALIDADO: "#56826a",
  FAMILIA_PENDENTE: "#7e8e84",
  DOCS_PENDENTES: "#ad8030",
  PRONTO_AUDITORIA: "#3e8060",
  CONCLUIDO: "#155c3e",
  ABANDONO: "#b54a43",
};

function KpiCard({ icon: Icon, label, value, detail, tone = "green", onClick, resumo }) {
  return <button className={`bi-kpi bi-kpi-${tone}`} type="button" data-resumo={resumo} onClick={onClick}><span className="bi-kpi-icon"><Icon size={20}/></span><span className="bi-kpi-copy"><small>{label}</small><strong>{value ?? "—"}</strong><em>{detail}</em></span></button>;
}

function formatarInscricoes(quantidade) {
  return `${quantidade} ${Number(quantidade) === 1 ? "inscrição" : "inscrições"}`;
}

function DashboardEquipe({ usuario, onLogout }) {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const [revisaoFila, setRevisaoFila] = useState(0);
  const processoFila = lerFiltrosFila(searchParams).processo_id;
  const consultaFila = useFilaOperacional({ processo_id: processoFila, por_pagina: 3, revisao: revisaoFila });
  const linkFila = processoFila ? `/fila-auditoria?processo_id=${processoFila}` : "/fila-auditoria";
  const filtroResumo = searchParams.get("resumo");
  const selecaoResumo = filtroResumo === "todas"
    ? { titulo: "Inscrições", descricao: "Todas as inscrições do processo, com pessoas e documentos.", dificuldade: false }
    : filtroResumo === "dificuldade"
      ? { titulo: "Com dificuldade", descricao: "Inscrições com alertas registrados, documentos recusados ou falhas na leitura.", dificuldade: true }
      : Object.hasOwn(STATUS_LABELS, filtroResumo || "")
        ? { titulo: STATUS_LABELS[filtroResumo], descricao: "Inscrições nesta etapa do processo seletivo.", status: filtroResumo, dificuldade: false }
        : null;

  function abrirResumo(filtro, inscricaoId) {
    if (!["todas", "dificuldade"].includes(filtro) && !Object.hasOwn(STATUS_LABELS, filtro || "")) return;
    setSearchParams(anteriores => {
      const proximos = new URLSearchParams(anteriores);
      for (const campo of ["resumo_busca", "resumo_pagina", "inscricao"]) proximos.delete(campo);
      proximos.set("resumo", filtro);
      if (inscricaoId) {
        proximos.set("inscricao", String(inscricaoId));
      }
      return proximos;
    }, { state: { resumoBusca: inscricaoId ? String(inscricaoId) : "" } });
  }

  function fecharResumo() {
    setSearchParams(anteriores => {
      const proximos = new URLSearchParams(anteriores);
      for (const campo of ["resumo", "resumo_busca", "resumo_pagina", "inscricao"]) proximos.delete(campo);
      return proximos;
    }, { replace: true, state: null });
  }
  const [busca, setBusca] = useState("");
  const [statusFiltro, setStatusFiltro] = useState("");
  const [metricas, setMetricas] = useState(null);
  const [atualizadoEm, setAtualizadoEm] = useState(null);
  const [consultaPainel, setConsultaPainel] = useState(null);
  const chavePainel = JSON.stringify([busca, statusFiltro, revisaoFila]);
  const resultadoPainel = consultaPainel?.chave === chavePainel ? consultaPainel : null;
  const candidatos = resultadoPainel?.candidatos ?? [];
  const erro = resultadoPainel?.erro;
  const carregando = !resultadoPainel;

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const timer = setTimeout(async () => {
      try {
        const [resumo, lista] = await Promise.all([
          api.get("/dashboard/metricas", { signal }),
          api.get("/inscricoes/dashboard/candidatos", { signal, params: { busca, status_funil: statusFiltro || undefined, por_pagina: 100 } }),
        ]);
        if (signal.aborted) return;
        setMetricas(resumo.data);
        setConsultaPainel({ chave: chavePainel, candidatos: lista.data.itens || [] });
        setAtualizadoEm(new Date());
      } catch (err) {
        if (signal.aborted) return;
        const detalhe = err.response?.data?.detail;
        setConsultaPainel({ chave: chavePainel, erro: typeof detalhe === "string" && detalhe.trim()
          ? detalhe : "Não foi possível carregar o painel gerencial." });
      }
    }, 250);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [busca, statusFiltro, chavePainel]);

  const dadosFunil = useMemo(() => Object.entries(metricas?.por_status || {}).map(([status, quantidade]) => ({ status, etapa: STATUS_LABELS[status] || status, quantidade, fill: STATUS_COLORS[status] || "#64748b" })), [metricas]);
  const dadosRosca = useMemo(() => dadosFunil.filter((item) => item.quantidade > 0), [dadosFunil]);
  const maximoEtapa = Math.max(0, ...dadosRosca.map((item) => item.quantidade));
  const ticksEtapas = maximoEtapa <= 5 ? Array.from({ length: maximoEtapa + 1 }, (_, indice) => indice) : undefined;
  const taxaConclusao = metricas?.total > 0 ? Math.round((metricas.concluidas / metricas.total) * 100) : null;
  const distribuicaoVazia = !metricas
    ? carregando ? "Carregando distribuição..." : "Distribuição indisponível."
    : metricas.total === 0 ? "Nenhuma inscrição para exibir." : "Distribuição indisponível.";
  const formatarComposicao = (quantidade, etapa) => {
    const participacao = metricas?.total > 0
      ? `${((Number(quantidade) / metricas.total) * 100).toLocaleString("pt-BR", { maximumFractionDigits: 1 })}% do total`
      : null;
    return [`${formatarInscricoes(quantidade)}${participacao ? ` · ${participacao}` : ""}`, etapa];
  };

  return <AnalystLayout usuario={usuario} onLogout={onLogout}><main className="dash-shell bi-shell"><section className="dash-card bi-card">
    <div className="dash-heading bi-heading"><div><p className="eyebrow">VISÃO DA OPERAÇÃO</p><h1>Visão geral do processo seletivo</h1><p className="muted">Acompanhe inscrições, pendências e a fila de auditoria.</p></div><div className="bi-heading-actions"><span className="bi-updated"><Clock3 size={14}/> {atualizadoEm ? `Atualizado às ${atualizadoEm.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}` : carregando ? "Carregando dados" : "Sem atualização"}</span><button className="secondary-button" onClick={() => setRevisaoFila(atual => atual + 1)} disabled={carregando}><RefreshCw className={carregando ? "spin" : ""} size={16}/> Atualizar</button>{usuario?.perfil === "ADMIN" && <button className="primary-button" onClick={() => navigate("/pre-cadastro")}><UserPlus size={16}/> Importar candidatos</button>}</div></div>

    <section className="fila-visao" aria-labelledby="fila-visao-titulo">
      <header>
        <div><p className="eyebrow">PRÓXIMAS AÇÕES</p><h2 id="fila-visao-titulo">Fila de auditoria</h2></div>
        <FiltroEdital editais={consultaFila.editais} processo={processoFila}
          onChange={valor => setSearchParams(anteriores => atualizarFiltrosFila(anteriores, { processo_id: valor }))}/>
      </header>
      <ContadoresFila contadores={consultaFila.dados?.contadores} processo={processoFila}/>
      <div className="fila-preview">
        <header><h3>Inscrições em destaque</h3><Link to={linkFila}>Ver fila completa</Link></header>
        <ListaFila consulta={consultaFila} abrirResumo={id => abrirResumo("todas", id)}
          vazio="Nenhuma inscrição em andamento neste edital."/>
      </div>
    </section>

    {erro && <div className="alert error-alert">{erro}</div>}

    <div className="bi-kpi-grid">
      <KpiCard icon={UsersRound} label="Inscrições" value={metricas?.total} detail="Ver todas as inscrições" tone="neutral" resumo="todas" onClick={() => abrirResumo("todas")}/>
      <KpiCard icon={AlertTriangle} label="Com dificuldade" value={metricas?.com_dificuldade} detail="Ver pessoas e dificuldades" tone="amber" resumo="dificuldade" onClick={() => abrirResumo("dificuldade")}/>
      <KpiCard icon={FileText} label="Para auditoria" value={metricas?.prontas_auditoria} detail="Ver inscrições para análise" tone="green" resumo="PRONTO_AUDITORIA" onClick={() => abrirResumo("PRONTO_AUDITORIA")}/>
      <KpiCard icon={CheckCircle2} label="Concluídas" value={metricas?.concluidas} detail={taxaConclusao === null ? "Ver inscrições concluídas" : `${taxaConclusao}% de conclusão · Ver inscrições`} tone="green" resumo="CONCLUIDO" onClick={() => abrirResumo("CONCLUIDO")}/>
    </div>

    <div className="bi-chart-grid">
      <article className="bi-panel bi-panel-wide">
        <header><div><p className="eyebrow">ETAPAS DO PROCESSO</p><h2>Distribuição por etapa</h2></div><span>{metricas ? formatarInscricoes(metricas.total) : "— inscrições"}</span></header>
        <div className="bi-chart">
          {dadosRosca.length > 0 ? <ResponsiveContainer width="100%" height="100%">
            <BarChart data={dadosRosca} layout="vertical" margin={{ top: 4, right: 24, left: 12, bottom: 4 }}>
              <CartesianGrid strokeDasharray="3 3" horizontal={false} stroke="#e9eeeb"/>
              <XAxis type="number" domain={[0, "dataMax"]} ticks={ticksEtapas} allowDecimals={false} axisLine={false} tickLine={false} tick={{ fill: "#637168" }}/>
              <YAxis type="category" dataKey="etapa" width={128} axisLine={false} tickLine={false} tick={{ fontSize: 11, fill: "#526158" }}/>
              <Tooltip cursor={{ fill: "#f3f7f4" }} formatter={(valor) => [formatarInscricoes(valor), "Quantidade"]} wrapperStyle={{ zIndex: 10 }} contentStyle={{ borderColor: "#dce5df", borderRadius: 10, color: "#30483a", fontSize: 12 }}/>
              <Bar dataKey="quantidade" radius={[0, 6, 6, 0]} cursor="pointer" onClick={item => abrirResumo(item.status || item.payload?.status)}>{dadosRosca.map((item) => <Cell key={item.status} fill={item.fill}/>)}</Bar>
            </BarChart>
          </ResponsiveContainer> : <div className="bi-chart-empty" role="status">{!metricas && carregando && <Loader2 className="spin" size={20}/>}<span>{distribuicaoVazia}</span></div>}
        </div>
      </article>
      <article className="bi-panel">
        <header><div><p className="eyebrow">COMPOSIÇÃO</p><h2>Status das inscrições</h2></div></header>
        <div className="bi-donut">
          <div className="bi-donut-plot">
            {dadosRosca.length > 0 ? <>
              <ResponsiveContainer width="100%" height="100%">
                <PieChart margin={{ top: 0, right: 0, bottom: 0, left: 0 }}>
                  <Pie data={dadosRosca} dataKey="quantidade" nameKey="etapa" cx="50%" cy="50%" innerRadius="64%" outerRadius="88%" paddingAngle={dadosRosca.length > 1 ? 3 : 0} cursor="pointer" onClick={item => abrirResumo(item.status || item.payload?.status)}>
                    {dadosRosca.map((item) => <Cell key={item.status} fill={item.fill}/>)}
                  </Pie>
                  <Tooltip formatter={formatarComposicao} wrapperStyle={{ zIndex: 10 }} itemStyle={{ color: "#30483a" }} contentStyle={{ borderColor: "#dce5df", borderRadius: 10, color: "#30483a", fontSize: 12, maxWidth: 240, whiteSpace: "normal" }}/>
                </PieChart>
              </ResponsiveContainer>
              <div className="bi-donut-center"><strong>{taxaConclusao === null ? "—" : `${taxaConclusao}%`}</strong><span>de conclusão</span></div>
            </> : <div className="bi-chart-empty" role="status">{!metricas && carregando ? <Loader2 className="spin" size={20}/> : <span className="bi-empty-value">—</span>}<span>{distribuicaoVazia}</span></div>}
          </div>
          {dadosRosca.length > 0 && <ul className="bi-chart-legend" aria-label="Inscrições por etapa">{dadosRosca.map((item) => <li key={item.status}><button type="button" data-resumo={item.status} aria-label={`Ver inscrições em ${item.etapa}`} onClick={() => abrirResumo(item.status)}><span className="bi-legend-dot" style={{ backgroundColor: item.fill }} aria-hidden="true"/><span>{item.etapa}</span><strong>{item.quantidade}</strong></button></li>)}</ul>}
        </div>
      </article>
    </div>

    <article className="bi-panel bi-table-panel"><header className="bi-table-header"><div><p className="eyebrow">CANDIDATOS</p><h2>Acompanhamento por candidato</h2></div><div className="bi-filters"><label><Search size={16}/><input aria-label="Buscar candidato ou inscrição" maxLength={100} value={busca} onChange={(event) => setBusca(event.target.value)} placeholder="Buscar candidato ou inscrição"/></label><select aria-label="Filtrar por etapa do processo" value={statusFiltro} onChange={(event) => setStatusFiltro(event.target.value)}><option value="">Todas as etapas</option>{Object.entries(STATUS_LABELS).map(([status, label]) => <option key={status} value={status}>{label}</option>)}</select></div></header><div className="bi-table-wrap"><table className="history-table candidate-monitor"><thead><tr><th>Candidato</th><th>Etapa</th><th>Acesso</th><th>Dificuldade</th><th>Atividade</th><th>Ações</th></tr></thead><tbody>{carregando && candidatos.length === 0 ? <tr><td colSpan="6" className="bi-empty"><Loader2 className="spin" size={18}/> Carregando candidatos...</td></tr> : erro && candidatos.length === 0 ? <tr><td colSpan="6" className="bi-empty">Lista indisponível. Tente atualizar o painel.</td></tr> : candidatos.length === 0 ? <tr><td colSpan="6" className="bi-empty">Nenhum candidato encontrado para os filtros selecionados.</td></tr> : candidatos.map((item) => <tr key={item.inscricao_id}><td><strong>{item.candidato}</strong><small>{item.email}</small></td><td><span className="bi-stage" style={{ "--stage-color": STATUS_COLORS[item.status_funil] }}>{STATUS_LABELS[item.status_funil] || item.status_funil}</span></td><td><Badge resultado={item.acessou ? "Acessou" : "Não acessou"}/></td><td><Badge resultado={item.com_dificuldade ? "Atenção" : "Sem alertas"}/></td><td><Badge resultado={item.ausente ? "Ausente" : "Ativo"}/></td><td><button className="row-action" aria-label={`Ver resumo de ${item.candidato}`} onClick={() => abrirResumo("todas", item.inscricao_id)}>Ver resumo</button></td></tr>)}</tbody></table></div></article>
  </section></main>{selecaoResumo && <DashboardDrawer key={filtroResumo} selecao={selecaoResumo} rotulosStatus={STATUS_LABELS} onClose={fecharResumo}/>}</AnalystLayout>;
}

export default function Dashboard(props) { return props.usuario?.perfil === "CANDIDATO" ? <DashboardCandidato {...props}/> : <DashboardEquipe {...props}/>; }
