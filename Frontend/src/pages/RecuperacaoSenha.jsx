import { LockKeyhole, Mail } from "lucide-react";
import { useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import api from "../api/client";
import { limparSessao } from "../api/session";
import AuthLayout from "../components/AuthLayout";

const opcoesPublicas = { autenticado: false, timeout: 15_000 };

export function RecuperarSenha() {
  const location = useLocation();
  const [email, setEmail] = useState("");
  const [mensagem, setMensagem] = useState("");
  const [erro, setErro] = useState("");
  const [enviando, setEnviando] = useState(false);

  async function solicitar(event) {
    event.preventDefault();
    if (enviando) return;
    setErro("");
    setMensagem("");
    setEnviando(true);
    try {
      const { data } = await api.post("/auth/recuperar-senha", { email: email.trim() }, opcoesPublicas);
      setMensagem(data.mensagem);
    } catch (err) {
      setErro(err.response?.status === 503
        ? "Recuperação por e-mail indisponível. Procure o suporte da sua instituição."
        : "Não foi possível solicitar a recuperação. Verifique o e-mail e tente novamente.");
    } finally {
      setEnviando(false);
    }
  }

  return (
    <AuthLayout>
      <form className="login-form" onSubmit={solicitar} aria-busy={enviando}>
        <p className="login-kicker">Acesso à conta</p>
        <h2>Recupere sua senha</h2>
        <p className="muted">Informe o e-mail que você usa para acessar o portal.</p>
        <label>
          E-mail
          <span className="field-with-icon">
            <Mail size={18} aria-hidden="true" />
            <input type="email" name="email" autoComplete="email" value={email}
              onChange={(event) => setEmail(event.target.value)} required />
          </span>
        </label>
        <Link className="forgot-link" to={{ pathname: "/login", search: location.state?.loginSearch || "" }}>
          Voltar ao login
        </Link>
        {erro && <div className="alert error-alert" role="alert">{erro}</div>}
        {mensagem && (
          <div className="alert success-alert" role="status">
            <strong>{mensagem}</strong>
            <span>Se o link não chegar, confira a pasta de spam ou procure o suporte da sua instituição.</span>
          </div>
        )}
        <button className="brand-button wide-button" type="submit" disabled={enviando}>
          {enviando ? "Solicitando…" : "Enviar link"}
        </button>
      </form>
    </AuthLayout>
  );
}

export function RedefinirSenha() {
  const location = useLocation();
  const navigate = useNavigate();
  const token = new URLSearchParams(location.hash.slice(1)).get("token");
  const [senha, setSenha] = useState("");
  const [confirmacao, setConfirmacao] = useState("");
  const [erro, setErro] = useState("");
  const [enviando, setEnviando] = useState(false);

  async function redefinir(event) {
    event.preventDefault();
    if (!token || enviando) return;
    if (senha !== confirmacao) {
      setErro("As senhas precisam ser iguais.");
      return;
    }
    setErro("");
    setEnviando(true);
    const sessaoAnterior = localStorage.getItem("access_token");
    try {
      await api.post("/auth/redefinir-senha", { token, senha }, opcoesPublicas);
      if (sessaoAnterior === localStorage.getItem("access_token")) limparSessao();
      navigate("/login", { replace: true, state: { senhaRedefinida: true } });
    } catch (err) {
      const detalhe = err.response?.data?.detail;
      setErro(err.response?.status === 400 && typeof detalhe === "string"
        ? detalhe : "Não foi possível redefinir a senha. Tente novamente.");
    } finally {
      setEnviando(false);
    }
  }

  return (
    <AuthLayout>
      <form className="login-form" onSubmit={redefinir} aria-busy={enviando}>
        <p className="login-kicker">Acesso à conta</p>
        <h2>Redefina sua senha</h2>
        {token ? (
          <>
            <p className="muted" id="requisitos-senha">Use entre 12 e 128 caracteres, incluindo letras e números.</p>
            <label>
              Nova senha
              <span className="field-with-icon">
                <LockKeyhole size={18} aria-hidden="true" />
                <input type="password" name="nova-senha" autoComplete="new-password" value={senha}
                  aria-describedby="requisitos-senha" minLength={12} maxLength={128}
                  onChange={(event) => setSenha(event.target.value)} required />
              </span>
            </label>
            <label>
              Confirme a nova senha
              <span className="field-with-icon">
                <LockKeyhole size={18} aria-hidden="true" />
                <input type="password" name="confirmacao" autoComplete="new-password" value={confirmacao}
                  onChange={(event) => setConfirmacao(event.target.value)} required />
              </span>
            </label>
          </>
        ) : (
          <div className="alert error-alert" role="alert">Abra o link recebido por e-mail ou solicite um novo.</div>
        )}
        <Link className="forgot-link" to="/recuperar-senha">Solicitar novo link</Link>
        {erro && <div className="alert error-alert" role="alert">{erro}</div>}
        {token && (
          <button className="brand-button wide-button" type="submit" disabled={enviando}>
            {enviando ? "Redefinindo…" : "Redefinir senha"}
          </button>
        )}
      </form>
    </AuthLayout>
  );
}
