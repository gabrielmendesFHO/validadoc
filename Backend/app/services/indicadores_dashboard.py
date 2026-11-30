"""Critérios comuns ao contador, à listagem e ao resumo operacional."""
from sqlalchemy import and_, case, exists, or_, select
from sqlalchemy.orm import aliased

from ..models import DocumentosEnviados, Inscricoes, StatusJornada

STATUS_COM_ERRO = {"REJEITADO", "ERRO_EXTRACAO"}
MOTIVOS_FILA = {
    "ATENCAO": ("REVISAO_MANUAL", "FALHA_EXTRACAO", "REVER_DOCUMENTO_REJEITADO", "ALERTA_DIFICULDADE"),
    "PRONTAS": ("ANALISAR_DOCUMENTOS",),
    "AGUARDANDO_CANDIDATO": (
        "CORRIGIR_DOCUMENTOS", "REENVIAR_DOCUMENTO", "INICIAR_INSCRICAO",
        "VALIDAR_IDENTIDADE", "INFORMAR_FAMILIA", "CONCLUIR_DOCUMENTOS",
    ),
}
CATEGORIA_POR_MOTIVO = {
    motivo: categoria
    for categoria, motivos in MOTIVOS_FILA.items()
    for motivo in motivos
}


def filtro_busca_inscricao(termo: str, coluna_id, coluna_nome):
    """Busca por ID decimal quando ele cabe na coluna INTEGER, ou por nome."""
    if termo.isdecimal():
        inscricao_id = int(termo)
        if inscricao_id <= 2_147_483_647:
            return coluna_id == inscricao_id
    return coluna_nome.ilike(f"%{termo}%")


def _sem_envio_posterior(documento):
    posterior = aliased(DocumentosEnviados)
    return ~exists(
        select(posterior.id).where(
            posterior.inscricao_id == documento.inscricao_id,
            posterior.solicitado_id == documento.solicitado_id,
            posterior.membro_id.is_not_distinct_from(documento.membro_id),
            or_(
                posterior.criado_em > documento.criado_em,
                and_(posterior.criado_em == documento.criado_em, posterior.id > documento.id),
            ),
        ).correlate(documento)
    )


def _tem_envio_vigente_com_status(status):
    documento = aliased(DocumentosEnviados)
    return exists(
        select(documento.id).where(
            documento.inscricao_id == Inscricoes.id,
            documento.status_processamento.in_(status),
            _sem_envio_posterior(documento),
        ).correlate(Inscricoes)
    )


def criterio_dificuldade():
    return or_(Inscricoes.alertas_dificuldade > 0, _tem_envio_vigente_com_status(STATUS_COM_ERRO))


def motivo_fila_operacional():
    """Cada inscrição em andamento recebe um motivo, pela ordem de prioridade."""
    etapa = Inscricoes.status_funil
    rejeitado = _tem_envio_vigente_com_status(("REJEITADO",))
    return case(
        (Inscricoes.status_geral == "REVISAO_MANUAL", "REVISAO_MANUAL"),
        (and_(etapa == StatusJornada.DOCS_PENDENTES, Inscricoes.status_geral == "CORRECAO_SOLICITADA"), "CORRIGIR_DOCUMENTOS"),
        (_tem_envio_vigente_com_status(("ERRO_EXTRACAO",)), "FALHA_EXTRACAO"),
        (and_(etapa == StatusJornada.DOCS_PENDENTES, rejeitado), "REENVIAR_DOCUMENTO"),
        (and_(etapa == StatusJornada.PRONTO_AUDITORIA, rejeitado), "REVER_DOCUMENTO_REJEITADO"),
        (Inscricoes.alertas_dificuldade > 0, "ALERTA_DIFICULDADE"),
        (etapa == StatusJornada.PRONTO_AUDITORIA, "ANALISAR_DOCUMENTOS"),
        (etapa == StatusJornada.PRE_CADASTRADO, "INICIAR_INSCRICAO"),
        (etapa == StatusJornada.KYC_PENDENTE, "VALIDAR_IDENTIDADE"),
        (etapa.in_((StatusJornada.KYC_VALIDADO, StatusJornada.FAMILIA_PENDENTE)), "INFORMAR_FAMILIA"),
        else_="CONCLUIR_DOCUMENTOS",
    )


def documentos_vigentes(db, inscricao_id):
    return db.query(DocumentosEnviados).filter(
        DocumentosEnviados.inscricao_id == inscricao_id,
        _sem_envio_posterior(DocumentosEnviados),
    ).all()
