from datetime import date

import pytest
from cryptography.fernet import Fernet
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, event, text
from sqlalchemy.dialects import mysql
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.db import get_db
from app.dependencies import get_current_user
from app.models import (
    AnalisesOcr, Base, DocumentoBinario, DocumentosEnviados, DocumentosSolicitados, Inscricoes, MembrosFamilia,
    ProcessosBolsa, StatusJornada, Usuarios,
)
from app.routes import documentos, inscricoes, operacional
from app.services import crypto


@pytest.fixture
def portal():
    engine = create_engine(
        "sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool
    )
    Base.metadata.create_all(engine)
    sessao = sessionmaker(bind=engine)
    with sessao() as db:
        db.add(ProcessosBolsa(id=1, nome="Edital fictício", data_inicio=date(2026, 1, 1), data_fim=date(2026, 12, 31)))
        db.add(Usuarios(id=1, nome_completo="Candidato fictício", email="candidato@example.com", senha_hash="x", perfil="CANDIDATO"))
        db.add(Inscricoes(id=1, processo_id=1, candidato_id=1, status_funil=StatusJornada.CONCLUIDO, status_geral="APTO", parecer="Parecer de teste"))
        db.add(DocumentosSolicitados(id=1, processo_id=1, nome_documento="RG", obrigatorio=1))
        db.add(MembrosFamilia(id=1, inscricao_id=1, nome_completo="Familiar fictício"))
        db.add_all([
            DocumentosEnviados(inscricao_id=1, solicitado_id=1, status_processamento="CONCLUIDO"),
            DocumentosEnviados(inscricao_id=1, solicitado_id=1, membro_id=1, status_processamento="CONCLUIDO"),
        ])
        db.commit()

    app = FastAPI()
    app.include_router(inscricoes.router)
    app.include_router(documentos.router)
    app.include_router(operacional.router)

    def banco():
        with sessao() as db:
            yield db

    perfil = {"usuario": Usuarios(id=1, perfil="CANDIDATO")}
    app.dependency_overrides[get_db] = banco
    app.dependency_overrides[get_current_user] = lambda: perfil["usuario"]
    with TestClient(app) as client:
        yield client, sessao, perfil
    engine.dispose()


@pytest.mark.parametrize(
    ("metodo", "rota", "dados"),
    [
        ("POST", "/inscricoes/1/documentos/concluir", {}),
        ("POST", "/inscricoes/1/familia/concluir", {}),
        ("POST", "/inscricoes/1/kyc/concluir", {}),
        ("POST", "/inscricoes/1/membros", {"json": {"nome_completo": "Alteração"}}),
        ("PUT", "/inscricoes/1/membros/1", {"json": {"nome_completo": "Alteração"}}),
        ("DELETE", "/inscricoes/1/membros/1", {}),
        (
            "POST", "/documentos/upload",
            {"data": {"inscricao_id": 1, "solicitado_id": 1}, "files": {"file": ("rg.pdf", b"fixture", "application/pdf")}},
        ),
    ],
)
def test_resultado_final_bloqueia_alteracoes_do_candidato(portal, metodo, rota, dados):
    client, sessao, _ = portal
    resposta = client.request(metodo, rota, **dados)
    assert resposta.status_code == 409
    assert "resultado final" in resposta.json()["detail"].lower()
    with sessao() as db:
        inscricao = db.get(Inscricoes, 1)
        assert inscricao.status_funil == StatusJornada.CONCLUIDO
        assert inscricao.parecer == "Parecer de teste"
        assert db.query(DocumentosEnviados).count() == 2
        assert db.get(MembrosFamilia, 1).nome_completo == "Familiar fictício"


@pytest.mark.parametrize("status", [StatusJornada.CONCLUIDO, StatusJornada.ABANDONO])
def test_inscricao_terminal_ainda_pode_ser_consultada(portal, status):
    client, sessao, _ = portal
    with sessao() as db:
        db.get(Inscricoes, 1).status_funil = status
        db.commit()
    assert client.get("/inscricoes/minha/jornada").json()["status_funil"] == status.value
    assert client.get("/inscricoes/1/checklist").status_code == 200
    assert client.get("/inscricoes/1/membros").status_code == 200


def test_so_equipe_devolve_inscricao_em_analise_para_correcao(portal):
    client, sessao, perfil = portal
    with sessao() as db:
        inscricao = db.get(Inscricoes, 1)
        inscricao.status_funil = StatusJornada.PRONTO_AUDITORIA
        inscricao.status_geral = "REVISAO_MANUAL"
        db.commit()
    rota = "/inscricoes/1/devolver-para-correcao"
    dados = {"justificativa": "Envie o RG com a foto legível.", "documento_id": 1}
    assert client.post(rota, json=dados).status_code == 403
    assert client.put("/inscricoes/1/membros/1", json={"nome_completo": "Alteração"}).status_code == 409
    perfil["usuario"] = Usuarios(id=2, perfil="ANALISTA")
    assert client.post(rota, json={**dados, "justificativa": "    "}).status_code == 422
    assert client.post(rota, json={**dados, "documento_id": 999}).status_code == 404
    assert client.post(rota, json=dados).json()["status_funil"] == "DOCS_PENDENTES"
    assert client.post(rota, json=dados).status_code == 409
    parecer = {"decisao": "APROVAR", "justificativa": "Documentação conferida"}
    assert client.put("/auditoria/1/parecer", json=parecer).status_code == 409

    perfil["usuario"] = Usuarios(id=1, perfil="CANDIDATO")
    jornada = client.get("/inscricoes/minha/jornada").json()
    assert jornada["status_geral"] == "CORRECAO_SOLICITADA"
    assert jornada["parecer"] == dados["justificativa"]
    item = client.get("/inscricoes/1/checklist").json()["candidato"]["checklist"][0]["itens"][0]
    assert item["status"] == "REJEITADO"
    assert item["mensagem_feedback"] == dados["justificativa"]
    assert client.post("/inscricoes/1/documentos/concluir").status_code == 409
    assert client.delete("/inscricoes/1/membros/1").status_code == 409
    with sessao() as db:
        db.add(DocumentosEnviados(inscricao_id=1, solicitado_id=1, status_processamento="CONCLUIDO"))
        db.commit()
    assert client.post("/inscricoes/1/documentos/concluir").status_code == 200
    jornada = client.get("/inscricoes/minha/jornada").json()
    assert jornada["status_funil"] == "PRONTO_AUDITORIA"
    assert jornada["status_geral"] == "PENDENTE"
    assert jornada["parecer"] is None


def test_resumo_exibe_orientacao_de_correcao_em_vez_do_parecer_ocr(portal):
    client, sessao, perfil = portal
    with sessao() as db:
        db.get(Inscricoes, 1).status_funil = StatusJornada.PRONTO_AUDITORIA
        db.add(AnalisesOcr(documento_id=1, status_auditoria="EXTRAIDO", parecer="Leitura realizada."))
        db.commit()
    perfil["usuario"] = Usuarios(id=2, perfil="ANALISTA")
    correcao = {"justificativa": "Envie o RG com a foto legível.", "documento_id": 1}
    assert client.post("/inscricoes/1/devolver-para-correcao", json=correcao).status_code == 200

    resposta = client.get("/dashboard/inscricoes/1/resumo")
    assert resposta.status_code == 200
    titular = resposta.json()["pessoas"][0]
    documento = titular["documentos"][0]
    assert documento["status"] == "CORRECAO_SOLICITADA"
    assert documento["motivo"] == correcao["justificativa"]


def test_candidato_com_kyc_validado_pode_concluir_familia(portal):
    client, sessao, _ = portal
    with sessao() as db:
        db.get(Inscricoes, 1).status_funil = StatusJornada.KYC_VALIDADO
        db.commit()

    assert client.get("/inscricoes/minha/jornada").json()["proximo_destino"] == "/familia"
    resposta = client.post("/inscricoes/1/familia/concluir")
    assert resposta.status_code == 200
    assert client.get("/inscricoes/minha/jornada").json()["status_funil"] == "DOCS_PENDENTES"


@pytest.mark.parametrize("nome,cabecalho", [
    ("rg.pdf", 'inline; filename="rg.pdf"'),
    ("RG – frente.pdf", "inline; filename*=utf-8''RG%20%E2%80%93%20frente.pdf"),
])
def test_candidato_pode_abrir_comprovante_apos_resultado(portal, monkeypatch, nome, cabecalho):
    client, sessao, _ = portal
    fernet = Fernet(Fernet.generate_key())
    monkeypatch.setattr(crypto, "_get_fernet", lambda: fernet)
    with sessao() as db:
        db.add(DocumentoBinario(
            documento_id=1, conteudo_criptografado=crypto.criptografar(b"fixture"),
            nome_arquivo_original=nome, mime_type="application/pdf", tamanho_bytes=7,
        ))
        db.commit()

    resposta = client.get("/documentos/1/arquivo")
    assert resposta.status_code == 200
    assert resposta.content == b"fixture"
    assert resposta.headers["content-disposition"] == cabecalho


def test_remover_familiar_exclui_seus_comprovantes_e_preserva_os_do_titular(portal):
    client, sessao, _ = portal
    with sessao() as db:
        db.execute(text("PRAGMA foreign_keys=ON"))
        db.get(Inscricoes, 1).status_funil = StatusJornada.FAMILIA_PENDENTE
        for documento in db.query(DocumentosEnviados):
            db.add(AnalisesOcr(documento_id=documento.id, status_auditoria="EXTRAIDO"))
            db.add(DocumentoBinario(
                documento_id=documento.id, conteudo_criptografado=b"fixture",
                nome_arquivo_original="rg.pdf", mime_type="application/pdf", tamanho_bytes=7,
            ))
        db.commit()

    resposta = client.delete("/inscricoes/1/membros/1")
    assert resposta.status_code == 200
    with sessao() as db:
        assert db.get(MembrosFamilia, 1) is None
        assert [documento.id for documento in db.query(DocumentosEnviados)] == [1]
        assert db.query(AnalisesOcr).one().documento_id == 1
        assert db.query(DocumentoBinario).one().documento_id == 1


def test_equipe_nao_revoga_resultado_final_ao_solicitar_correcao(portal):
    client, sessao, perfil = portal
    perfil["usuario"] = Usuarios(id=2, perfil="ANALISTA")
    assert client.post("/inscricoes/1/devolver-para-correcao", json={"justificativa": "Atualize o RG.", "documento_id": 1}).status_code == 409
    assert client.post("/inscricoes/1/auditar").status_code == 409
    with sessao() as db:
        assert db.get(Inscricoes, 1).parecer == "Parecer de teste"


def test_conclusao_rele_documentos_apos_travar_inscricao_no_mysql(portal):
    client, sessao, _ = portal
    with sessao() as db:
        db.get(Inscricoes, 1).status_funil = StatusJornada.DOCS_PENDENTES
        db.add(DocumentosEnviados(inscricao_id=1, solicitado_id=1, status_processamento="PROCESSANDO_IA"))
        db.commit()

    leituras_documentais = []

    def registrar_leitura(contexto):
        if contexto.is_select:
            sql = str(contexto.statement.compile(dialect=mysql.dialect()))
            if "FROM documentos_enviados" in sql:
                leituras_documentais.append(sql)

    event.listen(sessao, "do_orm_execute", registrar_leitura)
    try:
        assert client.post("/inscricoes/1/documentos/concluir").status_code == 409
    finally:
        event.remove(sessao, "do_orm_execute", registrar_leitura)
    assert leituras_documentais
    assert all("FOR UPDATE" in sql for sql in leituras_documentais)


def test_processamento_iniciado_antes_do_parecer_nao_altera_cadastro_encerrado(portal, monkeypatch):
    _, sessao, _ = portal
    with sessao() as db:
        db.get(Usuarios, 1).nome_completo = "Candidato (Teste)"
        envio = DocumentosEnviados(inscricao_id=1, solicitado_id=1, status_processamento="PROCESSANDO_IA")
        db.add(envio)
        db.commit()
        envio_id = envio.id

    monkeypatch.setattr(documentos, "SessionLocal", sessao)
    monkeypatch.setattr(documentos, "extrair_dados_documento", lambda *_: {
        "nome": "Nome extraído", "cpf": "11144477735", "legibilidade": 95, "documento_integro": True, "lado": "frente",
    })
    monkeypatch.setattr(documentos, "validar_documento_no_upload", lambda **_: (True, None, "sucesso", "Validado"))
    documentos._processar_ia_em_background(envio_id, b"fixture", "application/pdf", "RG", 1, 1, None)

    with sessao() as db:
        assert db.get(DocumentosEnviados, envio_id).status_processamento == "CONCLUIDO"
        assert db.get(Usuarios, 1).nome_completo == "Candidato (Teste)"
        assert db.get(Usuarios, 1).cpf is None
        assert db.get(Inscricoes, 1).status_funil == StatusJornada.CONCLUIDO
