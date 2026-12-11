// modules/composicoes/composicoes.js — Composições: comentários e decisões, exclusão, busca nas
// tabelas de referência (usada pelo editor), janela "Incluir item fora das tabelas" e abertura
// do relatório. Lista: composicoes_lista.js. Editor: composicoes_editor.js. Cálculo:
// composicoes_motor.js. Layout do relatório: relatorio.js.

// Composição aberta no modal de relatório (lida também por relatorio.js e tabelas.js).
let currentCompositionData = null;

async function processarAtendimentoComposicao() {
    const id = document.getElementById('atender-id-composicao').value;
    const index = document.getElementById('atender-index-comentario-comp').value;
    const resp = document.getElementById('textoAtenderComp').value;
    await processarDecisaoGenerica({
        table: 'composicoes_biblioteca', id, index, decision: 'atendido',
        // callback() é chamado sem argumentos — sem o wrapper, forceRefresh cairia no
        // default (false) e a tela mostraria a decisão de antes da gravação.
        respText: resp, modalId: 'modalAtenderComposicao', callback: () => carregarComposicoes({ forceRefresh: true })
    });
}

async function processarRecusaComposicao() {
    const id = document.getElementById('recusar-id-composicao').value;
    const index = document.getElementById('recusar-index-comentario-comp').value;
    const resp = document.getElementById('textoRecusarComp').value;
    await processarDecisaoGenerica({
        table: 'composicoes_biblioteca', id, index, decision: 'recusado',
        respText: resp, modalId: 'modalRecusarComposicao', callback: () => carregarComposicoes({ forceRefresh: true })
    });
}

async function deletarComposicao(id, path) {
    await deletarRegistroGenerico('composicoes_biblioteca', 'composicoes_biblioteca', id, path, () => carregarComposicoes({ forceRefresh: true }));
}

// Traduz erros do banco em mensagens que o usuário entende. Antes, "Erro ao salvar: new row
// violates row-level security policy..." ou "duplicate key value violates unique constraint
// codigo_unico" iam crus para o alert — e ninguém sabia o que fazer com eles.
function mensagemErroComposicao(err) {
    const msg = String((err && err.message) || err || '');
    const code = err && err.code;
    if (code === '23505' || msg.includes('codigo_unico')) {
        return 'Já existe uma composição com esse código. Escolha outro código.';
    }
    if (code === '42501' || /row-level security/i.test(msg)) {
        return 'Seu usuário não tem permissão para gravar esta composição. Saia e entre de novo no sistema; se continuar, avise o administrador.';
    }
    return msg || 'Erro desconhecido.';
}

// E-mail da sessão — é com ele que as políticas de RLS de composicoes_biblioteca comparam
// `criador_email` (INSERT, UPDATE pelo dono e DELETE pelo dono).
async function obterEmailSessao() {
    let email = '';
    try {
        const { data } = await sbClient.auth.getSession();
        email = (data && data.session && data.session.user && data.session.user.email) || '';
    } catch (e) { /* cai no sessionStorage */ }
    if (!email) email = sessionStorage.getItem('sop_user') || '';
    return String(email).trim().toLowerCase();
}

// Comentários
async function prepararComentarioComposicao(id) {
    try {
        const modalEl = document.getElementById('modalComentarioComposicao');
        if (modalEl.parentElement !== document.body) document.body.appendChild(modalEl);

        document.getElementById('coment-id-composicao').value = id;
        const { data, error } = await sbClient.from('composicoes_biblioteca').select('descricao,comentarios_revisao').eq('id', id).single();
        if (error) throw error;

        document.getElementById('coment-nome-composicao').value = data.descricao || '';
        document.querySelector('#formComentarioComposicao textarea[name="MENSAGEM"]').value = '';

        const sel = document.getElementById('coment-fiscal-comp');
        // Preenche automaticamente com o usuário logado
        const currentUserNameComp = sessionStorage.getItem('sop_user_name') || sessionStorage.getItem('sop_user') || 'Usuário';
        sel.innerHTML = `<option value="${escapeHTML(currentUserNameComp)}" selected>${escapeHTML(currentUserNameComp)}</option>`;
        // Visualmente "readonly"
        sel.style.backgroundColor = '#e9ecef';
        sel.style.pointerEvents = 'none';

        const chat = document.getElementById('historico-comentarios-comp');
        const comments = data.comentarios_revisao || [];

        chat.innerHTML = comments.length ? comments.map(c => `
                            <div class="mb-2 border-bottom pb-1">
                                <div class="d-flex justify-content-between"><strong class="text-primary" style="font-size:0.75rem">${escapeHTML(c.autor)}</strong><span class="text-muted" style="font-size:0.75rem">${c.data ? new Date(c.data).toLocaleDateString() : '-'}</span></div>
                                <div style="font-size:0.8rem">${escapeHTML(c.mensagem)}</div>
                                ${c.arquivo ? `<a href="${escapeHTML(c.arquivo)}" target="_blank" rel="noopener noreferrer" class="badge bg-light text-dark border mt-1"><i class="bi bi-paperclip"></i> Anexo</a>` : ''}
                            </div>`).join('') : '<em class="text-muted">Sem mensagens.</em>';

        bootstrap.Modal.getOrCreateInstance(modalEl).show();
    } catch (err) {
        alert("Erro ao carregar comentários: " + err.message);
    }
}

async function enviarComentarioComposicao() {
    const btn = document.querySelector('#modalComentarioComposicao .btn-primary');
    const txtOrig = btn.innerText;

    const id = document.getElementById('coment-id-composicao').value;
    const autor = document.getElementById('coment-fiscal-comp').value;
    const msg = document.querySelector('#formComentarioComposicao textarea[name="MENSAGEM"]').value;
    const anexo = document.getElementById('inputArquivoComentarioComp').files[0];

    if (!autor || !msg) return alert("Preencha autor e mensagem.");

    btn.disabled = true;
    btn.innerHTML = '<span class="spinner-border spinner-border-sm"></span> Enviando...';

    try {
        let anexoUrl = null;
        if (anexo) {
            const nomeLinpo = sanitizarNomeArquivo(anexo.name);
            const path = `anexos_comentarios/${id}_${Date.now()}_${nomeLinpo}`;
            const { error: uploadError } = await sbClient.storage.from('composicoes_biblioteca').upload(path, anexo);
            if (uploadError) throw uploadError;
            anexoUrl = sbClient.storage.from('composicoes_biblioteca').getPublicUrl(path).data.publicUrl;
        }

        const { data: curr, error: fetchError } = await sbClient.from('composicoes_biblioteca').select('codigo,descricao,comentarios_revisao').eq('id', id).single();
        if (fetchError) throw fetchError;

        const novoArr = curr.comentarios_revisao || [];
        novoArr.unshift({ autor, mensagem: msg, data: new Date().toISOString(), arquivo: anexoUrl, decisao: 'pendente' });

        const { error: updateError } = await sbClient.from('composicoes_biblioteca').update({ comentarios_revisao: novoArr, status: 'Em Revisão' }).eq('id', id);
        if (updateError) throw updateError;

        alert("Solicitação enviada!");

        // Notificação WhatsApp
        processarNotificacao('novo_comentario_composicao', {
            AUTOR: autor,
            CODIGO_COMPOSICAO: curr?.codigo || 'N/A',
            DESCRICAO: curr?.descricao || 'N/A'
        });

        // Log de Atividade
        registrarAtividade('COMPOSICAO', `adicionou um comentário na composição: ${curr?.descricao || 'N/A'}`, '', curr?.descricao);

        bootstrap.Modal.getInstance(document.getElementById('modalComentarioComposicao')).hide();
        carregarComposicoes({ forceRefresh: true });
    } catch (err) {
        alert("Erro ao enviar: " + err.message);
    } finally {
        btn.disabled = false;
        btn.innerText = txtOrig;
    }
}

function abrirModalAtenderComposicao(id, index) {
    abrirModalDecisao('modalAtenderComposicao', id, index, 'atender-id-composicao', 'atender-index-comentario-comp', 'formAtenderComp');
}

function abrirModalRecusarComposicao(id, index) {
    abrirModalDecisao('modalRecusarComposicao', id, index, 'recusar-id-composicao', 'recusar-index-comentario-comp', 'formRecusarComp');
}

async function deletarItemHistoricoComposicao(id, index) {
    if (!confirm("Tem certeza que deseja excluir este registro do histórico?")) return;

    const btn = document.activeElement;
    if (btn) btn.disabled = true;

    try {
        const { data, error } = await sbClient.from('composicoes_biblioteca').select('comentarios_revisao, versao_atual').eq('id', id).single();
        if (error) throw error;

        let historico = data.comentarios_revisao || [];

        if (index >= 0 && index < historico.length) {
            historico.splice(index, 1);
        } else {
            throw new Error("Item não encontrado.");
        }

        // Status: em revisão enquanto houver comentário pendente; senão, conforme a versão.
        const versao = parseInt(String(data.versao_atual || '').replace(/\D/g, ''), 10) || 1;
        const status = historico.some(c => c.decisao === 'pendente') ? 'Em Revisão' : (versao > 1 ? 'Atualizado' : 'Disponível');

        const { error: updateError } = await sbClient.from('composicoes_biblioteca').update({ comentarios_revisao: historico, status }).eq('id', id);
        if (updateError) throw updateError;

        alert("Registro excluído!");
        carregarComposicoes({ forceRefresh: true });

    } catch (err) {
        alert("Erro ao excluir: " + err.message);
        if (btn) btn.disabled = false;
    }
}

document.addEventListener('DOMContentLoaded', () => {
    // Modais ficam no <body> para não herdarem o posicionamento do pane.
    const modaisParaMover = [
        'modalAtenderComposicao',
        'modalRecusarComposicao', 'modalBuscarItemComposicao',
        'modalComentarioOrcamento', 'modalComentarioComposicao',
        'modalNovaVersao', 'modalNovoOrcamento', 'modalVincularFiscal'
    ];
    modaisParaMover.forEach(id => {
        const el = document.getElementById(id);
        if (el && el.parentElement !== document.body) document.body.appendChild(el);
    });
});

// JANELA "INCLUIR ITEM FORA DAS TABELAS" (cotação de mercado / outra fonte)
// Os itens de SEINFRA/SINAPI/ORSE entram pela busca da página do editor (composicoes_editor.js).
const cpMiNum = (v) => parseFloat(String(v || '').replace(/\./g, '').replace(',', '.')) || 0;
const cpMiMoeda = (v) => Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

function cpMiModo() {
    return document.getElementById('busca-item-fonte').value === 'OUTRAS' ? 'OUTRAS' : 'MERCADO';
}

function cpMiSelecionarModo(modo) {
    document.getElementById('busca-item-fonte').value = modo;
    document.querySelectorAll('#modalBuscarItemComposicao .cp-mi-modos [data-modo]').forEach(b => {
        const ativo = b.dataset.modo === modo;
        b.classList.toggle('ativo', ativo);
        b.setAttribute('aria-selected', ativo ? 'true' : 'false');
    });
    document.getElementById('form-cadastro-mercado').classList.toggle('d-none', modo !== 'MERCADO');
    document.getElementById('form-cadastro-outras').classList.toggle('d-none', modo !== 'OUTRAS');
    atualizarResumoItemManual();
    setTimeout(() => document.getElementById(modo === 'OUTRAS' ? 'outras-desc' : 'mercado-desc')?.focus(), 50);
}

async function abrirModalBuscarItem(fonte) {
    const modal = document.getElementById('modalBuscarItemComposicao');
    if (!modal.dataset.ligado) {
        modal.dataset.ligado = '1';
        modal.querySelectorAll('.cp-mi-modos [data-modo]').forEach(b => b.addEventListener('click', () => cpMiSelecionarModo(b.dataset.modo)));
        document.getElementById('cp-mi-incluir').addEventListener('click', () =>
            cpMiModo() === 'OUTRAS' ? adicionarItemOutrasManual() : adicionarItemMercadoManual());
    }
    // Começa com uma linha de fornecedor pronta para preencher.
    if (!document.querySelector('#container-fornecedores .linha-fornecedor')) adicionarLinhaFornecedor();
    // Data-base do orçamento: sugere o mês da data-base da composição.
    const dataBase = document.getElementById('comp-data')?.value; // AAAA-MM-DD
    const fin = document.getElementById('mercado-data-fin');
    if (dataBase && !fin.value) fin.value = `${dataBase.slice(5, 7)}/${dataBase.slice(0, 4)}`;

    cpMiSelecionarModo(fonte === 'OUTRAS' ? 'OUTRAS' : 'MERCADO');
    bootstrap.Modal.getOrCreateInstance(modal).show();
}

// Preço que entra na composição e a conta do rodapé (preço × coeficiente = total).
function cpMiPrecoFinal() {
    if (cpMiModo() === 'OUTRAS') return cpMiNum(document.getElementById('outras-preco').value);
    const corrigido = document.getElementById('mercado-preco-calc').dataset.value;
    return corrigido ? parseFloat(parseFloat(corrigido).toFixed(2)) : cpMiNum(document.getElementById('mercado-preco').value);
}

window.atualizarResumoItemManual = function () {
    const conta = document.getElementById('cp-mi-conta');
    const total = document.getElementById('outras-valor-total-calc');
    if (!conta || !total) return;
    const coef = parseFloat(document.getElementById(cpMiModo() === 'OUTRAS' ? 'outras-coef' : 'mercado-coef').value) || 0;
    const preco = cpMiPrecoFinal();
    conta.textContent = `${cpMiMoeda(preco)} × ${coef.toLocaleString('pt-BR', { maximumFractionDigits: 4 })}`;
    total.textContent = cpMiMoeda(preco * coef);
};

// Máscara de moeda (também usada nos campos BDI/desconto do editor).
window.formatMoneyInput = function (input) {
    let value = input.value.replace(/\D/g, '');
    if (value === '') return;

    const numberValue = parseFloat(value) / 100;
    input.value = numberValue.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    calcularPrecoRetroativo();
}

window.calcularPrecoRetroativo = function () {
    const elPreco = document.getElementById('mercado-preco');
    const elResult = document.getElementById('mercado-preco-calc');
    if (!elPreco || !elResult) return;
    const preco = cpMiNum(elPreco.value);
    const indIni = cpMiNum(document.getElementById('mercado-ind-ini').value);
    const indFin = cpMiNum(document.getElementById('mercado-ind-fin').value);

    if (preco > 0 && indIni > 0 && indFin > 0) {
        const novoPreco = preco * (indFin / indIni);
        elResult.textContent = cpMiMoeda(novoPreco);
        elResult.dataset.value = novoPreco;
    } else {
        elResult.textContent = '—';
        delete elResult.dataset.value;
    }
    atualizarResumoItemManual();
}

// Máscara de índice (3 casas).
window.formatIndexInput = function (input) {
    let value = input.value.replace(/\D/g, '');
    if (value === '') return;

    const numberValue = parseFloat(value) / 1000;
    input.value = numberValue.toLocaleString('pt-BR', { minimumFractionDigits: 3, maximumFractionDigits: 3 });
    calcularPrecoRetroativo();
}

window.adicionarLinhaFornecedor = function (focar = false) {
    const container = document.getElementById('container-fornecedores');
    const div = document.createElement('div');
    div.className = 'linha-fornecedor';
    div.innerHTML = `
        <input type="text" class="form-control form-control-sm input-fornecedor-nome" placeholder="Nome do fornecedor" aria-label="Fornecedor">
        <div class="input-group input-group-sm">
            <span class="input-group-text">R$</span>
            <input type="text" class="form-control cp-mi-num input-fornecedor-valor" inputmode="decimal" oninput="formatMoneyInput(this); calcularPrecoAdotado()" placeholder="0,00" aria-label="Valor cotado">
        </div>
        <button type="button" class="cp-mi-remover" title="Remover fornecedor" aria-label="Remover fornecedor" onclick="removerLinhaFornecedor(this)"><i class="bi bi-x-lg"></i></button>`;
    container.appendChild(div);
    if (focar) div.querySelector('input').focus();
}

window.removerLinhaFornecedor = function (btn) {
    btn.closest('.linha-fornecedor').remove();
    calcularPrecoAdotado();
}

window.calcularPrecoAdotado = function () {
    const valores = Array.from(document.querySelectorAll('.input-fornecedor-valor'))
        .map(input => cpMiNum(input.value))
        .filter(v => v > 0);
    const inputPreco = document.getElementById('mercado-preco');
    // Com fornecedores, o preço é derivado deles (o campo fica só para leitura).
    inputPreco.readOnly = valores.length > 0;
    inputPreco.closest('.cp-mi-preco')?.classList.toggle('calculado', valores.length > 0);
    if (valores.length === 0) { calcularPrecoRetroativo(); return; }

    const metodo = document.querySelector('input[name="mercado-metodo-preco"]:checked').value;
    const resultado = metodo === 'MENOR' ? Math.min(...valores) : valores.reduce((a, b) => a + b, 0) / valores.length;
    inputPreco.value = resultado.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    calcularPrecoRetroativo();
}

function cpMiLimparMercado() {
    ['mercado-desc', 'mercado-unid', 'mercado-preco', 'mercado-data-ini', 'mercado-ind-ini', 'mercado-ind-fin']
        .forEach(id => { document.getElementById(id).value = ''; });
    document.getElementById('mercado-coef').value = '1.00';
    document.getElementById('mercado-preco').readOnly = false;
    document.querySelector('#form-cadastro-mercado .cp-mi-preco')?.classList.remove('calculado');
    document.getElementById('container-fornecedores').innerHTML = '';
    document.getElementById('metodo-menor').checked = true;
    document.getElementById('mercado-indice').open = false;
    calcularPrecoRetroativo();
}

window.adicionarItemMercadoManual = function () {
    const desc = document.getElementById('mercado-desc').value.trim();
    const unid = document.getElementById('mercado-unid').value.trim().toUpperCase();
    const rawPreco = document.getElementById('mercado-preco').value.replace(/\./g, '').replace(',', '.');
    const preco = cpMiPrecoFinal(); // já corrigido pelo índice, se preenchido (2 casas, como na memória de cálculo)
    const coef = parseFloat(document.getElementById('mercado-coef').value);

    const dataIni = document.getElementById('mercado-data-ini').value;
    const indIni = document.getElementById('mercado-ind-ini').value;
    const dataFin = document.getElementById('mercado-data-fin').value;
    const indFin = document.getElementById('mercado-ind-fin').value;

    const linhasForn = Array.from(document.querySelectorAll('.linha-fornecedor')).map(div => ({
        nome: div.querySelector('.input-fornecedor-nome').value.trim(),
        valor: cpMiNum(div.querySelector('.input-fornecedor-valor').value)
    }));
    // Todo valor cotado entra no preço adotado (calcularPrecoAdotado), então precisa ir para a
    // memória de cálculo com o nome do fornecedor.
    const fornecedores = linhasForn.filter(f => f.valor > 0);
    const metodoPreco = document.querySelector('input[name="mercado-metodo-preco"]:checked').value;

    if (!desc) { alert("Informe a descrição."); return; }
    if (fornecedores.some(f => !f.nome)) { alert("Informe o nome de cada fornecedor com valor cotado."); return; }
    if (!unid) { alert("Informe a unidade."); return; }
    if (isNaN(preco) || preco <= 0) { alert("Informe o preço ou os valores cotados com os fornecedores."); return; }
    if (isNaN(coef) || coef <= 0) { alert("Coeficiente inválido."); return; }

    const incluido = adicionarItemComposicao({
        fonte: 'MERCADO',
        versao: new Date().toLocaleDateString('pt-BR', { month: 'short', year: 'numeric' }).toUpperCase(),
        referencia: 'COTAÇÃO',
        codigo: 'COTAÇÃO',
        descricao: desc,
        unidade: unid,
        preco: preco,
        tipo: 'INSUMO',
        coeficiente: coef,
        anexos: [],
        retroativo: { dataIni, indIni, dataFin, indFin, base: rawPreco, fornecedores, metodoPreco }
    });
    if (!incluido) return; // já estava na composição

    cpMiLimparMercado();
    bootstrap.Modal.getInstance(document.getElementById('modalBuscarItemComposicao')).hide();
}

window.adicionarItemOutrasManual = function () {
    const desc = document.getElementById('outras-desc').value.trim();
    const unid = document.getElementById('outras-unid').value.trim().toUpperCase();
    const preco = cpMiNum(document.getElementById('outras-preco').value);
    const coef = parseFloat(document.getElementById('outras-coef').value);

    if (!desc) { alert("Informe a descrição."); return; }
    if (!unid) { alert("Informe a unidade."); return; }
    if (!(preco > 0)) { alert("Preço inválido."); return; }
    if (isNaN(coef) || coef <= 0) { alert("Coeficiente inválido."); return; }

    const incluido = adicionarItemComposicao({
        fonte: 'OUTRAS',
        versao: 'MANUAL',
        referencia: 'MANUAL',
        codigo: 'MANUAL',
        descricao: desc,
        unidade: unid,
        preco: parseFloat(preco.toFixed(2)),
        tipo: 'INSUMO',
        coeficiente: coef,
        anexos: []
    });
    if (!incluido) return; // já estava na composição

    ['outras-desc', 'outras-unid', 'outras-preco'].forEach(id => { document.getElementById(id).value = ''; });
    document.getElementById('outras-coef').value = '1.00';
    atualizarResumoItemManual();

    bootstrap.Modal.getInstance(document.getElementById('modalBuscarItemComposicao')).hide();
}

// Meses carregados de uma tabela SINAPI/ORSE, do mais recente ao mais antigo (lidos de
// `referencia_carregada`, poucas linhas). Usada pelo editor e por modules/tabelas/tabelas.js.
async function obterMesesDisponiveis(tabela) {
    const fonte = tabela === 'sinapi_itens' ? 'SINAPI' : (tabela === 'orse_itens' ? 'ORSE' : 'SEINFRA');
    const { data, error } = await sbClient
        .from('referencia_carregada')
        .select('referencia_label')
        .eq('fonte', fonte)
        .order('referencia_ord', { ascending: false });
    if (error || !data?.length) return [];
    return data.map(r => {
        const [ano, mes] = String(r.referencia_label).split('-').map(Number);
        return { ano, mes, dbDate: r.referencia_label, count: 1 };
    });
}

// "DEZ/2025" → "2025-12-01" (coluna `referencia` das tabelas SINAPI/ORSE).
function converterVersaoParaData(str) {
    if (!str) return null;
    const map = { 'JAN': '01', 'FEV': '02', 'MAR': '03', 'ABR': '04', 'MAI': '05', 'JUN': '06', 'JUL': '07', 'AGO': '08', 'SET': '09', 'OUT': '10', 'NOV': '11', 'DEZ': '12' };
    const parts = String(str).split('/');
    if (parts.length !== 2) return str;
    const mes = map[parts[0].toUpperCase()];
    return mes && parts[1] ? `${parts[1]}-${mes}-01` : str;
}

// Busca em SEINFRA/SINAPI/ORSE exatamente na versão e no regime de encargos pedidos: cada
// palavra do termo precisa estar no código ou na descrição. Usada pela busca do editor
// (composicoes_editor.js). Não troca de versão por conta própria: antes, sem resultado,
// a janela mostrava "resultados similares" de outras versões, e o item entrava na
// composição com preço de outra data-base.
async function buscarInsumosReferencia({ fonte, versao, referencia, termo, limite = 50 }) {
    const tabela = { SEINFRA: 'seinfra_itens', SINAPI: 'sinapi_itens', ORSE: 'orse_itens' }[fonte];
    if (!tabela) return [];
    // Colunas explícitas: a busca não lê a composição analítica (ver tabelas.md).
    let query = sbClient.from(tabela)
        .select('id,codigo,descricao,unidade,preco_unitario,tipo_encargo,referencia');
    const palavras = String(termo || '').replace(/[,()*%\\"]/g, ' ').split(/\s+/).filter(Boolean).slice(0, 6);
    palavras.forEach(p => { query = query.or(`codigo.ilike.%${p}%,descricao.ilike.%${p}%`); });
    if (fonte !== 'ORSE' && referencia) query = query.ilike('tipo_encargo', referencia);
    if (versao) query = query.eq('referencia', fonte === 'SEINFRA' ? versao : converterVersaoParaData(versao));

    const { data, error } = await query.order('codigo').limit(limite);
    if (error) throw error;

    // Código digitado por inteiro vem primeiro, depois os que começam por ele.
    const t = String(termo || '').trim().toUpperCase();
    const peso = (r) => {
        const c = String(r.codigo || '').toUpperCase();
        return c === t ? 0 : (c.startsWith(t) ? 1 : 2);
    };
    return (data || []).sort((a, b) => peso(a) - peso(b));
}

// Item no formato da composição a partir de uma linha da tabela de referência.
function itemDeReferencia(row, { fonte, versao, referencia }) {
    return {
        fonte,
        versao,
        referencia: fonte === 'ORSE' ? 'Onerada' : referencia,
        codigo: row.codigo,
        descricao: row.descricao,
        unidade: row.unidade,
        preco: parseFloat(row.preco_unitario) || 0,
        tipo: fonte === 'SEINFRA' ? 'INSUMO' : 'ITEM',
        coeficiente: 1
    };
}

// Dados do relatório. O normal é a própria linha do banco (composição analítica). Registros
// antigos sem itens podem ter só um arquivo: PDF/planilha abre direto (link assinado) e um
// .json da importação antiga é convertido. Retorna null quando abriu o arquivo.
async function cpDadosRelatorio(id) {
    const { data, error } = await sbClient.from('composicoes_biblioteca').select('*').eq('id', id).single();
    if (error || !data) throw new Error('Composição não encontrada (pode ter sido excluída).');
    const url = data.arquivo_url || '';
    if (Array.isArray(data.itens) && (data.itens.length || !url)) return data;
    if (!url) throw new Error('Esta composição não tem itens para o relatório.');
    if (!url.toLowerCase().includes('.json')) { window.abrirArquivoStorage(url); return null; }

    // Sem ?t=: o caminho muda a cada versão, e o cache evita baixar de novo (egress, 18/09/2026).
    const resp = await fetch(await window.urlAssinadaStorage(url));
    if (!resp.ok) throw new Error('Erro ao baixar os dados da composição.');
    const json = await resp.json();
    const meta = json.meta || {};
    return {
        ...data,
        codigo: meta.codigo || data.codigo || 'S/C',
        descricao: meta.descricao || data.descricao,
        unidade: meta.unidade || data.unidade,
        data_base: meta.data_base || data.data_base,
        bdi: meta.bdi ?? data.bdi,
        desconto: meta.desconto ?? data.desconto,
        versao_atual: meta.versao || meta.versao_projeto || data.versao_atual,
        itens: json.itens || []
    };
}

// "Imprimir / PDF": abre a janela de impressão direto.
async function prepararExportacaoComposicao(id) {
    try {
        const dados = await cpDadosRelatorio(id);
        if (dados) imprimirRelatorioSOP(dados);
    } catch (e) {
        console.error(e);
        alert("Erro ao carregar: " + e.message);
    }
}

const formatarVersao = (texto) => {
    if (!texto || texto === '-') return '-';
    const txt = texto.toString().toUpperCase().trim();

    // Lista de abreviações dos meses
    const mesesAbrev = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];

    // Mapa de nomes completos para abreviações
    const mesesMap = {
        'JANEIRO': 'Jan', 'FEVEREIRO': 'Fev', 'MARÇO': 'Mar', 'ABRIL': 'Abr',
        'MAIO': 'Mai', 'JUNHO': 'Jun', 'JULHO': 'Jul', 'AGOSTO': 'Ago',
        'SETEMBRO': 'Set', 'OUTUBRO': 'Out', 'NOVEMBRO': 'Nov', 'DEZEMBRO': 'Dez'
    };

    // Caso 1: Detecção de números de versão (Ex: "28.1", "30") -> Manter inalterado
    if (/^\d+(\.\d+)?$/.test(txt)) return txt;

    // Caso 2: Tenta encontrar nome do mês por extenso ou abreviado (Ex: "SETEMBRO DE 2024" ou "FEV. DE 2026")
    const mesesAbrevMap = {
        'JAN': 'Jan', 'FEV': 'Fev', 'MAR': 'Mar', 'ABR': 'Abr',
        'MAI': 'Mai', 'JUN': 'Jun', 'JUL': 'Jul', 'AGO': 'Ago',
        'SET': 'Set', 'OUT': 'Out', 'NOV': 'Nov', 'DEZ': 'Dez'
    };

    // Primeiro tenta meses completos (para não casar "MAR" em "MARÇO")
    for (let mes in mesesMap) {
        if (txt.includes(mes)) {
            const anoMatch = txt.match(/\d{4}/);
            if (anoMatch) return `${mesesMap[mes]}/${anoMatch[0].substring(2)}`;
        }
    }

    // Depois tenta abreviações
    for (let abrev in mesesAbrevMap) {
        if (txt.includes(abrev)) {
            const anoMatch = txt.match(/\d{4}/);
            if (anoMatch) return `${mesesAbrevMap[abrev]}/${anoMatch[0].substring(2)}`;
        }
    }

    // Caso 3: Parse de datas ISO (YYYY-MM-DD) ou BR (DD/MM/YYYY)
    let d = null;
    if (txt.includes('-')) {
        const p = txt.split('-');
        if (p.length === 3) d = new Date(p[0], p[1] - 1, p[2]);
        else if (p.length === 2) d = new Date(p[0], p[1] - 1, 1);
    } else if (txt.includes('/')) {
        const p = txt.split('/');
        if (p.length === 3) d = new Date(p[2], p[1] - 1, p[0]);
        else if (p.length === 2) {
            // Se for MM/YYYY (SINAPI/ORSE)
            const mes = parseInt(p[0]);
            const ano = p[1];
            if (mes >= 1 && mes <= 12 && ano.length === 4) {
                return `${mesesAbrev[mes - 1]}/${ano.substring(2)}`;
            }
        }
    }

    if (d && !isNaN(d.getTime())) {
        return `${mesesAbrev[d.getMonth()]}/${d.getFullYear().toString().substring(2)}`;
    }

    return texto; // Retorno padrão
};

// "Relatório": mostra no modal, com BDI e desconto editáveis (recalcularRelatorioSOP).
async function visualizarComposicao(id) {
    const modalEl = document.getElementById('modalDetalheComposicao');
    const modalBody = document.getElementById('modal-report-body');
    if (!modalEl || !modalBody) return;
    if (modalEl.parentElement !== document.body) document.body.appendChild(modalEl);
    // O mesmo modal serve às tabelas de referência, que põem um link no rodapé.
    const extra = document.getElementById('footer-extra-actions');
    if (extra) extra.innerHTML = '';
    try {
        const dados = await cpDadosRelatorio(id);
        if (!dados) return;
        currentCompositionData = dados;
        const valorCampo = (v) => String(ComposicoesMotor.num(v));
        document.getElementById('modal-report-bdi').value = valorCampo(dados.bdi);
        document.getElementById('modal-report-desc').value = valorCampo(dados.desconto);
        renderizarRelatorioSOP_HTML(dados, modalBody);
        bootstrap.Modal.getOrCreateInstance(modalEl).show();
    } catch (err) {
        console.error(err);
        alert("Erro ao visualizar: " + err.message);
    }
}
