import { AlertTriangle, CheckCircle2, Loader2, XCircle } from "lucide-react";

const ICONES = { andamento: Loader2, sucesso: CheckCircle2, aviso: AlertTriangle, erro: XCircle };

export default function AvisoCandidato({ tipo, titulo, mensagem }) {
  const Icone = ICONES[tipo];
  return (
    <div className={"candidate-feedback candidate-feedback-" + tipo} role="status">
      <Icone size={17} className={tipo === "andamento" ? "spin" : undefined} aria-hidden="true"/>
      <span><b>{titulo}</b>{mensagem && <span>{mensagem}</span>}</span>
    </div>
  );
}
