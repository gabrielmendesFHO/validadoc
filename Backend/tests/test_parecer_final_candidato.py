from datetime import date

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.db import get_db
from app.dependencies import get_current_user
from app.models import Base, Inscricoes, MembrosFamilia, ProcessosBolsa, StatusJornada, Usuarios
from app.routes.inscricoes import router as inscricoes_router
from app.routes.operacional import router as operacional_router


@pytest.fixture
def portal():
    engine = create_engine(
        "sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool,
    )
    Base.metadata.create_all(engine)
    session = sessionmaker(bind=engine)
    with session() as db:
        db.add_all([
            ProcessosBolsa(
                id=1, nome="Bolsa de teste",
                data_inicio=date(2026, 1, 1), data_fim=date(2026, 12, 31),
            ),
            Usuarios(
                id=1, nome_completo="Candidato de teste", email="candidato@example.org",
                senha_hash="teste", perfil="CANDIDATO",
            ),
            Inscricoes(
                id=1, processo_id=1, candidato_id=1, status_geral="APTO",
                status_funil=StatusJornada.CONCLUIDO, parecer="Parecer de teste",
            ),
            MembrosFamilia(id=1, inscricao_id=1, nome_completo="Familiar de teste"),
        ])
        db.commit()

    def sessao_teste():
        with session() as db:
            yield db

    app = FastAPI()
    app.include_router(inscricoes_router)
    app.include_router(operacional_router)
    app.dependency_overrides[get_db] = sessao_teste
    app.dependency_overrides[get_current_user] = lambda: Usuarios(id=1, perfil="CANDIDATO")
    with TestClient(app) as client:
        yield client, session
    engine.dispose()


@pytest.mark.parametrize("parecer", ["APTO", "NAO_APTO"])
def test_jornada_exibe_resultado_final_mesmo_com_etapa_antiga(portal, parecer):
    client, session = portal
    with session() as db:
        inscricao = db.get(Inscricoes, 1)
        inscricao.status_geral = parecer
        inscricao.status_funil = StatusJornada.DOCS_PENDENTES
        db.commit()

    response = client.get("/inscricoes/minha/jornada")

    assert response.status_code == 200
    assert response.json()["status_geral"] == parecer
    assert response.json()["status_funil"] == "CONCLUIDO"
    assert response.json()["proximo_destino"] == "/acompanhamento"
    assert response.json()["parecer"] == "Parecer de teste"
    assert client.get("/inscricoes/minha").json()["status_funil"] == "CONCLUIDO"
    with session() as db:
        assert db.get(Inscricoes, 1).status_funil == StatusJornada.DOCS_PENDENTES


@pytest.mark.parametrize("caminho", ["membros", "checklist", "kyc"])
@pytest.mark.parametrize("etapa", [
    StatusJornada.CONCLUIDO, StatusJornada.KYC_PENDENTE, StatusJornada.PRE_CADASTRADO,
])
def test_inscricao_concluida_continua_disponivel_para_consulta(portal, caminho, etapa):
    client, session = portal
    with session() as db:
        db.get(Inscricoes, 1).status_funil = etapa
        db.commit()

    resposta = client.get(f"/inscricoes/1/{caminho}")

    assert resposta.status_code == 200
    if caminho == "kyc":
        assert resposta.json()["status_funil"] == "CONCLUIDO"


@pytest.mark.parametrize("caminho", ["membros", "checklist"])
def test_inscricao_abandonada_sem_parecer_preserva_restricao_da_etapa(portal, caminho):
    client, session = portal
    with session() as db:
        inscricao = db.get(Inscricoes, 1)
        inscricao.status_funil = StatusJornada.ABANDONO
        inscricao.status_geral = "PENDENTE"
        db.commit()

    assert client.get(f"/inscricoes/1/{caminho}").status_code == 403


@pytest.mark.parametrize("parecer", ["APTO", "NAO_APTO"])
@pytest.mark.parametrize("etapa", [
    StatusJornada.CONCLUIDO, StatusJornada.DOCS_PENDENTES, StatusJornada.PRE_CADASTRADO,
])
@pytest.mark.parametrize(("metodo", "caminho", "dados"), [
    ("POST", "membros", {"nome_completo": "Novo familiar"}),
    ("PUT", "membros/1", {"nome_completo": "Familiar editado"}),
    ("DELETE", "membros/1", None),
    ("POST", "kyc/concluir", None),
    ("POST", "familia/concluir", None),
    ("POST", "documentos/concluir", None),
])
def test_parecer_final_preserva_familia_e_etapa(portal, parecer, etapa, metodo, caminho, dados):
    client, session = portal
    with session() as db:
        inscricao = db.get(Inscricoes, 1)
        inscricao.status_geral = parecer
        inscricao.status_funil = etapa
        db.commit()

    response = client.request(metodo, f"/inscricoes/1/{caminho}", json=dados)

    assert response.status_code == 409
    with session() as db:
        inscricao = db.get(Inscricoes, 1)
        assert inscricao.status_funil == etapa
        assert inscricao.status_geral == parecer
        assert [membro.nome_completo for membro in inscricao.membros_familia] == ["Familiar de teste"]


@pytest.mark.parametrize("etapa", [StatusJornada.CONCLUIDO, StatusJornada.KYC_PENDENTE])
def test_parecer_final_impede_nova_leitura_para_cadastro_familiar(portal, monkeypatch, etapa):
    client, session = portal
    with session() as db:
        db.get(Inscricoes, 1).status_funil = etapa
        db.commit()

    def extracao_inesperada(*args):
        pytest.fail("O parecer final deve impedir uma nova extração para edição da família.")

    monkeypatch.setattr("app.routes.inscricoes.extrair_dados_documento", extracao_inesperada)
    response = client.post(
        "/inscricoes/1/membros/extrair-documento", files={"file": ("teste.pdf", b"PDF", "application/pdf")},
    )

    assert response.status_code == 409


def test_candidato_ainda_corrige_familia_antes_do_parecer(portal):
    client, session = portal
    with session() as db:
        inscricao = db.get(Inscricoes, 1)
        inscricao.status_geral = "PENDENTE"
        inscricao.status_funil = StatusJornada.FAMILIA_PENDENTE
        db.commit()

    response = client.put("/inscricoes/1/membros/1", json={"nome_completo": "Familiar atualizado"})

    assert response.status_code == 200
    assert response.json()["nome_completo"] == "Familiar atualizado"


@pytest.mark.parametrize(("decisao", "resultado"), [("APROVAR", "APTO"), ("REJEITAR", "NAO_APTO")])
def test_parecer_do_analista_fecha_jornada_e_preserva_consulta(portal, decisao, resultado):
    client, session = portal
    with session() as db:
        inscricao = db.get(Inscricoes, 1)
        inscricao.status_geral = "REVISAO_MANUAL"
        inscricao.status_funil = StatusJornada.PRONTO_AUDITORIA
        db.commit()

    dep_candidato = client.app.dependency_overrides[get_current_user]
    client.app.dependency_overrides[get_current_user] = lambda: Usuarios(id=2, perfil="ANALISTA")
    parecer = client.put(
        "/auditoria/1/parecer", json={"decisao": decisao, "justificativa": "Inscrição conferida."},
    )
    client.app.dependency_overrides[get_current_user] = dep_candidato

    assert parecer.status_code == 200
    jornada = client.get("/inscricoes/minha/jornada")
    assert jornada.status_code == 200
    assert jornada.json()["status_geral"] == resultado
    assert jornada.json()["status_funil"] == "CONCLUIDO"
    assert jornada.json()["parecer"] == "Inscrição conferida."
    assert client.put("/inscricoes/1/membros/1", json={"nome_completo": "Familiar editado"}).status_code == 409
