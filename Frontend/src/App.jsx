import "./App.css";
import { BrowserRouter, Routes, Route, Navigate, Outlet, useLocation } from "react-router-dom";
import { useState } from "react";
import Login from "./pages/Login";
import { RecuperarSenha, RedefinirSenha } from "./pages/RecuperacaoSenha";
import { caminhoLogin, destinoSeguro, lerUsuario, limparSessao, paginaInicial } from "./api/session";
import Dashboard from "./pages/Dashboard";
import Auditoria from "./pages/Auditoria";
import PreCadastro from "./pages/PreCadastro";
import Familia from "./pages/Familia";
import KYC from "./pages/KYC";
import Acompanhamento from "./pages/Acompanhamento";
import FilaAuditoria from "./pages/FilaAuditoria";
import DetalheInscricao from "./pages/DetalheInscricao";

function RotaProtegida({ usuario }) {
  const localizacao = useLocation();
  const token = localStorage.getItem("access_token");
  if (!token || !usuario) return <Navigate to={caminhoLogin(localizacao)} replace />;
  if (!destinoSeguro(localizacao.pathname, usuario.perfil)) {
    return <Navigate to={paginaInicial(usuario.perfil)} replace />;
  }
  return <Outlet />;
}

export default function App() {
  const [usuario, setUsuario] = useState(lerUsuario);
  const inicio = localStorage.getItem("access_token") ? paginaInicial(usuario?.perfil) : "/login";

  function logout() {
    limparSessao();
    window.location.assign("/login");
  }

  function concluirLogin(usuarioAutenticado) {
    setUsuario(usuarioAutenticado);
  }

  return (
    <BrowserRouter>
      <Routes>
        <Route path="/login" element={<Login onLogin={concluirLogin} />} />
        <Route path="/recuperar-senha" element={<RecuperarSenha />} />
        <Route path="/redefinir-senha" element={<RedefinirSenha />} />
        <Route element={<RotaProtegida usuario={usuario} />}>
          <Route path="/dashboard" element={<Dashboard usuario={usuario} onLogout={logout} />} />
          <Route path="/upload" element={<Navigate to="/dashboard" replace />} />
          <Route path="/kyc" element={<KYC onLogout={logout} />} />
          <Route path="/acompanhamento" element={<Acompanhamento onLogout={logout} />} />
          <Route path="/familia" element={<Familia usuario={usuario} onLogout={logout} />} />
          <Route path="/auditoria/:inscricaoId" element={<Auditoria usuario={usuario} onLogout={logout} />} />
          <Route path="/fila-auditoria" element={<FilaAuditoria onLogout={logout} />} />
          <Route path="/detalhe/:inscricaoId" element={<DetalheInscricao onLogout={logout} />} />
          <Route path="/pre-cadastro" element={<PreCadastro onLogout={logout} />} />
        </Route>
        <Route path="*" element={<Navigate to={inicio} replace />} />
      </Routes>
    </BrowserRouter>
  );
}
