import json
import mimetypes
from typing import Optional
from urllib.parse import quote

from fastapi import APIRouter, BackgroundTasks, Depends, File, Form, HTTPException, Response, UploadFile
from sqlalchemy import func
from sqlalchemy.exc import IntegrityError, OperationalError
from sqlalchemy.orm import Session, contains_eager

from ..db import SessionLocal, get_db
from ..dependencies import (
    get_current_user, obter_inscricao_para_alteracao, validar_alteracao_do_candidato,
)
from ..models import (
    AnalisesOcr,
    DocumentoBinario,
    DocumentosEnviados,
    DocumentosSolicitados,
    Inscricoes,
    MembrosFamilia,
    StatusJornada,
    Usuarios,
)
from ..services.crypto import CriptografiaNaoConfiguradaError, criptografar, descriptografar
from ..services.gemini_service import (
    GeminiExtractionError,
    extrair_dados_documento,
)
from ..services.image_processing import preparar_para_ia_multimodal
from ..services.historico_documental import ultimos_documentos
from ..services.validacao_documental import validar_documento_no_upload

router = APIRouter(prefix="/documentos", tags=["Documentos"])

EXTENSOES_PERMITIDAS = (".png", ".jpg", ".jpeg", ".pdf")
TAMANHO_MAXIMO_DOCUMENTO = 15 * 1024 * 1024

_MIME_POR_EXTENSAO = {
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png",
    ".pdf": "application/pdf",
}


def _detectar_mime(nome_arquivo: str) -> str:
    nome = nome_arquivo.lower()
    for ext, mime in _MIME_POR_EXTENSAO.items():
        if nome.endswith(ext):
            return mime
    tipo, _ = mimetypes.guess_type(nome_arquivo)
    return tipo or "application/octet-stream"


def _processar_ia_em_background(
    documento_id: int,
    conteudo_para_ia: bytes,
    mime_para_ia: str,
    nome_documento: str,
    inscricao_id: int,
    candidato_id: int,
    membro_id: Optional[int],
):
    """Executa a extração via Gemini e a validação documental de forma assíncrona.

    Abre uma sessão própria de banco para não conflitar com a sessão da requisição
    que já foi encerrada no momento em que a background task começa.
    """
    db = SessionLocal()
    try:
        documento = db.get(DocumentosEnviados, documento_id)
        if documento is None:
            return

        # Não manter uma leitura antiga do banco enquanto a IA responde.
        # Um reenvio pode ser registrado durante essa chamada externa.
        db.rollback()

        # Chamada à IA
        dados_extraidos = extrair_dados_documento(conteudo_para_ia, mime_para_ia, nome_documento)

        inscricao = obter_inscricao_para_alteracao(db, inscricao_id)
        documento = db.get(DocumentosEnviados, documento_id)
        if documento is None:
            return
        candidato = db.get(Usuarios, candidato_id)
        membro = db.get(MembrosFamilia, membro_id) if membro_id else None
        outros_membros = db.query(MembrosFamilia).filter_by(inscricao_id=inscricao_id).all()

        valido, motivo_rejeicao, nivel_alerta, mensagem_feedback = validar_documento_no_upload(
            categoria=nome_documento,
            dados_extraidos=dados_extraidos,
            candidato=candidato,
            membro=membro,
            outros_membros=outros_membros,
        )

        if not valido:
            documento.status_processamento = "REJEITADO"
            documento.mensagem_erro = motivo_rejeicao
            analise = AnalisesOcr(
                documento_id=documento_id,
                status_auditoria="REJEITADO",
                parecer=motivo_rejeicao,
                dados_extraidos=json.dumps(dados_extraidos, ensure_ascii=False),
            )
        else:
            documento.status_processamento = "CONCLUIDO"
            documento.mensagem_erro = mensagem_feedback if nivel_alerta == "aviso" else None
            status_auditoria = "POSSIVEL_DIVERGENCIA" if nivel_alerta == "aviso" else "EXTRAIDO"

            identidade_vigente = False
            if membro_id is None and nome_documento in {"RG", "CNH"}:
                envios = db.query(DocumentosEnviados).filter_by(
                    inscricao_id=inscricao_id, solicitado_id=documento.solicitado_id, membro_id=None,
                ).all()
                identidade_vigente = any(d.id == documento_id for d in ultimos_documentos(envios))

            # Autopreenchimento de nome e CPF do candidato a partir do RG/CNH
            if identidade_vigente and candidato and inscricao.status_funil not in {
                StatusJornada.PRONTO_AUDITORIA, StatusJornada.CONCLUIDO, StatusJornada.ABANDONO,
            }:
                nome_extraido = dados_extraidos.get("nome")
                cpf_extraido = dados_extraidos.get("cpf")
                if nome_extraido and (
                    not candidato.nome_completo or candidato.nome_completo.startswith("Candidato (")
                ):
                    candidato.nome_completo = nome_extraido
                if cpf_extraido and not candidato.cpf:
                    candidato.cpf = cpf_extraido
                db.add(candidato)

            # A validação do documento de identidade conclui o KYC e libera
            # imediatamente o cadastro do grupo familiar.
            if identidade_vigente and inscricao.status_funil == StatusJornada.KYC_PENDENTE:
                inscricao.status_funil = StatusJornada.FAMILIA_PENDENTE

            analise = AnalisesOcr(
                documento_id=documento_id,
                dados_extraidos=json.dumps(dados_extraidos, ensure_ascii=False),
                taxa_confianca=(dados_extraidos.get("legibilidade") or 0) / 100,
                status_auditoria=status_auditoria,
                parecer=mensagem_feedback,
            )

        db.add(documento)
        db.add(analise)
        db.commit()

    except GeminiExtractionError as exc:
        try:
            documento = db.get(DocumentosEnviados, documento_id)
            if documento:
                documento.status_processamento = "ERRO_EXTRACAO"
                documento.mensagem_erro = str(exc)[:500]
                analise = AnalisesOcr(
                    documento_id=documento_id,
                    status_auditoria="ERRO",
                    parecer=f"Não foi possível extrair os dados do documento. A IA retornou: {str(exc)[:300]}",
                )
                db.add(documento)
                db.add(analise)
                db.commit()
        except Exception:
            db.rollback()
    except Exception as exc:
        # Não deixar o documento em PROCESSANDO_IA para sempre quando ocorrer
        # uma falha de rede, banco ou resposta inesperada do provedor de IA.
        db.rollback()
        try:
            documento = db.get(DocumentosEnviados, documento_id)
            if documento:
                documento.status_processamento = "ERRO_EXTRACAO"
                documento.mensagem_erro = "Não foi possível concluir a análise automática. Tente reenviar o documento."
                analise = AnalisesOcr(
                    documento_id=documento_id,
                    status_auditoria="ERRO",
                    parecer=f"Falha interna no processamento: {type(exc).__name__}",
                )
                db.add(documento)
                db.add(analise)
                db.commit()
        except Exception:
            db.rollback()
    finally:
        db.close()


@router.post("/upload", status_code=202)
async def upload_documento(
    background_tasks: BackgroundTasks,
    inscricao_id: int = Form(...),
    solicitado_id: int = Form(...),
    membro_id: Optional[int] = Form(None),
    file: UploadFile = File(...),
    db: Session = Depends(get_db),
    usuario: Usuarios = Depends(get_current_user),
):
    """Salva o arquivo e retorna imediatamente. A IA processa em segundo plano."""
    if not file.filename.lower().endswith(EXTENSOES_PERMITIDAS):
        raise HTTPException(status_code=400, detail="Formato de arquivo não suportado.")

    conteudo_original = await file.read(TAMANHO_MAXIMO_DOCUMENTO + 1)
    if not conteudo_original:
        raise HTTPException(status_code=400, detail="Arquivo vazio.")
    if len(conteudo_original) > TAMANHO_MAXIMO_DOCUMENTO:
        raise HTTPException(
            status_code=413,
            detail="Arquivo muito grande. O tamanho máximo permitido é 15 MB.",
        )

    inscricao = obter_inscricao_para_alteracao(db, inscricao_id)
    validar_alteracao_do_candidato(inscricao, usuario)

    solicitado = db.get(DocumentosSolicitados, solicitado_id)
    if solicitado is None or solicitado.processo_id != inscricao.processo_id:
        raise HTTPException(status_code=400, detail="solicitado_id inválido para esta inscrição.")

    if membro_id is not None:
        membro = db.get(MembrosFamilia, membro_id, with_for_update=True)
        if membro is None or membro.inscricao_id != inscricao_id:
            raise HTTPException(status_code=400, detail="membro_id inválido para esta inscrição.")

    # Enquanto o KYC estiver pendente, o candidato só pode enviar o seu
    # documento de identidade; nenhuma etapa avançada pode ser iniciada.
    if usuario.perfil == "CANDIDATO" and inscricao.status_funil in {
        StatusJornada.PRE_CADASTRADO,
        StatusJornada.KYC_PENDENTE,
    }:
        if membro_id is not None or solicitado.nome_documento not in {"RG", "RG_VERSO", "CNH"}:
            raise HTTPException(status_code=403, detail="Conclua a validação de identidade (KYC) antes de enviar outros documentos.")

    # Anti-Fraude: bloquear arquivo byte-a-byte idêntico a outro já enviado nesta inscrição
    outros_binarios = (
        db.query(DocumentoBinario)
        .join(DocumentosEnviados)
        .filter(DocumentosEnviados.inscricao_id == inscricao_id)
        .options(contains_eager(DocumentoBinario.documento))
        .with_for_update()
        .all()
    )
    for outro in outros_binarios:
        documento_anterior = outro.documento
        mesmo_destino = (
            documento_anterior.solicitado_id == solicitado_id
            and documento_anterior.membro_id == membro_id
        )
        if mesmo_destino or outro.tamanho_bytes != len(conteudo_original):
            continue
        try:
            conteudo_anterior = descriptografar(outro.conteudo_criptografado)
        except ValueError as exc:
            raise HTTPException(
                status_code=503,
                detail="Não foi possível verificar um documento anterior desta inscrição.",
            ) from exc
        if conteudo_anterior == conteudo_original:
            raise HTTPException(
                status_code=422,
                detail="Arquivo duplicado: este arquivo já foi enviado para outro documento desta inscrição.",
            )

    mime_type = _detectar_mime(file.filename)
    conteudo_para_ia, mime_para_ia = preparar_para_ia_multimodal(
        conteudo_original, file.filename, mime_type
    )

    # Salvar no banco com status PROCESSANDO_IA e retornar imediatamente
    try:
        inscricao.ultima_atividade = func.current_timestamp()
        novo_documento = DocumentosEnviados(
            inscricao_id=inscricao_id,
            solicitado_id=solicitado_id,
            membro_id=membro_id,
            status_processamento="PROCESSANDO_IA",
        )
        db.add(novo_documento)
        db.flush()

        if (
            usuario.perfil == "CANDIDATO"
            and inscricao.status_funil == StatusJornada.PRE_CADASTRADO
            and membro_id is None
            and solicitado.nome_documento in {"RG", "RG_VERSO", "CNH"}
        ):
            inscricao.status_funil = StatusJornada.KYC_PENDENTE
            db.add(inscricao)

        binario = DocumentoBinario(
            documento_id=novo_documento.id,
            conteudo_criptografado=criptografar(conteudo_original),
            nome_arquivo_original=file.filename,
            mime_type=mime_type,
            tamanho_bytes=len(conteudo_original),
        )
        db.add(binario)
        db.commit()
        db.refresh(novo_documento)
    except CriptografiaNaoConfiguradaError as exc:
        db.rollback()
        raise HTTPException(
            status_code=503,
            detail="Criptografia de documentos indisponível. Contate o administrador.",
        ) from exc
    except IntegrityError:
        db.rollback()
        raise HTTPException(
            status_code=400,
            detail="Erro de integridade: verifique se inscricao_id, solicitado_id ou membro_id existem.",
        )
    except OperationalError as exc:
        db.rollback()
        raise HTTPException(
            status_code=503,
            detail="O banco encerrou a conexão ao salvar. Tente novamente ou reduza o tamanho do arquivo.",
        ) from exc

    # Agenda a IA para rodar em background (não bloqueia a resposta)
    background_tasks.add_task(
        _processar_ia_em_background,
        novo_documento.id,
        conteudo_para_ia,
        mime_para_ia,
        solicitado.nome_documento,
        inscricao_id,
        inscricao.candidato_id,
        membro_id,
    )

    return {
        "message": "Arquivo recebido. A validação está sendo processada em segundo plano.",
        "documento_id": novo_documento.id,
        "solicitado_id": solicitado_id,
        "membro_id": membro_id,
        "status": "PROCESSANDO_IA",
    }


@router.get("/{documento_id}/status")
def status_documento(
    documento_id: int,
    db: Session = Depends(get_db),
    usuario: Usuarios = Depends(get_current_user),
):
    """Retorna o status atual de processamento de um documento (para polling do frontend)."""
    documento = db.get(DocumentosEnviados, documento_id)
    if documento is None:
        raise HTTPException(status_code=404, detail="Documento não encontrado.")
    if usuario.perfil == "CANDIDATO" and documento.inscricao.candidato_id != usuario.id:
        raise HTTPException(status_code=403, detail="Sem acesso.")

    ultima_analise = (
        db.query(AnalisesOcr)
        .filter_by(documento_id=documento_id)
        .order_by(AnalisesOcr.criado_em.desc())
        .first()
    )

    nivel_alerta = None
    correcao_solicitada = documento.status_processamento == "CORRECAO_SOLICITADA"
    if documento.status_processamento == "CONCLUIDO":
        nivel_alerta = "aviso" if ultima_analise and ultima_analise.status_auditoria == "POSSIVEL_DIVERGENCIA" else "sucesso"
    elif correcao_solicitada or documento.status_processamento in {"REJEITADO", "ERRO_EXTRACAO"}:
        nivel_alerta = "erro"

    return {
        "documento_id": documento_id,
        "status": documento.status_processamento,
        "nivel_alerta": nivel_alerta,
        "mensagem_feedback": (
            ultima_analise.parecer if ultima_analise and not correcao_solicitada else documento.mensagem_erro
        ),
    }


@router.get("/{documento_id}/arquivo")
def baixar_arquivo(
    documento_id: int,
    db: Session = Depends(get_db),
    usuario: Usuarios = Depends(get_current_user),
):
    documento = db.get(DocumentosEnviados, documento_id)
    if documento is None or documento.binario is None:
        raise HTTPException(status_code=404, detail="Documento não encontrado.")
    if usuario.perfil == "CANDIDATO" and documento.inscricao.candidato_id != usuario.id:
        raise HTTPException(status_code=403, detail="Você não tem acesso a este documento.")

    conteudo = descriptografar(documento.binario.conteudo_criptografado)
    nome_arquivo = documento.binario.nome_arquivo_original
    nome_codificado = quote(nome_arquivo, safe="")
    disposicao = (
        f"inline; filename*=utf-8''{nome_codificado}"
        if nome_codificado != nome_arquivo
        else f'inline; filename="{nome_arquivo}"'
    )
    return Response(
        content=conteudo,
        media_type=documento.binario.mime_type,
        headers={"Content-Disposition": disposicao},
    )
