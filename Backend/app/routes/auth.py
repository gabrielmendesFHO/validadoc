from collections import deque
from datetime import datetime
from threading import Lock
from time import monotonic

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Request, status
from fastapi.security import OAuth2PasswordRequestForm
from pydantic import BaseModel, EmailStr
from sqlalchemy import update
from sqlalchemy.orm import Session

from ..config import settings
from ..db import get_db
from ..dependencies import exigir_perfil, get_current_user
from ..models import Inscricoes, Usuarios
from ..security import (
    criar_access_token,
    criar_token_redefinicao,
    decodificar_token_redefinicao,
    hash_senha,
    verificar_senha,
    vinculo_redefinicao_valido,
)
from ..services.email_service import enviar_email_recuperacao, smtp_disponivel

router = APIRouter(prefix="/auth", tags=["Autenticação"])

_MENSAGEM_RECUPERACAO = {
    "mensagem": "Se o e-mail estiver cadastrado, confira sua caixa de entrada para encontrar as instruções de recuperação."
}
_JANELA_RECUPERACAO_SEGUNDOS = 900
_pedidos_recuperacao: deque[tuple[float, str, str]] = deque()
_lock_recuperacao = Lock()


class RecuperacaoIn(BaseModel):
    email: EmailStr


class RedefinicaoIn(BaseModel):
    token: str
    senha: str


def _registrar_pedido_recuperacao(ip: str, email: str) -> bool:
    # Limite local por processo, com tamanho máximo independente do número de IPs.
    with _lock_recuperacao:
        agora = monotonic()
        while _pedidos_recuperacao and _pedidos_recuperacao[0][0] <= agora - _JANELA_RECUPERACAO_SEGUNDOS:
            _pedidos_recuperacao.popleft()
        if (
            len(_pedidos_recuperacao) >= 120
            or sum(pedido_ip == ip for _, pedido_ip, _ in _pedidos_recuperacao) >= 10
            or sum(pedido_email == email for _, _, pedido_email in _pedidos_recuperacao) >= 3
        ):
            return False
        _pedidos_recuperacao.append((agora, ip, email))
        return True


class RegistroIn(BaseModel):
    email: EmailStr
    senha: str
    nome_completo: str | None = None
    cpf: str | None = None


@router.post("/registrar", status_code=status.HTTP_201_CREATED)
def registrar(
    dados: RegistroIn,
    db: Session = Depends(get_db),
    admin: Usuarios = Depends(exigir_perfil("ADMIN")),
):
    existente = db.query(Usuarios).filter_by(email=dados.email).first()
    if existente:
        raise HTTPException(status_code=400, detail="E-mail já cadastrado.")

    nome = dados.nome_completo if dados.nome_completo else f"Candidato ({dados.email})"

    novo_usuario = Usuarios(
        nome_completo=nome,
        email=dados.email,
        senha_hash=hash_senha(dados.senha),
        perfil="CANDIDATO",
        cpf=dados.cpf,
    )
    db.add(novo_usuario)
    db.commit()
    db.refresh(novo_usuario)
    return {"id": novo_usuario.id, "email": novo_usuario.email, "nome_completo": novo_usuario.nome_completo}


@router.post("/login")
def login(form: OAuth2PasswordRequestForm = Depends(), db: Session = Depends(get_db)):
    usuario = db.query(Usuarios).filter_by(email=form.username.strip()).first()
    senha_hash = usuario.senha_hash if usuario else None
    if senha_hash is None or not verificar_senha(form.password, senha_hash):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="E-mail ou senha incorretos.",
        )

    if usuario.perfil == "CANDIDATO":
        inscricao = (
            db.query(Inscricoes)
            .filter_by(candidato_id=usuario.id)
            .order_by(Inscricoes.id.desc())
            .first()
        )
        if inscricao:
            db.execute(
                update(Inscricoes)
                .where(Inscricoes.id == inscricao.id)
                .values(ultimo_acesso=datetime.now(), ultima_atividade=Inscricoes.ultima_atividade)
                .execution_options(synchronize_session=False)
            )
            db.commit()

    token = criar_access_token(
        {"sub": str(usuario.id), "perfil": usuario.perfil}, senha_hash=senha_hash
    )
    return {
        "access_token": token,
        "token_type": "bearer",
        "usuario": {
            "id": usuario.id,
            "nome_completo": usuario.nome_completo,
            "email": usuario.email,
            "perfil": usuario.perfil,
        },
    }


@router.post("/recuperar-senha", status_code=status.HTTP_202_ACCEPTED)
def recuperar_senha(
    dados: RecuperacaoIn,
    request: Request,
    tarefas: BackgroundTasks,
    db: Session = Depends(get_db),
):
    origem = settings.origem_recuperacao()
    if not smtp_disponivel() or not origem:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Recuperação por e-mail indisponível. Procure o suporte da sua instituição.",
        )

    ip = request.client.host if request.client else ""
    if _registrar_pedido_recuperacao(ip, dados.email.casefold()):
        usuario = db.query(Usuarios).filter_by(email=dados.email).first()
        if usuario:
            token = criar_token_redefinicao(usuario.id, usuario.senha_hash)
            link = f"{origem}/redefinir-senha#token={token}"
            tarefas.add_task(enviar_email_recuperacao, usuario.email, link)
    return _MENSAGEM_RECUPERACAO


@router.post("/redefinir-senha")
def redefinir_senha(dados: RedefinicaoIn, db: Session = Depends(get_db)):
    link_invalido = HTTPException(
        status_code=status.HTTP_400_BAD_REQUEST,
        detail="Este link de recuperação é inválido ou expirou. Solicite um novo link.",
    )
    if not dados.token or len(dados.token) > 2048:
        raise link_invalido
    try:
        payload = decodificar_token_redefinicao(dados.token)
        usuario_id = int(payload["sub"])
        if not 0 < usuario_id <= 2**31 - 1:
            raise ValueError("Identificador inválido.")
    except (ValueError, TypeError, KeyError):
        raise link_invalido from None

    usuario = db.get(Usuarios, usuario_id)
    if not usuario or not vinculo_redefinicao_valido(payload, usuario.senha_hash):
        raise link_invalido

    if (
        not 12 <= len(dados.senha) <= 128
        or not any(c.isalpha() for c in dados.senha)
        or not any(c.isdigit() for c in dados.senha)
    ):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Use entre 12 e 128 caracteres, incluindo letras e números.",
        )

    # A troca de hash consome todos os links emitidos para a senha anterior.
    # O WHERE garante uso único mesmo quando duas transações leem o mesmo hash.
    resultado = db.execute(
        update(Usuarios)
        .where(Usuarios.id == usuario_id, Usuarios.senha_hash == usuario.senha_hash)
        .values(senha_hash=hash_senha(dados.senha))
        .execution_options(synchronize_session=False)
    )
    if resultado.rowcount != 1:
        db.rollback()
        raise link_invalido
    db.commit()
    return {"mensagem": "Senha redefinida com sucesso."}


@router.get("/eu")
def eu(usuario: Usuarios = Depends(get_current_user)):
    return {
        "id": usuario.id,
        "nome_completo": usuario.nome_completo,
        "email": usuario.email,
        "perfil": usuario.perfil,
    }
