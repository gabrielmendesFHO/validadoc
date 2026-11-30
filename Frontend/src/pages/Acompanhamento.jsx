import { ArrowRight, Bell, Check, Circle, Loader2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import api from "../api/client";
import { CandidateTopbar } from "../components/PortalLayouts";
import { documentosIdentidade, etapasComprovantes, resumoJornada } from "./candidateJourney";
import "./CandidateJourney.css";

const etapas = ["Pré-cadastro", "Validação de identidade", "Grupo familiar", "Comprovantes", "Análise da equipe", "Resultado final"];
const nivel = { PRE_CADASTRADO: 1, KYC_PENDENTE: 1, KYC_VALIDADO: 2, FAMILIA_PENDENTE: 2, DOCS_PENDENTES: 3, PRONTO_AUDITORIA: 4, CONCLUIDO: 5 };
const rotulos = { acao: "Sua próxima ação", espera: "Aguarde", resultado: "Resultado final", encerrada: "Inscrição encerrada" };

export default function Acompanhamento({ onLogout }) {
  const { state, pathname } = useLocation();
  const navigate = useNavigate();
  const [resposta, setResposta] = useState(null);
  const [erro, setErro] = useState("");
  const [tentativa, setTentativa] = useState(0);
  const [confirmacao] = useState(() => Boolean(state?.documentosEnviados));
  const avisoEnvio = useRef(null);

  useEffect(() => {
    if (state?.documentosEnviados) {
      avisoEnvio.current?.focus();
      navigate(pathname, { replace: true, state: null });
    }
  }, [navigate, pathname, state]);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let timer;
    let processando = false;

    async function carregar() {
      try {
        let { data: jornada } = await api.get("/inscricoes/minha/jornada", { signal });
        let documentos = [];
        if (jornada.status_funil === "KYC_PENDENTE") {
          const { data: kyc } = await api.get(`/inscricoes/${jornada.inscricao_id}/kyc`, { signal });
          if (kyc.status_funil !== jornada.status_funil) {
            // A etapa pode avançar enquanto buscamos os documentos. Atualize também o próximo destino.
            ({ data: jornada } = await api.get("/inscricoes/minha/jornada", { signal }));
          }
          if (jornada.status_funil === "KYC_PENDENTE") documentos = documentosIdentidade(kyc.documentos);
        }
        if (signal.aborted) return;
        setResposta({ jornada, documentos });
        setErro("");
        processando = documentos.some((doc) => doc.status === "PROCESSANDO_IA");
      } catch (err) {
        if (!signal.aborted) setErro(err.response?.data?.detail || "Não foi possível carregar sua jornada.");
      } finally {
        if (!signal.aborted && processando) timer = setTimeout(carregar, 3000);
      }
    }

    carregar();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [tentativa]);

  const jornada = resposta?.jornada;
  const resumo = jornada && resumoJornada(jornada, resposta.documentos);
  const atual = nivel[jornada?.status_funil];
  const podeConsultar = etapasComprovantes.has(jornada?.status_funil);

  return (
    <main className="candidate-page">
      <CandidateTopbar title="Acompanhamento" onLogout={onLogout} />
      <section className="journey-card">
        <p className="eyebrow">MINHA INSCRIÇÃO</p>
        <h1>Acompanhe sua jornada</h1>
        {confirmacao && <p ref={avisoEnvio} className="candidate-confirmation" role="status" tabIndex={-1}><Check size={18} /> Documentos enviados para análise.</p>}
        {!jornada && !erro && <p className="kyc-processing" role="status"><Loader2 className="spin" size={17} /> Carregando andamento...</p>}
        {erro && <div className="alert error-alert" role="alert">{erro} <button className="candidate-text-action" onClick={() => setTentativa((valor) => valor + 1)}>Tentar novamente</button></div>}
        {resumo && (
          <>
            <section className={`candidate-state candidate-state--${resumo.tipo}`} aria-labelledby="estado-jornada">
              <p className="eyebrow">{rotulos[resumo.tipo]}</p>
              <h2 id="estado-jornada">{resumo.titulo}</h2>
              <p className="candidate-state-copy">{resumo.texto}</p>
              {resumo.acao && jornada.proximo_destino && (
                <Link className="brand-button" to={jornada.proximo_destino}>{resumo.acao} <ArrowRight size={17} /></Link>
              )}
              {podeConsultar && jornada.status_funil !== "DOCS_PENDENTES" && (
                <div className="candidate-consult-links">
                  <Link to="/dashboard">Consultar comprovantes</Link>
                  <Link to="/familia">Consultar grupo familiar</Link>
                </div>
              )}
            </section>
            {atual !== undefined && (
              <section aria-labelledby="linha-do-tempo">
                <h2 className="candidate-section-title" id="linha-do-tempo">Linha do tempo</h2>
                <ol className="timeline candidate-timeline">
                  {etapas.map((etapa, i) => (
                    <li className={`timeline-step ${i < atual ? "done" : i === atual ? "current" : ""}`} key={etapa} aria-current={i === atual ? "step" : undefined}>
                      <i aria-hidden="true">{i < atual ? <Check size={16} /> : <Circle size={15} />}</i>
                      <div><strong>{etapa}</strong><p>{i < atual ? "Concluída" : i === atual ? (jornada.status_funil === "CONCLUIDO" ? "Disponível" : "Etapa atual") : "Pendente"}</p></div>
                    </li>
                  ))}
                </ol>
              </section>
            )}
          </>
        )}
        {jornada && !["CONCLUIDO", "ABANDONO"].includes(jornada.status_funil) && <div className="journey-note"><Bell size={18} /> Você será avisado por e-mail quando uma etapa for atualizada.</div>}
      </section>
    </main>
  );
}
