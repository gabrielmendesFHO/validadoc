import { ArrowRight, ChevronDown, Download, FileText, FileUp, Loader2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import api from "../api/client";
import { CandidateTopbar } from "../components/PortalLayouts";
import { etapasComprovantes, resumoJornada } from "./candidateJourney";
import "./Dashboard.css";
import "./CandidateJourney.css";

const STATUS_DOCUMENTO = {
  PENDENTE: { rotulo: "Não enviado", classe: "status-neutral", mensagem: "Selecione um arquivo para enviar." },
  PROCESSANDO: { rotulo: "Em processamento", classe: "status-processing", mensagem: "Estamos conferindo o arquivo. A atualização aparece aqui." },
  REJEITADO: { rotulo: "Precisa de correção", classe: "status-rejected", mensagem: "Envie outra versão deste comprovante." },
  ERRO: { rotulo: "Falha na leitura", classe: "status-rejected", mensagem: "Reenvie um arquivo legível deste comprovante." },
  ATENCAO: { rotulo: "Recebido para revisão", classe: "status-warning", mensagem: "A equipe conferirá este comprovante na análise." },
  ENVIADO: { rotulo: "Recebido", classe: "status-approved", mensagem: "Comprovante recebido com sucesso." },
};
const nomeExtensao = { "application/pdf": ".pdf", "image/png": ".png", "image/jpeg": ".jpg" };

function prepararItens(checklist = []) {
  return checklist.flatMap((grupo) => grupo.itens.map((item) => ({
    ...item,
    status: item.status === "PROCESSANDO_IA" ? "PROCESSANDO" : item.status === "ERRO_EXTRACAO" ? "ERRO" : item.status,
    titulo: item.rotulo ? `${grupo.titulo} — ${item.rotulo}` : grupo.titulo,
    descricao: grupo.descricao,
  })));
}

function bloqueante(item) {
  return item.obrigatorio && !["ENVIADO", "ATENCAO"].includes(item.status);
}

function LinhaDocumento({ item, pessoa, podeEnviar, ocupado, enviando, selecionar, baixar }) {
  const estado = STATUS_DOCUMENTO[item.status] || STATUS_DOCUMENTO.PENDENTE;
  const verbo = ["REJEITADO", "ERRO"].includes(item.status) ? "Reenviar" : item.documento_id || ["ENVIADO", "ATENCAO"].includes(item.status) ? "Substituir" : "Enviar";
  const feedback = item.mensagem_feedback || (item.status === "PENDENTE" && item.descricao) || estado.mensagem;

  return (
    <li className="person-document candidate-document">
      <FileText size={19} aria-hidden="true" />
      <div className="candidate-document-content">
        <strong>{item.titulo}</strong>
        <span className={`status-badge ${estado.classe}`}>{estado.rotulo}</span>
        <small>{feedback}</small>
        {!item.obrigatorio && <small>Opcional</small>}
        <div className="candidate-document-actions">
          {podeEnviar && item.status !== "PROCESSANDO" && (
            <button className="inline-upload" type="button" disabled={ocupado} aria-label={`${verbo} ${item.titulo}`} onClick={() => selecionar(pessoa, item)}>
              {enviando ? <Loader2 size={16} className="spin" /> : <FileUp size={16} />} {verbo}
            </button>
          )}
          {item.documento_id && (
            <button className="inline-upload" type="button" aria-label={`Baixar ${item.titulo}`} onClick={() => baixar(item)}>
              <Download size={16} /> Baixar arquivo
            </button>
          )}
        </div>
      </div>
    </li>
  );
}

export default function DashboardCandidato({ usuario, onLogout }) {
  const navigate = useNavigate();
  const [painel, setPainel] = useState(null);
  const [aberto, setAberto] = useState("candidato");
  const [erroDados, setErroDados] = useState("");
  const [erroAcao, setErroAcao] = useState("");
  const [tentativa, setTentativa] = useState(0);
  const [enviando, setEnviando] = useState("");
  const [concluindo, setConcluindo] = useState(false);
  const inputArquivo = useRef(null);
  const selecao = useRef(null);
  const temProcessamento = useRef(false);
  const primeiroNome = usuario?.nome_completo?.split(" ")[0];

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let timer;

    async function carregar() {
      try {
        const { data: jornada } = await api.get("/inscricoes/minha/jornada", { signal });
        let pessoas = [];
        if (etapasComprovantes.has(jornada.status_funil)) {
          const { data } = await api.get(`/inscricoes/${jornada.inscricao_id}/checklist`, { signal });
          pessoas = [{
            id: "candidato",
            nome: data.candidato?.nome_completo || "Titular",
            subtitulo: "Titular da inscrição",
            itens: prepararItens(data.candidato?.checklist),
          }, ...(data.membros || []).map((membro) => ({
            id: `membro-${membro.membro_id}`,
            membroId: membro.membro_id,
            nome: membro.nome_completo || "Familiar",
            subtitulo: membro.parentesco || "Familiar",
            itens: prepararItens(membro.checklist),
          }))];
        }
        if (signal.aborted) return;
        setPainel({ jornada, pessoas });
        setErroDados("");
        temProcessamento.current = pessoas.some((pessoa) => pessoa.itens.some((item) => item.status === "PROCESSANDO"));
      } catch (err) {
        if (!signal.aborted) setErroDados(err.response?.data?.detail || "Não foi possível carregar seus comprovantes.");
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

  const jornada = painel?.jornada;
  const pessoas = painel?.pessoas || [];
  const mostraComprovantes = etapasComprovantes.has(jornada?.status_funil);
  const etapaEnvio = jornada?.status_funil === "DOCS_PENDENTES";
  const podeEnviar = etapaEnvio && !erroDados;
  const ocupado = Boolean(enviando) || concluindo;
  const pendencias = pessoas.map((pessoa) => ({ pessoa, itens: pessoa.itens.filter(bloqueante) })).filter(({ itens }) => itens.length);
  const temPendencias = pendencias.length > 0;

  function selecionar(pessoa, item) {
    if (!podeEnviar || ocupado) return;
    selecao.current = { pessoa, item };
    inputArquivo.current?.click();
  }

  async function enviarArquivo(event) {
    const arquivo = event.target.files?.[0];
    event.target.value = "";
    if (!arquivo || !selecao.current || !podeEnviar || ocupado) return;

    const { pessoa, item } = selecao.current;
    setEnviando(`${pessoa.id}-${item.solicitado_id}`);
    setErroAcao("");
    try {
      const form = new FormData();
      form.append("inscricao_id", jornada.inscricao_id);
      form.append("solicitado_id", item.solicitado_id);
      if (pessoa.membroId) form.append("membro_id", pessoa.membroId);
      form.append("file", arquivo);
      const { data } = await api.post("/documentos/upload", form);
      temProcessamento.current = true;
      setPainel((anterior) => ({
        ...anterior,
        pessoas: anterior.pessoas.map((alvo) => alvo.id !== pessoa.id ? alvo : {
          ...alvo,
          itens: alvo.itens.map((comprovante) => comprovante.solicitado_id !== item.solicitado_id ? comprovante : {
            ...comprovante,
            status: "PROCESSANDO",
            documento_id: data.documento_id,
            mensagem_feedback: null,
          }),
        }),
      }));
      setTentativa((valor) => valor + 1);
    } catch (err) {
      setErroAcao(err.response?.data?.detail || "Não foi possível enviar o comprovante.");
      if (err.response?.status === 409) setTentativa((valor) => valor + 1);
    } finally {
      setEnviando("");
    }
  }

  async function concluirEnvio() {
    if (!podeEnviar || ocupado || temPendencias) return;
    setConcluindo(true);
    setErroAcao("");
    try {
      await api.post(`/inscricoes/${jornada.inscricao_id}/documentos/concluir`);
      navigate("/acompanhamento", { state: { documentosEnviados: true } });
    } catch (err) {
      setErroAcao(err.response?.data?.detail || "Não foi possível concluir o envio.");
      if (err.response?.status === 409) setTentativa((valor) => valor + 1);
    } finally {
      setConcluindo(false);
    }
  }

  async function baixar(item) {
    setErroAcao("");
    try {
      const { data: arquivo } = await api.get(`/documentos/${item.documento_id}/arquivo`, { responseType: "blob" });
      const endereco = URL.createObjectURL(arquivo);
      const link = document.createElement("a");
      link.href = endereco;
      link.download = item.titulo + (nomeExtensao[arquivo.type] || "");
      link.click();
      setTimeout(() => URL.revokeObjectURL(endereco), 1000);
    } catch {
      setErroAcao("Não foi possível baixar o comprovante. Tente novamente.");
    }
  }

  function renderizarItem(pessoa, item) {
    const chave = `${pessoa.id}-${item.solicitado_id}`;
    return (
      <LinhaDocumento
        key={chave}
        pessoa={pessoa}
        item={item}
        podeEnviar={podeEnviar}
        ocupado={ocupado}
        enviando={enviando === chave}
        selecionar={selecionar}
        baixar={baixar}
      />
    );
  }

  const resumo = jornada && resumoJornada(jornada);
  const acaoEnvio = etapaEnvio && (
    <div className="candidate-submit">
      {temPendencias
        ? <p>O envio fica disponível quando os comprovantes obrigatórios forem recebidos.</p>
        : <p role="status">Os comprovantes obrigatórios estão prontos para análise.</p>}
      <button className="brand-button" type="button" disabled={!podeEnviar || ocupado || temPendencias} onClick={concluirEnvio}>
        {concluindo && <Loader2 className="spin" size={17} />} {concluindo ? "Enviando para análise..." : "Enviar para análise"}
      </button>
    </div>
  );

  return (
    <main className="candidate-page">
      <CandidateTopbar title="Meus comprovantes" onLogout={onLogout} />
      <section className="candidate-dashboard">
        <header>
          <div>
            <p className="eyebrow">MINHA INSCRIÇÃO</p>
            <h1>Meus comprovantes</h1>
            {primeiroNome && <p>Olá, {primeiroNome}.</p>}
          </div>
        </header>
        {!painel && !erroDados && <p className="kyc-processing" role="status"><Loader2 size={17} className="spin" /> Carregando comprovantes...</p>}
        {erroDados && <div className="alert error-alert" role="alert">{erroDados} <button className="candidate-text-action" onClick={() => setTentativa((valor) => valor + 1)}>Tentar novamente</button></div>}
        {erroAcao && <div className="alert error-alert" role="alert">{erroAcao}</div>}
        {resumo && !mostraComprovantes && (
          <section className="candidate-state candidate-state--acao">
            <h2>{resumo.titulo}</h2>
            <p>{resumo.texto}</p>
            {resumo.acao && <Link className="brand-button" to={jornada.proximo_destino}>{resumo.acao} <ArrowRight size={17} /></Link>}
          </section>
        )}
        {mostraComprovantes && !etapaEnvio && (
          <section className="candidate-state candidate-state--espera">
            <h2>{jornada.status_funil === "PRONTO_AUDITORIA" ? resumo.titulo : "Comprovantes em consulta"}</h2>
            <p>{jornada.status_funil === "PRONTO_AUDITORIA" ? resumo.texto : "Veja os comprovantes registrados nesta inscrição."}</p>
          </section>
        )}
        {etapaEnvio && (
          <>
            <section className="candidate-state candidate-state--acao">
              <p className="eyebrow">Sua próxima ação</p>
              <h2>{resumo.titulo}</h2>
              <p className="candidate-state-copy">{resumo.texto}</p>
              <p className="candidate-formats">Use PDF, JPG ou PNG, com até 15 MB por arquivo.</p>
              {!temPendencias && acaoEnvio}
            </section>
            {podeEnviar && <input ref={inputArquivo} type="file" hidden accept=".pdf,image/png,image/jpeg" onChange={enviarArquivo} />}
            {temPendencias && (
              <section className="candidate-blockers" aria-labelledby="pendencias-obrigatorias">
                <h2 id="pendencias-obrigatorias">Pendências obrigatórias</h2>
                <p>Resolva estes itens para enviar sua inscrição para análise.</p>
                {pendencias.map(({ pessoa, itens }) => (
                  <div className="candidate-blocker-person" key={pessoa.id}>
                    <h3>{pessoa.nome}</h3>
                    <ul>{itens.map((item) => renderizarItem(pessoa, item))}</ul>
                  </div>
                ))}
                {acaoEnvio}
              </section>
            )}
          </>
        )}
        {mostraComprovantes && (
          <>
            <h2>Comprovantes por pessoa</h2>
            <div className="person-cards">
              {pessoas.map((pessoa) => {
                const expandido = aberto === pessoa.id;
                const total = pessoa.itens.filter(bloqueante).length;
                const legenda = etapaEnvio && total > 0 ? `${total} ${total === 1 ? "pendência obrigatória" : "pendências obrigatórias"}` : null;
                return (
                  <article className="person-card" key={pessoa.id}>
                    <button className="person-card-head" type="button" aria-expanded={expandido} aria-controls={`comprovantes-${pessoa.id}`} onClick={() => setAberto(expandido ? "" : pessoa.id)}>
                      <span className="person-avatar" aria-hidden="true">{pessoa.nome.charAt(0)}</span>
                      <span className="person-info"><strong>{pessoa.nome}</strong><small>{pessoa.subtitulo}{legenda && ` · ${legenda}`}</small></span>
                      <ChevronDown className={expandido ? "chevron-open" : ""} size={19} aria-hidden="true" />
                    </button>
                    <div className="person-documents" id={`comprovantes-${pessoa.id}`} hidden={!expandido}>
                      {pessoa.itens.length
                        ? <ul>{pessoa.itens.map((item) => renderizarItem(pessoa, item))}</ul>
                        : <p>Nenhum comprovante solicitado para esta pessoa.</p>}
                    </div>
                  </article>
                );
              })}
            </div>
          </>
        )}
      </section>
    </main>
  );
}
