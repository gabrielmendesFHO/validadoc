import { useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, FileUp, Pencil, Plus, Save, Trash2, Users, X } from "lucide-react";
import { Link, useNavigate } from "react-router-dom";
import api from "../api/client";
import { CandidateTopbar } from "../components/PortalLayouts";
import { etapasComprovantes, etapasFamilia } from "./candidateJourney";
import "./CandidateJourney.css";

const FORMULARIO_VAZIO = {
  nome_completo: "",
  cpf: "",
  parentesco: "",
  renda_declarada: "",
};
const LEITURA_VAZIA = { carregando: false, sucesso: null, erro: null };

export default function Familia({ onLogout }) {
  const navigate = useNavigate();
  const [inscricaoId, setInscricaoId] = useState(null);
  const [status, setStatus] = useState(null);
  const [membros, setMembros] = useState([]);
  const [formulario, setFormulario] = useState(FORMULARIO_VAZIO);
  const [membroEditando, setMembroEditando] = useState(null);
  const [carregando, setCarregando] = useState(true);
  const [salvando, setSalvando] = useState(false);
  const [excluindo, setExcluindo] = useState(false);
  const [concluindo, setConcluindo] = useState(false);
  const [erro, setErro] = useState("");
  const [falhaAoCarregar, setFalhaAoCarregar] = useState(false);
  const [tentativa, setTentativa] = useState(0);
  const [leituraDoc, setLeituraDoc] = useState(LEITURA_VAZIA);
  const fileInputRef = useRef(null);
  const podeEditar = !carregando && !falhaAoCarregar && etapasFamilia.has(status);
  const podeConsultar = etapasFamilia.has(status) || etapasComprovantes.has(status);
  const ocupado = salvando || excluindo || concluindo || leituraDoc.carregando;

  async function carregarFamilia(signal) {
    try {
      const { data: jornada } = await api.get("/inscricoes/minha/jornada", { signal });
      if (signal?.aborted) return;
      setInscricaoId(jornada.inscricao_id);
      setStatus(jornada.status_funil);
      if (etapasFamilia.has(jornada.status_funil) || etapasComprovantes.has(jornada.status_funil)) {
        const { data } = await api.get(`/inscricoes/${jornada.inscricao_id}/membros`, { signal });
        if (signal?.aborted) return;
        setMembros(data);
      }
      setFalhaAoCarregar(false);
    } catch (err) {
      if (!signal?.aborted) {
        setErro(err.response?.data?.detail || "Não foi possível carregar os membros da família.");
        setFalhaAoCarregar(true);
      }
    } finally {
      if (!signal?.aborted) setCarregando(false);
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(() => carregarFamilia(controller.signal), 0);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [tentativa]);

  function alterarCampo(event) {
    const { name, value } = event.target;
    setFormulario((atual) => ({ ...atual, [name]: value }));
  }

  function iniciarEdicao(membro) {
    setMembroEditando(membro.id);
    setFormulario({
      nome_completo: membro.nome_completo || "",
      cpf: membro.cpf || "",
      parentesco: membro.parentesco || "",
      renda_declarada: membro.renda_declarada ?? "",
    });
    setLeituraDoc(LEITURA_VAZIA);
    setErro("");
  }

  function cancelarEdicao() {
    setMembroEditando(null);
    setFormulario(FORMULARIO_VAZIO);
    setLeituraDoc(LEITURA_VAZIA);
    setErro("");
  }

  async function lerDocumentoComIA(event) {
    const arquivo = event.target.files?.[0];
    // Limpa o input para permitir reenvio do mesmo arquivo
    event.target.value = "";
    if (!arquivo || !podeEditar || ocupado) return;

    setLeituraDoc({ carregando: true, sucesso: null, erro: null });
    const formData = new FormData();
    formData.append("file", arquivo);

    try {
      const { data } = await api.post(
        `/inscricoes/${inscricaoId}/membros/extrair-documento`,
        formData,
        { headers: { "Content-Type": "multipart/form-data" } }
      );
      setFormulario((atual) => ({ ...atual, nome_completo: data.nome, cpf: data.cpf || "" }));
      setLeituraDoc({ carregando: false, sucesso: `✅ Nome identificado: ${data.nome}`, erro: null });
    } catch (err) {
      const msg = err.response?.data?.detail || "Não foi possível ler o documento.";
      setLeituraDoc({ carregando: false, sucesso: null, erro: msg });
    }
  }

  async function salvarMembro(event) {
    event.preventDefault();
    if (!podeEditar || ocupado) return;

    setSalvando(true);
    setErro("");
    const payload = {
      nome_completo: formulario.nome_completo.trim(),
      cpf: formulario.cpf.trim() || null,
      parentesco: formulario.parentesco.trim() || null,
      renda_declarada:
        formulario.renda_declarada === "" || formulario.renda_declarada === null
          ? null
          : Number(formulario.renda_declarada),
    };

    try {
      if (membroEditando) {
        await api.put(`/inscricoes/${inscricaoId}/membros/${membroEditando}`, payload);
      } else {
        await api.post(`/inscricoes/${inscricaoId}/membros`, payload);
      }
      cancelarEdicao();
      await carregarFamilia();
    } catch (err) {
      setErro(err.response?.data?.detail || "Não foi possível salvar o membro.");
      if (err.response?.status === 409) await carregarFamilia();
    } finally {
      setSalvando(false);
    }
  }

  async function excluirMembro(membro) {
    if (!podeEditar || ocupado) return;
    if (!window.confirm(`Tem certeza que deseja remover "${membro.nome_completo}" da família?`)) {
      return;
    }

    setExcluindo(true);
    setErro("");
    try {
      await api.delete(`/inscricoes/${inscricaoId}/membros/${membro.id}`);
      if (membroEditando === membro.id) cancelarEdicao();
      await carregarFamilia();
    } catch (err) {
      setErro(err.response?.data?.detail || "Não foi possível excluir o membro.");
      if (err.response?.status === 409) await carregarFamilia();
    } finally {
      setExcluindo(false);
    }
  }

  async function concluirFamilia() {
    if (!podeEditar || ocupado || membroEditando) return;
    setConcluindo(true);
    setErro("");
    try {
      await api.post(`/inscricoes/${inscricaoId}/familia/concluir`);
      navigate("/upload");
    } catch (err) {
      setErro(err.response?.data?.detail || "Não foi possível concluir o grupo familiar.");
      if (err.response?.status === 409) await carregarFamilia();
    } finally {
      setConcluindo(false);
    }
  }

  return (
    <main className="candidate-page">
      <CandidateTopbar title="Grupo Familiar" onLogout={onLogout} />
      <section
      className="family-content"
      style={{
        padding: "32px 16px",
        maxWidth: "680px",
        margin: "0 auto",
        fontFamily: "Inter, system-ui, -apple-system, sans-serif",
        color: "#1f2937",
      }}
    >
      <div
        style={{
          background: "#ffffff",
          padding: "28px",
          borderRadius: "16px",
          boxShadow: "0 4px 20px rgba(0, 0, 0, 0.05)",
          border: "1px solid #e5e7eb",
        }}
      >
        {/* Topo / Cabeçalho */}
        <div className="family-card-header"
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "flex-start",
            gap: "16px",
            marginBottom: "24px",
          }}
        >
          <div>
            <div style={{ display: "flex", alignItems: "center", gap: "8px", marginBottom: "4px" }}>
              <div
                style={{
                  width: "32px",
                  height: "32px",
                  borderRadius: "8px",
                  background: "var(--accent-bg)",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  color: "var(--accent)",
                }}
              >
                <Users size={18} />
              </div>
              <h1 style={{ margin: 0, fontSize: "22px", fontWeight: "700", color: "#111827" }}>
                Membros da família
              </h1>
            </div>
            <p style={{ margin: 0, color: "#6b7280", fontSize: "14px" }}>
              {podeEditar ? "Cadastre quem mora com você e participa da composição da renda familiar." : "Consulte a composição familiar registrada nesta inscrição."}
            </p>
          </div>

          <button
            onClick={() => navigate("/acompanhamento")}
            style={{
              display: "flex",
              alignItems: "center",
              gap: "6px",
              background: "transparent",
              border: "1px solid #e5e7eb",
              color: "#4b5563",
              padding: "7px 14px",
              borderRadius: "99px",
              fontSize: "13px",
              fontWeight: "500",
              cursor: "pointer",
            }}
          >
            <ArrowLeft size={14} /> Acompanhamento
          </button>
        </div>

        {erro && (
          <div role="alert"
            style={{
              background: "#fef2f2",
              border: "1px solid #fecaca",
              color: "#dc2626",
              padding: "12px 14px",
              borderRadius: "8px",
              marginBottom: "20px",
              fontSize: "14px",
            }}
          >
            {erro}
            {falhaAoCarregar && <button className="candidate-text-action" onClick={() => {
              setErro("");
              setCarregando(true);
              setTentativa((valor) => valor + 1);
            }}>Tentar novamente</button>}
          </div>
        )}

        {!carregando && !falhaAoCarregar && !podeConsultar && (
          <p>Valide sua identidade para liberar a etapa de grupo familiar.</p>
        )}
        {etapasComprovantes.has(status) && (
          <div className="candidate-state candidate-state--espera">
            <h2>Grupo familiar em consulta</h2>
            <p>Veja os membros registrados e acesse os comprovantes da inscrição.</p>
            <Link to="/dashboard">Ver comprovantes</Link>
          </div>
        )}
        {/* Formulário de Adicionar / Editar */}
        {podeEditar && <form
          onSubmit={salvarMembro}
          style={{
            background: "#f9fafb",
            border: membroEditando ? "2px solid var(--accent)" : "1px solid #e5e7eb",
            borderRadius: "12px",
            padding: "20px",
            marginBottom: "28px",
            boxSizing: "border-box",
            width: "100%",
          }}
        >
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              marginBottom: "16px",
            }}
          >
            <h2 style={{ fontSize: "16px", fontWeight: "600", margin: 0, color: "#111827" }}>
              {membroEditando ? "✏️ Editar membro da família" : "➕ Adicionar membro"}
            </h2>
            {membroEditando && (
              <span
                style={{
                  fontSize: "12px",
                  background: "var(--accent-bg)",
                  color: "var(--accent)",
                  padding: "3px 8px",
                  borderRadius: "99px",
                  fontWeight: "600",
                }}
              >
                Modo de edição
              </span>
            )}
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: "14px" }}>
            {/* Botão de leitura por IA */}
            <div>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*,.pdf"
                style={{ display: "none" }}
                onChange={lerDocumentoComIA}
              />
              <button
                type="button"
                disabled={ocupado}
                onClick={() => fileInputRef.current?.click()}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: "7px",
                  background: "var(--accent-bg)",
                  color: "var(--accent)",
                  border: "1px solid var(--accent-border)",
                  borderRadius: "8px",
                  padding: "9px 16px",
                  fontSize: "13px",
                  fontWeight: "600",
                  cursor: leituraDoc.carregando ? "not-allowed" : "pointer",
                  width: "100%",
                  justifyContent: "center",
                }}
              >
                {leituraDoc.carregando ? (
                  <>
                    <span style={{ display: "inline-block", width: "14px", height: "14px", border: "2px solid var(--accent)", borderTopColor: "transparent", borderRadius: "50%", animation: "spin 0.7s linear infinite" }} />
                    Lendo documento com IA...
                  </>
                ) : (
                  <>📷 Preencher com foto do RG / CNH</>
                )}
              </button>

              {/* Banner de feedback da leitura IA */}
              {leituraDoc.sucesso && (
                <div style={{ marginTop: "8px", background: "#f0fdf4", border: "1px solid #bbf7d0", color: "#15803d", padding: "9px 12px", borderRadius: "8px", fontSize: "13px", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                  <span>{leituraDoc.sucesso}</span>
                  <button type="button" onClick={() => setLeituraDoc((s) => ({ ...s, sucesso: null }))} style={{ background: "none", border: "none", cursor: "pointer", color: "#15803d", padding: "0 0 0 8px", fontSize: "16px", lineHeight: 1 }}>×</button>
                </div>
              )}
              {leituraDoc.erro && (
                <div style={{ marginTop: "8px", background: "#fef2f2", border: "1px solid #fecaca", color: "#dc2626", padding: "9px 12px", borderRadius: "8px", fontSize: "13px", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                  <span>{leituraDoc.erro}</span>
                  <button type="button" onClick={() => setLeituraDoc((s) => ({ ...s, erro: null }))} style={{ background: "none", border: "none", cursor: "pointer", color: "#dc2626", padding: "0 0 0 8px", fontSize: "16px", lineHeight: 1 }}>×</button>
                </div>
              )}
            </div>

            {/* Campo 1: Nome Completo */}
            <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
              <label style={{ fontSize: "13px", fontWeight: "500", color: "#374151" }}>
                Nome completo *
              </label>
              <input
                type="text"
                name="nome_completo"
                disabled={ocupado}
                value={formulario.nome_completo}
                onChange={alterarCampo}
                placeholder="Ex.: Jocelina da Silva"
                required
                style={{
                  width: "100%",
                  boxSizing: "border-box",
                  padding: "10px 12px",
                  borderRadius: "8px",
                  border: "1px solid #d1d5db",
                  fontSize: "14px",
                  outline: "none",
                  background: "#ffffff",
                }}
              />
            </div>

            <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
              <label htmlFor="cpf-familiar" style={{ fontSize: "13px", fontWeight: "500", color: "#374151" }}>
                CPF do familiar (se disponível)
              </label>
              <input
                id="cpf-familiar"
                name="cpf"
                disabled={ocupado}
                type="text"
                inputMode="numeric"
                maxLength={14}
                value={formulario.cpf}
                onChange={alterarCampo}
                placeholder="000.000.000-00"
                style={{
                  width: "100%",
                  boxSizing: "border-box",
                  padding: "10px 12px",
                  borderRadius: "8px",
                  border: "1px solid #d1d5db",
                  fontSize: "14px",
                  background: "#ffffff",
                }}
              />
              <small style={{ color: "#6b7280" }}>
                Confira o CPF extraído pela IA. Sem CPF, a identidade precisará de revisão manual.
              </small>
            </div>

            {/* Linha com 2 colunas: Parentesco e Renda */}
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 220px), 1fr))",
                gap: "12px",
                width: "100%",
                boxSizing: "border-box",
              }}
            >
              <div style={{ display: "flex", flexDirection: "column", gap: "6px", minWidth: 0 }}>
                <label style={{ fontSize: "13px", fontWeight: "500", color: "#374151" }}>
                  Parentesco
                </label>
                <input
                  type="text"
                  name="parentesco"
                  disabled={ocupado}
                  value={formulario.parentesco}
                  onChange={alterarCampo}
                  placeholder="Ex.: Mãe, Pai, Irmão(a)"
                  style={{
                    width: "100%",
                    boxSizing: "border-box",
                    padding: "10px 12px",
                    borderRadius: "8px",
                    border: "1px solid #d1d5db",
                    fontSize: "14px",
                    outline: "none",
                    background: "#ffffff",
                  }}
                />
              </div>

              <div style={{ display: "flex", flexDirection: "column", gap: "6px", minWidth: 0 }}>
                <label style={{ fontSize: "13px", fontWeight: "500", color: "#374151" }}>
                  Renda mensal estimada (R$)
                </label>
                <input
                  type="number"
                  name="renda_declarada"
                  disabled={ocupado}
                  value={formulario.renda_declarada}
                  onChange={alterarCampo}
                  placeholder="0.00"
                  min="0"
                  step="0.01"
                  style={{
                    width: "100%",
                    boxSizing: "border-box",
                    padding: "10px 12px",
                    borderRadius: "8px",
                    border: "1px solid #d1d5db",
                    fontSize: "14px",
                    outline: "none",
                    background: "#ffffff",
                  }}
                />
              </div>
            </div>
          </div>

          {/* Botões do Formulário */}
          <div
            style={{
              display: "flex",
              justifyContent: "flex-end",
              gap: "8px",
              marginTop: "18px",
              flexWrap: "wrap",
            }}
          >
            {membroEditando && (
              <button
                type="button"
                disabled={ocupado}
                onClick={cancelarEdicao}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: "6px",
                  background: "#f3f4f6",
                  color: "#4b5563",
                  border: "1px solid #e5e7eb",
                  borderRadius: "8px",
                  padding: "9px 16px",
                  fontSize: "14px",
                  fontWeight: "500",
                  cursor: "pointer",
                }}
              >
                <X size={15} /> Cancelar
              </button>
            )}

            <button
              type="submit"
              disabled={ocupado}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: "6px",
                background: salvando ? "var(--accent-border)" : "var(--accent)",
                color: "#ffffff",
                border: "none",
                borderRadius: "8px",
                padding: "10px 20px",
                fontSize: "14px",
                fontWeight: "600",
                cursor: salvando ? "not-allowed" : "pointer",
                boxShadow: "0 1px 3px rgba(0, 0, 0, 0.1)",
              }}
            >
              {salvando ? (
                "Salvando..."
              ) : membroEditando ? (
                <>
                  <Save size={15} /> Salvar alterações
                </>
              ) : (
                <>
                  <Plus size={15} /> Adicionar membro
                </>
              )}
            </button>
          </div>
        </form>}

        {/* Lista de Membros Cadastrados */}
        {(carregando || (podeConsultar && !falhaAoCarregar)) && <div>
          <h2
            style={{
              fontSize: "16px",
              fontWeight: "600",
              margin: "0 0 12px",
              color: "#111827",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
            }}
          >
            <span>{carregando ? "Membros cadastrados" : `Membros cadastrados (${membros.length})`}</span>
          </h2>

          {carregando ? (
            <p role="status" style={{ color: "#6b7280", fontSize: "14px" }}>Carregando membros...</p>
          ) : membros.length === 0 ? (
            <div
              style={{
                textAlign: "center",
                padding: "32px 16px",
                border: "1px dashed #d1d5db",
                borderRadius: "12px",
                color: "#6b7280",
                fontSize: "14px",
              }}
            >
              <Users size={32} style={{ margin: "0 auto 8px", opacity: 0.4 }} />
              <p style={{ margin: 0, fontWeight: "500" }}>Nenhum membro cadastrado ainda.</p>
              {podeEditar && <p style={{ margin: "4px 0 0", fontSize: "13px" }}>
                Preencha o formulário acima para adicionar quem reside com você.
              </p>}
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
              {membros.map((membro) => {
                const rendaNum =
                  membro.renda_declarada != null ? Number(membro.renda_declarada) : null;
                const estaEditandoEste = membroEditando === membro.id;

                return (
                  <div
                    className="family-member"
                    key={membro.id}
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      gap: "12px",
                      border: estaEditandoEste ? "2px solid var(--accent)" : "1px solid #e5e7eb",
                      borderRadius: "10px",
                      padding: "14px 16px",
                      background: estaEditandoEste ? "var(--accent-bg)" : "#ffffff",
                      boxShadow: "0 1px 2px rgba(0,0,0,0.03)",
                    }}
                  >
                    <div>
                      <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                        <strong style={{ fontSize: "15px", color: "#111827" }}>
                          {membro.nome_completo}
                        </strong>
                        {membro.parentesco && (
                          <span
                            style={{
                              fontSize: "12px",
                              background: "#f3f4f6",
                              color: "#4b5563",
                              padding: "2px 8px",
                              borderRadius: "99px",
                              fontWeight: "500",
                            }}
                          >
                            {membro.parentesco}
                          </span>
                        )}
                      </div>

                      <p style={{ margin: "4px 0 0", color: "#6b7280", fontSize: "13px" }}>
                        Renda mensal:{" "}
                        {rendaNum != null && rendaNum > 0 ? (
                          <strong style={{ color: "#059669" }}>
                            R$ {rendaNum.toLocaleString("pt-BR", { minimumFractionDigits: 2 })}
                          </strong>
                        ) : (
                          <span>Sem renda informada (R$ 0,00)</span>
                        )}
                      </p>
                    </div>

                    {podeEditar && <div style={{ display: "flex", gap: "6px" }}>
                      <button
                        onClick={() => iniciarEdicao(membro)}
                        disabled={ocupado}
                        title="Editar"
                        style={{
                          background: "#f3f4f6",
                          border: "1px solid #e5e7eb",
                          color: "#374151",
                          padding: "6px 10px",
                          borderRadius: "6px",
                          cursor: "pointer",
                          display: "flex",
                          alignItems: "center",
                          gap: "4px",
                          fontSize: "13px",
                        }}
                      >
                        <Pencil size={14} /> Editar
                      </button>

                      <button
                        onClick={() => excluirMembro(membro)}
                        disabled={ocupado}
                        title="Excluir"
                        style={{
                          background: "#fef2f2",
                          border: "1px solid #fecaca",
                          color: "#dc2626",
                          padding: "6px 10px",
                          borderRadius: "6px",
                          cursor: "pointer",
                          display: "flex",
                          alignItems: "center",
                          gap: "4px",
                          fontSize: "13px",
                        }}
                      >
                        <Trash2 size={14} /> Excluir
                      </button>
                    </div>}
                  </div>
                );
              })}
            </div>
          )}
        </div>}

        {/* Banner de Próximo Passo para Envio de Documentos */}
        {podeEditar && (
          <div
            style={{
              marginTop: "28px",
              padding: "16px",
              background: "#ecfdf5",
              border: "1px solid #a7f3d0",
              borderRadius: "12px",
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              gap: "16px",
              flexWrap: "wrap",
            }}
          >
            <div>
              <strong style={{ color: "#065f46", fontSize: "14px", display: "block" }}>
                {membros.length ? "Confirme os membros cadastrados" : "Você mora só?"}
              </strong>
              <p style={{ margin: "2px 0 0", color: "#047857", fontSize: "13px" }}>
                {membros.length ? "Confirme a composição familiar para avançar para os comprovantes." : "Se não houver familiares para declarar, confirme para continuar."}
              </p>
            </div>

            <button
              onClick={concluirFamilia}
              disabled={ocupado || Boolean(membroEditando)}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: "8px",
                background: "var(--accent)",
                color: "#ffffff",
                border: "none",
                borderRadius: "8px",
                padding: "10px 18px",
                fontSize: "14px",
                fontWeight: "600",
                cursor: "pointer",
                boxShadow: "0 1px 3px rgba(0,0,0,0.1)",
              }}
            >
              <FileUp size={16} /> {concluindo ? "Confirmando..." : "Confirmar e ir para comprovantes"} <ArrowRight size={15} />
            </button>
          </div>
        )}
      </div>
      </section>
    </main>
  );
}
