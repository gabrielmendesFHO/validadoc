import axios from "axios";
import { getApiBaseUrl } from "./config.js";
import { caminhoLogin, limparSessao } from "./session.js";

const api = axios.create({
  baseURL: getApiBaseUrl(import.meta.env),
});

api.interceptors.request.use((config) => {
  if (config.autenticado === false) return config;
  const token = localStorage.getItem("access_token");
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
    config.tokenDaSessao = token;
  }
  return config;
}, undefined, { synchronous: true });

api.interceptors.response.use(undefined, (erro) => {
  const token = erro.config?.tokenDaSessao;
  if (erro.response?.status === 401 && token && token === localStorage.getItem("access_token")) {
    limparSessao();
    if (!/^\/(login|recuperar-senha|redefinir-senha)\/?$/i.test(window.location.pathname)) {
      window.location.replace(caminhoLogin(window.location, true));
    }
  }
  return Promise.reject(erro);
});

export default api;
