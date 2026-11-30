export const etapasIdentidade = new Set(["PRE_CADASTRADO", "KYC_PENDENTE"]);
export const etapasFamilia = new Set(["KYC_VALIDADO", "FAMILIA_PENDENTE"]);
export const etapasComprovantes = new Set(["DOCS_PENDENTES", "PRONTO_AUDITORIA", "CONCLUIDO", "ABANDONO"]);

export function documentosIdentidade(documentos) {
  return documentos.filter((doc) => doc.nome_documento === "RG" || doc.nome_documento === "CNH");
}

const resultado = {
  APTO: "Inscrição apta",
  NAO_APTO: "Inscrição não apta",
};

export function resumoJornada(jornada, documentosKyc = []) {
  switch (jornada.status_funil) {
    case "PRE_CADASTRADO":
      return { tipo: "acao", titulo: "Valide sua identidade", texto: "Envie um RG ou uma CNH para iniciar a inscrição.", acao: "Validar minha identidade" };
    case "KYC_PENDENTE": {
      if (documentosKyc.some((doc) => doc.status === "PROCESSANDO_IA")) {
        return { tipo: "espera", titulo: "Identidade em validação", texto: "Estamos conferindo seu documento. Você poderá informar seu grupo familiar assim que a validação terminar." };
      }
      const falha = documentosKyc.find((doc) => ["REJEITADO", "ERRO_EXTRACAO"].includes(doc.status));
      return falha
        ? { tipo: "acao", titulo: "Reenvie seu documento de identidade", texto: falha.mensagem || "Envie outra foto ou PDF com os dados do documento legíveis.", acao: "Corrigir meu documento" }
        : { tipo: "acao", titulo: "Continue a validação de identidade", texto: "Confira seu documento para avançar para o grupo familiar.", acao: "Continuar validação" };
    }
    case "KYC_VALIDADO":
    case "FAMILIA_PENDENTE":
      return { tipo: "acao", titulo: "Confirme seu grupo familiar", texto: "Informe os familiares que compõem a renda ou confirme que você mora só.", acao: "Informar grupo familiar" };
    case "DOCS_PENDENTES":
      return {
        tipo: "acao",
        titulo: jornada.status_geral === "CORRECAO_SOLICITADA" ? "Corrija os comprovantes solicitados" : "Envie seus comprovantes",
        texto: jornada.status_geral === "CORRECAO_SOLICITADA" && jornada.parecer
          ? jornada.parecer
          : "Confira os comprovantes solicitados para você e cada pessoa do seu grupo familiar.",
        acao: "Ver meus comprovantes",
      };
    case "PRONTO_AUDITORIA":
      return { tipo: "espera", titulo: "Em análise pela equipe", texto: "A equipe recebeu seus comprovantes. Acompanhe aqui o andamento da inscrição." };
    case "CONCLUIDO":
      return { tipo: "resultado", titulo: resultado[jornada.status_geral] || "Inscrição concluída", texto: jornada.parecer || "A equipe concluiu a análise da sua inscrição." };
    case "ABANDONO":
      return { tipo: "encerrada", titulo: "Inscrição abandonada", texto: jornada.parecer || "Você pode consultar os dados registrados nesta inscrição." };
    default:
      return { tipo: "espera", titulo: "Inscrição em andamento", texto: "Acompanhe aqui as atualizações da sua inscrição." };
  }
}
