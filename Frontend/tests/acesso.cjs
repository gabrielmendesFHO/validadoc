const assert = require('node:assert/strict');
const { after, before, test } = require('node:test');
const { chromium } = require('playwright');

const baseURL = process.env.ACESSO_TEST_URL || 'http://127.0.0.1:5173';
const email = 'candidato@example.com';
const usuario = { id: 1, nome_completo: 'Pessoa fictícia', email, perfil: 'CANDIDATO' };
const jornada = { status_funil: 'PRONTO_AUDITORIA', status_geral: 'PENDENTE', proximo_destino: '/acompanhamento' };
let browser;

before(async () => {
  browser = await chromium.launch({ headless: true, channel: process.env.PLAYWRIGHT_CHANNEL || 'msedge' });
});
after(async () => { await browser?.close(); });

function responder(route, status, json) {
  return route.fulfill({
    status,
    json,
    headers: {
      'access-control-allow-origin': baseURL,
      'access-control-allow-headers': 'authorization, content-type',
    },
  });
}

async function pagina(t) {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  t.after(() => page.close());
  page.setDefaultTimeout(8000);
  await page.route('http://127.0.0.1:8000/**', route => {
    if (route.request().method() === 'OPTIONS') {
      return route.fulfill({
        status: 204,
        headers: {
          'access-control-allow-origin': baseURL,
          'access-control-allow-headers': 'authorization, content-type',
          'access-control-allow-methods': 'GET, POST, OPTIONS',
        },
      });
    }
    return responder(route, 404, { detail: 'Rota não preparada no teste' });
  });
  return page;
}

async function simularSessao(page) {
  await page.addInitScript((dados) => {
    if (sessionStorage.getItem('preparada')) return;
    localStorage.setItem('access_token', 'sessao-antiga');
    localStorage.setItem('usuario', JSON.stringify(dados));
    sessionStorage.setItem('preparada', 'true');
  }, usuario);
}

async function preencherLogin(page) {
  await page.getByLabel('E-mail', { exact: true }).fill(email);
  await page.getByLabel('Senha', { exact: true }).fill('SenhaFicticia123');
  await page.getByRole('button', { name: 'Entrar' }).click();
}

function mockLogin(page) {
  return page.route('**/auth/login', async route => {
    if (route.request().method() === 'OPTIONS') return route.fallback();
    const body = new URLSearchParams(route.request().postData());
    assert.equal(body.get('username'), email);
    assert.equal(route.request().headers().authorization, undefined);
    return responder(route, 200, { access_token: 'sessao-nova', token_type: 'bearer', usuario });
  });
}

test('a raiz abre o acompanhamento para um candidato já autenticado', async (t) => {
  const page = await pagina(t);
  await simularSessao(page);
  await page.route('**/inscricoes/minha/jornada', route => {
    if (route.request().method() === 'OPTIONS') return route.fallback();
    return responder(route, 200, jornada);
  });
  await page.goto(baseURL + '/');
  await page.waitForURL(baseURL + '/acompanhamento', { timeout: 3000 });
});

test('um cache de usuário inválido volta ao formulário e permite entrar de novo', async (t) => {
  const page = await pagina(t);
  await page.addInitScript(() => {
    if (sessionStorage.getItem('preparada')) return;
    localStorage.setItem('access_token', 'sessao-antiga');
    localStorage.setItem('usuario', '{incompleto');
    sessionStorage.setItem('preparada', 'true');
  });
  await mockLogin(page);
  await page.route('**/inscricoes/minha/jornada', route => {
    if (route.request().method() === 'OPTIONS') return route.fallback();
    return responder(route, 200, jornada);
  });
  await page.goto(baseURL + '/acompanhamento');
  await page.waitForURL(url => url.pathname === '/login', { timeout: 3000 });
  await preencherLogin(page);
  await page.waitForURL(baseURL + '/acompanhamento');
});

test('o pré-cadastro mostra a falha de validação sem apagar o formulário', async (t) => {
  const page = await pagina(t);
  await page.addInitScript(() => {
    localStorage.setItem('access_token', 'sessao-ficticia');
    localStorage.setItem('usuario', JSON.stringify({ perfil: 'ADMIN', nome_completo: 'Admin fictício' }));
  });
  await page.route('**/auth/registrar', route => {
    if (route.request().method() === 'OPTIONS') return route.fallback();
    return responder(route, 422, { detail: [{ loc: ['body', 'email'], msg: 'Invalid email address' }] });
  });
  await page.goto(baseURL + '/pre-cadastro');
  await page.getByPlaceholder('E-mail do candidato *').fill(email);
  await page.getByPlaceholder('Senha inicial *').fill('SenhaFicticia123');
  await page.getByRole('button', { name: 'Cadastrar candidato' }).click();
  await page.getByRole('alert').filter({ hasText: 'Confira os dados do cadastro' }).waitFor({ timeout: 3000 });
  assert.equal(await page.getByPlaceholder('E-mail do candidato *').inputValue(), email);
});

test('401 do login fica no formulário e mantém o e-mail digitado', async (t) => {
  const page = await pagina(t);
  await simularSessao(page);
  await page.route('**/auth/login', async route => {
    if (route.request().method() === 'OPTIONS') return route.fallback();
    assert.equal(route.request().headers().authorization, undefined);
    return responder(route, 401, { detail: 'E-mail ou senha incorretos.' });
  });
  await page.goto(baseURL + '/login');
  await preencherLogin(page);
  await page.getByRole('alert').filter({ hasText: 'E-mail ou senha incorretos.' }).waitFor();
  assert.equal(await page.getByLabel('E-mail', { exact: true }).inputValue(), email);
  assert.equal(page.url(), baseURL + '/login');
  assert.equal(await page.evaluate(() => localStorage.getItem('access_token')), 'sessao-antiga');
});

test('401 da sessão redireciona ao login e volta à página original após autenticar', async (t) => {
  const page = await pagina(t);
  await simularSessao(page);
  await page.route('**/inscricoes/minha/jornada', route => {
    if (route.request().method() === 'OPTIONS') return route.fallback();
    if (route.request().headers().authorization === 'Bearer sessao-antiga') {
      return responder(route, 401, { detail: 'Credenciais inválidas.' });
    }
    assert.equal(route.request().headers().authorization, 'Bearer sessao-nova');
    return responder(route, 200, jornada);
  });
  await mockLogin(page);
  const destino = '/acompanhamento?origem=portal#etapas';
  await page.goto(baseURL + destino);
  await page.waitForURL(url => url.pathname === '/login');
  await page.getByRole('alert').filter({ hasText: /sessão expirou/i }).waitFor();
  assert.deepEqual(await page.evaluate(() => ['access_token', 'usuario'].map(chave => localStorage.getItem(chave))), [null, null]);
  await preencherLogin(page);
  await page.waitForURL(baseURL + destino);
});

test('401 tardio da sessão anterior preserva novo login na mesma aba', async (t) => {
  const page = await pagina(t);
  await simularSessao(page);
  let liberarResposta;
  const bloqueio = new Promise(resolve => { liberarResposta = resolve; });
  await page.route('**/auth/eu', async route => {
    if (route.request().method() === 'OPTIONS') return route.fallback();
    if (route.request().headers().authorization === 'Bearer sessao-antiga') {
      await bloqueio;
      return responder(route, 401, { detail: 'Credenciais inválidas.' });
    }
    return responder(route, 200, jornada);
  });
  await mockLogin(page);
  await page.route('**/inscricoes/minha/jornada', route => {
    if (route.request().method() === 'OPTIONS') return route.fallback();
    return responder(route, 200, jornada);
  });
  await page.goto(baseURL + '/acompanhamento');
  const inicio = page.waitForRequest(request =>
    request.url().endsWith('/auth/eu') && request.headers().authorization === 'Bearer sessao-antiga');
  await page.evaluate(async () => {
    const { default: api } = await import('/src/api/client.js');
    window.respostaAntiga = api.get('/auth/eu').catch(erro => erro.response?.status);
  });
  await inicio;
  try {
    await page.evaluate(() => {
      history.pushState(null, '', '/login');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await preencherLogin(page);
    await page.waitForURL(baseURL + '/acompanhamento');
    liberarResposta();
    assert.equal(await page.evaluate(() => window.respostaAntiga), 401);
    assert.equal(page.url(), baseURL + '/acompanhamento');
    assert.equal(await page.evaluate(() => localStorage.getItem('access_token')), 'sessao-nova');
  } finally {
    liberarResposta();
  }
});

test('destino externo, rota de login e caminho de outro perfil caem na página inicial do candidato', async (t) => {
  const page = await pagina(t);
  await mockLogin(page);
  await page.route('**/inscricoes/minha/jornada', route => {
    if (route.request().method() === 'OPTIONS') return route.fallback();
    return responder(route, 200, jornada);
  });
  for (const destino of ['//outra-origem.example', '/\\outra-origem.example', '/login', '/auditoria/3', '/\\[url-invalida']) {
    await page.goto(baseURL + '/login?' + new URLSearchParams({ destino }));
    await preencherLogin(page);
    await page.waitForURL(baseURL + '/acompanhamento');
  }
});

test('recuperação informa indisponibilidade do SMTP e permite novo pedido', async (t) => {
  const page = await pagina(t);
  let indisponivel = true;
  await page.route('**/auth/recuperar-senha', route => {
    if (route.request().method() === 'OPTIONS') return route.fallback();
    assert.equal(route.request().postDataJSON().email, email);
    return indisponivel
      ? responder(route, 503, { detail: 'Recuperação por e-mail indisponível. Procure o suporte da sua instituição.' })
      : responder(route, 202, { mensagem: 'Se o e-mail estiver cadastrado, confira sua caixa de entrada para encontrar as instruções de recuperação.' });
  });
  await page.goto(baseURL + '/login');
  await page.getByRole('link', { name: 'Esqueci minha senha' }).click();
  await page.getByLabel('E-mail', { exact: true }).fill(email);
  await page.getByRole('button', { name: 'Enviar link' }).click();
  await page.getByRole('alert').filter({ hasText: /suporte da sua instituição/i }).waitFor();
  indisponivel = false;
  await page.getByRole('button', { name: 'Enviar link' }).click();
  await page.getByRole('status').filter({ hasText: /se o e-mail estiver cadastrado/i }).waitFor();
});

test('link com token permite redefinir a senha e voltar ao login', async (t) => {
  const page = await pagina(t);
  await page.route('**/auth/redefinir-senha', route => {
    if (route.request().method() === 'OPTIONS') return route.fallback();
    assert.deepEqual(route.request().postDataJSON(), { token: 'token-ficticio', senha: 'NovaSenhaSegura123' });
    return responder(route, 200, { mensagem: 'Senha redefinida com sucesso.' });
  });
  await page.goto(baseURL + '/redefinir-senha#token=token-ficticio');
  await page.getByLabel('Nova senha', { exact: true }).fill('NovaSenhaSegura123');
  await page.getByLabel('Confirme a nova senha', { exact: true }).fill('NovaSenhaSegura123');
  await page.getByRole('button', { name: 'Redefinir senha' }).click();
  await page.waitForURL(baseURL + '/login');
  await page.getByRole('status').filter({ hasText: /senha redefinida/i }).waitFor();
});
