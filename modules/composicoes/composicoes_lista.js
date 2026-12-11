/* Composições — lista e painel de detalhes (reformulação, fase 2 — 10/12/2026).

   Lista: abas (Minhas · Fiscalização · SOP/GEROA), busca por palavras, filtro de autor e
   de pendências, ordenação por coluna e paginação, tudo feito no banco (só a página visível
   trafega, e sem a coluna `itens`). O custo vem de `custo_unitario`, gravado pelo trigger
   trg_composicoes_calcular_custo (sql/add_custo_unitario_composicoes.sql).

   Painel: clique numa linha abre um painel lateral com resumo, totais (ComposicoesMotor),
   itens por grupo, comentários e versões. As ações reaproveitam as funções de
   composicoes.js (editor, comentários, decisões, relatório, impressão, exclusão), que
   chamam carregarComposicoes({ forceRefresh: true }) depois de gravar. */

const CP_POR_PAGINA = 50;
const CP_LIMITE_EQUIPE = 1000; // a aba Fiscalização (chave 'equipe') vem inteira (sem paginação) para agrupar por autor
const CP_COLUNAS = 'id,codigo,descricao,unidade,custo_unitario,usuario,criador_email,criador_nome,created_at,data_base,status,versao_atual,comentarios_revisao,origem_sop_codigo';
const CP_ORDEM_PADRAO = {
    minhas: { col: 'created_at', asc: false },
    equipe: { col: 'created_at', asc: false },
    sop: { col: 'codigo', asc: true }
};

const cpEstado = {
    aba: null,              // decidida na primeira carga (Minhas, se houver; senão Fiscalização)
    busca: '',
    autor: '',
    pendentes: false,
    ordem: null,
    pagina: 0,
    total: 0,
    linhas: [],
    email: '',
    autores: null,          // Map e-mail → nome (composições da equipe)
    requisicao: 0,          // descarta respostas antigas quando o usuário digita rápido
    recolhidos: new Set(),  // faixas de autor fechadas pelo usuário na aba Fiscalização (por e-mail)
    painelId: null,
    painelAba: 'itens'
};

const cpMoeda = (v) => (v === null || v === undefined || v === '')
    ? '—'
    : 'R$ ' + Number(v).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const cpNum = (v, casas = 2) => Number(v || 0).toLocaleString('pt-BR', { minimumFractionDigits: casas, maximumFractionDigits: casas });
const cpData = (v) => {
    if (!v) return '—';
    const s = String(v);
    const m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (m) return `${m[3]}/${m[2]}/${m[1]}`;
    const d = new Date(s);
    return isNaN(d) ? escapeHTML(s) : d.toLocaleDateString('pt-BR');
};
const cpPendentes = (c) => (c.comentarios_revisao || []).filter(x => x && x.decisao === 'pendente').length;
const cpEhSop = (c) => String(c.usuario || '').toUpperCase() === 'SOP';
const cpAutor = (c) => {
    if (cpEhSop(c)) return 'SOP';
    const email = String(c.criador_email || '').toLowerCase();
    return (cpEstado.autores && cpEstado.autores.get(email)) || c.criador_nome || c.usuario || '—';
};
const cpAdmin = () => {
    const role = (sessionStorage.getItem('sop_role') || 'guest').toLowerCase();
    return role === 'admin' || role === 'gerente';
};

// Termo digitado → palavras seguras para o filtro `or` do PostgREST (vírgula, parênteses,
// asterisco e % quebram a sintaxe). Cada palavra precisa aparecer no código OU na descrição.
function cpPalavrasBusca(texto) {
    return String(texto || '').replace(/[,()*%\\"]/g, ' ').split(/\s+/).map(p => p.trim()).filter(Boolean).slice(0, 6);
}

function cpAplicarFiltros(query, aba, { comAutor = true } = {}) {
    if (aba === 'minhas') query = query.eq('criador_email', cpEstado.email || '-');
    else if (aba === 'equipe') query = query.neq('usuario', 'SOP');
    else if (aba === 'sop') query = query.eq('usuario', 'SOP');
    if (comAutor && cpEstado.autor && aba !== 'sop' && aba !== 'minhas') query = query.eq('criador_email', cpEstado.autor);
    if (cpEstado.pendentes) query = query.contains('comentarios_revisao', [{ decisao: 'pendente' }]);
    cpPalavrasBusca(cpEstado.busca).forEach(p => {
        query = query.or(`codigo.ilike.%${p}%,descricao.ilike.%${p}%`);
    });
    return query;
}

// Autores da equipe (poucas dezenas de linhas, 3 colunas): une as variações de nome da mesma
// pessoa pelo e-mail ("JOSÉ LEONÉZIO" e o nome completo viram um só) e preenche o filtro.
async function cpCarregarAutores() {
    const { data, error } = await sbClient.from('composicoes_biblioteca')
        .select('criador_email,criador_nome,usuario').neq('usuario', 'SOP');
    if (error) { console.error('[Composições] autores', error); cpEstado.autores = new Map(); return; }
    const mapa = new Map();
    (data || []).forEach(r => {
        const email = String(r.criador_email || '').toLowerCase();
        if (!email) return;
        const nome = String(r.criador_nome || r.usuario || email).replace(/\s+/g, ' ').trim();
        const atual = mapa.get(email);
        if (!atual || nome.length > atual.length) mapa.set(email, nome);
    });
    cpEstado.autores = mapa;

    const sel = document.getElementById('cp-filtro-autor');
    if (sel) {
        const opcoes = [...mapa.entries()].sort((a, b) => a[1].localeCompare(b[1], 'pt-BR'));
        sel.innerHTML = '<option value="">Todos os fiscais</option>' +
            opcoes.map(([email, nome]) => `<option value="${escapeHTML(email)}">${escapeHTML(nome)}</option>`).join('');
        sel.value = cpEstado.autor;
    }
}

async function cpContar(aba) {
    const { count, error } = await cpAplicarFiltros(
        sbClient.from('composicoes_biblioteca').select('id', { count: 'exact', head: true }), aba, { comAutor: false });
    return error ? null : (count || 0);
}

async function cpAtualizarContagens() {
    const [minhas, equipe, sop] = await Promise.all([cpContar('minhas'), cpContar('equipe'), cpContar('sop')]);
    const n = { minhas, equipe, sop };
    Object.keys(n).forEach(aba => {
        const el = document.getElementById(`cp-n-${aba}`);
        if (el) el.textContent = n[aba] === null ? '' : n[aba].toLocaleString('pt-BR');
    });
    return n;
}

// Ponto de entrada (chamado pelo core/shell.js ao abrir a aba e pelas ações depois de gravar).
async function carregarComposicoes({ forceRefresh = false } = {}) {
    const tbody = document.getElementById('cp-tbody');
    if (!tbody) return;

    if (!cpEstado.email) cpEstado.email = await obterEmailSessao();
    if (forceRefresh || !cpEstado.autores) await cpCarregarAutores();

    const contagens = await cpAtualizarContagens();
    if (!cpEstado.aba) cpSelecionarAba(contagens.minhas > 0 ? 'minhas' : 'equipe', { carregar: false });

    await cpCarregarPagina();
    if (forceRefresh && cpEstado.painelId) abrirPainelComposicao(cpEstado.painelId, { recarregar: true });
}

// SOP/GEROA: são milhares de linhas; só consulta quando há busca (ou o filtro de pendências).
const cpAguardandoBusca = () => cpEstado.aba === 'sop' && !cpPalavrasBusca(cpEstado.busca).length && !cpEstado.pendentes;
const cpAgrupaAutor = () => cpEstado.aba === 'equipe';
// Fiscalização sem filtro: mostra um cartão por fiscal; o clique abre as composições dele.
const cpModoFiscais = () => cpEstado.aba === 'equipe' && !cpEstado.autor && !cpPalavrasBusca(cpEstado.busca).length && !cpEstado.pendentes;

async function cpCarregarPagina() {
    const tbody = document.getElementById('cp-tbody');
    const req = ++cpEstado.requisicao;
    if (cpAguardandoBusca()) {
        cpEstado.linhas = [];
        cpEstado.total = 0;
        cpRenderizarTabela();
        return;
    }
    tbody.innerHTML = `<tr><td colspan="8" class="cp-vazio"><span class="spinner-border spinner-border-sm me-2"></span>Carregando composições…</td></tr>`;

    const ordem = cpEstado.ordem || CP_ORDEM_PADRAO[cpEstado.aba];
    const agrupar = cpAgrupaAutor();
    const inicio = agrupar ? 0 : cpEstado.pagina * CP_POR_PAGINA;
    const fim = agrupar ? CP_LIMITE_EQUIPE - 1 : inicio + CP_POR_PAGINA - 1;
    let query = cpAplicarFiltros(
        sbClient.from('composicoes_biblioteca').select(CP_COLUNAS, { count: 'exact' }), cpEstado.aba);
    query = query.order(ordem.col, { ascending: ordem.asc, nullsFirst: false }).order('id', { ascending: true })
        .range(inicio, fim);

    const { data, count, error } = await query;
    if (req !== cpEstado.requisicao) return; // chegou uma busca mais nova
    if (error) {
        console.error('[Composições] lista', error);
        tbody.innerHTML = `<tr><td colspan="8" class="cp-vazio text-danger">Erro ao carregar composições: ${escapeHTML(error.message)}</td></tr>`;
        return;
    }
    cpEstado.linhas = data || [];
    cpEstado.total = count || 0;
    cpRenderizarTabela();
}

function cpSelecionarAba(aba, { carregar = true } = {}) {
    cpEstado.aba = aba;
    cpEstado.ordem = null;
    cpEstado.pagina = 0;
    document.querySelectorAll('#pane-composicoes .cp-aba').forEach(b => {
        const ativa = b.dataset.aba === aba;
        b.classList.toggle('ativa', ativa);
        b.setAttribute('aria-selected', ativa ? 'true' : 'false');
    });
    const autor = document.getElementById('cp-filtro-autor');
    if (autor) autor.classList.toggle('d-none', aba === 'sop' || aba === 'minhas');
    // Em "Minhas" o autor é sempre o usuário; na SOP, autor e data de criação não informam nada.
    const tabela = document.getElementById('cp-tabela');
    if (tabela) tabela.dataset.aba = aba;
    if (aba === 'sop' && carregar) document.getElementById('comp-search')?.focus();
    if (carregar) cpCarregarPagina();
}

function cpMenuAcoes(c) {
    const podeEditar = canEditComposition(c);
    const podeExcluir = canDeleteComposition(c);
    const item = (acao, icone, texto, extra = '') =>
        `<li><button class="dropdown-item ${extra}" type="button" data-acao="${acao}" data-id="${c.id}"><i class="bi ${icone} me-2"></i>${texto}</button></li>`;
    return `
        <div class="dropdown">
            <button class="cp-btn-menu" type="button" data-bs-toggle="dropdown" aria-expanded="false" aria-label="Ações da composição ${escapeHTML(c.codigo || '')}">
                <i class="bi bi-three-dots"></i>
            </button>
            <ul class="dropdown-menu dropdown-menu-end shadow-sm">
                ${item('detalhes', 'bi-layout-sidebar-reverse', 'Ver detalhes')}
                ${item('relatorio', 'bi-file-text', 'Relatório')}
                ${item('imprimir', 'bi-printer', 'Imprimir / PDF')}
                <li><hr class="dropdown-divider"></li>
                ${podeEditar ? item('editar', 'bi-pencil-square', 'Editar') : ''}
                ${item('copiar', 'bi-copy', 'Criar cópia')}
                ${item('comentar', 'bi-chat-left-text', 'Comentar')}
                ${podeExcluir ? '<li><hr class="dropdown-divider"></li>' + item('excluir', 'bi-trash', 'Excluir', 'text-danger') : ''}
            </ul>
        </div>`;
}

function cpSituacao(c) {
    const pend = cpPendentes(c);
    if (pend > 0) return `<span class="cp-selo cp-selo-pend" title="Comentários aguardando resposta">${pend} pendente${pend > 1 ? 's' : ''}</span>`;
    if (cpEhSop(c)) return '<span class="cp-selo cp-selo-sop">Oficial</span>';
    return `<span class="cp-selo">${escapeHTML(c.versao_atual || 'V1')}</span>`;
}

function cpRenderizarTabela() {
    const tbody = document.getElementById('cp-tbody');
    const linhas = cpEstado.linhas;

    // Setas de ordenação no cabeçalho.
    const ordem = cpEstado.ordem || CP_ORDEM_PADRAO[cpEstado.aba];
    document.querySelectorAll('#pane-composicoes th[data-ordem]').forEach(th => {
        const ativo = th.dataset.ordem === ordem.col;
        th.setAttribute('aria-sort', ativo ? (ordem.asc ? 'ascending' : 'descending') : 'none');
        const seta = th.querySelector('.cp-seta');
        if (seta) seta.className = 'cp-seta bi ' + (ativo ? (ordem.asc ? 'bi-arrow-up' : 'bi-arrow-down') : '');
    });

    if (cpAguardandoBusca()) {
        const n = document.getElementById('cp-n-sop')?.textContent;
        tbody.innerHTML = `<tr><td colspan="8" class="cp-vazio cp-vazio-busca">
            <i class="bi bi-search"></i>
            <div>Digite o código ou parte da descrição para buscar entre as${n ? ' ' + n : ''} composições da SOP/GEROA.</div>
        </td></tr>`;
    } else if (!linhas.length) {
        let msg;
        if (cpEstado.busca || cpEstado.pendentes || cpEstado.autor) {
            msg = 'Nenhuma composição encontrada com esses filtros.';
        } else if (cpEstado.aba === 'minhas') {
            msg = 'Você ainda não tem composições. Use <strong>Nova composição</strong> ou abra uma composição da SOP e escolha <strong>Criar cópia</strong>.';
        } else {
            msg = 'Nenhuma composição nesta aba.';
        }
        tbody.innerHTML = `<tr><td colspan="8" class="cp-vazio">${msg}</td></tr>`;
    } else if (cpModoFiscais()) {
        tbody.innerHTML = cpHtmlFiscais(linhas);
    } else if (cpAgrupaAutor() && cpEstado.autor) {
        tbody.innerHTML = cpHtmlFiscalAberto(linhas) + linhas.map(cpHtmlLinha).join('');
    } else if (cpAgrupaAutor()) {
        tbody.innerHTML = cpHtmlGruposAutor(linhas);
    } else {
        tbody.innerHTML = linhas.map(cpHtmlLinha).join('');
    }
    document.getElementById('cp-tabela')?.classList.toggle('cp-modo-fiscais', cpModoFiscais() && linhas.length > 0);
    cpRenderizarRodape();
}

const cpIniciais = (nome) => {
    const p = String(nome || '?').split(/\s+/).filter(w => w.length > 2); // ignora "DE", "DA"…
    return ((p[0] || '?')[0] + (p.length > 1 ? p[p.length - 1][0] : '')).toUpperCase();
};
const cpMatiz = (txt) => [...String(txt)].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) % 360, 7);

// Cartões dos fiscais (aba Fiscalização sem busca nem filtro).
function cpHtmlFiscais(linhas) {
    const grupos = new Map();
    linhas.forEach(c => {
        const chave = String(c.criador_email || '').toLowerCase() || ('nome:' + cpAutor(c));
        if (!grupos.has(chave)) grupos.set(chave, { nome: cpAutor(c), n: 0, ultima: '', pend: 0 });
        const g = grupos.get(chave);
        g.n++;
        g.pend += cpPendentes(c);
        if (String(c.created_at || '') > g.ultima) g.ultima = String(c.created_at || '');
    });
    const cartoes = [...grupos.entries()]
        .sort((a, b) => a[1].nome.localeCompare(b[1].nome, 'pt-BR'))
        .map(([chave, g]) => `
            <button type="button" class="cp-fiscal" data-fiscal="${escapeHTML(chave)}" style="--cp-matiz:${cpMatiz(chave)}">
                <span class="cp-fiscal-av" aria-hidden="true">${escapeHTML(cpIniciais(g.nome))}</span>
                <span class="cp-fiscal-nome">${escapeHTML(g.nome)}</span>
                <span class="cp-fiscal-pend">${g.pend ? `<span class="cp-selo cp-selo-pend">${g.pend} pendente${g.pend > 1 ? 's' : ''}</span>` : ''}</span>
                <span class="cp-fiscal-n"><b>${g.n}</b> composiç${g.n === 1 ? 'ão' : 'ões'}</span>
                <span class="cp-fiscal-ult">${g.ultima ? cpData(g.ultima) : '—'}</span>
                <i class="bi bi-chevron-right cp-fiscal-seta" aria-hidden="true"></i>
            </button>`).join('');
    return `<tr class="cp-fiscais-linha"><td colspan="8">
        <div class="cp-fiscais-cab">
            <span>Fiscal</span><span></span><span>Composições</span><span>Mais recente</span>
        </div>
        <div class="cp-fiscais" role="list">${cartoes}</div>
        <p class="cp-fiscais-dica">Clique num fiscal para ver as composições dele, ou use a busca para procurar em todas.</p>
    </td></tr>`;
}

// Cabeçalho do fiscal escolhido, com volta para os cartões.
function cpHtmlFiscalAberto(linhas) {
    const nome = (cpEstado.autores && cpEstado.autores.get(cpEstado.autor)) || (linhas[0] ? cpAutor(linhas[0]) : cpEstado.autor);
    const n = cpEstado.total;
    return `<tr class="cp-fiscal-aberto"><td colspan="8">
        <button type="button" class="cp-fiscal-voltar"><i class="bi bi-arrow-left"></i>Todos os fiscais</button>
        <span class="cp-fiscal-av" style="--cp-matiz:${cpMatiz(cpEstado.autor)}" aria-hidden="true">${escapeHTML(cpIniciais(nome))}</span>
        <span class="cp-fiscal-nome">${escapeHTML(nome)}</span>
        <span class="cp-autor-n">${n} composiç${n === 1 ? 'ão' : 'ões'}</span>
    </td></tr>`;
}

// Aba Fiscalização com busca ou filtro de pendências: uma faixa por autor (ordem alfabética).
// As faixas começam abertas; o clique fecha/reabre.
function cpHtmlGruposAutor(linhas) {
    const grupos = new Map();
    linhas.forEach(c => {
        const chave = String(c.criador_email || '').toLowerCase() || ('nome:' + cpAutor(c));
        if (!grupos.has(chave)) grupos.set(chave, { nome: cpAutor(c), linhas: [] });
        grupos.get(chave).linhas.push(c);
    });
    return [...grupos.entries()]
        .sort((a, b) => a[1].nome.localeCompare(b[1].nome, 'pt-BR'))
        .map(([chave, g]) => {
            const aberto = !cpEstado.recolhidos.has(chave);
            const n = g.linhas.length;
            return `
            <tr class="cp-autor-grupo">
                <td colspan="8">
                    <button type="button" class="cp-autor-btn" data-autor="${escapeHTML(chave)}" aria-expanded="${aberto}">
                        <i class="bi bi-chevron-${aberto ? 'down' : 'right'}"></i>
                        <span class="cp-autor-nome">${escapeHTML(g.nome)}</span>
                        <span class="cp-autor-n">${n} composiç${n === 1 ? 'ão' : 'ões'}</span>
                    </button>
                </td>
            </tr>${aberto ? g.linhas.map(cpHtmlLinha).join('') : ''}`;
        }).join('');
}

function cpHtmlLinha(c) {
    return `
            <tr class="cp-linha${cpEstado.painelId === c.id ? ' selecionada' : ''}" data-id="${c.id}" tabindex="0">
                <td class="cp-col-cod">${escapeHTML(c.codigo || 'S/C')}</td>
                <td class="cp-col-desc">
                    <div class="cp-desc" title="${escapeHTML(c.descricao || '')}">${escapeHTML(c.descricao || 'Sem descrição')}</div>
                    ${c.origem_sop_codigo ? `<div class="cp-origem"><i class="bi bi-link-45deg"></i>Baseada na SOP ${escapeHTML(c.origem_sop_codigo)}</div>` : ''}
                </td>
                <td class="cp-col-un">${escapeHTML(c.unidade || '—')}</td>
                <td class="cp-col-num">${cpMoeda(c.custo_unitario)}</td>
                <td class="cp-col-autor">${escapeHTML(cpAutor(c))}</td>
                <td class="cp-col-data">${cpEhSop(c) ? '—' : cpData(c.created_at)}</td>
                <td class="cp-col-sit">${cpSituacao(c)}</td>
                <td class="cp-col-acoes">${cpMenuAcoes(c)}</td>
            </tr>`;
}

function cpRenderizarRodape() {
    const elCont = document.getElementById('cp-contagem');
    const elPag = document.getElementById('cp-paginacao');
    if (cpAgrupaAutor()) {
        if (elCont) elCont.textContent = cpEstado.total ? `${cpEstado.total.toLocaleString('pt-BR')} composições` : '';
        if (elPag) elPag.innerHTML = '';
        return;
    }
    const paginas = Math.max(1, Math.ceil(cpEstado.total / CP_POR_PAGINA));
    const de = cpEstado.total ? cpEstado.pagina * CP_POR_PAGINA + 1 : 0;
    const ate = Math.min(cpEstado.total, (cpEstado.pagina + 1) * CP_POR_PAGINA);
    if (elCont) elCont.textContent = cpEstado.total
        ? `${de.toLocaleString('pt-BR')}–${ate.toLocaleString('pt-BR')} de ${cpEstado.total.toLocaleString('pt-BR')} composições`
        : '';
    if (elPag) {
        elPag.innerHTML = paginas > 1 ? `
            <button class="btn btn-sm btn-outline-secondary" data-pagina="${cpEstado.pagina - 1}" ${cpEstado.pagina === 0 ? 'disabled' : ''}><i class="bi bi-chevron-left"></i> Anterior</button>
            <span>Página ${cpEstado.pagina + 1} de ${paginas}</span>
            <button class="btn btn-sm btn-outline-secondary" data-pagina="${cpEstado.pagina + 1}" ${cpEstado.pagina >= paginas - 1 ? 'disabled' : ''}>Próxima <i class="bi bi-chevron-right"></i></button>` : '';
    }
}

/* ---------------------------------------------------------------- painel de detalhes */

function cpHtmlComentarios(c) {
    const lista = c.comentarios_revisao || [];
    const admin = cpAdmin();
    if (!lista.length) return '<p class="cp-painel-nada">Nenhum comentário.</p>';
    return lista.map((m, idx) => {
        const sistema = String(m.autor || '').toLowerCase().includes('sistema');
        let selo = '', resposta = '', botoes = '';
        if (m.decisao === 'atendido') {
            selo = '<span class="cp-selo cp-selo-ok"><i class="bi bi-check-lg"></i> Atendido</span>';
            if (m.resp_admin) resposta = `<div class="cp-com-resp"><strong>Resposta:</strong> ${escapeHTML(m.resp_admin)}</div>`;
        } else if (m.decisao === 'recusado') {
            selo = '<span class="cp-selo cp-selo-nao"><i class="bi bi-x-lg"></i> Não acatado</span>';
            if (m.resp_admin) resposta = `<div class="cp-com-resp"><strong>Motivo:</strong> ${escapeHTML(m.resp_admin)}</div>`;
        } else if (m.decisao === 'pendente') {
            selo = '<span class="cp-selo cp-selo-pend">Pendente</span>';
            if (admin && !sistema) botoes = `
                <div class="cp-com-botoes">
                    <button class="btn btn-sm btn-outline-success" data-acao="atender" data-id="${c.id}" data-indice="${idx}"><i class="bi bi-check-lg"></i> Atender</button>
                    <button class="btn btn-sm btn-outline-danger" data-acao="recusar" data-id="${c.id}" data-indice="${idx}"><i class="bi bi-x-lg"></i> Não acatar</button>
                </div>`;
        }
        const anexo = m.arquivo ? `<a href="${escapeHTML(m.arquivo)}" target="_blank" rel="noopener noreferrer" class="cp-com-anexo"><i class="bi bi-paperclip"></i> Anexo</a>` : '';
        const excluir = admin ? `<button class="cp-com-excluir" title="Excluir comentário" data-acao="excluir-comentario" data-id="${c.id}" data-indice="${idx}"><i class="bi bi-x-lg"></i></button>` : '';
        return `
            <div class="cp-com">
                <div class="cp-com-topo"><strong>${escapeHTML(m.autor || '—')}</strong><span>${cpData(m.data)}</span>${selo}${excluir}</div>
                <div class="cp-com-msg">${escapeHTML(m.mensagem || '')}</div>
                ${anexo}${resposta}${botoes}
            </div>`;
    }).join('');
}

// Participação de cada grupo no custo direto: barra empilhada + legenda.
function cpHtmlParticipacao(calc) {
    const base = calc.custoDireto;
    if (!(base > 0) || !calc.grupos.length) return '';
    const pct = (v) => (v / base) * 100;
    const fmtPct = (v) => (v > 0 && v < 0.1 ? '<0,1' : cpNum(v, 1)) + '%';
    const grupos = calc.grupos.filter(g => g.subtotal > 0);
    return `
        <div class="cp-part" aria-label="Participação dos grupos no custo direto">
            <div class="cp-part-barra">${grupos.map(g =>
                `<span class="cp-g-${g.chave}" style="width:${Math.max(pct(g.subtotal), 0.6).toFixed(2)}%" title="${escapeHTML(g.rotulo)}: ${fmtPct(pct(g.subtotal))}"></span>`).join('')}
            </div>
            <ul class="cp-part-legenda">${grupos.map(g => `
                <li><i class="cp-g-${g.chave}"></i>${escapeHTML(ComposicoesMotor.rotuloGrupo(g.chave).toLowerCase())}
                    <strong>${fmtPct(pct(g.subtotal))}</strong></li>`).join('')}
            </ul>
        </div>`;
}

function cpHtmlItens(calc) {
    if (!calc.grupos.length) return '<p class="cp-painel-nada">Sem itens.</p>';
    return `
        <table class="cp-fi">
            <thead><tr><th class="cp-fi-ins">Insumo</th><th>Descrição</th><th class="cp-fi-un">Und.</th><th class="cp-fi-num">Coef.</th><th class="cp-fi-num">P. Unit.</th><th class="cp-fi-num">Total</th></tr></thead>
            <tbody>${calc.grupos.map(g => `
                <tr class="cp-fi-grupo"><td colspan="5"><i class="cp-g-${g.chave}"></i>${escapeHTML(g.rotulo)}</td><td class="cp-fi-num">${cpNum(g.subtotal)}</td></tr>
                ${g.linhas.map(({ item, total }) => {
                    const tabelado = item.fonte !== 'MERCADO' && item.fonte !== 'OUTRAS';
                    return `
                <tr>
                    <td class="cp-fi-ins">
                        <b>${tabelado && item.codigo ? escapeHTML(item.codigo) : '—'}</b>
                        <small>${escapeHTML(ComposicoesMotor.rotuloOrigem(item))}</small>
                    </td>
                    <td class="cp-fi-desc">${escapeHTML(item.descricao)}</td>
                    <td class="cp-fi-un">${escapeHTML(item.unidade || '—')}</td>
                    <td class="cp-fi-num">${cpNum(item.coeficiente, 4)}</td>
                    <td class="cp-fi-num">${cpNum(item.preco)}</td>
                    <td class="cp-fi-num cp-fi-total">${cpNum(total)}</td>
                </tr>`;
                }).join('')}`).join('')}
            </tbody>
        </table>`;
}

function cpHtmlVersoes(c) {
    const hist = c.historico_versoes || [];
    if (!hist.length) return '<p class="cp-painel-nada">Sem registro de versões.</p>';
    const atual = c.versao_atual || '';
    return '<ol class="cp-versoes">' + hist.slice().reverse().map(v => `
        <li class="${v.versao === atual ? 'atual' : ''}">
            <span class="cp-selo">${escapeHTML(v.versao || '')}</span>
            <div><div>${escapeHTML(v.descricao || '')}</div>
            <small>${escapeHTML(v.autor || '')} · ${cpData(v.data)}</small></div>
        </li>`).join('') + '</ol>';
}

function cpSelecionarAbaPainel(aba) {
    cpEstado.painelAba = aba;
    document.querySelectorAll('#painelComposicao .cp-pabas button').forEach(b => {
        const ativa = b.dataset.painelAba === aba;
        b.classList.toggle('ativa', ativa);
        b.setAttribute('aria-selected', ativa ? 'true' : 'false');
    });
    document.querySelectorAll('#painelComposicao [data-painel-conteudo]').forEach(d => d.classList.toggle('d-none', d.dataset.painelConteudo !== aba));
}

async function abrirPainelComposicao(id, { recarregar = false } = {}) {
    const el = document.getElementById('painelComposicao');
    if (!el) return;
    if (el.parentElement !== document.body) document.body.appendChild(el);
    const corpo = document.getElementById('painelComposicaoCorpo');
    const painel = bootstrap.Offcanvas.getOrCreateInstance(el);

    if (!recarregar && cpEstado.painelId !== id) cpEstado.painelAba = 'itens';
    cpEstado.painelId = id;
    document.querySelectorAll('#cp-tbody .cp-linha').forEach(tr => tr.classList.toggle('selecionada', Number(tr.dataset.id) === id));
    if (!recarregar) {
        corpo.innerHTML = '<div class="cp-vazio"><span class="spinner-border spinner-border-sm me-2"></span>Carregando…</div>';
        ['painelComposicaoTitulo', 'painelComposicaoCodigo', 'painelComposicaoMeta', 'painelComposicaoAcoes']
            .forEach(i => { const e = document.getElementById(i); if (e) e.innerHTML = ''; });
        painel.show();
    }

    const { data: c, error } = await sbClient.from('composicoes_biblioteca').select('*').eq('id', id).maybeSingle();
    if (cpEstado.painelId !== id) return;
    if (error || !c) {
        if (recarregar) { painel.hide(); return; } // excluída
        corpo.innerHTML = `<div class="cp-vazio text-danger">Não foi possível carregar a composição.${error ? ' ' + escapeHTML(error.message) : ''}</div>`;
        return;
    }

    const sop = cpEhSop(c);
    const calc = ComposicoesMotor.calcularTotais(c.itens || [], c.bdi, c.desconto);
    const alertas = sop ? [] : ComposicoesMotor.verificarConsistencia(c.itens || []);
    const nItens = (c.itens || []).length;
    const nCom = (c.comentarios_revisao || []).length;
    const nPend = cpPendentes(c);
    const nVer = (c.historico_versoes || []).length;

    document.getElementById('painelComposicaoCodigo').innerHTML = `
        <span>${escapeHTML(c.codigo || 'S/C')}</span>
        ${sop ? '<span class="cp-selo cp-selo-sop">SOP/GEROA</span>' : `<span class="cp-selo">${escapeHTML(c.versao_atual || 'V1')}</span>`}
        ${c.origem_sop_codigo ? `<span class="cp-selo cp-selo-origem"><i class="bi bi-link-45deg"></i>Baseada na SOP ${escapeHTML(c.origem_sop_codigo)}</span>` : ''}`;
    document.getElementById('painelComposicaoTitulo').textContent = c.descricao || 'Sem descrição';
    const meta = [
        `<span><i class="bi bi-rulers"></i>${escapeHTML(c.unidade || '—')}</span>`,
        c.data_base ? `<span title="Data-base"><i class="bi bi-calendar3"></i>Data-base ${cpData(c.data_base)}</span>` : '',
        sop ? '' : `<span title="Autor"><i class="bi bi-person"></i>${escapeHTML(cpAutor(c))}</span>`,
        sop ? '' : `<span title="Criada em"><i class="bi bi-clock"></i>Criada em ${cpData(c.created_at)}</span>`
    ].filter(Boolean).join('');
    const elMeta = document.getElementById('painelComposicaoMeta');
    if (elMeta) elMeta.innerHTML = meta;

    const linhaCalc = (rotulo, valor, sinal = '') => `<div><dt>${rotulo}</dt><dd>${sinal}${cpNum(valor)}</dd></div>`;
    corpo.innerHTML = `
        ${alertas.map(a => `<div class="cp-alerta"><i class="bi bi-exclamation-triangle"></i>${escapeHTML(a.mensagem)}</div>`).join('')}

        <div class="cp-pabas" role="tablist">
            <button type="button" role="tab" data-painel-aba="itens">Itens <span>${nItens}</span></button>
            <button type="button" role="tab" data-painel-aba="comentarios">Comentários <span class="${nPend ? 'pend' : ''}">${nPend ? nPend + ' pendente' + (nPend > 1 ? 's' : '') : nCom}</span></button>
            ${sop ? '' : `<button type="button" role="tab" data-painel-aba="versoes">Versões <span>${nVer}</span></button>`}
        </div>
        <div data-painel-conteudo="itens">
            ${cpHtmlItens(calc)}
            <div class="cp-ficha-total">
                    <section class="cp-ficha-custo">
                        <div class="cp-ficha-valor">
                            <span>Valor Total <small>por ${escapeHTML(c.unidade || 'unidade')}</small></span>
                            <strong>${cpMoeda(calc.custoUnitario)}</strong>
                        </div>
                        <dl class="cp-ficha-calc">
                            ${linhaCalc('Custo direto', calc.custoDireto)}
                            ${calc.bdiPct ? linhaCalc(`BDI ${cpNum(calc.bdiPct)}%`, calc.valorBDI, '+ ') : ''}
                            ${calc.descontoPct ? linhaCalc(`Desconto ${cpNum(calc.descontoPct)}%`, calc.valorDesconto, '− ') : ''}
                        </dl>
                    </section>
                    ${cpHtmlParticipacao(calc)}
            </div>
        </div>
        <div data-painel-conteudo="comentarios" class="d-none">
            <div class="cp-painel-secao-acao">
                <button class="btn btn-sm btn-outline-secondary" data-acao="comentar" data-id="${c.id}"><i class="bi bi-chat-left-text me-1"></i>Novo comentário</button>
            </div>
            ${cpHtmlComentarios(c)}
        </div>
        ${sop ? '' : `<div data-painel-conteudo="versoes" class="d-none">${cpHtmlVersoes(c)}</div>`}
    `;
    corpo.querySelectorAll('[data-painel-aba]').forEach(b => b.addEventListener('click', () => cpSelecionarAbaPainel(b.dataset.painelAba)));
    cpSelecionarAbaPainel(sop && cpEstado.painelAba === 'versoes' ? 'itens' : (cpEstado.painelAba || 'itens'));

    const btn = (acao, icone, texto, cls = 'btn-outline-secondary') =>
        `<button class="btn btn-sm ${cls}" data-acao="${acao}" data-id="${c.id}"><i class="bi ${icone} me-1"></i>${texto}</button>`;
    document.getElementById('painelComposicaoAcoes').innerHTML = `
        ${canEditComposition(c) ? btn('editar', 'bi-pencil-square', 'Editar', 'btn-primary') : ''}
        ${btn('copiar', 'bi-copy', 'Criar cópia', canEditComposition(c) ? 'btn-outline-secondary' : 'btn-primary')}
        ${btn('imprimir', 'bi-printer', 'Imprimir')}
        ${btn('relatorio', 'bi-file-text', 'Relatório')}
        ${canDeleteComposition(c) ? `<button class="btn btn-sm btn-outline-danger ms-auto" data-acao="excluir" data-id="${c.id}" title="Excluir composição" aria-label="Excluir composição"><i class="bi bi-trash"></i></button>` : ''}
    `;
}

/* ---------------------------------------------------------------- ações */

function cpFecharPainel() {
    const el = document.getElementById('painelComposicao');
    const inst = el && bootstrap.Offcanvas.getInstance(el);
    if (inst) inst.hide();
}

function cpExecutarAcao(acao, id, indice) {
    switch (acao) {
        case 'detalhes': abrirPainelComposicao(id); break;
        // Relatório, editor e cópia abrem janelas grandes: fecha o painel antes.
        case 'relatorio': cpFecharPainel(); visualizarComposicao(id); break;
        case 'imprimir': prepararExportacaoComposicao(id); break;
        case 'editar': cpFecharPainel(); editarComposicaoAnalitica(id); break;
        case 'copiar': cpFecharPainel(); criarCopiaComposicao(id); break;
        case 'comentar': prepararComentarioComposicao(id); break;
        case 'excluir': deletarComposicao(id, null); break;
        case 'atender': abrirModalAtenderComposicao(id, indice); break;
        case 'recusar': abrirModalRecusarComposicao(id, indice); break;
        case 'excluir-comentario': deletarItemHistoricoComposicao(id, indice); break;
    }
}

function cpTratarCliqueAcao(ev) {
    const alvo = ev.target.closest('[data-acao]');
    if (!alvo) return false;
    ev.stopPropagation();
    const indice = alvo.dataset.indice !== undefined ? Number(alvo.dataset.indice) : undefined;
    cpExecutarAcao(alvo.dataset.acao, Number(alvo.dataset.id), indice);
    return true;
}

document.addEventListener('DOMContentLoaded', () => {
    const pane = document.getElementById('pane-composicoes');
    if (!pane) return;

    pane.querySelectorAll('.cp-aba').forEach(b => b.addEventListener('click', () => cpSelecionarAba(b.dataset.aba)));

    const busca = document.getElementById('comp-search');
    busca?.addEventListener('input', debounce(() => {
        cpEstado.busca = busca.value.trim();
        cpEstado.pagina = 0;
        cpAtualizarContagens();
        cpCarregarPagina();
    }, 350));

    document.getElementById('cp-filtro-autor')?.addEventListener('change', (e) => {
        cpEstado.autor = e.target.value;
        cpEstado.pagina = 0;
        cpCarregarPagina();
    });
    document.getElementById('cp-filtro-pendentes')?.addEventListener('change', (e) => {
        cpEstado.pendentes = e.target.checked;
        cpEstado.pagina = 0;
        cpAtualizarContagens();
        cpCarregarPagina();
    });
    document.getElementById('btn-comp-clear')?.addEventListener('click', () => {
        cpEstado.busca = ''; cpEstado.autor = ''; cpEstado.pendentes = false; cpEstado.pagina = 0;
        if (busca) busca.value = '';
        const a = document.getElementById('cp-filtro-autor'); if (a) a.value = '';
        const p = document.getElementById('cp-filtro-pendentes'); if (p) p.checked = false;
        cpAtualizarContagens();
        cpCarregarPagina();
    });

    pane.querySelectorAll('th[data-ordem]').forEach(th => {
        const ordenar = () => {
            const atual = cpEstado.ordem || CP_ORDEM_PADRAO[cpEstado.aba];
            const col = th.dataset.ordem;
            // Valores e datas começam do maior; textos, do A.
            const primeiroAsc = !(col === 'custo_unitario' || col === 'created_at');
            cpEstado.ordem = { col, asc: atual.col === col ? !atual.asc : primeiroAsc };
            cpEstado.pagina = 0;
            cpCarregarPagina();
        };
        th.addEventListener('click', ordenar);
        th.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); ordenar(); } });
    });

    document.getElementById('cp-paginacao')?.addEventListener('click', (e) => {
        const b = e.target.closest('[data-pagina]');
        if (!b || b.disabled) return;
        cpEstado.pagina = Number(b.dataset.pagina);
        cpCarregarPagina();
        document.getElementById('cp-tabela')?.scrollIntoView({ block: 'start', behavior: 'smooth' });
    });

    const tbody = document.getElementById('cp-tbody');
    tbody?.addEventListener('click', (e) => {
        const fiscal = e.target.closest('.cp-fiscal');
        const voltar = e.target.closest('.cp-fiscal-voltar');
        if (fiscal || voltar) {
            const chave = fiscal ? fiscal.dataset.fiscal : '';
            if (chave.startsWith('nome:')) return; // sem e-mail não há como filtrar
            cpEstado.autor = chave;
            cpEstado.pagina = 0;
            const sel = document.getElementById('cp-filtro-autor'); if (sel) sel.value = chave;
            cpCarregarPagina();
            document.getElementById('cp-tabela')?.scrollIntoView({ block: 'nearest' });
            return;
        }
        const grupo = e.target.closest('.cp-autor-btn');
        if (grupo) {
            const chave = grupo.dataset.autor;
            if (cpEstado.recolhidos.has(chave)) cpEstado.recolhidos.delete(chave); else cpEstado.recolhidos.add(chave);
            cpRenderizarTabela();
            return;
        }
        if (cpTratarCliqueAcao(e)) return;
        if (e.target.closest('.dropdown')) return; // botão "⋯"
        const tr = e.target.closest('.cp-linha');
        if (tr) abrirPainelComposicao(Number(tr.dataset.id));
    });
    tbody?.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter' || !e.target.classList.contains('cp-linha')) return;
        abrirPainelComposicao(Number(e.target.dataset.id));
    });

    const painel = document.getElementById('painelComposicao');
    painel?.addEventListener('click', cpTratarCliqueAcao);
    painel?.addEventListener('hidden.bs.offcanvas', () => {
        cpEstado.painelId = null;
        document.querySelectorAll('#cp-tbody .cp-linha.selecionada').forEach(tr => tr.classList.remove('selecionada'));
    });
});
