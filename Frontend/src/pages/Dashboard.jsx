import { AlertTriangle, CheckCircle2, ChevronDown, Clock3, FileText, FileUp, Loader2, RefreshCw, Search, UserPlus, UsersRound } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { Bar, BarChart, CartesianGrid, Cell, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import api from "../api/client";
import "./Dashboard.css";
import { AnalystLayout, CandidateTopbar } from "../components/PortalLayouts";
import DashboardDrawer from "../components/DashboardDrawer";
import AvisoCandidato from "../components/AvisoCandidato";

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

const FEEDBACK_DOCUMENTO = {
  PROCESSANDO: { tipo: "andamento", titulo: "Processando documento" },
  ENVIADO: { tipo: "sucesso", titulo: "Documento validado" },
  ATENCAO: { tipo: "aviso", titulo: "Requer atenção" },
  REJEITADO: { tipo: "erro", titulo: "Documento rejeitado" },
  ERRO: { tipo: "erro", titulo: "Erro na leitura" },
};

function DashboardCandidato({ usuario, onLogout }) {
  const navigate = useNavigate();
  const [inscricao, setInscricao] = useState(null);
  const [concluindo, setConcluindo] = useState(false);
  const [pessoas, setPessoas] = useState([]);
  const [aberto, setAberto] = useState("candidato");
  const [erro, setErro] = useState("");
  const [enviando, setEnviando] = useState("");
  const encerrada = ["CONCLUIDO", "ABANDONO"].includes(inscricao?.status_funil);
  const podeEditar = Boolean(inscricao) && !encerrada;

  const carregar = useCallback(async () => {
    try {
      const { data: novaInscricao } = await api.get("/inscricoes/minha");
      setInscricao(novaInscricao);
      const { data } = await api.get("/inscricoes/" + novaInscricao.id + "/checklist");
      setPessoas([
        { id: "candidato", membroId: null, nome: data.candidato?.nome_completo || usuario?.nome_completo || "Titular", subtitulo: "Titular da inscrição", checklist: data.candidato?.checklist || [] },
        ...(data.membros || []).map((membro) => ({
          id: "membro-" + membro.membro_id, membroId: membro.membro_id, nome: membro.nome_completo,
          subtitulo: "Familiar", checklist: membro.checklist || [],
        })),
      ]);
    } catch (err) {
      setErro(err.response?.data?.detail || "Não foi possível carregar seus documentos.");
    }
  }, [usuario]);

  useEffect(() => { const timer = setTimeout(carregar, 0); return () => clearTimeout(timer); }, [carregar]);
  useEffect(() => {
    if (encerrada) return;
    const timer = setInterval(carregar, 5000);
    return () => clearInterval(timer);
  }, [carregar, encerrada]);

  async function enviarArquivo(file, pessoa, item) {
    if (!file || !podeEditar || enviando || concluindo || item.status === "PROCESSANDO") return;
    setEnviando(pessoa.id + "-" + item.solicitado_id);
    setErro("");
    try {
      const form = new FormData();
      form.append("inscricao_id", inscricao.id);
      form.append("solicitado_id", item.solicitado_id);
      if (pessoa.membroId) form.append("membro_id", pessoa.membroId);
      form.append("file", file);
      await api.post("/documentos/upload", form);
      await carregar();
    } catch (err) {
      setErro(err.response?.data?.detail || "Não foi possível enviar o documento.");
    } finally {
      setEnviando("");
    }
  }

  async function concluirEnvio() {
    if (!podeEditar) return;
    setConcluindo(true);
    setErro("");
    try {
      await api.post("/inscricoes/" + inscricao.id + "/documentos/concluir");
      navigate("/acompanhamento");
    } catch (err) {
      setErro(err.response?.data?.detail || "Não foi possível concluir o envio.");
    } finally {
      setConcluindo(false);
    }
  }

  return (
    <main className="candidate-page">
      <CandidateTopbar title="Meus documentos" onLogout={onLogout}/>
      <section className="candidate-dashboard">
        <header>
          <div>
            <p className="eyebrow">PAINEL DO CANDIDATO</p>
            <h1>Olá, {usuario?.nome_completo?.split(" ")[0] || "candidato"}</h1>
            <p>{encerrada ? "Inscrição encerrada. Consulte seus documentos abaixo." : "Veja as pendências e envie documentos sem sair desta página."}</p>
          </div>
        </header>
        {erro && <div className="alert error-alert" role="alert">{erro}</div>}
        <h2>Documentos por pessoa</h2>
        <div className="person-cards">
          {pessoas.map((pessoa) => {
            const pendentes = pessoa.checklist.flatMap((grupo) => grupo.itens)
              .filter((item) => item.obrigatorio && !["ENVIADO", "ATENCAO"].includes(item.status)).length;
            const expandido = aberto === pessoa.id;
            return (
              <article className="person-card" key={pessoa.id}>
                <button className="person-card-head" aria-expanded={expandido} onClick={() => setAberto(expandido ? "" : pessoa.id)}>
                  <span className="person-avatar">{pessoa.nome.charAt(0)}</span>
                  <span className="person-info">
                    <strong>{pessoa.nome}</strong>
                    <small>{pessoa.subtitulo} · {pendentes ? pendentes + (pendentes === 1 ? " pendência" : " pendências") : "Documentação em dia"}</small>
                  </span>
                  <Badge resultado={pendentes ? "PENDENTE" : "ENVIADO"}/>
                  <ChevronDown className={expandido ? "chevron-open" : ""} size={19} aria-hidden="true"/>
                </button>
                {expandido && <div className="person-documents">
                  {pessoa.checklist.length === 0 && <p>Nenhum documento configurado para este edital.</p>}
                  {pessoa.checklist.flatMap((grupo) => grupo.itens.map((item) => {
                    const chave = pessoa.id + "-" + item.solicitado_id;
                    const titulo = grupo.titulo + (item.rotulo ? " — " + item.rotulo : "");
                    const pronto = ["ENVIADO", "ATENCAO"].includes(item.status);
                    const feedback = FEEDBACK_DOCUMENTO[item.status];
                    return (
                      <div className="person-document" key={chave}>
                        <FileText size={19} aria-hidden="true"/>
                        <div>
                          <strong>{titulo}</strong>
                          {feedback
                            ? <AvisoCandidato {...feedback} mensagem={item.mensagem_feedback}/>
                            : <small>{grupo.descricao || "Documento pendente."}</small>}
                        </div>
                        {!feedback && <Badge resultado={item.status}/>}
                        {podeEditar && (
                          <label className="inline-upload">
                            {enviando === chave ? <Loader2 className="spin" size={16}/> : <FileUp size={16}/>}
                            <span>{pronto ? "Substituir" : "Enviar"}</span>
                            <input type="file" accept=".pdf,image/png,image/jpeg"
                              aria-label={(pronto ? "Substituir " : "Enviar ") + titulo}
                              disabled={Boolean(enviando) || concluindo || item.status === "PROCESSANDO"}
                              onChange={(event) => {
                                const file = event.target.files?.[0];
                                event.target.value = "";
                                enviarArquivo(file, pessoa, item);
                              }}/>
                          </label>
                        )}
                      </div>
                    );
                  }))}
                </div>}
              </article>
            );
          })}
        </div>
        {podeEditar && (
          <button className="brand-button" disabled={concluindo || Boolean(enviando)} onClick={concluirEnvio}>
            {concluindo && <Loader2 className="spin" size={17}/>} Concluir envio de documentos
          </button>
        )}
      </section>
    </main>
  );
}

function DashboardEquipe({ usuario, onLogout }) {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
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
  const [candidatos, setCandidatos] = useState([]);
  const [metricas, setMetricas] = useState(null);
  const [erro, setErro] = useState("");
  const [carregando, setCarregando] = useState(true);
  const [atualizadoEm, setAtualizadoEm] = useState(null);

  const carregar = useCallback(async () => {
    setCarregando(true);
    setErro("");
    try {
      const [resumo, lista] = await Promise.all([
        api.get("/dashboard/metricas"),
        api.get("/inscricoes/dashboard/candidatos", { params: { busca, status_funil: statusFiltro || undefined, por_pagina: 100 } }),
      ]);
      setMetricas(resumo.data);
      setCandidatos(lista.data.itens || []);
      setAtualizadoEm(new Date());
    } catch (err) {
      setErro(err.response?.data?.detail || "Não foi possível carregar o painel gerencial.");
    } finally {
      setCarregando(false);
    }
  }, [busca, statusFiltro]);

  useEffect(() => { const timer = setTimeout(carregar, 250); return () => clearTimeout(timer); }, [carregar]);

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

  return <AnalystLayout onLogout={onLogout}><main className="dash-shell bi-shell"><section className="dash-card bi-card">
    <div className="dash-heading bi-heading"><div><p className="eyebrow">VISÃO DA OPERAÇÃO</p><h1>Visão geral do processo seletivo</h1><p className="muted">Acompanhe inscrições, pendências e a fila de auditoria.</p></div><div className="bi-heading-actions"><span className="bi-updated"><Clock3 size={14}/> {atualizadoEm ? `Atualizado às ${atualizadoEm.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}` : carregando ? "Carregando dados" : "Sem atualização"}</span><button className="secondary-button" onClick={carregar} disabled={carregando}><RefreshCw className={carregando ? "spin" : ""} size={16}/> Atualizar</button>{usuario?.perfil === "ADMIN" && <button className="primary-button" onClick={() => navigate("/pre-cadastro")}><UserPlus size={16}/> Importar candidatos</button>}</div></div>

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

    <article className="bi-panel bi-table-panel"><header className="bi-table-header"><div><p className="eyebrow">CANDIDATOS</p><h2>Acompanhamento por candidato</h2></div><div className="bi-filters"><label><Search size={16}/><input aria-label="Buscar candidato ou inscrição" value={busca} onChange={(event) => setBusca(event.target.value)} placeholder="Buscar candidato ou inscrição"/></label><select aria-label="Filtrar por etapa do processo" value={statusFiltro} onChange={(event) => setStatusFiltro(event.target.value)}><option value="">Todas as etapas</option>{Object.entries(STATUS_LABELS).map(([status, label]) => <option key={status} value={status}>{label}</option>)}</select></div></header><div className="bi-table-wrap"><table className="history-table candidate-monitor"><thead><tr><th>Candidato</th><th>Etapa</th><th>Acesso</th><th>Dificuldade</th><th>Atividade</th><th>Ações</th></tr></thead><tbody>{carregando && candidatos.length === 0 ? <tr><td colSpan="6" className="bi-empty"><Loader2 className="spin" size={18}/> Carregando candidatos...</td></tr> : erro && candidatos.length === 0 ? <tr><td colSpan="6" className="bi-empty">Lista indisponível. Tente atualizar o painel.</td></tr> : candidatos.length === 0 ? <tr><td colSpan="6" className="bi-empty">Nenhum candidato encontrado para os filtros selecionados.</td></tr> : candidatos.map((item) => <tr key={item.inscricao_id}><td><strong>{item.candidato}</strong><small>{item.email}</small></td><td><span className="bi-stage" style={{ "--stage-color": STATUS_COLORS[item.status_funil] }}>{STATUS_LABELS[item.status_funil] || item.status_funil}</span></td><td><Badge resultado={item.acessou ? "Acessou" : "Não acessou"}/></td><td><Badge resultado={item.com_dificuldade ? "Atenção" : "Sem alertas"}/></td><td><Badge resultado={item.ausente ? "Ausente" : "Ativo"}/></td><td><button className="row-action" aria-label={`Ver resumo de ${item.candidato}`} onClick={() => abrirResumo("todas", item.inscricao_id)}>Ver resumo</button></td></tr>)}</tbody></table></div></article>
  </section></main>{selecaoResumo && <DashboardDrawer key={filtroResumo} selecao={selecaoResumo} rotulosStatus={STATUS_LABELS} onClose={fecharResumo}/>}</AnalystLayout>;
}

export default function Dashboard(props) { return props.usuario?.perfil === "CANDIDATO" ? <DashboardCandidato {...props}/> : <DashboardEquipe {...props}/>; }
