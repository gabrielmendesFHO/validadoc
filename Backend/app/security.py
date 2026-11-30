"""Hashing de senha e geração/validação de tokens JWT.

Argon2 é usado para hashes novos. Bcrypt continua disponível para validar
os hashes legados que já estão no banco.
"""
import hmac
from datetime import datetime, timedelta, timezone
from uuid import uuid4

from jose import JWTError, jwt
from pwdlib import PasswordHash
from pwdlib.hashers.argon2 import Argon2Hasher
from pwdlib.hashers.bcrypt import BcryptHasher

from .config import settings

_password_hash = PasswordHash((Argon2Hasher(), BcryptHasher()))
_AUDIENCIA_ACESSO = "validadoc:api"
_AUDIENCIA_REDEFINICAO = "validadoc:redefinicao"
REDEFINICAO_MINUTOS = 15


def hash_senha(senha: str) -> str:
    return _password_hash.hash(senha)


def verificar_senha(senha: str, senha_hash: str) -> bool:
    return _password_hash.verify(senha, senha_hash)


def _vinculo_senha(senha_hash: str, audiencia: str) -> str:
    mensagem = f"{audiencia}\0{senha_hash}".encode()
    return hmac.digest(settings.jwt_secret_key.encode(), mensagem, "sha256").hex()


def _criar_token(dados: dict, *, tipo: str, audiencia: str, senha_hash: str, duracao: timedelta) -> str:
    payload = {
        **dados,
        "tipo": tipo,
        "aud": audiencia,
        "vinculo": _vinculo_senha(senha_hash, audiencia),
        "jti": uuid4().hex,
        "exp": datetime.now(timezone.utc) + duracao,
    }
    return jwt.encode(payload, settings.jwt_secret_key, algorithm=settings.jwt_algorithm)


def _decodificar_token(token: str, audiencia: str | None = None) -> dict:
    try:
        return jwt.decode(
            token,
            settings.jwt_secret_key,
            algorithms=[settings.jwt_algorithm],
            audience=audiencia,
            options={"require_exp": True, "verify_aud": audiencia is not None},
        )
    except JWTError as exc:
        raise ValueError("Token inválido.") from exc


def _token_acesso_legado(payload: dict) -> bool:
    return not {"tipo", "aud", "vinculo", "jti"}.intersection(payload)


def _vinculo_valido(payload: dict, senha_hash: str, audiencia: str) -> bool:
    vinculo = payload.get("vinculo")
    return isinstance(vinculo, str) and vinculo.isascii() and hmac.compare_digest(
        vinculo, _vinculo_senha(senha_hash, audiencia)
    )


def criar_access_token(dados: dict, expira_em: timedelta | None = None, *, senha_hash: str) -> str:
    return _criar_token(
        dados,
        tipo="acesso",
        audiencia=_AUDIENCIA_ACESSO,
        senha_hash=senha_hash,
        duracao=timedelta(minutes=settings.jwt_expira_minutos) if expira_em is None else expira_em,
    )


def decodificar_access_token(token: str) -> dict:
    payload = _decodificar_token(token)
    if _token_acesso_legado(payload) or (
        payload.get("tipo") == "acesso" and payload.get("aud") == _AUDIENCIA_ACESSO
    ):
        return payload
    raise ValueError("Token de acesso inválido.")


def vinculo_access_token_valido(payload: dict, senha_hash: str) -> bool:
    # Sessões emitidas antes da inclusão do vínculo continuam até o vencimento original.
    return _token_acesso_legado(payload) or _vinculo_valido(payload, senha_hash, _AUDIENCIA_ACESSO)


def criar_token_redefinicao(usuario_id: int, senha_hash: str) -> str:
    return _criar_token(
        {"sub": str(usuario_id)},
        tipo="redefinicao",
        audiencia=_AUDIENCIA_REDEFINICAO,
        senha_hash=senha_hash,
        duracao=timedelta(minutes=REDEFINICAO_MINUTOS),
    )


def decodificar_token_redefinicao(token: str) -> dict:
    payload = _decodificar_token(token, _AUDIENCIA_REDEFINICAO)
    if payload.get("tipo") != "redefinicao" or payload.get("aud") != _AUDIENCIA_REDEFINICAO:
        raise ValueError("Token de redefinição inválido.")
    return payload


def vinculo_redefinicao_valido(payload: dict, senha_hash: str) -> bool:
    return _vinculo_valido(payload, senha_hash, _AUDIENCIA_REDEFINICAO)
