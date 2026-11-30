import json
from datetime import datetime, timedelta
from typing import Annotated

from fastapi import APIRouter, Depends, File, HTTPException, Query, UploadFile
from pydantic import BaseModel, PositiveInt, StringConstraints
from sqlalchemy import func, update
from sqlalchemy.orm import Session

from ..db import get_db
from ..dependencies import (
    exigir_jornada_minima, exigir_perfil, get_current_user,
    obter_inscricao_para_alteracao, validar_alteracao_do_candidato, validar_status_funil,
)
from ..models import (
    AnalisesOcr,
    DocumentoBinario,
    DocumentosEnviados,
    DocumentosSolicitados,
    Inscricoes,
    MembrosFamilia,
    ProcessosBolsa,
    StatusJornada,
    Usuarios,
)
from ..services.regras_negocio import auditar_inscricao
from ..services.image_processing import preparar_para_ia_multimodal
from ..services.gemini_service import GeminiExtractionError, extrair_dados_documento
from ..services.historico_documental import ultimos_documentos as _ultimos_documentos
from ..services.indicadores_dashboard import (
    STATUS_COM_ERRO, criterio_dificuldade, documentos_vigentes, filtro_busca_inscricao,
)

router = APIRouter(prefix="/inscricoes", tags=["Inscrições"])

# Documentos que representam lados diferentes do mesmo documento físico —
# a tela de checklist mostra isso como um card só (Documento de Identidade).
GRUPOS_IDENTIDADE = {"RG", "RG_VERSO"}
ROTULOS_IDENTIDADE = {"RG": "Frente", "RG_VERSO": "Verso"}

TITULOS_CHECKLIST = {
    "IDENTIDADE": ("Documento de Identidade", "Formatos: PDF, JPG, PNG"),
    "RESIDENCIA": ("Comprovativo de Morada", "Água, Luz ou Telefone (Máx. 3 meses)"),
    "HOLERITE": ("Comprovativo de Rendimentos", "Últimos 3 meses"),
    "CNH": ("CNH", "Formatos: PDF, JPG, PNG"),
    "OUTRO": ("Outro documento", None),
}


class MembroFamiliaIn(BaseModel):
    nome_completo: str
    cpf: str | None = None
    parentesco: str | None = None
    renda_declarada: float | None = None


class CorrecaoIn(BaseModel):
    documento_id: PositiveInt
    justificativa: Annotated[str, StringConstraints(strip_whitespace=True, min_length=3, max_length=1000)]


def _obter_ou_criar_inscricao(db: Session, candidato_id: int) -> Inscricoes | None:
    consulta = (
        db.query(Inscricoes)
        .filter_by(candidato_id=candidato_id)
        .order_by(Inscricoes.id.desc())
    )
    inscricao = consulta.first()
    if inscricao is not None:
        return inscricao

    # As duas rotas podem iniciar a jornada ao mesmo tempo.
    if db.get_bind().dialect.name == "sqlite":
        # SQLite ignora FOR UPDATE. A operação sem alteração inicia a transação de escrita.
        db.execute(update(Usuarios).where(Usuarios.id == candidato_id).values(id=Usuarios.id))
    else:
        db.query(Usuarios.id).filter_by(id=candidato_id).with_for_update().one()
    # FOR UPDATE lê o estado corrente mesmo sob snapshot no MySQL.
    inscricao = consulta.with_for_update().first()
    if inscricao is not None:
        return inscricao

    processo = db.query(ProcessosBolsa).order_by(ProcessosBolsa.id.desc()).first()
    if processo is None:
        return None

    nova_inscricao = Inscricoes(processo_id=processo.id, candidato_id=candidato_id, status_geral="PENDENTE")
    db.add(nova_inscricao)
    db.commit()
    db.refresh(nova_inscricao)
    return nova_inscricao


@router.get("/minha")
def minha_inscricao(
    db: Session = Depends(get_db),
    usuario: Usuarios = Depends(exigir_perfil("CANDIDATO")),
):
    """Devolve a inscrição mais recente ou inicia a jornada no último edital."""
    inscricao = _obter_ou_criar_inscricao(db, usuario.id)
    if inscricao is None:
        raise HTTPException(status_code=404, detail="Nenhum processo de bolsa cadastrado ainda.")
    return {"id": inscricao.id, "processo_id": inscricao.processo_id, "status_geral": inscricao.status_geral, "status_funil": inscricao.status_funil.value}


@router.get("/dashboard/metricas")
def metricas_dashboard(
    db: Session = Depends(get_db),
    usuario: Usuarios = Depends(get_current_user),
):
    """Devolve as estatísticas reais e o histórico de documentos enviados para o Dashboard."""
    query = (
        db.query(DocumentosEnviados, DocumentosSolicitados)
        .join(DocumentosSolicitados, DocumentosEnviados.solicitado_id == DocumentosSolicitados.id)
        .join(Inscricoes, DocumentosEnviados.inscricao_id == Inscricoes.id)
    )

    if usuario.perfil == "CANDIDATO":
        query = query.filter(Inscricoes.candidato_id == usuario.id)

    todos = query.all()
    hoje = datetime.now().date()
    ultimas_hoje = sum(1 for d, _ in todos if d.criado_em and d.criado_em.date() == hoje)
    concluidos = sum(1 for d, _ in todos if d.status_processamento == "CONCLUIDO")
    total = len(todos)

    percent = round((concluidos / total) * 100) if total > 0 else 0
    label_status = "Aprovado" if percent >= 70 else ("Em Análise" if percent >= 30 else ("Pendente" if total == 0 else "Rejeitado"))

    ultimos_docs = query.order_by(DocumentosEnviados.criado_em.desc()).limit(10).all()

    historico = []
    for d, s in ultimos_docs:
        if d.status_processamento == "CONCLUIDO":
            resultado = "Aprovado"
        elif d.status_processamento == "REJEITADO":
            resultado = "Rejeitado"
        elif d.status_processamento == "ERRO_EXTRACAO":
            resultado = "Erro IA"
        else:
            resultado = "Processando"

        historico.append({
            "id": d.id,
            "data": d.criado_em.strftime("%d/%m/%Y") if d.criado_em else "—",
            "hora": d.criado_em.strftime("%H:%M") if d.criado_em else "—",
            "tipo": s.nome_documento,
            "resultado": resultado,
        })

    return {
        "stats": {
            "ultimasValidacoesHoje": ultimas_hoje,
            "statusGeral": {
                "label": label_status,
                "percent": percent,
            },
            "totalValidacoes": total,
        },
        "historico": historico,
    }


@router.get("/minha/jornada")
def minha_jornada(
    db: Session = Depends(get_db),
    usuario: Usuarios = Depends(exigir_perfil("CANDIDATO")),
):
    """Resume a etapa atual e o próximo destino seguro da jornada."""
    inscricao = _obter_ou_criar_inscricao(db, usuario.id)
    if inscricao is None:
        raise HTTPException(status_code=404, detail="Nenhuma inscrição encontrada.")
    proximo_destino = {
        StatusJornada.PRE_CADASTRADO: "/kyc", StatusJornada.KYC_PENDENTE: "/kyc",
        StatusJornada.KYC_VALIDADO: "/familia", StatusJornada.FAMILIA_PENDENTE: "/familia",
        StatusJornada.DOCS_PENDENTES: "/upload", StatusJornada.PRONTO_AUDITORIA: "/acompanhamento",
        StatusJornada.CONCLUIDO: "/acompanhamento", StatusJornada.ABANDONO: "/acompanhamento",
    }[inscricao.status_funil]
    return {"inscricao_id": inscricao.id, "status_funil": inscricao.status_funil.value, "status_geral": inscricao.status_geral, "parecer": inscricao.parecer, "ultima_atividade": inscricao.ultima_atividade, "proximo_destino": proximo_destino}


@router.get("/auditoria/fila")
def fila_auditoria(
    busca: str = Query(default="", max_length=100),
    processo_id: int | None = None,
    pagina: int = Query(default=1, ge=1),
    por_pagina: int = Query(default=20, ge=1, le=100),
    db: Session = Depends(get_db),
    _usuario: Usuarios = Depends(exigir_perfil("ANALISTA", "ADMIN")),
):
    """Fila real de inscrições que aguardam a auditoria da equipe."""
    consulta = (
        db.query(Inscricoes, Usuarios, ProcessosBolsa)
        .join(Usuarios, Inscricoes.candidato_id == Usuarios.id)
        .join(ProcessosBolsa, Inscricoes.processo_id == ProcessosBolsa.id)
        .filter(Inscricoes.status_funil == StatusJornada.PRONTO_AUDITORIA)
    )
    if processo_id is not None:
        consulta = consulta.filter(Inscricoes.processo_id == processo_id)
    termo = busca.strip()
    if termo:
        consulta = consulta.filter(filtro_busca_inscricao(termo, Inscricoes.id, Usuarios.nome_completo))
    total = consulta.count()
    registros = (
        consulta.order_by(Inscricoes.ultima_atividade.asc(), Inscricoes.id.asc())
        .offset((pagina - 1) * por_pagina)
        .limit(por_pagina)
        .all()
    )
    return {
        "itens": [
            {
                "inscricao_id": inscricao.id,
                "candidato": candidato.nome_completo,
                "processo": processo.nome,
                "motivo": "Pronta para auditoria",
                "data": inscricao.ultima_atividade,
            }
            for inscricao, candidato, processo in registros
        ],
        "pagina": pagina,
        "por_pagina": por_pagina,
        "total": total,
    }


@router.get("/dashboard/candidatos")
def dashboard_candidatos(
    busca: str = Query(default="", max_length=100),
    status_funil: StatusJornada | None = None,
    com_dificuldade: bool | None = None,
    pagina: int = Query(default=1, ge=1),
    por_pagina: int = Query(default=20, ge=1, le=100),
    db: Session = Depends(get_db),
    _usuario: Usuarios = Depends(exigir_perfil("ANALISTA", "ADMIN")),
):
    """Visão operacional por candidato: acesso, dificuldade e ausência."""
    consulta = db.query(Inscricoes, Usuarios).join(Usuarios, Inscricoes.candidato_id == Usuarios.id)
    termo = busca.strip()
    if termo:
        consulta = consulta.filter(filtro_busca_inscricao(termo, Inscricoes.id, Usuarios.nome_completo))
    if status_funil is not None:
        consulta = consulta.filter(Inscricoes.status_funil == status_funil)
    if com_dificuldade is not None:
        criterio = criterio_dificuldade()
        consulta = consulta.filter(criterio if com_dificuldade else ~criterio)
    total = consulta.count()
    registros = consulta.order_by(Inscricoes.ultima_atividade.desc(), Inscricoes.id.desc()).offset((pagina - 1) * por_pagina).limit(por_pagina).all()
    limite_ausencia = datetime.now() - timedelta(days=7)
    itens = []
    for inscricao, candidato in registros:
        docs = documentos_vigentes(db, inscricao.id)
        erros = sum(documento.status_processamento in STATUS_COM_ERRO for documento in docs)
        dificuldade = inscricao.alertas_dificuldade > 0 or erros > 0
        acessou = inscricao.ultimo_acesso is not None
        ausente = not acessou or inscricao.ultimo_acesso < limite_ausencia
        itens.append({
            "inscricao_id": inscricao.id,
            "candidato": candidato.nome_completo,
            "email": candidato.email,
            "status_funil": inscricao.status_funil.value,
            "ultimo_acesso": inscricao.ultimo_acesso,
            "acessou": acessou,
            "com_dificuldade": dificuldade,
            "ausente": ausente,
            "documentos_com_erro": erros,
        })
    return {"itens": itens, "pagina": pagina, "por_pagina": por_pagina, "total": total}


@router.post("/{inscricao_id}/familia/concluir")
def concluir_familia(inscricao_id: int, db: Session = Depends(get_db), usuario: Usuarios = Depends(get_current_user)):
    """Confirma a composição familiar, inclusive quando o candidato mora só."""
    inscricao = obter_inscricao_para_alteracao(db, inscricao_id)
    validar_alteracao_do_candidato(inscricao, usuario)
    validar_status_funil(inscricao, StatusJornada.KYC_VALIDADO, usuario)
    if inscricao.status_funil not in {StatusJornada.FAMILIA_PENDENTE, StatusJornada.KYC_VALIDADO}:
        raise HTTPException(status_code=409, detail="A etapa de grupo familiar já foi concluída.")
    inscricao.status_funil = StatusJornada.DOCS_PENDENTES
    db.add(inscricao)
    db.commit()
    return {"status_funil": inscricao.status_funil.value, "proxima_etapa": "DOCUMENTOS"}


@router.post("/{inscricao_id}/documentos/concluir")
def concluir_documentos(inscricao_id: int, db: Session = Depends(get_db), usuario: Usuarios = Depends(get_current_user)):
    """Envia a inscrição à fila de auditoria quando todos os obrigatórios foram aprovados."""
    inscricao = obter_inscricao_para_alteracao(db, inscricao_id)
    validar_alteracao_do_candidato(inscricao, usuario)
    validar_status_funil(inscricao, StatusJornada.DOCS_PENDENTES, usuario)
    if inscricao.status_funil != StatusJornada.DOCS_PENDENTES:
        raise HTTPException(status_code=409, detail="A inscrição não está na etapa de envio de documentos.")
    obrigatorios = {s.id for s in db.query(DocumentosSolicitados).filter_by(processo_id=inscricao.processo_id).all() if s.obrigatorio}
    pessoas = [None] + [
        membro.id for membro in db.query(MembrosFamilia.id).filter_by(inscricao_id=inscricao_id).with_for_update()
    ]
    enviados = db.query(DocumentosEnviados).filter_by(inscricao_id=inscricao_id).with_for_update().all()
    concluidos = {
        (doc.membro_id, doc.solicitado_id)
        for doc in _ultimos_documentos(enviados)
        if doc.status_processamento == "CONCLUIDO"
    }
    for membro_id in pessoas:
        if any((membro_id, solicitado_id) not in concluidos for solicitado_id in obrigatorios):
            raise HTTPException(status_code=409, detail="Ainda existem documentos obrigatórios pendentes de validação.")
    inscricao.status_funil = StatusJornada.PRONTO_AUDITORIA
    if inscricao.status_geral == "CORRECAO_SOLICITADA":
        inscricao.status_geral = "PENDENTE"
        inscricao.parecer = None
    db.add(inscricao)
    db.commit()
    return {"status_funil": inscricao.status_funil.value, "mensagem": "Documentos enviados para auditoria."}


@router.post("/{inscricao_id}/devolver-para-correcao")
def devolver_para_correcao(
    inscricao_id: int,
    dados: CorrecaoIn,
    db: Session = Depends(get_db),
    _usuario: Usuarios = Depends(exigir_perfil("ANALISTA", "ADMIN")),
):
    inscricao = obter_inscricao_para_alteracao(db, inscricao_id)
    if inscricao.status_funil != StatusJornada.PRONTO_AUDITORIA:
        raise HTTPException(status_code=409, detail="Só é possível solicitar correção de uma inscrição em análise.")
    documento = db.get(DocumentosEnviados, dados.documento_id, with_for_update=True)
    if documento is None or documento.inscricao_id != inscricao.id:
        raise HTTPException(status_code=404, detail="Documento não encontrado nesta inscrição.")
    vigente = (
        db.query(DocumentosEnviados)
        .filter_by(inscricao_id=inscricao_id, membro_id=documento.membro_id, solicitado_id=documento.solicitado_id)
        .order_by(DocumentosEnviados.criado_em.desc(), DocumentosEnviados.id.desc())
        .with_for_update()
        .first()
    )
    if (
        not documento.solicitado or not documento.solicitado.obrigatorio
        or vigente != documento
        or documento.status_processamento not in {"CONCLUIDO", "REJEITADO"}
    ):
        raise HTTPException(status_code=409, detail="Selecione a versão atual de um comprovante obrigatório.")

    documento.status_processamento = "CORRECAO_SOLICITADA"
    documento.mensagem_erro = dados.justificativa
    inscricao.status_funil = StatusJornada.DOCS_PENDENTES
    inscricao.status_geral = "CORRECAO_SOLICITADA"
    inscricao.parecer = dados.justificativa
    inscricao.inconsistencias = None
    inscricao.renda_per_capita_calculada = None
    db.commit()
    return {
        "status_funil": inscricao.status_funil.value,
        "status_geral": inscricao.status_geral,
        "parecer": inscricao.parecer,
    }



@router.post("/{inscricao_id}/membros/extrair-documento")
async def extrair_documento_membro(
    inscricao_id: int,
    file: UploadFile = File(...),
    db: Session = Depends(get_db),
    usuario: Usuarios = Depends(exigir_jornada_minima(StatusJornada.KYC_VALIDADO)),
):
    """Recebe foto/PDF do RG ou CNH de um familiar, extrai nome e CPF via Gemini
    e devolve os dados para preencher o formulário automaticamente."""
    inscricao = db.get(Inscricoes, inscricao_id)
    if inscricao is None:
        raise HTTPException(status_code=404, detail="Inscrição não encontrada.")
    if inscricao.candidato_id != usuario.id:
        raise HTTPException(status_code=403, detail="Você não tem acesso a esta inscrição.")
    validar_alteracao_do_candidato(inscricao, usuario)

    conteudo = await file.read()
    if len(conteudo) == 0:
        raise HTTPException(status_code=400, detail="Arquivo vazio.")

    # Pré-processamento de imagem (deskew + contraste), PDF passa direto
    conteudo_ia, mime_ia = preparar_para_ia_multimodal(conteudo, file.filename or "doc", file.content_type or "image/jpeg")

    try:
        dados = extrair_dados_documento(conteudo_ia, mime_ia, "IDENTIDADE_FAMILIAR")
    except GeminiExtractionError as exc:
        raise HTTPException(status_code=422, detail=str(exc))

    # Gemini pode retornar o nome em "nome" ou, no caso de CNH, também em "nome"
    nome = dados.get("nome") or dados.get("nome_completo") or ""
    cpf = dados.get("cpf") or None
    tipo_detectado = dados.get("tipo_documento") or "IDENTIDADE"

    if not nome:
        raise HTTPException(
            status_code=422,
            detail="Não foi possível identificar o nome no documento. Tente uma foto mais nítida ou preencha manualmente.",
        )

    return {"nome": nome, "cpf": cpf, "tipo_detectado": tipo_detectado}


def _expirar_processamento_interrompido(db, documento):
    if documento.status_processamento != "PROCESSANDO_IA" or not documento.criado_em:
        return
    if (datetime.now() - documento.criado_em).total_seconds() > 120:
        documento.status_processamento = "ERRO_EXTRACAO"
        documento.mensagem_erro = "Tempo limite na análise pela IA. Clique em Reenviar."
        db.add(documento)
        db.commit()


def _gerar_checklist_para_pessoa(db, membro_id_alvo, solicitados, enviados):
    ultimo_por_solicitado = {
        doc.solicitado_id: doc
        for doc in _ultimos_documentos(enviados)
        if doc.membro_id == membro_id_alvo
    }

    def status_do_item(solicitado_id):
        doc = ultimo_por_solicitado.get(solicitado_id)
        if doc is None:
            return "PENDENTE", None, None, None
        if doc.status_processamento == "CORRECAO_SOLICITADA":
            return "REJEITADO", doc.id, "erro", doc.mensagem_erro

        ultima_analise = (
            db.query(AnalisesOcr)
            .filter_by(documento_id=doc.id)
            .order_by(AnalisesOcr.criado_em.desc())
            .first()
        )

        mensagem = (ultima_analise.parecer if ultima_analise and ultima_analise.parecer else doc.mensagem_erro) or None

        _expirar_processamento_interrompido(db, doc)
        if doc.status_processamento == "PROCESSANDO_IA":
            return "PROCESSANDO", doc.id, None, "Documento em análise pela Inteligência Artificial..."
        elif doc.status_processamento == "REJEITADO":
            return "REJEITADO", doc.id, "erro", mensagem
        elif doc.status_processamento == "ERRO_EXTRACAO":
            return "ERRO", doc.id, "erro", mensagem
        elif doc.status_processamento == "CONCLUIDO":
            if ultima_analise and ultima_analise.status_auditoria == "POSSIVEL_DIVERGENCIA":
                return "ATENCAO", doc.id, "aviso", mensagem
            return "ENVIADO", doc.id, "sucesso", mensagem

        return "PENDENTE", doc.id, None, None

    grupos, ordem = {}, []
    for solicitado in solicitados:
        nome = solicitado.nome_documento
        chave = "IDENTIDADE" if nome in GRUPOS_IDENTIDADE else nome

        if chave not in grupos:
            grupos[chave] = []
            ordem.append(chave)

        status, documento_id, nivel_alerta, mensagem_feedback = status_do_item(solicitado.id)
        rotulo = ROTULOS_IDENTIDADE.get(nome) if chave == "IDENTIDADE" else None
        grupos[chave].append(
            {
                "solicitado_id": solicitado.id,
                "nome_documento": nome,
                "rotulo": rotulo,
                "obrigatorio": bool(solicitado.obrigatorio),
                "status": status,
                "documento_id": documento_id,
                "nivel_alerta": nivel_alerta,
                "mensagem_feedback": mensagem_feedback,
            }
        )

    resultado = []
    for chave in ordem:
        itens = grupos[chave]
        titulo, descricao_padrao = TITULOS_CHECKLIST.get(chave, (chave.title(), None))

        if any(item["status"] == "PROCESSANDO" for item in itens):
            status_geral_item = "PROCESSANDO"
            nivel_alerta_geral = None
        elif any(item["status"] in {"REJEITADO", "ERRO"} for item in itens):
            status_geral_item = "REJEITADO"
            nivel_alerta_geral = "erro"
        elif any(item["status"] == "ATENCAO" for item in itens):
            status_geral_item = "ATENCAO"
            nivel_alerta_geral = "aviso"
        elif all(item["status"] == "ENVIADO" for item in itens):
            status_geral_item = "ENVIADO"
            nivel_alerta_geral = "sucesso"
        elif any(item["status"] in {"ENVIADO", "ATENCAO"} for item in itens):
            status_geral_item = "PARCIAL"
            nivel_alerta_geral = None
        else:
            status_geral_item = "PENDENTE"
            nivel_alerta_geral = None

        mensagens_itens = [item["mensagem_feedback"] for item in itens if item["mensagem_feedback"]]
        mensagem_feedback_geral = " | ".join(mensagens_itens) if mensagens_itens else None

        resultado.append(
            {
                "chave": chave,
                "titulo": titulo,
                "descricao": descricao_padrao,
                "status": status_geral_item,
                "nivel_alerta": nivel_alerta_geral,
                "mensagem_feedback": mensagem_feedback_geral,
                "obrigatorio": any(item["obrigatorio"] for item in itens),
                "itens": itens,
            }
        )
    return resultado


@router.get("/{inscricao_id}/checklist")
def checklist_documentos(
    inscricao_id: int,
    db: Session = Depends(get_db),
    usuario: Usuarios = Depends(exigir_jornada_minima(StatusJornada.KYC_VALIDADO, somente_consulta=True)),
):
    inscricao = db.get(Inscricoes, inscricao_id)
    if inscricao is None:
        raise HTTPException(status_code=404, detail="Inscrição não encontrada.")
    if usuario.perfil == "CANDIDATO" and inscricao.candidato_id != usuario.id:
        raise HTTPException(status_code=403, detail="Você não tem acesso a esta inscrição.")

    solicitados = (
        db.query(DocumentosSolicitados)
        .filter_by(processo_id=inscricao.processo_id)
        .order_by(DocumentosSolicitados.id)
        .all()
    )
    enviados = db.query(DocumentosEnviados).filter_by(inscricao_id=inscricao_id).all()
    membros = db.query(MembrosFamilia).filter_by(inscricao_id=inscricao_id).all()

    candidato_obj = db.get(Usuarios, inscricao.candidato_id)
    checklist_candidato = _gerar_checklist_para_pessoa(db, None, solicitados, enviados)
    
    membros_lista = []
    for membro in membros:
        membros_lista.append({
            "membro_id": membro.id,
            "nome_completo": membro.nome_completo,
            "parentesco": membro.parentesco,
            "checklist": _gerar_checklist_para_pessoa(db, membro.id, solicitados, enviados)
        })

    return {
        "candidato": {
            "nome_completo": candidato_obj.nome_completo if candidato_obj else "Candidato",
            "checklist": checklist_candidato
        },
        "membros": membros_lista
    }


def _obter_inscricao_com_familia_editavel(db: Session, inscricao_id: int, usuario: Usuarios) -> Inscricoes:
    inscricao = obter_inscricao_para_alteracao(db, inscricao_id)
    validar_alteracao_do_candidato(inscricao, usuario)
    validar_status_funil(inscricao, StatusJornada.KYC_VALIDADO, usuario)
    if usuario.perfil == "CANDIDATO" and inscricao.status_geral == "CORRECAO_SOLICITADA":
        raise HTTPException(status_code=409, detail="A correção solicitada se aplica aos comprovantes.")
    return inscricao


@router.post("/{inscricao_id}/membros")
def adicionar_membro(
    inscricao_id: int,
    membro: MembroFamiliaIn,
    db: Session = Depends(get_db),
    usuario: Usuarios = Depends(get_current_user),
):
    inscricao = _obter_inscricao_com_familia_editavel(db, inscricao_id, usuario)

    novo_membro = MembrosFamilia(inscricao_id=inscricao_id, **membro.model_dump())
    db.add(novo_membro)
    inscricao.ultima_atividade = func.current_timestamp()
    db.commit()
    db.refresh(novo_membro)
    return novo_membro


@router.put("/{inscricao_id}/membros/{membro_id}")
def editar_membro(
    inscricao_id: int,
    membro_id: int,
    membro_in: MembroFamiliaIn,
    db: Session = Depends(get_db),
    usuario: Usuarios = Depends(get_current_user),
):
    inscricao = _obter_inscricao_com_familia_editavel(db, inscricao_id, usuario)
        
    membro = db.query(MembrosFamilia).filter_by(id=membro_id, inscricao_id=inscricao_id).with_for_update().first()
    if not membro:
        raise HTTPException(status_code=404, detail="Membro familiar não encontrado para esta inscrição.")

    membro.nome_completo = membro_in.nome_completo
    membro.cpf = membro_in.cpf
    membro.parentesco = membro_in.parentesco
    membro.renda_declarada = membro_in.renda_declarada
    inscricao.ultima_atividade = func.current_timestamp()
    db.commit()
    db.refresh(membro)
    return membro


@router.delete("/{inscricao_id}/membros/{membro_id}")
def remover_membro(
    inscricao_id: int,
    membro_id: int,
    db: Session = Depends(get_db),
    usuario: Usuarios = Depends(get_current_user),
):
    inscricao = _obter_inscricao_com_familia_editavel(db, inscricao_id, usuario)
        
    membro = db.query(MembrosFamilia).filter_by(id=membro_id, inscricao_id=inscricao_id).with_for_update().first()
    if not membro:
        raise HTTPException(status_code=404, detail="Membro familiar não encontrado para esta inscrição.")
    
    documentos_do_membro = db.query(DocumentosEnviados).filter_by(inscricao_id=inscricao_id, membro_id=membro_id)
    ids_documentos = documentos_do_membro.with_entities(DocumentosEnviados.id).statement
    db.query(AnalisesOcr).filter(AnalisesOcr.documento_id.in_(ids_documentos)).delete(synchronize_session=False)
    db.query(DocumentoBinario).filter(DocumentoBinario.documento_id.in_(ids_documentos)).delete(synchronize_session=False)
    documentos_do_membro.delete(synchronize_session=False)
    
    db.delete(membro)
    inscricao.ultima_atividade = func.current_timestamp()
    db.commit()
    return {"message": "Membro familiar removido com sucesso."}


@router.get("/{inscricao_id}/membros")
def listar_membros(
    inscricao_id: int,
    db: Session = Depends(get_db),
    usuario: Usuarios = Depends(exigir_jornada_minima(StatusJornada.KYC_VALIDADO, somente_consulta=True)),
):
    inscricao = db.get(Inscricoes, inscricao_id)
    if inscricao is None:
        raise HTTPException(status_code=404, detail="Inscrição não encontrada.")
    if usuario.perfil == "CANDIDATO" and inscricao.candidato_id != usuario.id:
        raise HTTPException(status_code=403, detail="Você não tem acesso a esta inscrição.")
    return inscricao.membros_familia


def _coletar_documentos_auditoria(db: Session, enviados_pessoa, solicitado_por_id):
    documentos_com_analise = []
    partes_rg = []
    
    for doc in _ultimos_documentos(enviados_pessoa):
        categoria = solicitado_por_id.get(doc.solicitado_id, "OUTRO")
        ultima_analise = (
            db.query(AnalisesOcr)
            .filter_by(documento_id=doc.id)
            .order_by(AnalisesOcr.criado_em.desc())
            .first()
        )
        dados, status_auditoria = None, None
        if ultima_analise and ultima_analise.dados_extraidos:
            dados = json.loads(ultima_analise.dados_extraidos)
            status_auditoria = ultima_analise.status_auditoria
            
        if categoria in {"RG", "RG_VERSO"}:
            partes_rg.append((dados, doc.status_processamento, status_auditoria))
        else:
            documentos_com_analise.append((categoria, dados, doc.status_processamento, status_auditoria))

    if partes_rg:
        dados_rg = {}
        for dados, status_processamento, _ in partes_rg:
            if status_processamento == "CONCLUIDO" and dados:
                dados_rg.update(dados)
        status_rg = "CONCLUIDO" if dados_rg and all(
            status_processamento == "CONCLUIDO"
            for _, status_processamento, _ in partes_rg
        ) else "PENDENTE"
        status_auditoria_rg = next(
            (
                status_auditoria
                for _, _, status_auditoria in partes_rg
                if status_auditoria == "POSSIVEL_DIVERGENCIA"
            ),
            None,
        )
        documentos_com_analise.append(("RG", dados_rg or None, status_rg, status_auditoria_rg))
        
    return documentos_com_analise


@router.post("/{inscricao_id}/auditar")
def auditar_inscricao_endpoint(
    inscricao_id: int,
    db: Session = Depends(get_db),
    _usuario: Usuarios = Depends(exigir_perfil("ANALISTA", "ADMIN")),
):
    inscricao = obter_inscricao_para_alteracao(db, inscricao_id)
    if inscricao.status_funil in {StatusJornada.CONCLUIDO, StatusJornada.ABANDONO}:
        raise HTTPException(status_code=409, detail="A inscrição foi encerrada e está disponível para consulta.")
    if inscricao.status_geral == "CORRECAO_SOLICITADA":
        raise HTTPException(status_code=409, detail="Aguarde o candidato concluir o reenvio dos documentos.")

    candidato = db.get(Usuarios, inscricao.candidato_id)
    processo = db.get(ProcessosBolsa, inscricao.processo_id)
    membros = db.query(MembrosFamilia).filter_by(inscricao_id=inscricao_id).with_for_update().all()

    solicitados = db.query(DocumentosSolicitados).filter_by(processo_id=inscricao.processo_id).all()
    obrigatorios = {s.id for s in solicitados if s.obrigatorio}
    solicitado_por_id = {s.id: s.nome_documento for s in solicitados}

    enviados = _ultimos_documentos(
        db.query(DocumentosEnviados).filter_by(inscricao_id=inscricao_id).with_for_update().all()
    )
    
    # 1. Checagem de documentos obrigatórios para o Candidato
    enviados_candidato = [d for d in enviados if d.membro_id is None]
    concluidos_candidato = {d.solicitado_id for d in enviados_candidato if d.status_processamento == "CONCLUIDO"}
    faltando_candidato = obrigatorios - concluidos_candidato
    
    mensagens_falta = []
    if faltando_candidato:
        nomes_faltando = [solicitado_por_id.get(sid, str(sid)) for sid in faltando_candidato]
        mensagens_falta.append(f"Candidato pendente: {', '.join(nomes_faltando)}")

    # 2. Checagem de documentos obrigatórios para os Membros
    for membro in membros:
        enviados_membro = [d for d in enviados if d.membro_id == membro.id]
        concluidos_membro = {d.solicitado_id for d in enviados_membro if d.status_processamento == "CONCLUIDO"}
        faltando_membro = obrigatorios - concluidos_membro
        if faltando_membro:
            nomes_faltando = [solicitado_por_id.get(sid, str(sid)) for sid in faltando_membro]
            mensagens_falta.append(f"Familiar '{membro.nome_completo}' pendente: {', '.join(nomes_faltando)}")

    # Se faltar documento em qualquer um, trava a auditoria na hora
    if mensagens_falta:
        inscricao.status_geral = "PENDENTE"
        inscricao.status_funil = StatusJornada.DOCS_PENDENTES
        inscricao.parecer = "Documentos obrigatórios pendentes:\n" + "\n".join(mensagens_falta)
        inscricao.inconsistencias = None
        db.commit()
        return {"status_geral": inscricao.status_geral, "parecer": inscricao.parecer}

    # 3. Coletar documentos para auditoria profunda
    docs_candidato_analise = _coletar_documentos_auditoria(db, enviados_candidato, solicitado_por_id)
    
    docs_membros_analise = {}
    for membro in membros:
        enviados_membro = [d for d in enviados if d.membro_id == membro.id]
        docs_membros_analise[membro.id] = _coletar_documentos_auditoria(db, enviados_membro, solicitado_por_id)

    resultado = auditar_inscricao(candidato, docs_candidato_analise, membros, docs_membros_analise, processo)

    inscricao.status_geral = resultado.status_geral
    inscricao.parecer = resultado.parecer
    inscricao.inconsistencias = (
        json.dumps(resultado.inconsistencias, ensure_ascii=False) if resultado.inconsistencias else None
    )
    inscricao.renda_per_capita_calculada = resultado.renda_per_capita
    inscricao.status_funil = (
        StatusJornada.PRONTO_AUDITORIA
        if resultado.status_geral == "REVISAO_MANUAL"
        else StatusJornada.CONCLUIDO
    )
    db.commit()
    db.refresh(inscricao)

    return {
        "status_geral": inscricao.status_geral,
        "parecer": inscricao.parecer,
        "inconsistencias": resultado.inconsistencias,
        "renda_per_capita_calculada": inscricao.renda_per_capita_calculada,
    }


@router.get("/{inscricao_id}/kyc")
def consultar_kyc(
    inscricao_id: int,
    db: Session = Depends(get_db),
    usuario: Usuarios = Depends(exigir_perfil("CANDIDATO")),
):
    """Dados necessários para a tela de validação inicial de identidade."""
    inscricao = db.get(Inscricoes, inscricao_id)
    if inscricao is None:
        raise HTTPException(status_code=404, detail="Inscrição não encontrada.")
    if inscricao.candidato_id != usuario.id:
        raise HTTPException(status_code=403, detail="Você não tem acesso a esta inscrição.")

    solicitados = (
        db.query(DocumentosSolicitados)
        .filter(
            DocumentosSolicitados.processo_id == inscricao.processo_id,
            DocumentosSolicitados.nome_documento.in_(("RG", "RG_VERSO", "CNH")),
        )
        .order_by(DocumentosSolicitados.id)
        .all()
    )
    ultimo_por_solicitado = {}
    for documento in _ultimos_documentos(
        db.query(DocumentosEnviados)
        .filter_by(inscricao_id=inscricao.id, membro_id=None)
        .all()
    ):
        ultimo_por_solicitado[documento.solicitado_id] = documento

    for documento in ultimo_por_solicitado.values():
        _expirar_processamento_interrompido(db, documento)

    return {
        "inscricao_id": inscricao.id,
        "status_funil": inscricao.status_funil.value,
        "documentos": [
            {
                "solicitado_id": solicitado.id,
                "nome_documento": solicitado.nome_documento,
                "obrigatorio": bool(solicitado.obrigatorio),
                "documento_id": ultimo_por_solicitado[solicitado.id].id if solicitado.id in ultimo_por_solicitado else None,
                "status": ultimo_por_solicitado[solicitado.id].status_processamento if solicitado.id in ultimo_por_solicitado else "PENDENTE",
                "mensagem": ultimo_por_solicitado[solicitado.id].mensagem_erro if solicitado.id in ultimo_por_solicitado else None,
            }
            for solicitado in solicitados
        ],
    }


@router.post("/{inscricao_id}/kyc/concluir")
def concluir_kyc(
    inscricao_id: int,
    db: Session = Depends(get_db),
    usuario: Usuarios = Depends(exigir_perfil("CANDIDATO")),
):
    """Libera o grupo familiar após um RG ou CNH do titular ser validado."""
    inscricao = obter_inscricao_para_alteracao(db, inscricao_id)
    validar_alteracao_do_candidato(inscricao, usuario)
    if inscricao.status_funil not in {
        StatusJornada.PRE_CADASTRADO, StatusJornada.KYC_PENDENTE, StatusJornada.KYC_VALIDADO,
    }:
        raise HTTPException(status_code=409, detail="A etapa de validação de identidade já foi concluída.")

    identidades = (
        db.query(DocumentosEnviados)
        .join(DocumentosSolicitados)
        .filter(
            DocumentosEnviados.inscricao_id == inscricao.id,
            DocumentosEnviados.membro_id.is_(None),
            DocumentosSolicitados.nome_documento.in_(("RG", "CNH")),
        )
        .with_for_update(of=DocumentosEnviados)
        .all()
    )
    if not any(doc.status_processamento == "CONCLUIDO" for doc in _ultimos_documentos(identidades)):
        raise HTTPException(
            status_code=409,
            detail="Aguarde a validação de um RG ou CNH aprovado antes de continuar.",
        )

    inscricao.status_funil = StatusJornada.FAMILIA_PENDENTE
    db.add(inscricao)
    db.commit()
    return {
        "status_funil": inscricao.status_funil.value,
        "proxima_etapa": "FAMILIA",
        "mensagem": "Identidade validada. Você já pode informar o grupo familiar.",
    }


@router.get("/{inscricao_id}/detalhe")
def detalhe_inscricao(
    inscricao_id: int,
    db: Session = Depends(get_db),
    usuario: Usuarios = Depends(exigir_perfil("ANALISTA", "ADMIN")),
):
    inscricao = db.get(Inscricoes, inscricao_id)
    if not inscricao:
        raise HTTPException(status_code=404, detail="Inscricao nao encontrada")
    
    candidato = db.get(Usuarios, inscricao.candidato_id)
    membros = db.query(MembrosFamilia).filter_by(inscricao_id=inscricao_id).all()
    processo = db.get(ProcessosBolsa, inscricao.processo_id)

    enviados = db.query(DocumentosEnviados).filter_by(inscricao_id=inscricao_id).order_by(DocumentosEnviados.id.desc()).all()

    return {
        "inscricao": {
            "id": inscricao.id,
            "status_geral": inscricao.status_geral,
            "status_funil": inscricao.status_funil.value,
            "renda_per_capita_calculada": inscricao.renda_per_capita_calculada,
            "criado_em": inscricao.criado_em.isoformat() if inscricao.criado_em else None,
            "parecer": inscricao.parecer
        },
        "candidato": {
            "nome": candidato.nome_completo,
            "cpf": candidato.cpf,
            "email": candidato.email,
        },
        "processo": {
            "nome": processo.nome if processo else "N/A",
            "edital": "2026.2"
        },
        "membros": [
            {
                "id": m.id,
                "nome_completo": m.nome_completo,
                "cpf": m.cpf,
                "parentesco": m.parentesco,
                "renda_declarada": m.renda_declarada
            } for m in membros
        ],
        "documentos_enviados": [
            {
                "id": e.id,
                "solicitado_id": e.solicitado_id,
                "membro_id": e.membro_id,
                "status": e.status_processamento,
                "mensagem": e.mensagem_erro
            } for e in enviados
        ]
    }
