import { Eye, EyeOff, Loader2, LockKeyhole, Mail } from "lucide-react";
import { useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import api from "../api/client";
import { destinoSeguro, paginaInicial } from "../api/session";
import AuthLayout from "../components/AuthLayout";

export default function Login({ onLogin }) {
  const [email, setEmail] = useState("");
  const [senha, setSenha] = useState("");
  const [mostrarSenha, setMostrarSenha] = useState(false);
  const [erro, setErro] = useState("");
  const [entrando, setEntrando] = useState(false);
  const navigate = useNavigate();
  const location = useLocation();
  const parametros = new URLSearchParams(location.search);

  async function handleSubmit(event) {
    event.preventDefault();
    if (entrando) return;
    setErro("");
    setEntrando(true);
    try {
      const body = new URLSearchParams({ username: email.trim(), password: senha });
      const { data } = await api.post("/auth/login", body, {
        autenticado: false,
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        timeout: 90_000,
      });
      localStorage.setItem("access_token", data.access_token);
      localStorage.setItem("usuario", JSON.stringify(data.usuario));
      onLogin(data.usuario);
      const perfil = data.usuario.perfil;
      const destino = destinoSeguro(parametros.get("destino"), perfil);
      navigate(destino || paginaInicial(perfil), { replace: true });
    } catch (err) {
      if (["ECONNABORTED", "ETIMEDOUT"].includes(err.code)) {
        setErro("O servidor demorou para responder. Aguarde alguns instantes e tente entrar novamente.");
      } else if (err.code === "ERR_NETWORK") {
        setErro("Não foi possível conectar ao servidor. Verifique sua conexão e tente novamente.");
      } else if (err.response?.status === 401) {
        setErro("E-mail ou senha incorretos.");
      } else {
        setErro("Não foi possível fazer login. Tente novamente.");
      }
    } finally {
      setEntrando(false);
    }
  }

  return (
    <AuthLayout>
      <form className="login-form" onSubmit={handleSubmit} aria-busy={entrando}>
        <p className="login-kicker">Bem-vindo de volta</p>
        <h2>Acesse sua conta</h2>
        <p className="muted">Entre para acompanhar sua inscrição.</p>
        {parametros.get("sessao") === "expirada" && (
          <div className="alert" role="alert">Sua sessão expirou. Entre novamente para continuar.</div>
        )}
        {location.state?.senhaRedefinida && (
          <div className="alert success-alert" role="status">Senha redefinida. Entre com a nova senha.</div>
        )}
        <label>
          E-mail
          <span className="field-with-icon">
            <Mail size={18} aria-hidden="true" />
            <input name="username" type="email" autoComplete="username" value={email}
              onChange={(event) => setEmail(event.target.value)} placeholder="nome@instituicao.edu.br" required />
          </span>
        </label>
        <label>
          Senha
          <span className="field-with-icon">
            <LockKeyhole size={18} aria-hidden="true" />
            <input name="password" autoComplete="current-password" type={mostrarSenha ? "text" : "password"}
              value={senha} onChange={(event) => setSenha(event.target.value)} placeholder="Sua senha" required />
            <button type="button" aria-label={mostrarSenha ? "Ocultar senha" : "Mostrar senha"}
              onClick={() => setMostrarSenha(!mostrarSenha)}>
              {mostrarSenha ? <EyeOff size={18} /> : <Eye size={18} />}
            </button>
          </span>
        </label>
        <Link className="forgot-link" to="/recuperar-senha" state={{ loginSearch: location.search }}>
          Esqueci minha senha
        </Link>
        {erro && <div className="alert error-alert" role="alert">{erro}</div>}
        <button className="brand-button wide-button" type="submit" disabled={entrando}>
          {entrando && <Loader2 className="spin" size={17} aria-hidden="true" />}
          {entrando ? "Entrando…" : "Entrar"}
        </button>
        {entrando && (
          <p className="login-progress muted" role="status">
            Aguardando confirmação do acesso. O primeiro acesso pode levar alguns instantes.
          </p>
        )}
      </form>
    </AuthLayout>
  );
}
