/* Composições — editor em página própria (reformulação, fase 3 — 10/12/2026).

   Rotas (no endereço, para abrir em outra aba e sobreviver ao F5):
     #composicao/nova          nova composição em branco
     #composicao/editar/<id>   editar
     #composicao/copia/<id>    nova composição a partir de outra (SOP grava origem_sop_codigo)
   O editor é uma segunda visão dentro da aba Composições (#cp-editor), no lugar da lista.
   rotearEditorComposicao() é chamada no hashchange e por applyRoleToUI (core/auth.js), que
   roda no login e ao recarregar a página já logado.

   Itens: a busca fica dentro da página e usa a referência padrão escolhida (fonte, versão,
   encargos); cotação de mercado e "outra fonte" abrem a janela de busca (composicoes.js).
   Cálculo, grupos e avisos: ComposicoesMotor. Rascunho: localStorage, por rota. */

let currentCompositionItems = [];

const edEstado = {
    rota: null,             // { modo, id } aberta no editor
    original: null,         // linha do banco (editar/cópia)
    sujo: false,
    busca: { req: 0, resultados: [], ativo: -1 },
    versoesReq: 0,          // descarta listas de versões que chegam fora de ordem
    abrindo: null,          // rota sendo carregada (evita abrir a mesma duas vezes no boot)
    rascunhoTs: null,
    salvando: false
};

// cpNum e cpMoeda vêm de composicoes_lista.js (carregado antes).
const edHora = (ts) => new Date(ts).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });

/* ---------------------------------------------------------------- rotas */

function rotaEditorComposicao() {
    const m = String(location.hash || '').match(/^#composicao\/(nova|editar|copia)(?:\/(\d+))?$/);
    if (!m) return null;
    if (m[1] !== 'nova' && !m[2]) return null;
    return { modo: m[1], id: m[2] ? Number(m[2]) : null };
}

function navegarComposicao(hash) {
    if (hash) {
        if (location.hash === hash) rotearEditorComposicao({ forcar: true });
        else location.hash = hash;
    } else {
        // Volta para a lista sem deixar "#" no endereço (pushState não dispara hashchange).
        history.pushState('', document.title, location.pathname + location.search);
        rotearEditorComposicao();
    }
}

window.abrirCriadorComposicao = () => navegarComposicao('#composicao/nova');
window.editarComposicaoAnalitica = (id) => navegarComposicao(`#composicao/editar/${id}`);
window.criarCopiaComposicao = (id) => navegarComposicao(`#composicao/copia/${id}`);

function mostrarVistaComposicoes(qual) {
    document.getElementById('cp-vista-lista')?.classList.toggle('d-none', qual !== 'lista');
    document.getElementById('cp-editor')?.classList.toggle('d-none', qual !== 'editor');
}

async function rotearEditorComposicao({ forcar = false } = {}) {
    const rota = rotaEditorComposicao();
    const role = (sessionStorage.getItem('sop_role') || '').toLowerCase();
    const logado = !!sessionStorage.getItem('sop_user') && role && role !== 'guest' && role !== 'pending';

    if (!rota || !logado) {
        if (edEstado.rota) { salvarRascunhoAgora(); edEstado.rota = null; }
        mostrarVistaComposicoes('lista');
        return;
    }

    const mesma = edEstado.rota && edEstado.rota.modo === rota.modo && edEstado.rota.id === rota.id;
    if (mesma && !forcar && !document.getElementById('cp-editor')?.classList.contains('d-none')) return;
    // No F5 a rota é conferida aqui e no applyRoleToUI: a segunda chamada não busca de novo.
    const chave = `${rota.modo}:${rota.id}`;
    if (edEstado.abrindo === chave && !forcar) return;

    const pane = document.getElementById('pane-composicoes');
    if (pane && !pane.classList.contains('active') && typeof showPane === 'function') showPane('pane-composicoes');
    mostrarVistaComposicoes('editor');
    window.scrollTo({ top: 0 });

    if (rota.modo === 'nova') {
        prepararEditorComposicao('nova', null, rota);
        return;
    }
    edEstado.abrindo = chave;
    edCarregando(true);
    const { data, error } = await sbClient.from('composicoes_biblioteca').select('*').eq('id', rota.id).maybeSingle();
    edCarregando(false);
    edEstado.abrindo = null;
    if (rotaEditorComposicao()?.id !== rota.id) return; // a pessoa saiu durante o carregamento
    if (error || !data) {
        alert(error ? 'Erro ao carregar composição: ' + error.message : 'Composição não encontrada (pode ter sido excluída).');
        navegarComposicao('');
        return;
    }
    if (rota.modo === 'editar' && !canEditComposition(data)) {
        alert('Você não tem permissão para editar esta composição. Use "Criar cópia" para fazer uma sua.');
        navegarComposicao('');
        return;
    }
    prepararEditorComposicao(rota.modo, data, rota);
}

function edCarregando(sim) {
    const corpo = document.getElementById('cp-ed-grade');
    if (corpo) corpo.classList.toggle('cp-ed-carregando', sim);
}

/* ---------------------------------------------------------------- abrir e preencher */

function edCampos() {
    return {
        codigo: document.getElementById('comp-codigo').value,
        descricao: document.getElementById('comp-descricao').value,
        unidade: document.getElementById('comp-unidade').value,
        data_base: document.getElementById('comp-data').value,
        bdi: document.getElementById('comp-bdi').value,
        desconto: document.getElementById('comp-desconto').value,
        origem: document.getElementById('comp-origem-sop').value
    };
}

function edAplicarCampos(c) {
    document.getElementById('comp-codigo').value = c.codigo || '';
    document.getElementById('comp-descricao').value = c.descricao || '';
    document.getElementById('comp-unidade').value = c.unidade || '';
    document.getElementById('comp-data').value = c.data_base || '';
    document.getElementById('comp-bdi').value = c.bdi || '0,00';
    document.getElementById('comp-desconto').value = c.desconto || '0,00';
    document.getElementById('comp-origem-sop').value = c.origem || '';
}

// modo: 'nova' | 'editar' | 'copia'. Na cópia o id e o código ficam vazios (código é único
// na tabela) e, se a original for da SOP, o código dela vai para origem_sop_codigo.
function prepararEditorComposicao(modo, dados, rota) {
    edEstado.rota = rota || { modo, id: dados ? dados.id : null };
    edEstado.original = dados;
    edEstado.sujo = false;

    document.getElementById('edit-id-composicao').value = modo === 'editar' ? dados.id : '';
    document.getElementById('cp-ed-codigo-msg').textContent = '';
    document.getElementById('comp-codigo').classList.remove('is-invalid');

    let avisoOrigem = '';
    if (dados) {
        const ehSop = String(dados.usuario || '').toUpperCase() === 'SOP';
        const origem = modo === 'copia' ? (ehSop ? dados.codigo : dados.origem_sop_codigo) : dados.origem_sop_codigo;
        edAplicarCampos({
            codigo: modo === 'editar' ? dados.codigo : '',
            descricao: dados.descricao, unidade: dados.unidade, data_base: dados.data_base,
            bdi: dados.bdi, desconto: dados.desconto, origem: origem || ''
        });
        currentCompositionItems = (dados.itens || []).map(ComposicoesMotor.normalizarItem);
        if (modo === 'copia') avisoOrigem = `Cópia de <strong>${escapeHTML(dados.codigo || 'S/C')}</strong>${origem && origem !== dados.codigo ? `, baseada na SOP <strong>${escapeHTML(origem)}</strong>` : ''}${origem && origem === dados.codigo ? ' (fica registrada como origem)' : ''}. Informe um código novo.`;
        else if (dados.origem_sop_codigo) avisoOrigem = `Baseada na SOP <strong>${escapeHTML(dados.origem_sop_codigo)}</strong>.`;
        edSugerirReferencia(currentCompositionItems);
    } else {
        edAplicarCampos({});
        currentCompositionItems = [];
    }

    const titulos = {
        nova: 'Nova composição',
        editar: `Editar ${dados && dados.codigo ? dados.codigo : 'composição'}`,
        copia: 'Nova composição (cópia)'
    };
    document.getElementById('titulo-editor-composicao').textContent = titulos[modo] || titulos.nova;
    const versao = document.getElementById('cp-ed-versao-atual');
    if (versao) versao.textContent = modo === 'editar' ? `${dados.versao_atual || 'V1'} · ao salvar vira V${(parseInt(String(dados.versao_atual || '').replace(/\D/g, ''), 10) || 1) + 1}` : '';

    const elOrigem = document.getElementById('aviso-origem-composicao');
    elOrigem.innerHTML = avisoOrigem ? `<i class="bi bi-link-45deg me-1"></i>${avisoOrigem}` : '';
    elOrigem.classList.toggle('d-none', !avisoOrigem);

    edLimparBusca();
    renderizarItensComposicao();
    atualizarCalculosComposicao();
    edAtualizarEstado();
    edOferecerRascunho();

    // Editar: vai direto à busca de itens. Nova/cópia: começa pelo código.
    setTimeout(() => document.getElementById(modo === 'editar' ? 'cp-ed-busca' : 'comp-codigo')?.focus(), 50);
}

/* ---------------------------------------------------------------- referência padrão da busca */

async function edCarregarVersoes(fonte, preferida) {
    const req = ++edEstado.versoesReq;
    const sel = document.getElementById('cp-ed-versao');
    const enc = document.getElementById('cp-ed-encargos');
    sel.innerHTML = '<option value="">Carregando…</option>';
    sel.disabled = true;
    if (fonte === 'ORSE') { enc.value = 'Onerada'; enc.disabled = true; } else enc.disabled = false;

    let opcoes = [];
    try {
        if (fonte === 'SEINFRA') {
            const { data } = await sbClient.from('referencia_carregada').select('referencia_label')
                .eq('fonte', 'SEINFRA').order('referencia_ord', { ascending: false });
            opcoes = (data || []).map(r => ({ valor: r.referencia_label, rotulo: '0' + r.referencia_label }));
        } else {
            const tabela = fonte === 'SINAPI' ? 'sinapi_itens' : 'orse_itens';
            const meses = ['JAN', 'FEV', 'MAR', 'ABR', 'MAI', 'JUN', 'JUL', 'AGO', 'SET', 'OUT', 'NOV', 'DEZ'];
            opcoes = (await obterMesesDisponiveis(tabela)).map(r => {
                const v = `${meses[r.mes - 1]}/${r.ano}`;
                return { valor: v, rotulo: v };
            });
        }
    } catch (e) { console.error('[Editor] versões', e); }
    if (req !== edEstado.versoesReq) return; // outra fonte foi escolhida enquanto carregava

    sel.innerHTML = opcoes.length
        ? opcoes.map(o => `<option value="${escapeHTML(o.valor)}">${escapeHTML(o.rotulo)}</option>`).join('')
        : '<option value="">Sem versões carregadas</option>';
    if (preferida && opcoes.some(o => o.valor === preferida)) sel.value = preferida;
    sel.disabled = !opcoes.length;
}

// Ao editar ou copiar, a busca já começa na fonte/versão/encargos mais usados nos itens.
function edSugerirReferencia(itens) {
    const tabelados = itens.filter(i => ['SEINFRA', 'SINAPI', 'ORSE'].includes(String(i.fonte).toUpperCase()));
    if (!tabelados.length) return;
    const conta = {};
    tabelados.forEach(i => { const k = `${i.fonte}|${i.versao}`; conta[k] = (conta[k] || 0) + 1; });
    const [fonte, versao] = Object.keys(conta).sort((a, b) => conta[b] - conta[a])[0].split('|');
    const deson = tabelados.filter(i => /deson/i.test(i.referencia)).length;
    document.getElementById('cp-ed-fonte').value = fonte;
    document.getElementById('cp-ed-encargos').value = deson * 2 >= tabelados.length ? 'Desonerada' : 'Onerada';
    edCarregarVersoes(fonte, versao);
}

/* ---------------------------------------------------------------- busca de insumos na página */

function edLimparBusca() {
    const input = document.getElementById('cp-ed-busca');
    if (input) input.value = '';
    edFecharResultados();
}

function edFecharResultados() {
    const box = document.getElementById('cp-ed-resultados');
    if (box) { box.innerHTML = ''; box.classList.add('d-none'); }
    document.getElementById('cp-ed-busca')?.setAttribute('aria-expanded', 'false');
    edEstado.busca.resultados = [];
    edEstado.busca.ativo = -1;
}

function edJaIncluido(fonte, codigo) {
    return currentCompositionItems.some(i => i.fonte === fonte && i.codigo === codigo);
}

async function edBuscar() {
    const termo = document.getElementById('cp-ed-busca').value.trim();
    const box = document.getElementById('cp-ed-resultados');
    if (termo.length < 2) { edFecharResultados(); return; }
    // Sem versão (lista ainda carregando ou vazia) a busca misturaria preços de todas as datas.
    if (!document.getElementById('cp-ed-versao').value) {
        box.classList.remove('d-none');
        box.innerHTML = '<div class="cp-ed-res-info">Escolha a versão da tabela para buscar.</div>';
        return;
    }

    const ref = {
        fonte: document.getElementById('cp-ed-fonte').value,
        versao: document.getElementById('cp-ed-versao').value,
        referencia: document.getElementById('cp-ed-encargos').value
    };
    const req = ++edEstado.busca.req;
    box.classList.remove('d-none');
    document.getElementById('cp-ed-busca').setAttribute('aria-expanded', 'true');
    box.innerHTML = '<div class="cp-ed-res-info"><span class="spinner-border spinner-border-sm me-2"></span>Buscando…</div>';

    let linhas;
    try {
        linhas = await buscarInsumosReferencia({ ...ref, termo, limite: 30 });
    } catch (err) {
        if (req !== edEstado.busca.req) return;
        box.innerHTML = `<div class="cp-ed-res-info text-danger">Erro na busca: ${escapeHTML(err.message)}</div>`;
        return;
    }
    if (req !== edEstado.busca.req) return;

    edEstado.busca.resultados = linhas.map(r => itemDeReferencia(r, ref));
    edEstado.busca.ativo = linhas.length ? 0 : -1;
    if (!linhas.length) {
        box.innerHTML = `<div class="cp-ed-res-info">Nada com "${escapeHTML(termo)}" em ${escapeHTML(ref.fonte)} ${escapeHTML(ref.versao)}${ref.fonte !== 'ORSE' ? ' ' + escapeHTML(ref.referencia.toLowerCase()) : ''}. Confira a versão ou use <strong>Cotação de mercado</strong>.</div>`;
        return;
    }
    edRenderizarResultados();
}

function edRenderizarResultados() {
    const box = document.getElementById('cp-ed-resultados');
    const { resultados, ativo } = edEstado.busca;
    box.innerHTML = resultados.map((it, i) => {
        const ja = edJaIncluido(it.fonte, it.codigo);
        return `
            <button type="button" class="cp-ed-res${i === ativo ? ' ativo' : ''}${ja ? ' incluido' : ''}" role="option" data-i="${i}" aria-selected="${i === ativo}">
                <span class="cp-ed-res-cod">${escapeHTML(it.codigo)}</span>
                <span class="cp-ed-res-desc">${escapeHTML(it.descricao)}${ja ? ' <em>já incluído</em>' : ''}</span>
                <span class="cp-ed-res-un">${escapeHTML(it.unidade)}</span>
                <span class="cp-ed-res-preco">${cpNum(it.preco)}</span>
            </button>`;
    }).join('') + `<div class="cp-ed-res-rodape">↑↓ para escolher · Enter para incluir · Esc para fechar</div>`;
    box.querySelector('.cp-ed-res.ativo')?.scrollIntoView({ block: 'nearest' });
}

function edIncluirResultado(i) {
    const item = edEstado.busca.resultados[i];
    if (!item) return;
    if (adicionarItemComposicao({ ...item })) {
        edLimparBusca();
        // Coeficiente da linha nova já selecionado: digita e Enter volta para a busca.
        setTimeout(() => {
            const idx = currentCompositionItems.length - 1;
            const input = document.querySelector(`#tbody-itens-composicao input[data-indice="${idx}"]`);
            if (input) { input.focus(); input.select(); }
        }, 0);
    }
}

/* ---------------------------------------------------------------- itens */

function edAviso(msg) {
    const el = document.getElementById('cp-ed-aviso');
    if (!el) { alert(msg); return; }
    el.textContent = msg;
    el.classList.add('visivel');
    clearTimeout(edAviso._t);
    edAviso._t = setTimeout(() => el.classList.remove('visivel'), 3500);
}

// Usada pela busca da página e pela janela (mercado/outras). Retorna false se já existia.
function adicionarItemComposicao(item) {
    const existe = currentCompositionItems.find(i => {
        // Cotação de mercado e "Outras" não têm código próprio (todos usam 'COTAÇÃO'/'MANUAL'):
        // a duplicidade é pela descrição.
        if (item.fonte === 'MERCADO' || item.fonte === 'OUTRAS') return i.fonte === item.fonte && i.descricao === item.descricao;
        return i.codigo === item.codigo && i.fonte === item.fonte;
    });
    if (existe) { edAviso('Este item já está na composição.'); return false; }

    // Grupo escolhido pelo usuário em "Incluir como" (ao lado da busca); troca depois na
    // etiqueta da coluna Grupo. As tabelas não trazem a categoria, então não há adivinhação.
    if (!item.grupo) item.grupo = edGrupoInclusao();
    currentCompositionItems.push(ComposicoesMotor.normalizarItem(item));
    edAlterou();
    renderizarItensComposicao();
    atualizarCalculosComposicao();
    return true;
}

function removerItemComposicao(index) {
    currentCompositionItems.splice(index, 1);
    edAlterou();
    renderizarItensComposicao();
    atualizarCalculosComposicao();
}

const ED_GRUPO_CURTO = { MAO_DE_OBRA: 'Mão de obra', MATERIAL: 'Material', EQUIPAMENTOS: 'Equipamento', SERVICO: 'Serviço', ENCARGOS: 'Encargos' };
const ED_GRUPO_CHAVE = 'gecope.composicoes.grupoInclusao';

function edGrupoInclusao() {
    const v = document.getElementById('cp-ed-grupo')?.value;
    return ComposicoesMotor.GRUPOS_EDITAVEIS.includes(v) ? v : 'MATERIAL';
}

// "Incluir como" lembra a última escolha e pinta o seletor com a cor do grupo.
function edPrepararGrupoInclusao() {
    const sel = document.getElementById('cp-ed-grupo');
    if (!sel || sel.dataset.pronto) return;
    sel.dataset.pronto = '1';
    const salvo = localStorage.getItem(ED_GRUPO_CHAVE);
    if (ComposicoesMotor.GRUPOS_EDITAVEIS.includes(salvo)) sel.value = salvo;
    const alvo = sel.closest('.cp-ed-seg') || sel;
    const pintar = () => {
        ComposicoesMotor.GRUPOS_EDITAVEIS.forEach(g => alvo.classList.remove('cp-g-' + g));
        alvo.classList.add('cp-g-' + sel.value);
    };
    sel.addEventListener('change', () => { localStorage.setItem(ED_GRUPO_CHAVE, sel.value); pintar(); });
    pintar();
}

// Etiqueta do grupo na linha: mostra o grupo e abre a lista para trocar.
function edEtiquetaGrupo(item, indice) {
    const g = item.grupo;
    return `
        <div class="dropdown">
            <button type="button" class="cp-ed-etq cp-g-${g}" data-bs-toggle="dropdown" data-bs-popper-config='{"strategy":"fixed"}' aria-expanded="false" aria-label="Grupo: ${escapeHTML(ED_GRUPO_CURTO[g] || g)}. Trocar grupo">
                <i class="cp-ed-ponto"></i>${escapeHTML(ED_GRUPO_CURTO[g] || g)}<i class="bi bi-chevron-down"></i>
            </button>
            <ul class="dropdown-menu shadow-sm cp-ed-etq-menu">
                ${ComposicoesMotor.GRUPOS_EDITAVEIS.map(op => `
                <li><button type="button" class="dropdown-item cp-g-${op}${op === g ? ' active' : ''}" ${op === g ? 'aria-current="true"' : ''} onclick="alterarGrupoItem(${indice}, '${op}')">
                    <i class="cp-ed-ponto"></i>${escapeHTML(ED_GRUPO_CURTO[op])}${op === g ? '<i class="bi bi-check2 ms-auto"></i>' : ''}
                </button></li>`).join('')}
            </ul>
        </div>`;
}

/* ---------------------------------------------------------------- menus da barra de busca */
// Os <select> da barra continuam guardando o valor (o resto do código lê .value e ouve
// 'change'), mas a lista nativa — pequena e sem estilo — é trocada por um menu próprio.
const ED_SEG_DICAS = {
    'cp-ed-fonte': { SEINFRA: 'Tabela de custos do Ceará', SINAPI: 'Referência nacional (Caixa/IBGE)', ORSE: 'Orçamentos de Sergipe' },
    'cp-ed-encargos': { Desonerada: 'Sem contribuição previdenciária patronal', Onerada: 'Com contribuição previdenciária patronal' }
};
const ED_SEG_TITULOS = {
    'cp-ed-grupo': 'Grupo do próximo item',
    'cp-ed-fonte': 'Tabela de referência',
    'cp-ed-versao': 'Versão da tabela',
    'cp-ed-encargos': 'Encargos sociais'
};

function edFecharMenuSeg() {
    document.querySelectorAll('#cp-editor .cp-ed-seg-menu').forEach(m => m.remove());
    document.querySelectorAll('#cp-editor .cp-ed-seg.aberto').forEach(s => s.classList.remove('aberto'));
}

function edAbrirMenuSeg(seg) {
    const sel = seg.querySelector('select');
    if (!sel || sel.disabled) return;
    const jaAberto = seg.classList.contains('aberto');
    edFecharMenuSeg();
    if (jaAberto) return;

    const dicas = ED_SEG_DICAS[sel.id] || {};
    const opcoes = [...sel.options].filter(o => o.value !== '');
    const menu = document.createElement('div');
    menu.className = 'cp-ed-seg-menu';
    menu.setAttribute('role', 'listbox');
    menu.innerHTML = `<div class="cp-ed-seg-menu-tit">${escapeHTML(ED_SEG_TITULOS[sel.id] || '')}</div>` +
        (opcoes.length ? opcoes.map((o, i) => {
            const marcado = o.value === sel.value;
            const ponto = sel.id === 'cp-ed-grupo' ? `<i class="cp-ed-ponto cp-g-${escapeHTML(o.value)}"></i>` : '';
            const dica = dicas[o.value] || (sel.id === 'cp-ed-versao' && i === 0 ? 'mais recente' : '');
            return `<button type="button" role="option" class="cp-ed-seg-op${marcado ? ' marcado' : ''}" aria-selected="${marcado}" data-valor="${escapeHTML(o.value)}">
                ${ponto}<span class="cp-ed-seg-op-txt"><b>${escapeHTML(o.text)}</b>${dica ? `<small>${escapeHTML(dica)}</small>` : ''}</span>
                ${marcado ? '<i class="bi bi-check2"></i>' : ''}
            </button>`;
        }).join('') : '<div class="cp-ed-seg-vazio">Nenhuma opção disponível.</div>');
    seg.appendChild(menu);
    seg.classList.add('aberto');

    menu.addEventListener('mousedown', e => e.preventDefault());
    menu.addEventListener('click', (e) => {
        const op = e.target.closest('.cp-ed-seg-op');
        if (!op) return;
        e.preventDefault();
        e.stopPropagation();
        if (sel.value !== op.dataset.valor) {
            sel.value = op.dataset.valor;
            sel.dispatchEvent(new Event('change', { bubbles: true }));
        }
        edFecharMenuSeg();
        sel.focus();
    });
    menu.addEventListener('keydown', (e) => {
        const ops = [...menu.querySelectorAll('.cp-ed-seg-op')];
        const i = ops.indexOf(document.activeElement);
        if (e.key === 'ArrowDown') { e.preventDefault(); ops[Math.min(i + 1, ops.length - 1)]?.focus(); }
        else if (e.key === 'ArrowUp') { e.preventDefault(); ops[Math.max(i - 1, 0)]?.focus(); }
        else if (e.key === 'Escape' || e.key === 'Tab') { if (e.key === 'Escape') e.preventDefault(); edFecharMenuSeg(); sel.focus(); }
    });
    (menu.querySelector('.cp-ed-seg-op.marcado') || menu.querySelector('.cp-ed-seg-op'))?.focus({ preventScroll: true });
    menu.querySelector('.cp-ed-seg-op.marcado')?.scrollIntoView({ block: 'nearest' });
}

function edPrepararMenusSeg() {
    document.querySelectorAll('#cp-editor .cp-ed-seg').forEach(seg => {
        const sel = seg.querySelector('select');
        if (!sel) return;
        // Impede a lista nativa e abre o menu próprio (clique em qualquer parte do campo).
        seg.addEventListener('mousedown', (e) => {
            if (e.target.closest('.cp-ed-seg-menu')) return;
            e.preventDefault();
            if (!sel.disabled) sel.focus();
            edAbrirMenuSeg(seg);
        });
        seg.addEventListener('click', (e) => { if (!e.target.closest('.cp-ed-seg-menu')) e.preventDefault(); });
        sel.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' || e.key === ' ' || (e.altKey && e.key === 'ArrowDown') || e.key === 'F4') {
                e.preventDefault();
                edAbrirMenuSeg(seg);
            }
        });
    });
    document.addEventListener('mousedown', (e) => { if (!e.target.closest('#cp-editor .cp-ed-seg')) edFecharMenuSeg(); });
}

function alterarGrupoItem(index, grupo) {
    if (!currentCompositionItems[index]) return;
    currentCompositionItems[index].grupo = grupo;
    edAlterou();
    renderizarItensComposicao();
    atualizarCalculosComposicao();
}

// Sobe/desce dentro do grupo (a tabela é exibida por grupo, na ordem do array).
function moverItemComposicao(index, direcao) {
    const grupo = currentCompositionItems[index]?.grupo;
    let alvo = index + direcao;
    while (alvo >= 0 && alvo < currentCompositionItems.length && currentCompositionItems[alvo].grupo !== grupo) alvo += direcao;
    if (alvo < 0 || alvo >= currentCompositionItems.length) return;
    const [it] = currentCompositionItems.splice(index, 1);
    currentCompositionItems.splice(alvo, 0, it);
    edAlterou();
    renderizarItensComposicao();
    document.querySelector(`#tbody-itens-composicao [data-mover="${direcao}"][data-indice="${alvo}"]`)?.focus();
}

const edPct = (v, base) => base > 0 ? cpNum((v / base) * 100, 1) + '%' : '';

// Menu "⋯" da linha: ordem dentro do grupo e troca de grupo (antes era um select por linha,
// que cortava o texto e roubava espaço do coeficiente).
function edMenuItem(item, indice, pos, nGrupo) {
    const acao = (attrs, icone, texto, desab = false) =>
        `<li><button type="button" class="dropdown-item" ${attrs} ${desab ? 'disabled' : ''}><i class="bi ${icone} me-2"></i>${texto}</button></li>`;
    return `
        <div class="dropdown">
            <button type="button" class="cp-ed-ico" data-bs-toggle="dropdown" data-bs-popper-config='{"strategy":"fixed"}' aria-expanded="false" title="Mais ações" aria-label="Mais ações do item"><i class="bi bi-three-dots-vertical"></i></button>
            <ul class="dropdown-menu dropdown-menu-end shadow-sm">
                ${acao(`data-mover="-1" data-indice="${indice}" onclick="moverItemComposicao(${indice}, -1)"`, 'bi-arrow-up', 'Subir', pos === 0)}
                ${acao(`data-mover="1" data-indice="${indice}" onclick="moverItemComposicao(${indice}, 1)"`, 'bi-arrow-down', 'Descer', pos === nGrupo - 1)}
            </ul>
        </div>`;
}

function renderizarItensComposicao() {
    const tbody = document.getElementById('tbody-itens-composicao');
    const n = document.getElementById('cp-ed-n-itens');
    edPrepararGrupoInclusao();
    if (n) n.textContent = currentCompositionItems.length ? `${currentCompositionItems.length} ${currentCompositionItems.length === 1 ? 'item' : 'itens'}` : '';
    if (!currentCompositionItems.length) {
        tbody.innerHTML = '<tr><td colspan="7" class="cp-ed-vazio"><i class="bi bi-search"></i>Nenhum item ainda. Use a busca acima para incluir insumos e composições auxiliares.</td></tr>';
        return;
    }

    const calc = ComposicoesMotor.calcularTotais(currentCompositionItems, 0, 0);
    const alertasPorItem = new Set(ComposicoesMotor.verificarConsistencia(currentCompositionItems)
        .filter(a => a.indice !== undefined).map(a => a.indice));
    let html = '';

    calc.grupos.forEach(grupo => {
        const nG = grupo.linhas.length;
        html += `
            <tr class="cp-ed-grupo cp-g-${grupo.chave}">
                <td colspan="5"><i class="cp-ed-ponto"></i>${escapeHTML(grupo.rotulo)}<span class="cp-ed-grupo-n">${nG} ${nG === 1 ? 'item' : 'itens'}</span></td>
                <td class="cp-ed-col-num"><span class="cp-ed-grupo-pct" id="pct-grupo-${grupo.chave}">${edPct(grupo.subtotal, calc.custoDireto)}</span><span id="subtotal-grupo-${grupo.chave}">${cpNum(grupo.subtotal)}</span></td>
                <td></td>
            </tr>`;
        grupo.linhas.forEach(({ item, indice, total }, pos) => {
            const tabelado = item.fonte !== 'MERCADO' && item.fonte !== 'OUTRAS';
            html += `
                <tr class="${alertasPorItem.has(indice) ? 'cp-ed-linha-alerta' : ''}">
                    <td class="cp-ed-col-item">
                        <span class="cp-ed-desc" title="${escapeHTML(item.descricao)}">${escapeHTML(item.descricao)}</span>
                        <span class="cp-ed-fonte">${tabelado && item.codigo ? `<b>${escapeHTML(item.codigo)}</b> · ` : ''}${escapeHTML(ComposicoesMotor.rotuloOrigem(item))}</span>
                    </td>
                    <td class="cp-ed-col-grupo">${edEtiquetaGrupo(item, indice)}</td>
                    <td class="cp-ed-col-un">${escapeHTML(item.unidade)}</td>
                    <td class="cp-ed-col-coef">
                        <input type="number" class="form-control form-control-sm" value="${item.coeficiente}" step="any" min="0"
                            data-indice="${indice}" aria-label="Coeficiente de ${escapeHTML(item.descricao)}"
                            onchange="atualizarCoeficiente(${indice}, this.value)"
                            onkeydown="if(event.key==='Enter'){event.preventDefault();this.blur();document.getElementById('cp-ed-busca').focus();}">
                    </td>
                    <td class="cp-ed-col-num">${cpNum(item.preco)}</td>
                    <td class="cp-ed-col-num cp-ed-col-total" id="total-linha-${indice}">${cpNum(total)}</td>
                    <td class="cp-ed-col-acoes">
                        ${edMenuItem(item, indice, pos, nG)}
                        <button type="button" class="cp-ed-ico cp-ed-ico-perigo" title="Remover item" aria-label="Remover item" onclick="removerItemComposicao(${indice})"><i class="bi bi-trash"></i></button>
                    </td>
                </tr>`;
        });
    });
    tbody.innerHTML = html;
}

// Atualiza só a linha, o subtotal e o resumo: re-renderizar tiraria o foco do campo seguinte.
function atualizarCoeficiente(index, valor) {
    const val = parseFloat(String(valor).replace(',', '.'));
    if (isNaN(val) || val < 0 || !currentCompositionItems[index]) return;
    currentCompositionItems[index].coeficiente = val;
    edAlterou();
    const calc = ComposicoesMotor.calcularTotais(currentCompositionItems, 0, 0);
    calc.grupos.forEach(g => {
        const sub = document.getElementById(`subtotal-grupo-${g.chave}`);
        if (sub) sub.textContent = cpNum(g.subtotal);
        const pct = document.getElementById(`pct-grupo-${g.chave}`);
        if (pct) pct.textContent = edPct(g.subtotal, calc.custoDireto);
        const linha = g.linhas.find(l => l.indice === index);
        if (linha) document.getElementById(`total-linha-${index}`).textContent = cpNum(linha.total);
    });
    // Linha com aviso (ex.: coeficiente zero) muda de destaque.
    const alertas = new Set(ComposicoesMotor.verificarConsistencia(currentCompositionItems).filter(a => a.indice !== undefined).map(a => a.indice));
    const tr = document.querySelector(`#tbody-itens-composicao input[data-indice="${index}"]`)?.closest('tr');
    if (tr) tr.classList.toggle('cp-ed-linha-alerta', alertas.has(index));
    atualizarCalculosComposicao();
}

function atualizarCalculosComposicao() {
    const calc = ComposicoesMotor.calcularTotais(currentCompositionItems,
        document.getElementById('comp-bdi')?.value, document.getElementById('comp-desconto')?.value);
    const sub = (k) => (calc.grupos.find(g => g.chave === k) || { subtotal: 0 }).subtotal;
    const escrever = (id, v) => {
        const el = document.getElementById(id);
        if (!el) return;
        el.textContent = cpMoeda(v);
        el.parentElement.classList.toggle('cp-ed-zero', !v);
    };
    escrever('total-mao-de-obra', sub('MAO_DE_OBRA'));
    escrever('total-material', sub('MATERIAL'));
    escrever('total-equipamentos', sub('EQUIPAMENTOS'));
    escrever('total-servico', sub('SERVICO'));
    escrever('total-encargos', sub('ENCARGOS'));
    document.getElementById('cp-ed-linha-encargos')?.classList.toggle('d-none', !sub('ENCARGOS'));
    const part = document.getElementById('cp-ed-part');
    if (part) part.innerHTML = cpHtmlParticipacao(calc);
    ['total-direto', 'total-bdi', 'total-desconto', 'total-geral'].forEach((id, i) =>
        escrever(id, [calc.custoDireto, calc.valorBDI, calc.valorDesconto, calc.custoUnitario][i]));

    const el = document.getElementById('alertas-consistencia-composicao');
    if (el) {
        const alertas = ComposicoesMotor.verificarConsistencia(currentCompositionItems);
        el.innerHTML = alertas.length
            ? `<h3>Conferir</h3>` + alertas.map(a => `<div class="cp-ed-alerta"><i class="bi bi-exclamation-triangle"></i><span>${escapeHTML(a.mensagem)}</span></div>`).join('')
            : '';
        el.classList.toggle('d-none', !alertas.length);
    }
}

/* ---------------------------------------------------------------- rascunho */

function edChaveRascunho(rota = edEstado.rota) {
    return rota ? `gecope.composicao.rascunho.${rota.modo}.${rota.id || 'nova'}` : null;
}

function salvarRascunhoAgora() {
    const chave = edChaveRascunho();
    if (!chave || !edEstado.sujo) return;
    try {
        localStorage.setItem(chave, JSON.stringify({ ts: Date.now(), campos: edCampos(), itens: currentCompositionItems }));
        edEstado.rascunhoTs = Date.now();
        edAtualizarEstado();
    } catch (e) { console.warn('[Editor] rascunho não salvo', e); }
}
const salvarRascunho = debounce(salvarRascunhoAgora, 800);

function apagarRascunho(rota) {
    const chave = edChaveRascunho(rota);
    if (chave) localStorage.removeItem(chave);
}

function edAlterou() {
    edEstado.sujo = true;
    edAtualizarEstado();
    salvarRascunho();
}

function edAtualizarEstado() {
    const el = document.getElementById('cp-ed-estado');
    if (!el) return;
    if (!edEstado.sujo) el.textContent = edEstado.rota && edEstado.rota.modo === 'editar' ? 'Sem alterações' : '';
    else el.textContent = edEstado.rascunhoTs ? `Não salvo · rascunho guardado às ${edHora(edEstado.rascunhoTs)}` : 'Não salvo';
    document.getElementById('cp-ed-descartar')?.classList.toggle('d-none', !edEstado.sujo);
}

function edOferecerRascunho() {
    const box = document.getElementById('cp-ed-rascunho');
    edEstado.rascunhoTs = null;
    let r = null;
    try { r = JSON.parse(localStorage.getItem(edChaveRascunho()) || 'null'); } catch (e) { r = null; }
    if (!r || !Array.isArray(r.itens)) { box.classList.add('d-none'); return; }
    box.innerHTML = `
        <i class="bi bi-clock-history"></i>
        <span>Há alterações não salvas desta composição de ${new Date(r.ts).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}, guardadas neste navegador.</span>
        <button type="button" class="btn btn-sm btn-primary" id="cp-ed-recuperar">Recuperar</button>
        <button type="button" class="btn btn-sm btn-outline-secondary" id="cp-ed-ignorar">Descartar</button>`;
    box.classList.remove('d-none');
    document.getElementById('cp-ed-recuperar').onclick = () => {
        edAplicarCampos(r.campos || {});
        currentCompositionItems = r.itens.map(ComposicoesMotor.normalizarItem);
        box.classList.add('d-none');
        edEstado.sujo = true;
        edEstado.rascunhoTs = r.ts;
        renderizarItensComposicao();
        atualizarCalculosComposicao();
        edAtualizarEstado();
    };
    document.getElementById('cp-ed-ignorar').onclick = () => {
        apagarRascunho();
        box.classList.add('d-none');
    };
}

/* ---------------------------------------------------------------- salvar */

async function resolverNomeUsuarioComposicao() {
    let userEmail = sessionStorage.getItem('sop_user') || 'SISTEMA';
    let userName = sessionStorage.getItem('sop_user_name');
    if (userEmail !== 'SISTEMA' && !userEmail.includes('@')) userEmail = `${userEmail.replace(/\s+/g, '')}@gecope.app`;

    if (!userName || /^\d+$/.test(userName)) {
        const { data: u } = await sbClient.from('app_users').select('full_name, nome, sobrenome').eq('email', userEmail).maybeSingle();
        if (u) {
            if (u.full_name && !/^\d+$/.test(u.full_name)) userName = u.full_name;
            else if (u.nome) userName = (u.nome + (u.sobrenome ? ' ' + u.sobrenome : '')).toUpperCase();
            if (userName) sessionStorage.setItem('sop_user_name', userName);
        }
    }
    if ((!userName || /^\d+$/.test(userName)) && userEmail !== 'SISTEMA') {
        const login = sessionStorage.getItem('sop_user');
        userName = (login && !login.includes('@') && !/^\d+$/.test(login)) ? login.toUpperCase() : userEmail.split('@')[0].replace(/\./g, ' ').toUpperCase();
    }
    if (/^\d+$/.test(userName)) userName = 'USUÁRIO ' + userName;
    return { userName, userEmail };
}

// Código é UNIQUE na tabela inteira (inclui as ~2.800 da SOP).
async function edConferirCodigo() {
    const input = document.getElementById('comp-codigo');
    const msg = document.getElementById('cp-ed-codigo-msg');
    const codigo = input.value.trim();
    if (!codigo) { input.classList.remove('is-invalid'); msg.textContent = ''; return true; }
    const id = document.getElementById('edit-id-composicao').value;
    const { data, error } = await sbClient.from('composicoes_biblioteca').select('id').eq('codigo', codigo).limit(1);
    if (error) return true; // o banco recusa na gravação, se for o caso
    const emUso = data && data.length && String(data[0].id) !== String(id);
    input.classList.toggle('is-invalid', !!emUso);
    msg.textContent = emUso ? `O código "${codigo}" já existe. Escolha outro.` : '';
    return !emUso;
}

async function salvarComposicaoAnalitica() {
    if (edEstado.salvando) return;
    const form = document.getElementById('formComposicaoAnalitica');
    if (!form.checkValidity()) { form.reportValidity(); return; }
    if (!currentCompositionItems.length) { edAviso('Inclua pelo menos um item.'); document.getElementById('cp-ed-busca').focus(); return; }

    const alertas = ComposicoesMotor.verificarConsistencia(currentCompositionItems);
    if (alertas.length && !confirm(`Há ${alertas.length} aviso(s) para conferir:\n\n• ${alertas.map(a => a.mensagem).join('\n• ')}\n\nSalvar mesmo assim?`)) return;

    const btn = document.getElementById('btn-salvar-comp-analitica');
    const textoOriginal = btn.innerHTML;
    edEstado.salvando = true;
    btn.disabled = true;
    btn.innerHTML = '<span class="spinner-border spinner-border-sm me-1"></span>Salvando…';

    try {
        if (!(await edConferirCodigo())) throw new Error('Esse código já existe. Escolha outro.');
        const { userName, userEmail } = await resolverNomeUsuarioComposicao();
        const campos = edCampos();
        const descricao = campos.descricao.trim().toUpperCase();
        const agora = new Date().toISOString();
        const idEdicao = document.getElementById('edit-id-composicao').value;

        const payload = {
            descricao,
            codigo: campos.codigo.trim(),
            unidade: campos.unidade.trim().toUpperCase(),
            data_base: campos.data_base || '',
            bdi: campos.bdi || '0,00',
            desconto: campos.desconto || '0,00',
            itens: currentCompositionItems.map(ComposicoesMotor.normalizarItem)
            // custo_unitario é calculado pelo trigger trg_composicoes_calcular_custo.
        };

        let idSalvo;
        if (idEdicao) {
            // Edição não mexe em dono (usuario/subcategoria/criador_*) nem na origem: um admin que
            // corrige a composição de outra pessoa não a "rouba". Cada gravação vira uma versão
            // nova, com cópia do estado anterior no histórico.
            const { data: atual, error: eAtual } = await sbClient.from('composicoes_biblioteca')
                .select('historico_versoes,versao_atual,itens,bdi,desconto,unidade,descricao,data_base').eq('id', idEdicao).single();
            if (eAtual) throw eAtual;
            const n = (parseInt(String(atual.versao_atual || '').replace(/\D/g, ''), 10) || 1) + 1;
            payload.versao_atual = `V${n}`;
            payload.historico_versoes = (atual.historico_versoes || []).concat([{
                versao: `V${n}`, data: agora, descricao: 'Alteração no editor', autor: userName || userEmail,
                anterior: { versao: atual.versao_atual || 'V1', descricao: atual.descricao, unidade: atual.unidade, data_base: atual.data_base, bdi: atual.bdi, desconto: atual.desconto, itens: atual.itens || [] }
            }]);
            // .select('id'): o RLS de UPDATE nega sem erro (0 linhas) quando não é permitido.
            const res = await sbClient.from('composicoes_biblioteca').update(payload).eq('id', idEdicao).select('id');
            if (res.error) throw res.error;
            if (!res.data || !res.data.length) throw new Error('Nada foi alterado: você não tem permissão para editar esta composição.');
            idSalvo = Number(idEdicao);
        } else {
            // composicoes_insert exige criador_email = e-mail do JWT (sql/fix_composicoes_criador_email.sql).
            const criadorEmail = await obterEmailSessao();
            if (!criadorEmail.includes('@')) throw new Error('Sessão expirada. Saia e entre de novo no sistema.');
            Object.assign(payload, {
                usuario: (userName || 'OUTROS').toUpperCase(),
                subcategoria: 'COMPOSIÇÕES PRÓPRIAS',
                fonte: 'PRÓPRIA',
                status: 'Disponível',
                criador_email: criadorEmail,
                criador_nome: userName || null,
                criador_role: sessionStorage.getItem('sop_role') || null,
                origem_sop_codigo: campos.origem.trim() || null,
                versao_atual: 'V1',
                historico_versoes: [{
                    versao: 'V1', data: agora, autor: userName || userEmail,
                    descricao: campos.origem ? `Criada a partir da SOP ${campos.origem}` : (edEstado.rota?.modo === 'copia' ? `Cópia de ${edEstado.original?.codigo || ''}` : 'Criação no editor')
                }]
            });
            const res = await sbClient.from('composicoes_biblioteca').insert([payload]).select('id');
            if (res.error) throw res.error;
            idSalvo = res.data && res.data[0] && res.data[0].id;
        }

        registrarAtividade('COMPOSICAO', `${idEdicao ? 'editou' : 'criou'} a composição: ${payload.codigo} - ${descricao}`, '', descricao);
        apagarRascunho();
        edEstado.sujo = false;
        edEstado.rota = null;
        navegarComposicao('');
        await carregarComposicoes({ forceRefresh: true });
        if (idSalvo) abrirPainelComposicao(idSalvo);
    } catch (error) {
        console.error(error);
        alert('Erro ao salvar: ' + mensagemErroComposicao(error));
    } finally {
        edEstado.salvando = false;
        btn.disabled = false;
        btn.innerHTML = textoOriginal;
    }
}

/* ---------------------------------------------------------------- ligações */

document.addEventListener('DOMContentLoaded', () => {
    if (!document.getElementById('cp-editor')) return;

    window.addEventListener('hashchange', () => rotearEditorComposicao());
    // Página recarregada já logada: o applyRoleToUI do boot (processos.js) pode rodar antes
    // deste arquivo existir, então a rota também é conferida aqui.
    if (rotaEditorComposicao()) setTimeout(() => rotearEditorComposicao(), 0);

    // Saiu da aba Composições com o editor aberto: guarda o rascunho e limpa o endereço,
    // para o F5 não reabrir o editor numa tela que a pessoa já deixou.
    document.addEventListener('shown.bs.tab', (e) => {
        if (e.target.getAttribute('data-bs-target') === '#pane-composicoes' || !rotaEditorComposicao()) return;
        salvarRascunhoAgora();
        edEstado.rota = null;
        history.replaceState('', document.title, location.pathname + location.search);
        mostrarVistaComposicoes('lista');
    });

    document.getElementById('cp-ed-voltar').addEventListener('click', () => {
        salvarRascunhoAgora();
        navegarComposicao('');
    });
    document.getElementById('cp-ed-descartar').addEventListener('click', () => {
        if (!confirm('Descartar as alterações não salvas?')) return;
        apagarRascunho();
        rotearEditorComposicao({ forcar: true });
    });
    document.getElementById('btn-salvar-comp-analitica').addEventListener('click', salvarComposicaoAnalitica);

    // Fechar/recarregar a aba antes do rascunho automático (debounce) não perde a última alteração.
    window.addEventListener('beforeunload', salvarRascunhoAgora);

    // Atalho Ctrl+S dentro do editor.
    document.addEventListener('keydown', (e) => {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's' && !document.getElementById('cp-editor').classList.contains('d-none')) {
            e.preventDefault();
            salvarComposicaoAnalitica();
        }
    });

    const form = document.getElementById('formComposicaoAnalitica');
    form.addEventListener('input', edAlterou);
    form.addEventListener('submit', (e) => e.preventDefault());
    document.getElementById('comp-codigo').addEventListener('blur', edConferirCodigo);
    ['comp-bdi', 'comp-desconto'].forEach(id => {
        const el = document.getElementById(id);
        el.addEventListener('input', () => { atualizarCalculosComposicao(); edAlterou(); });
    });

    // Referência padrão e busca.
    edPrepararMenusSeg();
    edCarregarVersoes(document.getElementById('cp-ed-fonte').value);
    document.getElementById('cp-ed-fonte').addEventListener('change', async (e) => { await edCarregarVersoes(e.target.value); edBuscar(); });
    document.getElementById('cp-ed-versao').addEventListener('change', edBuscar);
    document.getElementById('cp-ed-encargos').addEventListener('change', edBuscar);

    const busca = document.getElementById('cp-ed-busca');
    busca.addEventListener('input', debounce(edBuscar, 300));
    busca.addEventListener('keydown', (e) => {
        const b = edEstado.busca;
        if (e.key === 'ArrowDown' && b.resultados.length) { e.preventDefault(); b.ativo = Math.min(b.ativo + 1, b.resultados.length - 1); edRenderizarResultados(); }
        else if (e.key === 'ArrowUp' && b.resultados.length) { e.preventDefault(); b.ativo = Math.max(b.ativo - 1, 0); edRenderizarResultados(); }
        else if (e.key === 'Enter') { e.preventDefault(); if (b.ativo >= 0) edIncluirResultado(b.ativo); }
        else if (e.key === 'Escape') { edFecharResultados(); }
    });
    document.getElementById('cp-ed-resultados').addEventListener('mousedown', (e) => {
        const btn = e.target.closest('.cp-ed-res');
        if (!btn) return;
        e.preventDefault(); // mantém o foco no campo de busca
        edIncluirResultado(Number(btn.dataset.i));
    });
    busca.addEventListener('blur', () => setTimeout(edFecharResultados, 150));

    document.querySelectorAll('#cp-editor [data-fonte-manual]').forEach(b =>
        b.addEventListener('click', () => abrirModalBuscarItem(b.dataset.fonteManual)));
});
