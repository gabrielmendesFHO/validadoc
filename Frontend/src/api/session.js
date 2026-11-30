const perfisEquipe = ["ANALISTA", "ADMIN"];
const perfis = ["CANDIDATO", ...perfisEquipe];
const destinos = [
  [/^\/dashboard\/?$/i, perfis],
  [/^\/(acompanhamento|kyc|familia|upload)\/?$/i, ["CANDIDATO"]],
  [/^\/(fila-auditoria|(auditoria|detalhe)\/\d+)\/?$/i, perfisEquipe],
  [/^\/pre-cadastro\/?$/i, ["ADMIN"]],
];

export function lerUsuario() {
  try {
    const usuario = JSON.parse(localStorage.getItem("usuario"));
    return perfis.includes(usuario?.perfil) ? usuario : null;
  } catch {
    return null;
  }
}

export function paginaInicial(perfil) {
  if (perfil === "CANDIDATO") return "/acompanhamento";
  return perfisEquipe.includes(perfil) ? "/dashboard" : "/login";
}

export function destinoSeguro(destino, perfil) {
  if (typeof destino !== "string" || !destino.startsWith("/") || destino.startsWith("//")) return null;
  let url;
  try {
    url = new URL(destino, window.location.origin);
  } catch {
    return null;
  }
  if (url.origin !== window.location.origin) return null;
  const rota = destinos.find(([caminho]) => caminho.test(url.pathname));
  if (!rota || (perfil !== undefined && !rota[1].includes(perfil))) return null;
  return url.pathname + url.search + url.hash;
}

export function caminhoLogin(localizacao, expirou = false) {
  const params = new URLSearchParams();
  const destino = destinoSeguro(localizacao.pathname + localizacao.search + localizacao.hash);
  if (expirou) params.set("sessao", "expirada");
  if (destino) params.set("destino", destino);
  return params.size ? "/login?" + params : "/login";
}

export function limparSessao() {
  localStorage.removeItem("access_token");
  localStorage.removeItem("usuario");
}
