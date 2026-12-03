import { CheckCircle2, FileUp, Info, Loader2, LockKeyhole, ShieldCheck } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import api from "../api/client";
import AvisoCandidato from "../components/AvisoCandidato";
import { CandidateTopbar } from "../components/PortalLayouts";

const DESTINOS = {
  FAMILIA_PENDENTE: "/familia",
  DOCS_PENDENTES: "/upload",
  PRONTO_AUDITORIA: "/acompanhamento",
  CONCLUIDO: "/acompanhamento",
  ABANDONO: "/acompanhamento",
};
const TIPOS_KYC = ["CNH", "RG"];

export default function KYC({ onLogout }) {
  const input = useRef(null);
  const navigate = useNavigate();
  const [arquivo, setArquivo] = useState(null);
  const [inscricaoId, setInscricaoId] = useState(null);
  const [status, setStatus] = useState("PRE_CADASTRADO");
  const [tiposDisponiveis, setTiposDisponiveis] = useState([]);
  const [solicitadoId, setSolicitadoId] = useState(null);
  const [enviando, setEnviando] = useState(false);
  const [erro, setErro] = useState("");

  const carregar = useCallback(async () => {
    try {
      const { data: inscricao } = await api.get("/inscricoes/minha");
      setInscricaoId(inscricao.id);
      const { data } = await api.get("/inscricoes/" + inscricao.id + "/kyc");
      setStatus(data.status_funil);
      const tipos = data.documentos.filter((doc) => TIPOS_KYC.includes(doc.nome_documento));
      setTiposDisponiveis(tipos);
      setSolicitadoId((atual) => tipos.some((doc) => doc.solicitado_id === atual) ? atual : tipos[0]?.solicitado_id);
    } catch (err) {
      setErro(err.response?.data?.detail || "Não foi possível preparar a validação de identidade.");
    }
  }, []);

  const destino = DESTINOS[status];
  const solicitado = tiposDisponiveis.find((doc) => doc.solicitado_id === solicitadoId);
  const documentoConcluido = tiposDisponiveis.some((doc) => doc.status === "CONCLUIDO");
  const processando = tiposDisponiveis.some((doc) => doc.status === "PROCESSANDO_IA");
  const falhaDocumento = ["REJEITADO", "ERRO_EXTRACAO"].includes(solicitado?.status);
  const etapaConcluida = status === "FAMILIA_PENDENTE" || status === "KYC_VALIDADO";
  const prontoParaContinuar = documentoConcluido && !etapaConcluida;
  const podeSelecionar = Boolean(solicitado) && !enviando && !processando && !etapaConcluida;

  useEffect(() => {
    const timer = setTimeout(carregar, 0);
    return () => clearTimeout(timer);
  }, [carregar]);

  useEffect(() => {
    if (!processando) return;
    const timer = setInterval(carregar, 3000);
    return () => clearInterval(timer);
  }, [carregar, processando]);

  useEffect(() => {
    if (!destino) return;
    navigate(destino, {
      replace: true,
      state: status === "FAMILIA_PENDENTE" && documentoConcluido ? { identidadeValidada: inscricaoId } : undefined,
    });
  }, [destino, status, navigate, documentoConcluido, inscricaoId]);

  async function enviar() {
    if (destino || !arquivo || !podeSelecionar || !inscricaoId) return;
    setEnviando(true);
    setErro("");
    try {
      const form = new FormData();
      form.append("inscricao_id", inscricaoId);
      form.append("solicitado_id", solicitado.solicitado_id);
      form.append("file", arquivo);
      await api.post("/documentos/upload", form);
      setArquivo(null);
      await carregar();
    } catch (err) {
      setErro(err.response?.data?.detail || "Não foi possível enviar o documento.");
    } finally {
      setEnviando(false);
    }
  }

  async function continuar() {
    if (destino || !prontoParaContinuar) return;
    try {
      await api.post("/inscricoes/" + inscricaoId + "/kyc/concluir");
      navigate("/familia", { replace: true, state: { identidadeValidada: inscricaoId } });
    } catch (err) {
      setErro(err.response?.data?.detail || "A validação ainda não foi concluída.");
    }
  }

  if (destino) return null;

  return (
    <main className="candidate-page">
      <CandidateTopbar title="Sua inscrição" onLogout={onLogout}/>
      <section className="kyc-card">
        <div className="kyc-heading">
          <div className="round-icon"><LockKeyhole/></div>
          <div>
            <span className="required-badge">ETAPA OBRIGATÓRIA</span>
            <h1>Validação de Identidade (KYC)</h1>
            <p>Envie um documento oficial para confirmar sua identidade.</p>
          </div>
        </div>
        <label className="kyc-document-type">
          Tipo de documento
          <select value={solicitadoId || ""} disabled={!podeSelecionar} onChange={(event) => {
            setSolicitadoId(Number(event.target.value));
            setErro("");
          }}>
            {tiposDisponiveis.map((doc) => (
              <option key={doc.solicitado_id} value={doc.solicitado_id}>
                {doc.nome_documento === "RG" ? "RG — frente" : "CNH"}
              </option>
            ))}
          </select>
        </label>
        <div className="kyc-body">
          <button className="upload-dropzone" disabled={!podeSelecionar} onClick={() => input.current?.click()}>
            <FileUp size={36}/>
            <strong>{arquivo?.name || (processando ? "Documento em validação" : "Arraste seu RG ou CNH aqui")}</strong>
            <span>Formatos aceitos: PDF, JPG ou PNG</span>
            <em>{processando ? "Aguarde" : "Selecionar arquivo"}</em>
          </button>
          <input ref={input} hidden type="file" accept=".pdf,image/png,image/jpeg" onChange={(event) => {
            setArquivo(event.target.files?.[0]);
            event.target.value = "";
          }}/>
          <div className="document-example">
            {(etapaConcluida || prontoParaContinuar) ? <CheckCircle2 size={64}/> : <ShieldCheck size={64}/>}
            <strong>{(etapaConcluida || prontoParaContinuar) ? "Identidade validada" : "Documento oficial"}</strong>
            <span>RG ou CNH legível, frente e verso quando necessário.</span>
          </div>
        </div>
        {erro && <div className="alert error-alert" role="alert">{erro}</div>}
        {falhaDocumento && !processando && !enviando && !erro && (
          <AvisoCandidato tipo="erro" titulo={solicitado.status === "REJEITADO" ? "Documento rejeitado" : "Erro na leitura"}
            mensagem={solicitado.mensagem || "Não foi possível validar o documento. Envie uma nova versão."}/>
        )}
        {arquivo && <button className="brand-button" disabled={!podeSelecionar} onClick={enviar}>
          {enviando && <Loader2 className="spin" size={17}/>} Validar documento
        </button>}
        {processando && <AvisoCandidato tipo="andamento" titulo="Processando documento"
          mensagem="Estamos validando sua identidade. Você seguirá para o grupo familiar após a confirmação."/>}
        {prontoParaContinuar && <button className="brand-button" onClick={continuar}>Continuar para Grupo Familiar</button>}
        <div className="kyc-notice"><Info size={19}/><span>Seus dados são criptografados e usados exclusivamente para validação da inscrição.</span></div>
      </section>
    </main>
  );
}
