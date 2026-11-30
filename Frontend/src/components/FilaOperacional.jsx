import { AlertTriangle, ArrowRight, Clock3, FileText, Loader2 } from "lucide-react";
import { Link, useLocation } from "react-router-dom";
import { CATEGORIAS_FILA, destinoAuditoria } from "../lib/filaAuditoria";

const MOTIVOS = {
  REVISAO_MANUAL: { rotulo: "Revisão manual necessária", acao: "Revisar inscrição" },
  FALHA_EXTRACAO: { rotulo: "Falha na leitura de documento", acao: "Conferir falha" },
  REVER_DOCUMENTO_REJEITADO: { rotulo: "Documento recusado em inscrição em análise", acao: "Revisar documento" },
  ALERTA_DIFICULDADE: { rotulo: "Alerta de dificuldade registrado", resumo: "Verificar inscrição" },
  ANALISAR_DOCUMENTOS: { rotulo: "Documentos enviados para análise", acao: "Analisar inscrição" },
  CORRIGIR_DOCUMENTOS: { rotulo: "Correção de documentos solicitada" },
  REENVIAR_DOCUMENTO: { rotulo: "Reenvio de documento recusado" },
  INICIAR_INSCRICAO: { rotulo: "Iniciar a inscrição" },
  VALIDAR_IDENTIDADE: { rotulo: "Validar a identidade" },
  INFORMAR_FAMILIA: { rotulo: "Concluir o cadastro familiar" },
  CONCLUIR_DOCUMENTOS: { rotulo: "Concluir o envio de documentos" },
};

function espera(atividade) {
  const inicio = new Date(atividade).getTime();
  if (!atividade || !Number.isFinite(inicio)) return "Tempo indisponível";
  const horas = Math.max(0, Math.floor((Date.now() - inicio) / 3_600_000));
  if (horas < 1) return "Menos de 1 h";
  if (horas < 24) return `${horas} h`;
  const dias = Math.floor(horas / 24);
  return `${dias} ${dias === 1 ? "dia" : "dias"}`;
}

export function FiltroEdital({ editais, processo, onChange }) {
  return <label className="fila-edital">
    <span>Edital</span>
    <select aria-label="Filtrar fila por edital" value={processo} onChange={event => onChange(event.target.value)}>
      <option value="">Todos os editais</option>
      {processo && !editais.some(edital => String(edital.id) === processo) && (
        <option value={processo}>Edital #{processo}</option>
      )}
      {editais.map(edital => <option key={edital.id} value={edital.id}>{edital.nome}</option>)}
    </select>
  </label>;
}

export function ContadoresFila({ contadores, processo }) {
  const icones = { PRONTAS: FileText, ATENCAO: AlertTriangle, AGUARDANDO_CANDIDATO: Clock3 };
  return <div className="bi-kpi-grid fila-contadores" aria-label="Categorias da fila">
    {CATEGORIAS_FILA.map(({ id, rotulo, descricao }) => {
      const Icon = icones[id];
      const params = new URLSearchParams({ categoria: id });
      if (processo) params.set("processo_id", processo);
      return <Link className={`bi-kpi fila-contador bi-kpi-${id === "ATENCAO" ? "amber" : id === "PRONTAS" ? "green" : "neutral"}`}
        key={id} to={`/fila-auditoria?${params}`}>
        <span className="bi-kpi-icon"><Icon size={20} aria-hidden="true"/></span>
        <span className="bi-kpi-copy"><small>{rotulo}</small><strong>{contadores?.[id] ?? "—"}</strong><em>{descricao}</em></span>
        <ArrowRight size={17} aria-hidden="true"/>
      </Link>;
    })}
  </div>;
}

export function ListaFila({ consulta, abrirResumo, vazio = "Nenhuma inscrição encontrada.", acaoVazio }) {
  const location = useLocation();
  const { dados, erro, carregando, repetir } = consulta;
  if (carregando) return <p className="fila-estado" role="status"><Loader2 className="spin" size={18}/> Carregando fila...</p>;
  if (erro) return <div className="fila-estado fila-erro" role="alert">
    <p><AlertTriangle size={18}/> {erro}</p>
    <button type="button" className="secondary-button" onClick={repetir}>Tentar novamente</button>
  </div>;
  if (dados.itens.length === 0) return <div className="fila-estado" role="status"><p>{vazio}</p>{acaoVazio}</div>;
  return <ul className="fila-lista" aria-label="Inscrições da fila">
    {dados.itens.map(linha => {
      const motivo = MOTIVOS[linha.motivo];
      const grupo = CATEGORIAS_FILA.find(item => item.id === linha.categoria);
      const rotuloResumo = motivo?.resumo || "Ver resumo";
      return <li key={linha.inscricao_id} className="fila-item">
        <div className="fila-pessoa">
          <strong>{linha.candidato}</strong>
          <small>#{linha.inscricao_id} · {linha.processo}</small>
        </div>
        <div className="fila-motivo">
          <span className={`fila-categoria fila-categoria-${linha.categoria.toLowerCase()}`}>{grupo?.rotulo}</span>
          <strong>{motivo?.rotulo || "Acompanhar inscrição"}</strong>
        </div>
        <div className="fila-espera">
          <span>Próxima ação · <strong>{linha.responsavel === "ANALISTA" ? "Analista" : "Candidato"}</strong></span>
          <span className="fila-tempo"><Clock3 size={14} aria-hidden="true"/> {espera(linha.ultima_atividade)} desde a última atividade</span>
        </div>
        <div className="fila-acoes">
          {motivo?.acao && <Link className="fila-acao" to={destinoAuditoria(linha.inscricao_id, location.pathname + location.search)}
            state={location.state} aria-label={`${motivo.acao} de ${linha.candidato}`}>
            {motivo.acao} <ArrowRight size={15} aria-hidden="true"/>
          </Link>}
          <button type="button" className="fila-acao fila-resumo" data-fila-resumo-id={linha.inscricao_id} onClick={() => abrirResumo(linha.inscricao_id)}
            aria-label={`${rotuloResumo} de ${linha.candidato}`}>{rotuloResumo}</button>
        </div>
      </li>;
    })}
  </ul>;
}
