from collections import deque
from contextlib import contextmanager
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta, timezone
from threading import Barrier, Event, Lock, get_ident
from urllib.parse import parse_qs, urlsplit

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from jose import jwt
from sqlalchemy import create_engine, event, select
from sqlalchemy.orm import Session

from app.config import settings
from app.db import get_db
from app.models import Base, Inscricoes, ProcessosBolsa, StatusJornada, Usuarios
from app.routes import auth, inscricoes
from app.security import hash_senha, verificar_senha
from app.services import email_service

EMAIL = "candidato@example.com"
SENHA_ANTIGA = "SenhaAntiga123"
NOVA_SENHA = "NovaSenhaForte456"
ATIVIDADE_ANTIGA = datetime(2026, 10, 20, 10, 0, 0)


@pytest.fixture
def acesso(tmp_path, monkeypatch):
    engine = create_engine(f"sqlite:///{tmp_path / 'acesso.sqlite3'}")
    Base.metadata.create_all(engine)
    with Session(engine) as db:
        db.add(Inscricoes(
            candidato=Usuarios(nome_completo="Pessoa fictícia", email=EMAIL, senha_hash=hash_senha(SENHA_ANTIGA)),
            processo=ProcessosBolsa(nome="Edital fictício", data_inicio=date(2026, 10, 1), data_fim=date(2026, 12, 1)),
            status_funil=StatusJornada.PRONTO_AUDITORIA,
            ultima_atividade=ATIVIDADE_ANTIGA,
        ))
        db.commit()

    def sessao_teste():
        with Session(engine) as db:
            yield db

    app = FastAPI()
    app.include_router(auth.router)
    app.include_router(inscricoes.router)
    app.dependency_overrides[get_db] = sessao_teste
    monkeypatch.setattr(auth, "_pedidos_recuperacao", deque())
    monkeypatch.setattr(settings, "jwt_secret_key", "chave-ficticia-de-teste-do-fluxo-de-acesso")
    monkeypatch.setattr(settings, "public_frontend_url", None)
    monkeypatch.setattr(settings, "smtp_enabled", True)
    monkeypatch.setattr(settings, "smtp_username", "smtp-teste")
    monkeypatch.setattr(settings, "smtp_password", "senha-smtp-teste")
    monkeypatch.setattr(settings, "cors_origins", ["https://portal.example.com"])
    emails = []

    class SMTPTeste:
        def __init__(self, *_args, **_kwargs):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *_args):
            pass

        def starttls(self, **_kwargs):
            pass

        def login(self, _usuario, _senha):
            pass

        def send_message(self, message):
            emails.append(message)

    monkeypatch.setattr(email_service.smtplib, "SMTP", SMTPTeste)
    with TestClient(app) as client:
        yield client, emails
    engine.dispose()


def _login(client, senha=SENHA_ANTIGA):
    return client.post("/auth/login", data={"username": EMAIL, "password": senha})


def _pedir(client, email=EMAIL):
    return client.post("/auth/recuperar-senha", json={"email": email}, headers={
        "Origin": "https://origem-maliciosa.example.com",
        "X-Forwarded-Host": "origem-maliciosa.example.com",
    })


def _token(email):
    corpo = email.get_body(preferencelist=("plain",)).get_content()
    link = next(linha for linha in corpo.splitlines() if linha.startswith("https://"))
    partes = urlsplit(link)
    assert (partes.netloc, partes.path, partes.query) == ("portal.example.com", "/redefinir-senha", "")
    return parse_qs(partes.fragment)["token"][0]


def _redefinir(client, token, senha=NOVA_SENHA):
    return client.post("/auth/redefinir-senha", json={"token": token, "senha": senha})


def test_login_por_email_retorna_perfil_e_401_para_senha_errada(acesso):
    client, _ = acesso
    login = _login(client)
    assert login.status_code == 200
    assert login.json()["usuario"]["email"] == EMAIL
    assert _login(client, "Senha errada").status_code == 401


def _registrar_candidato_individual(client):
    with contextmanager(client.app.dependency_overrides[get_db])() as db:
        db.add(Usuarios(
            nome_completo="Admin fictício", email="admin@example.com",
            senha_hash=hash_senha(SENHA_ANTIGA), perfil="ADMIN",
        ))
        db.commit()
    login = client.post("/auth/login", data={"username": "admin@example.com", "password": SENHA_ANTIGA})
    assert login.status_code == 200
    email = "novo-candidato@example.com"
    resposta = client.post(
        "/auth/registrar", json={"email": email, "senha": NOVA_SENHA},
        headers={"Authorization": f"Bearer {login.json()['access_token']}"},
    )
    assert resposta.status_code == 201
    login = client.post("/auth/login", data={"username": email, "password": NOVA_SENHA})
    assert login.status_code == 200
    return resposta.json()["id"], {"Authorization": f"Bearer {login.json()['access_token']}"}


def test_cadastro_individual_inicia_jornada_no_edital_mais_recente(acesso):
    client, _ = acesso
    with contextmanager(client.app.dependency_overrides[get_db])() as db:
        processo = ProcessosBolsa(nome="Edital mais recente", data_inicio=date(2027, 1, 1), data_fim=date(2027, 12, 1))
        db.add(processo)
        db.commit()
        processo_id = processo.id
    candidato_id, headers = _registrar_candidato_individual(client)

    resposta = client.get("/inscricoes/minha/jornada", headers=headers)
    assert resposta.status_code == 200
    jornada = resposta.json()
    assert jornada["status_funil"] == "PRE_CADASTRADO"
    assert jornada["proximo_destino"] == "/kyc"
    assert client.get("/inscricoes/minha", headers=headers).json()["id"] == jornada["inscricao_id"]
    assert client.get("/inscricoes/minha/jornada", headers=headers).json()["inscricao_id"] == jornada["inscricao_id"]
    with contextmanager(client.app.dependency_overrides[get_db])() as db:
        inscricao = db.query(Inscricoes).filter_by(candidato_id=candidato_id).one()
        assert inscricao.processo_id == processo_id


def test_jornada_sem_edital_retorna_404_sem_criar_inscricao(acesso):
    client, _ = acesso
    with contextmanager(client.app.dependency_overrides[get_db])() as db:
        db.query(Inscricoes).delete()
        db.query(ProcessosBolsa).delete()
        db.commit()
    candidato_id, headers = _registrar_candidato_individual(client)

    assert client.get("/inscricoes/minha/jornada", headers=headers).status_code == 404
    assert client.get("/inscricoes/minha", headers=headers).status_code == 404
    with contextmanager(client.app.dependency_overrides[get_db])() as db:
        assert db.query(Inscricoes).filter_by(candidato_id=candidato_id).count() == 0


def test_primeira_consulta_simultanea_reutiliza_inscricao(acesso):
    client, _ = acesso
    candidato_id, headers = _registrar_candidato_individual(client)
    with contextmanager(client.app.dependency_overrides[get_db])() as db:
        engine = db.get_bind()

    leitura_inicial = Barrier(2)
    trava = Lock()
    threads = set()

    def sincronizar_busca_inicial(_conn, _cursor, sql, _params, _context, _many):
        if "FROM inscricoes" not in sql or not sql.lstrip().startswith("SELECT"):
            return
        with trava:
            thread = get_ident()
            if thread in threads:
                return
            threads.add(thread)
        leitura_inicial.wait(timeout=5)

    event.listen(engine, "after_cursor_execute", sincronizar_busca_inicial)
    try:
        with ThreadPoolExecutor(max_workers=2) as executor:
            primeira = executor.submit(client.get, "/inscricoes/minha/jornada", headers=headers)
            segunda = executor.submit(client.get, "/inscricoes/minha", headers=headers)
            jornada, inscricao = primeira.result(), segunda.result()
    finally:
        event.remove(engine, "after_cursor_execute", sincronizar_busca_inicial)

    assert jornada.status_code == inscricao.status_code == 200
    assert jornada.json()["inscricao_id"] == inscricao.json()["id"]
    with contextmanager(client.app.dependency_overrides[get_db])() as db:
        assert db.query(Inscricoes).filter_by(candidato_id=candidato_id).count() == 1


def test_login_atualiza_ultimo_acesso_sem_alterar_atividade_na_fila(acesso):
    client, _ = acesso
    assert _login(client).status_code == 200
    with contextmanager(client.app.dependency_overrides[get_db])() as sessao:
        inscricao = sessao.scalar(select(Inscricoes))
        assert inscricao.ultimo_acesso > ATIVIDADE_ANTIGA
        assert inscricao.ultima_atividade == ATIVIDADE_ANTIGA


def test_pedido_e_generico_e_link_usa_origem_canonica(acesso):
    client, emails = acesso
    conhecido = _pedir(client)
    desconhecido = _pedir(client, "desconhecido@example.com")
    assert conhecido.status_code == desconhecido.status_code == 202
    assert conhecido.json() == desconhecido.json()
    assert len(emails) == 1
    assert emails[0]["To"] == EMAIL
    assert _token(emails[0])


def test_redefinicao_separa_tokens_e_invalida_senha_e_sessao_anteriores(acesso):
    client, emails = acesso
    acesso_anterior = _login(client).json()["access_token"]
    assert client.get("/auth/eu", headers={"Authorization": f"Bearer {acesso_anterior}"}).status_code == 200
    assert _pedir(client).status_code == 202
    recuperacao = _token(emails[0])

    assert _redefinir(client, acesso_anterior).status_code == 400
    assert client.get("/auth/eu", headers={"Authorization": f"Bearer {recuperacao}"}).status_code == 401
    assert _redefinir(client, recuperacao).status_code == 200
    assert _redefinir(client, recuperacao).status_code == 400
    assert _login(client).status_code == 401
    assert _login(client, NOVA_SENHA).status_code == 200
    assert client.get("/auth/eu", headers={"Authorization": f"Bearer {acesso_anterior}"}).status_code == 401


def test_login_concorrente_com_redefinicao_nao_valida_a_senha_antiga(acesso, monkeypatch):
    client, emails = acesso
    assert _pedir(client).status_code == 202
    token = _token(emails[0])
    verificou_senha_antiga = Event()
    redefiniu_senha = Event()

    def verificar_durante_redefinicao(senha, senha_hash):
        valida = verificar_senha(senha, senha_hash)
        verificou_senha_antiga.set()
        assert redefiniu_senha.wait(timeout=10)
        return valida

    monkeypatch.setattr(auth, "verificar_senha", verificar_durante_redefinicao)
    with ThreadPoolExecutor(max_workers=1) as pool:
        login_pendente = pool.submit(_login, client)
        try:
            assert verificou_senha_antiga.wait(timeout=10)
            assert _redefinir(client, token).status_code == 200
        finally:
            redefiniu_senha.set()
        login = login_pendente.result()

    if login.status_code == 200:
        sessao = login.json()["access_token"]
        assert client.get("/auth/eu", headers={"Authorization": f"Bearer {sessao}"}).status_code == 401
    else:
        assert login.status_code == 401


def test_redefinicao_rejeita_token_expirado(acesso):
    client, emails = acesso
    assert _pedir(client).status_code == 202
    token = _token(emails[0])
    claims = jwt.get_unverified_claims(token)
    agora = datetime.now(timezone.utc)
    assert 0 < claims["exp"] - agora.timestamp() <= 15 * 60
    claims["exp"] = agora - timedelta(seconds=5)
    expirado = jwt.encode(claims, settings.jwt_secret_key, algorithm=settings.jwt_algorithm)
    assert _redefinir(client, expirado).status_code == 400
    assert _login(client).status_code == 200


def test_token_so_funciona_uma_vez_com_requisicoes_concorrentes(acesso, monkeypatch):
    client, emails = acesso
    assert _pedir(client).status_code == 202
    token = _token(emails[0])
    barreira = Barrier(2)

    def hash_concorrente(senha):
        barreira.wait(timeout=10)
        return hash_senha(senha)

    monkeypatch.setattr(auth, "hash_senha", hash_concorrente)
    senhas = (NOVA_SENHA, "OutraSenhaSegura789")
    with ThreadPoolExecutor(max_workers=2) as pool:
        respostas = list(pool.map(lambda senha: _redefinir(client, token, senha), senhas))
    assert sorted(resposta.status_code for resposta in respostas) == [200, 400]
    vencedora = senhas[next(i for i, resposta in enumerate(respostas) if resposta.status_code == 200)]
    assert _login(client, vencedora).status_code == 200


def test_recuperacao_indisponivel_sem_smtp_sem_expor_cadastro(acesso, monkeypatch):
    client, emails = acesso
    monkeypatch.setattr(settings, "smtp_enabled", False)
    conhecido = _pedir(client)
    desconhecido = _pedir(client, "desconhecido@example.com")
    assert conhecido.status_code == desconhecido.status_code == 503
    assert conhecido.json() == desconhecido.json()
    assert "suporte" in conhecido.json()["detail"].lower()
    assert emails == []


def test_pedido_repetido_nao_dispara_envio_ilimitado(acesso):
    client, emails = acesso
    respostas = [_pedir(client) for _ in range(12)]
    assert all(resposta.status_code == 202 and resposta.json() == respostas[0].json() for resposta in respostas)
    assert 0 < len(emails) < len(respostas)
