import { ArrowRight, CheckCircle2, FileUp, Info, Loader2, LockKeyhole } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import api from "../api/client";
import { CandidateTopbar } from "../components/PortalLayouts";
import { documentosIdentidade, etapasFamilia, etapasIdentidade, resumoJornada } from "./candidateJourney";
import "./CandidateJourney.css";

export default function KYC({ onLogout }) {
  const input = useRef(null);
  const temProcessamento = useRef(false);
  const navigate = useNavigate();
  const [resposta, setResposta] = useState(null);
  const [arquivo, setArquivo] = useState(null);
  const [tipoEscolhido, setTipoEscolhido] = useState(null);
  const [tentativa, setTentativa] = useState(0);
  const [enviando, setEnviando] = useState(false);
  const [confirmando, setConfirmando] = useState(false);
  const [erroDados, setErroDados] = useState("");
  const [erroAcao, setErroAcao] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let timer;

    async function carregar() {
      try {
        const { data: jornada } = await api.get("/inscricoes/minha/jornada", { signal });
        const kyc = etapasIdentidade.has(jornada.status_funil)
          ? (await api.get(`/inscricoes/${jornada.inscricao_id}/kyc`, { signal })).data
          : null;
        if (signal.aborted) return;
        const status_funil = kyc?.status_funil ?? jornada.status_funil;
        const tipos = etapasIdentidade.has(status_funil) ? documentosIdentidade(kyc.documentos) : [];
        setResposta({ jornada: { ...jornada, status_funil }, tipos });
        setErroDados("");
        temProcessamento.current = tipos.some((doc) => doc.status === "PROCESSANDO_IA");
      } catch (err) {
        if (!signal.aborted) setErroDados(err.response?.data?.detail || "Não foi possível carregar a validação de identidade.");
      } finally {
        if (!signal.aborted && temProcessamento.current) timer = setTimeout(carregar, 3000);
      }
    }

    carregar();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [tentativa]);

  const jornada = resposta?.jornada;
  const tipos = resposta?.tipos || [];
  const solicitado = tipos.find((doc) => doc.solicitado_id === tipoEscolhido)
    || tipos.find((doc) => doc.status !== "PENDENTE") || tipos[0];
  const etapaAtiva = etapasIdentidade.has(jornada?.status_funil);
  const etapaFamilia = etapasFamilia.has(jornada?.status_funil);
  const documentoValidado = tipos.some((doc) => doc.status === "CONCLUIDO");
  const processando = tipos.some((doc) => doc.status === "PROCESSANDO_IA");
  const falha = ["REJEITADO", "ERRO_EXTRACAO"].includes(solicitado?.status);
  const instrucoes = solicitado?.nome_documento === "RG"
    ? "Envie uma imagem legível da frente do RG."
    : "Envie uma imagem legível da CNH, com nome e CPF visíveis.";

  async function enviar() {
    if (!arquivo || !solicitado || !etapaAtiva || enviando || processando || erroDados) return;
    setEnviando(true);
    setErroAcao("");
    try {
      const form = new FormData();
      form.append("inscricao_id", jornada.inscricao_id);
      form.append("solicitado_id", solicitado.solicitado_id);
      form.append("file", arquivo);
      await api.post("/documentos/upload", form);
      temProcessamento.current = true;
      setArquivo(null);
      setResposta((anterior) => ({
        ...anterior,
        tipos: anterior.tipos.map((doc) => doc.solicitado_id === solicitado.solicitado_id ? { ...doc, status: "PROCESSANDO_IA" } : doc),
      }));
      setTentativa((valor) => valor + 1);
    } catch (err) {
      setErroAcao(err.response?.data?.detail || "Não foi possível enviar o documento.");
      if (err.response?.status === 409) setTentativa((valor) => valor + 1);
    } finally {
      setEnviando(false);
    }
  }

  async function continuar() {
    if (confirmando || !etapaAtiva || !documentoValidado || erroDados) return;
    setConfirmando(true);
    setErroAcao("");
    try {
      await api.post(`/inscricoes/${jornada.inscricao_id}/kyc/concluir`);
      navigate("/familia", { replace: true });
    } catch (err) {
      setErroAcao(err.response?.data?.detail || "A validação ainda não foi concluída.");
      if (err.response?.status === 409) setTentativa((valor) => valor + 1);
    } finally {
      setConfirmando(false);
    }
  }

  return (
    <main className="candidate-page">
      <CandidateTopbar title="Sua inscrição" onLogout={onLogout} />
      <section className="kyc-card">
        <div className="kyc-heading">
          <div className="round-icon" aria-hidden="true"><LockKeyhole /></div>
          <div>
            <p className="eyebrow">MINHA INSCRIÇÃO</p>
            <h1>Valide sua identidade</h1>
            <p>Use um RG ou uma CNH do titular da inscrição.</p>
          </div>
        </div>
        {!resposta && !erroDados && <p className="kyc-processing" role="status"><Loader2 className="spin" size={17} /> Carregando opções de documento...</p>}
        {erroDados && <div className="alert error-alert" role="alert">{erroDados} <button className="candidate-text-action" onClick={() => setTentativa((valor) => valor + 1)}>Tentar novamente</button></div>}
        {erroAcao && <div className="alert error-alert" role="alert">{erroAcao}</div>}
        {!erroDados && etapaAtiva && !solicitado && <p>O edital ainda não definiu um documento de identidade. Consulte a equipe do processo seletivo.</p>}
        {!erroDados && etapaAtiva && solicitado && !documentoValidado && !processando && (
          <div className="candidate-kyc-form">
            <label className="kyc-document-type">
              Tipo de documento
              <select value={solicitado.solicitado_id} disabled={enviando} onChange={(event) => {
                setTipoEscolhido(Number(event.target.value));
                setArquivo(null);
                setErroAcao("");
              }}>
                {tipos.map((doc) => <option key={doc.solicitado_id} value={doc.solicitado_id}>{doc.nome_documento === "RG" ? "RG — frente" : "CNH"}</option>)}
              </select>
            </label>
            <p>{instrucoes}</p>
            {falha && <p className="alert error-alert" role="alert">{solicitado.mensagem || "Não foi possível validar este arquivo. Selecione uma nova versão legível."}</p>}
            <div className="candidate-kyc-file">
              <input ref={input} hidden type="file" accept=".pdf,image/png,image/jpeg" onChange={(event) => {
                setArquivo(event.target.files?.[0] || null);
                event.target.value = "";
              }} />
              <button className="inline-upload" type="button" disabled={enviando} onClick={() => input.current?.click()}><FileUp size={16} /> {arquivo ? "Trocar arquivo" : "Selecionar arquivo"}</button>
              {arquivo && <strong>{arquivo.name}</strong>}
              <small>PDF, JPG ou PNG, com até 15 MB.</small>
            </div>
            {arquivo && <button className="brand-button" type="button" disabled={enviando} onClick={enviar}>{enviando && <Loader2 className="spin" size={17} />} {enviando ? "Enviando..." : falha ? "Reenviar para validação" : "Enviar para validação"}</button>}
          </div>
        )}
        {etapaAtiva && processando && <p className="kyc-processing" role="status"><Loader2 className="spin" size={17} /> Validando seu documento. A atualização aparece aqui.</p>}
        {!erroDados && (etapaFamilia || documentoValidado) && (
          <section className="candidate-state candidate-state--resultado">
            <h2><CheckCircle2 size={20} aria-hidden="true" /> Identidade validada</h2>
            <p>Já é possível informar quem faz parte do seu grupo familiar.</p>
            {etapaFamilia
              ? <Link className="brand-button" to="/familia">Continuar para grupo familiar <ArrowRight size={17} /></Link>
              : <button className="brand-button" type="button" disabled={confirmando} onClick={continuar}>{confirmando ? "Confirmando..." : "Continuar para grupo familiar"}</button>}
          </section>
        )}
        {jornada && !etapaAtiva && !etapaFamilia && (
          <section className="candidate-state candidate-state--espera">
            <h2>{resumoJornada(jornada).titulo}</h2>
            <p>Acompanhe as próximas etapas e o resultado da inscrição.</p>
            <Link to="/acompanhamento">Ver acompanhamento</Link>
          </section>
        )}
        <div className="kyc-notice"><Info size={19} aria-hidden="true" /><span>Seus dados são criptografados e usados exclusivamente para validação da inscrição.</span></div>
      </section>
    </main>
  );
}
