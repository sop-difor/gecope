
// --------------------------------------------------------------
// Relatório de composição analítica (visualização no modal e impressão/PDF).
// Layout próprio, com CSS embutido (.cpr): o mesmo HTML serve para o modal e para a
// janela de impressão, que não carrega mais Bootstrap nem Tailwind para este relatório.
// Totais e grupos vêm do ComposicoesMotor (mesma regra do editor e do banco).
// --------------------------------------------------------------

const CPR_CSS = `
.cpr { --cpr-verde: #00733a; --cpr-verde-claro: #e9f5ee; --cpr-texto: #1d2420; --cpr-suave: #5f6b64; --cpr-linha: #e3e8e5; --cpr-fundo: #f6f8f7;
    font-family: 'Montserrat', system-ui, sans-serif; color: var(--cpr-texto); font-size: 9.5pt; line-height: 1.4; background: #fff; max-width: 1050px; margin: 0 auto; padding: 28px 32px; }
.cpr * { box-sizing: border-box; }
.cpr-cab { display: flex; align-items: center; gap: 14px; padding-bottom: 12px; border-bottom: 3px solid var(--cpr-verde); }
.cpr-cab img { width: 40px; height: auto; }
.cpr-org { flex: 1; line-height: 1.25; }
.cpr-org b { display: block; font-size: 10.5pt; letter-spacing: .02em; }
.cpr-org span { display: block; font-size: 8pt; color: var(--cpr-suave); }
.cpr-doc { text-align: right; }
.cpr-doc b { display: block; font-size: 12pt; letter-spacing: .03em; color: var(--cpr-verde); }
.cpr-doc span { font-size: 8pt; color: var(--cpr-suave); }
.cpr-id { margin: 18px 0 14px; }
.cpr-id-cod { display: inline-flex; align-items: center; gap: 8px; font-size: 8pt; font-weight: 700; color: var(--cpr-suave); text-transform: uppercase; letter-spacing: .05em; }
.cpr-id-cod strong { font-size: 13pt; color: var(--cpr-texto); letter-spacing: 0; }
.cpr-selo { display: inline-block; padding: 1px 8px; border-radius: 999px; background: var(--cpr-verde-claro); color: var(--cpr-verde); font-size: 7.5pt; font-weight: 700; letter-spacing: .02em; text-transform: none; }
.cpr-id h1 { margin: 6px 0 0; font-size: 12.5pt; font-weight: 700; line-height: 1.35; text-transform: uppercase; text-align: justify; }
.cpr-ficha { display: grid; grid-template-columns: repeat(auto-fit, minmax(110px, 1fr)); border: 1px solid var(--cpr-linha); border-radius: 8px; overflow: hidden; margin-bottom: 18px; }
.cpr-ficha > div { padding: 8px 12px; border-left: 1px solid var(--cpr-linha); }
.cpr-ficha > div:first-child { border-left: 0; }
.cpr-ficha small { display: block; font-size: 6.8pt; font-weight: 700; color: var(--cpr-suave); text-transform: uppercase; letter-spacing: .05em; }
.cpr-ficha b { font-size: 9.5pt; }
.cpr-tab { width: 100%; border-collapse: collapse; table-layout: fixed; font-variant-numeric: tabular-nums; }
.cpr-tab thead th { padding: 7px 6px; background: var(--cpr-fundo); border-top: 1px solid var(--cpr-linha); border-bottom: 1.5px solid #c9d2cd; font-size: 7pt; font-weight: 700; text-transform: uppercase; letter-spacing: .04em; color: var(--cpr-suave); text-align: left; }
.cpr-tab td { padding: 6px; border-bottom: 1px solid var(--cpr-linha); vertical-align: top; }
.cpr-tab .n { text-align: right; white-space: nowrap; }
.cpr-tab .c { text-align: center; white-space: nowrap; }
.cpr-tab .cod { font-weight: 700; white-space: nowrap; }
.cpr-tab .desc { text-align: justify; hyphens: manual; }
.cpr-tab .orig { font-size: 7.5pt; color: var(--cpr-suave); line-height: 1.3; }
.cpr-tab .tot { font-weight: 700; }
.cpr-tab tr { break-inside: avoid; page-break-inside: avoid; }
.cpr-grupo td { padding: 12px 6px 6px; border-bottom: 1.5px solid var(--cpr-g); font-size: 8pt; font-weight: 700; text-transform: uppercase; letter-spacing: .04em; break-after: avoid; page-break-after: avoid; }
.cpr-grupo i { display: inline-block; width: 8px; height: 8px; margin-right: 7px; border-radius: 2px; background: var(--cpr-g); }
.cpr-grupo .pct { font-weight: 600; color: var(--cpr-suave); text-transform: none; letter-spacing: 0; }
.cpr-ref { display: inline-block; margin-left: 4px; padding: 0 5px; border-radius: 4px; background: var(--cpr-verde-claro); color: var(--cpr-verde); font-size: 6.8pt; font-weight: 700; white-space: nowrap; }
.cpr-g-MAO_DE_OBRA { --cpr-g: #3b82f6; } .cpr-g-MATERIAL { --cpr-g: #16a34a; } .cpr-g-EQUIPAMENTOS { --cpr-g: #d97706; }
.cpr-g-SERVICO { --cpr-g: #8b5cf6; } .cpr-g-ENCARGOS { --cpr-g: #64748b; }
.cpr-fim { display: grid; grid-template-columns: minmax(0, 1fr) 330px; gap: 22px; margin-top: 20px; break-inside: avoid; page-break-inside: avoid; }
.cpr-part h3, .cpr-mem h3 { margin: 0 0 8px; font-size: 7.5pt; font-weight: 700; color: var(--cpr-suave); text-transform: uppercase; letter-spacing: .05em; }
.cpr-barra { display: flex; height: 8px; border-radius: 4px; overflow: hidden; background: var(--cpr-linha); }
.cpr-barra span { background: var(--cpr-g); }
.cpr-leg { display: grid; grid-template-columns: 1fr auto auto; gap: 4px 14px; margin-top: 10px; font-size: 8.5pt; font-variant-numeric: tabular-nums; }
.cpr-leg i { display: inline-block; width: 8px; height: 8px; margin-right: 6px; border-radius: 2px; background: var(--cpr-g); }
.cpr-leg .n { text-align: right; }
.cpr-leg .p { text-align: right; color: var(--cpr-suave); }
.cpr-total { border: 1px solid var(--cpr-linha); border-radius: 8px; overflow: hidden; font-variant-numeric: tabular-nums; }
.cpr-total dl { margin: 0; padding: 10px 14px; }
.cpr-total dl div { display: flex; justify-content: space-between; padding: 3px 0; }
.cpr-total dt { color: var(--cpr-suave); font-weight: 500; }
.cpr-total dd { margin: 0; font-weight: 600; }
.cpr-total-final { display: flex; justify-content: space-between; align-items: center; padding: 12px 14px; background: var(--cpr-verde); color: #fff; }
.cpr-total-final span { font-size: 8pt; font-weight: 600; text-transform: uppercase; letter-spacing: .05em; line-height: 1.25; }
.cpr-total-final small { display: block; font-size: 7.5pt; font-weight: 500; text-transform: none; letter-spacing: 0; opacity: .85; }
.cpr-total-final b { font-size: 17pt; font-weight: 800; white-space: nowrap; }
.cpr-ass { display: flex; justify-content: flex-end; margin-top: 46px; break-inside: avoid; page-break-inside: avoid; }
.cpr-ass div { width: 300px; padding-top: 6px; border-top: 1px solid #9aa59f; text-align: center; font-size: 8pt; }
.cpr-ass b { display: block; font-size: 8.5pt; }
.cpr-ass span { color: var(--cpr-suave); }
.cpr-rod { display: flex; justify-content: space-between; gap: 12px; margin-top: 22px; padding-top: 8px; border-top: 1px solid var(--cpr-linha); font-size: 7pt; color: var(--cpr-suave); }
.cpr-mem { break-before: page; page-break-before: always; padding-top: 4px; }
.cpr-mem > h2 { margin: 0 0 6px; font-size: 11pt; color: var(--cpr-verde); }
.cpr-mem > p { margin: 0 0 14px; font-size: 8.5pt; color: var(--cpr-suave); text-align: justify; }
.cpr-cot { border: 1px solid var(--cpr-linha); border-radius: 8px; padding: 12px 14px; margin-bottom: 14px; break-inside: avoid; page-break-inside: avoid; }
.cpr-cot-tit { display: flex; gap: 8px; align-items: baseline; margin-bottom: 10px; font-weight: 700; }
.cpr-cot-tit .cpr-ref { margin: 0; }
.cpr-cot-grade { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; }
.cpr-mini { width: 100%; border-collapse: collapse; font-size: 8.5pt; font-variant-numeric: tabular-nums; }
.cpr-mini th { padding: 4px 6px; text-align: left; font-size: 6.8pt; font-weight: 700; text-transform: uppercase; letter-spacing: .04em; color: var(--cpr-suave); border-bottom: 1px solid var(--cpr-linha); }
.cpr-mini td { padding: 4px 6px; border-bottom: 1px solid var(--cpr-linha); }
.cpr-mini .n { text-align: right; white-space: nowrap; }
.cpr-mini tr.adotado td { font-weight: 700; color: var(--cpr-verde); }
.cpr-mini tr.res td { font-weight: 700; border-bottom: 0; }
@media screen { .cpr-mem { margin-top: 30px; padding-top: 22px; border-top: 2px dashed var(--cpr-linha); } }
@media screen and (max-width: 760px) { .cpr-fim, .cpr-cot-grade { grid-template-columns: 1fr; } }
@media print {
    .cpr { max-width: none; padding: 0; }
    .cpr-tab thead { display: table-header-group; }
}`;

const cprNum = (v) => {
    if (v === undefined || v === null || v === '') return 0;
    if (typeof v === 'number') return v;
    const s = String(v).trim();
    return (s.includes(',') ? parseFloat(s.replace(/\./g, '').replace(',', '.')) : parseFloat(s)) || 0;
};
const cprFmt = (v, casas = 2) => cprNum(v).toLocaleString('pt-BR', { minimumFractionDigits: casas, maximumFractionDigits: casas });
const cprData = (v) => {
    if (!v) return '—';
    const s = String(v);
    const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (iso) return `${iso[3]}/${iso[2]}/${iso[1]}`;
    const im = s.match(/^(\d{4})-(\d{2})$/);
    if (im) return `${im[2]}/${im[1]}`;
    return escapeHTML(s);
};
const cprUrl = (caminho) => { try { return new URL(caminho, document.baseURI).href; } catch (_) { return caminho; } };

function imprimirRelatorioSOP(dados, htmlOpcional = null) {
    if (!dados) return;
    const janela = window.open('', '_blank');
    if (!janela) { alert('O navegador bloqueou a janela de impressão. Permita pop-ups para este site.'); return; }
    const titulo = 'Composição ' + (dados.codigo || '');

    // Relatórios de outros módulos (tabelas SEINFRA/SINAPI) ainda usam classes Bootstrap.
    if (htmlOpcional) {
        janela.document.write('<!DOCTYPE html><html lang="pt-BR"><head><meta charset="UTF-8"><title>' + escapeHTML(titulo) + '<\/title>'
            + '<link href="https://fonts.googleapis.com/css2?family=Montserrat:wght@400;500;600;700&display=swap" rel="stylesheet">'
            + '<link href="https://cdn.jsdelivr.net/npm/bootstrap@5.3.3/dist/css/bootstrap.min.css" rel="stylesheet">'
            + '<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/bootstrap-icons@1.11.3/font/bootstrap-icons.min.css">'
            + '<style>body{font-family:"Montserrat",sans-serif;background:#fff!important}.report-print-area{padding:0!important;margin:0!important;box-shadow:none!important;border:none!important}@media print{.d-print-none,.btn{display:none!important}@page{margin:1cm}}*{-webkit-print-color-adjust:exact!important;print-color-adjust:exact!important}<\/style>'
            + '<\/head><body><div class="container-fluid p-4">' + htmlOpcional + '<\/div><script>window.onload=()=>setTimeout(()=>window.print(),800);<\/script><\/body><\/html>');
        janela.document.close();
        return;
    }

    const div = document.createElement('div');
    renderizarRelatorioSOP_HTML(dados, div);
    janela.document.write('<!DOCTYPE html><html lang="pt-BR"><head><meta charset="UTF-8"><title>' + escapeHTML(titulo) + '<\/title>'
        + '<link href="https://fonts.googleapis.com/css2?family=Montserrat:wght@400;500;600;700;800&display=swap" rel="stylesheet">'
        + '<style>html,body{margin:0;background:#fff}*{-webkit-print-color-adjust:exact!important;print-color-adjust:exact!important}'
        + '@page{size:A4 portrait;margin:14mm 12mm 16mm;@bottom-left{content:"' + escapeHTML(titulo).replace(/"/g, '') + '";font:7pt Montserrat,sans-serif;color:#5f6b64}'
        + '@bottom-right{content:"Página " counter(page) " de " counter(pages);font:7pt Montserrat,sans-serif;color:#5f6b64}}<\/style>'
        + '<\/head><body>' + div.innerHTML
        + '<script>(document.fonts&&document.fonts.ready?document.fonts.ready:Promise.resolve()).then(()=>setTimeout(()=>window.print(),300));<\/script><\/body><\/html>');
    janela.document.close();
}

// Recalcula o relatório do modal com o BDI e o desconto digitados no cabeçalho.
function recalcularRelatorioSOP() {
    if (!currentCompositionData) return;
    const bdi = document.getElementById('modal-report-bdi');
    const desc = document.getElementById('modal-report-desc');
    currentCompositionData.bdi = bdi ? cprNum(bdi.value) : 0;
    currentCompositionData.desconto = desc ? cprNum(desc.value) : 0;
    const corpo = document.getElementById('modal-report-body');
    if (corpo) renderizarRelatorioSOP_HTML(currentCompositionData, corpo);
}

function renderizarRelatorioSOP_HTML(dados, container) {
    const oficial = String(dados.usuario || '').toUpperCase() === 'SOP';
    const gerencia = oficial
        ? 'GEROA · Gerência de Orçamento e Avaliação de Imóveis'
        : 'GECOPE · Gerência de Controle e Análise de Aditivos';
    const calc = ComposicoesMotor.calcularTotais(dados.itens || [], dados.bdi, dados.desconto);
    const pct = (v) => calc.custoDireto > 0 ? cprFmt((v / calc.custoDireto) * 100, 1) + '%' : '—';

    // Itens de cotação ganham uma referência (C1, C2…) para a memória de cálculo.
    const cotacoes = [];
    const linhas = calc.grupos.map(g => {
        const itens = g.linhas.map(({ item, total }) => {
            const tabelado = item.fonte !== 'MERCADO' && item.fonte !== 'OUTRAS';
            let ref = '';
            if (item.fonte === 'MERCADO' || item.retroativo) {
                cotacoes.push({ item, n: cotacoes.length + 1 });
                ref = `<span class="cpr-ref">C${cotacoes.length}</span>`;
            }
            return `
                <tr>
                    <td class="cod">${tabelado && item.codigo ? escapeHTML(item.codigo) : '—'}</td>
                    <td class="desc">${escapeHTML(item.descricao || '')}${ref}</td>
                    <td class="orig">${escapeHTML(ComposicoesMotor.rotuloOrigem(item))}</td>
                    <td class="c">${escapeHTML(item.unidade || '—')}</td>
                    <td class="n">${cprFmt(item.coeficiente, 4)}</td>
                    <td class="n">${cprFmt(item.preco)}</td>
                    <td class="n tot">${cprFmt(total)}</td>
                </tr>`;
        }).join('');
        return `
                <tr class="cpr-grupo cpr-g-${g.chave}">
                    <td colspan="5"><i></i>${escapeHTML(g.rotulo)}</td>
                    <td class="n"><span class="pct">${pct(g.subtotal)}</span></td>
                    <td class="n">${cprFmt(g.subtotal)}</td>
                </tr>${itens}`;
    }).join('');

    const ficha = [
        ['Unidade', escapeHTML(dados.unidade || '—')],
        ['Data-base', cprData(dados.data_base)],
        ['Versão', escapeHTML(oficial ? 'Oficial' : (dados.versao_atual || 'V1'))],
        ['BDI', cprFmt(dados.bdi) + '%'],
        ['Desconto', cprFmt(dados.desconto) + '%'],
        ['Itens', String((dados.itens || []).length)]
    ].map(([r, v]) => `<div><small>${r}</small><b>${v}</b></div>`).join('');

    const legenda = calc.grupos.map(g => `
        <span class="cpr-g-${g.chave}"><i></i>${escapeHTML(g.rotulo)}</span>
        <span class="n">R$ ${cprFmt(g.subtotal)}</span>
        <span class="p">${pct(g.subtotal)}</span>`).join('');
    const barra = calc.grupos.map(g => calc.custoDireto > 0
        ? `<span class="cpr-g-${g.chave}" style="width:${(g.subtotal / calc.custoDireto * 100).toFixed(2)}%"></span>` : '').join('');

    const linhaTotal = (rot, val, sinal = '') => `<div><dt>${rot}</dt><dd>${sinal}R$ ${cprFmt(val)}</dd></div>`;
    // Composições antigas não têm criador_nome; `usuario` guarda o nome de quem criou.
    const autor = oficial ? '' : (dados.criador_nome || dados.usuario || '');
    const agora = new Date().toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });

    container.innerHTML = `
    <style>${CPR_CSS}</style>
    <article class="cpr">
        <header class="cpr-cab">
            <img src="${cprUrl('assets/brasao.png')}" alt="">
            <div class="cpr-org">
                <b>GOVERNO DO ESTADO DO CEARÁ</b>
                <span>Superintendência de Obras Públicas — SOP</span>
                <span>${gerencia}</span>
            </div>
            <div class="cpr-doc">
                <b>COMPOSIÇÃO DE CUSTO UNITÁRIO</b>
                <span>Relatório analítico</span>
            </div>
        </header>

        <section class="cpr-id">
            <div class="cpr-id-cod">Código <strong>${escapeHTML(dados.codigo || 'S/C')}</strong>
                ${oficial ? '<span class="cpr-selo">Composição oficial SOP</span>' : ''}
                ${dados.origem_sop_codigo ? `<span class="cpr-selo">Baseada na SOP ${escapeHTML(dados.origem_sop_codigo)}</span>` : ''}
            </div>
            <h1>${escapeHTML(dados.descricao || 'Sem descrição')}</h1>
        </section>

        <section class="cpr-ficha">${ficha}</section>

        <table class="cpr-tab">
            <thead><tr>
                <th style="width:9%">Código</th><th>Descrição do insumo</th><th style="width:13%">Fonte</th>
                <th class="c" style="width:6%">Und.</th><th class="n" style="width:9%">Coef.</th>
                <th class="n" style="width:10%">P. unit. (R$)</th><th class="n" style="width:11%">Total (R$)</th>
            </tr></thead>
            <tbody>${linhas || '<tr><td colspan="7">Sem itens.</td></tr>'}</tbody>
        </table>

        <section class="cpr-fim">
            <div class="cpr-part">
                <h3>Participação no custo direto</h3>
                <div class="cpr-barra">${barra}</div>
                <div class="cpr-leg">${legenda}</div>
            </div>
            <div class="cpr-total">
                <dl>
                    ${linhaTotal('Custo direto', calc.custoDireto)}
                    ${calc.bdiPct ? linhaTotal(`BDI (${cprFmt(calc.bdiPct)}%)`, calc.valorBDI, '+ ') : ''}
                    ${calc.descontoPct ? linhaTotal(`Desconto (${cprFmt(calc.descontoPct)}%)`, calc.valorDesconto, '− ') : ''}
                </dl>
                <div class="cpr-total-final">
                    <span>Custo unitário<small>por ${escapeHTML(dados.unidade || 'unidade')}</small></span>
                    <b>R$ ${cprFmt(calc.custoUnitario)}</b>
                </div>
            </div>
        </section>

        ${autor ? `<div class="cpr-ass"><div><b>${escapeHTML(autor)}</b><span>Elaboração</span></div></div>` : ''}

        <footer class="cpr-rod">
            <span>Gerado pelo GECOPE/SOP-CE em ${agora}</span>
            <span>${cotacoes.length ? `Memória de cálculo das cotações (C1${cotacoes.length > 1 ? '–C' + cotacoes.length : ''}) na página seguinte` : ''}</span>
        </footer>

        ${cotacoes.length ? cprHtmlMemoria(cotacoes) : ''}
    </article>`;
}

// Anexo: fornecedores consultados e atualização do preço por índice, item a item.
function cprHtmlMemoria(cotacoes) {
    const blocos = cotacoes.map(({ item, n }) => {
        const r = item.retroativo || {};
        const forn = (r.fornecedores || []).filter(f => f && (f.nome || f.valor));
        const valores = forn.map(f => cprNum(f.valor)).filter(v => v > 0);
        const menor = valores.length ? Math.min(...valores) : null;
        const media = r.metodoPreco === 'MEDIA';
        const base = cprNum(r.base);
        const iIni = cprNum(r.indIni), iFin = cprNum(r.indFin);
        const temIndice = iIni > 0 && iFin > 0;
        const fator = temIndice ? iFin / iIni : 1;

        const tabForn = forn.length ? `
            <table class="cpr-mini">
                <thead><tr><th>Fornecedor consultado</th><th class="n">Valor (R$)</th></tr></thead>
                <tbody>
                    ${forn.map(f => `<tr class="${!media && cprNum(f.valor) === menor ? 'adotado' : ''}"><td>${escapeHTML(f.nome || '—')}</td><td class="n">${cprFmt(f.valor)}</td></tr>`).join('')}
                    <tr class="res"><td>${media ? 'Média aritmética' : 'Menor preço'} (adotado)</td><td class="n">${cprFmt(base)}</td></tr>
                </tbody>
            </table>` : `<table class="cpr-mini"><tbody><tr class="res"><td>Preço cotado</td><td class="n">${cprFmt(base)}</td></tr></tbody></table>`;

        const tabIndice = temIndice ? `
            <table class="cpr-mini">
                <thead><tr><th>Atualização por índice (INCC-DI)</th><th class="n">Valor</th></tr></thead>
                <tbody>
                    <tr><td>Preço cotado (A)</td><td class="n">R$ ${cprFmt(base)}</td></tr>
                    <tr><td>Índice na cotação — ${cprData(r.dataIni)} (B)</td><td class="n">${cprFmt(iIni, 3)}</td></tr>
                    <tr><td>Índice na data-base — ${cprData(r.dataFin)} (C)</td><td class="n">${cprFmt(iFin, 3)}</td></tr>
                    <tr><td>Fator (C ÷ B)</td><td class="n">${fator.toFixed(4).replace('.', ',')}</td></tr>
                    <tr class="res"><td>Preço adotado (A × fator)</td><td class="n">R$ ${cprFmt(item.preco)}</td></tr>
                </tbody>
            </table>` : `
            <table class="cpr-mini"><tbody><tr class="res"><td>Preço adotado (sem atualização por índice)</td><td class="n">R$ ${cprFmt(item.preco)}</td></tr></tbody></table>`;

        return `
            <div class="cpr-cot">
                <div class="cpr-cot-tit"><span class="cpr-ref">C${n}</span><span>${escapeHTML(item.descricao || '')}</span></div>
                <div class="cpr-cot-grade">${tabForn}${tabIndice}</div>
            </div>`;
    }).join('');

    return `
        <section class="cpr-mem">
            <h2>Memória de cálculo — insumos cotados no mercado</h2>
            <p>Os insumos abaixo não constam das tabelas de referência e tiveram o preço obtido por cotação de mercado.
            Quando a cotação é de mês diferente da data-base do orçamento, o preço é levado à data-base pela razão entre os
            índices dos dois meses, para que todos os custos fiquem no mesmo marco temporal.</p>
            ${blocos}
        </section>`;
}

                                async function exportarProcessos() {
                                    const rows = window.currentVisibleRows || [];
                                    if (rows.length === 0) {
                                        alert("Nenhum dado visível para exportar.");
                                        return;
                                    }

                                    const btn = document.getElementById('btn-reuniao-export');
                                    if (btn) { btn.disabled = true; btn.innerHTML = '<span class="spinner-border spinner-border-sm"></span> Gerando...'; }

                                    try {
                                        // ExcelJS é baixado sob demanda (primeira exportação)
                                        await window.carregarBiblioteca('exceljs');

                                        const now = new Date();
                                        const dateExport = now.toLocaleDateString('pt-BR') + ' ' + now.toLocaleTimeString('pt-BR');
                                        const userName = sessionStorage.getItem('sop_user_name') || 'Não identificado';

                                        // Coletar filtros ativos
                                        const filtrosAtivos = [];
                                        const metaVal = document.getElementById('meetingMetaSelect')?.value;
                                        const priorVal = document.getElementById('meetingPrioritarioSelect')?.value;
                                        const searchVal = document.getElementById('meetingSearch')?.value?.trim();
                                        if (metaVal) filtrosAtivos.push(`Meta: ${metaVal}`);
                                        if (priorVal) filtrosAtivos.push(`Prioritário: ${priorVal}`);
                                        if (searchVal) filtrosAtivos.push(`Busca: "${searchVal}"`);
                                        // Multi-selects de status e fiscal
                                        const statusSel = Array.from(document.getElementById('meetingStatusSelect')?.selectedOptions || []).map(o => o.text).filter(t => t !== 'Todos');
                                        const fiscalSel = Array.from(document.getElementById('meetingFiscalSelect')?.selectedOptions || []).map(o => o.text).filter(t => t !== 'Todos');
                                        if (statusSel.length > 0) filtrosAtivos.push(`Status: ${statusSel.join(', ')}`);
                                        if (fiscalSel.length > 0) filtrosAtivos.push(`Fiscal: ${fiscalSel.join(', ')}`);
                                        const filtrosStr = filtrosAtivos.length > 0 ? filtrosAtivos.join(' | ') : 'Sem filtros aplicados';

                                        //  Criar workbook ExcelJS 
                                        const workbook = new ExcelJS.Workbook();
                                        workbook.creator = 'GECOPE / SOP-CE';
                                        workbook.created = now;
                                        const ws = workbook.addWorksheet('Processos GECOPE', {
                                            pageSetup: { paperSize: 9, orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0 }
                                        });

                                        //  PALETA DE CORES SOP 
                                        const COR_VERDE = '008F3D';   // Verde SOP principal
                                        const COR_VERDE_DARK = '007233';
                                        const COR_VERDE_CLARO = 'E8F5E9';   // fundo bloco logo
                                        const COR_CINZA_CLARO = 'F5F5F5';   // fundo linhas zebra
                                        const COR_HEADER_BG = '1B5E20';   // Verde escuro para cabeçalho da tabela
                                        const COR_META_BG = 'EEF8F1';   // Fundo linha de metadados

                                        //  DEFINIO DAS COLUNAS (LARGURAS FIXAS CONFORME SOLICITADO) 
                                        const colConfig = [
                                            { key: 'prioritario', header: 'Prioritário', width: 11 },
                                            { key: 'processo', header: 'Processo', width: 23 },
                                            { key: 'metaStatus', header: 'Meta (Status)', width: 16 },
                                            { key: 'dataMeta', header: 'Data Meta', width: 16 },
                                            { key: 'status', header: 'Status', width: 32 },
                                            { key: 'analista', header: 'Analista', width: 12 },
                                            { key: 'dataAbertura', header: 'Data Abertura', width: 16 },
                                            { key: 'dias', header: 'Dias', width: 9 },
                                            { key: 'contratante', header: 'Contratante', width: 14 },
                                            { key: 'contratada', header: 'Contratada', width: 35 },
                                            { key: 'descricao', header: 'Descrição', width: 75 },
                                        ];
                                        const totalCols = colConfig.length; // 11
                                        const ROW_MIN_H = 20;

                                        // Aplicar larguras fixas e chaves
                                        colConfig.forEach((c, i) => {
                                            ws.getColumn(i + 1).width = c.width;
                                            ws.getColumn(i + 1).key = c.key;
                                        });

                                        // 
                                        // LINHA 1  BLOCO LOGO (SOP-CE simulado)
                                        // 
                                        ws.mergeCells(1, 1, 2, 2);
                                        const logoCell = ws.getCell('A1');
                                        logoCell.value = 'SOP-CE';
                                        logoCell.font = { name: 'Montserrat', bold: true, size: 22, color: { argb: 'FF' + COR_VERDE } };
                                        logoCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF' + COR_VERDE_CLARO } };
                                        logoCell.alignment = { vertical: 'middle', horizontal: 'center' };
                                        logoCell.border = {
                                            top: { style: 'medium', color: { argb: 'FF' + COR_VERDE } },
                                            left: { style: 'medium', color: { argb: 'FF' + COR_VERDE } },
                                            bottom: { style: 'medium', color: { argb: 'FF' + COR_VERDE } },
                                            right: { style: 'thin', color: { argb: 'FF' + COR_VERDE } },
                                        };

                                        // Células C1 e C2  Texto institucional
                                        ws.mergeCells(1, 3, 1, 6);
                                        const instCell1 = ws.getCell('C1');
                                        instCell1.value = 'ESTADO DO CEARÁ';
                                        instCell1.font = { name: 'Montserrat', bold: true, size: 12, color: { argb: 'FF333333' } };
                                        instCell1.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF' + COR_VERDE_CLARO } };
                                        instCell1.alignment = { vertical: 'middle', horizontal: 'left' };

                                        ws.mergeCells(2, 3, 2, 6);
                                        const instCell2 = ws.getCell('C2');
                                        instCell2.value = 'SUPERINTENDÊNCIA DE OBRAS PÚBLICAS';
                                        instCell2.font = { name: 'Montserrat', bold: true, size: 11, color: { argb: 'FF' + COR_VERDE_DARK } };
                                        instCell2.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF' + COR_VERDE_CLARO } };
                                        instCell2.alignment = { vertical: 'middle', horizontal: 'left' };

                                        // Células G1-K2  Título do relatório
                                        ws.mergeCells(1, 7, 2, totalCols);
                                        const tituloCell = ws.getCell('G1');
                                        tituloCell.value = 'RELATÓRIO DE PROCESSOS  GECOPE';
                                        tituloCell.font = { name: 'Montserrat', bold: true, size: 16, color: { argb: 'FFFFFFFF' } };
                                        tituloCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF' + COR_VERDE } };
                                        tituloCell.alignment = { vertical: 'middle', horizontal: 'center' };
                                        tituloCell.border = {
                                            top: { style: 'medium', color: { argb: 'FF' + COR_VERDE_DARK } },
                                            right: { style: 'medium', color: { argb: 'FF' + COR_VERDE_DARK } },
                                            bottom: { style: 'medium', color: { argb: 'FF' + COR_VERDE_DARK } },
                                        };

                                        // Alturas do bloco de cabeçalho institucional (Título com altura de 22 conforme pedido)
                                        ws.getRow(1).height = 22;
                                        ws.getRow(2).height = 22;

                                        // 
                                        // LINHA 3  METADADOS
                                        // 
                                        ws.mergeCells(3, 1, 3, 4);
                                        const metaDataCell = ws.getCell('A3');
                                        metaDataCell.value = `Exportado em: ${dateExport}`;
                                        metaDataCell.font = { name: 'Montserrat', italic: true, size: 9, color: { argb: 'FF555555' } };
                                        metaDataCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF' + COR_META_BG } };
                                        metaDataCell.alignment = { vertical: 'middle', horizontal: 'left' };

                                        ws.mergeCells(3, 5, 3, 7);
                                        const metaUserCell = ws.getCell('E3');
                                        metaUserCell.value = `Usuário: ${userName}`;
                                        metaUserCell.font = { name: 'Montserrat', italic: true, size: 9, color: { argb: 'FF555555' } };
                                        metaUserCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF' + COR_META_BG } };
                                        metaUserCell.alignment = { vertical: 'middle', horizontal: 'left' };

                                        ws.mergeCells(3, 8, 3, totalCols);
                                        const metaFiltCell = ws.getCell('H3');
                                        metaFiltCell.value = `Filtros: ${filtrosStr}`;
                                        metaFiltCell.font = { name: 'Montserrat', italic: true, size: 9, color: { argb: 'FF555555' } };
                                        metaFiltCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF' + COR_META_BG } };
                                        metaFiltCell.alignment = { vertical: 'middle', horizontal: 'left' };

                                        ws.getRow(3).height = Math.max(ROW_MIN_H, 16);

                                        // 
                                        // LINHA 4  CONTADOR DE REGISTROS
                                        // 
                                        ws.mergeCells(4, 1, 4, totalCols);
                                        const countCell = ws.getCell('A4');
                                        countCell.value = `Total de registros exportados: ${rows.length}`;
                                        countCell.font = { name: 'Montserrat', bold: true, size: 10, color: { argb: 'FF' + COR_VERDE_DARK } };
                                        countCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF0FFF4' } };
                                        countCell.alignment = { vertical: 'middle', horizontal: 'center' };
                                        ws.getRow(4).height = Math.max(ROW_MIN_H, 16);

                                        // 
                                        // LINHA 5  CABEALHO DA TABELA
                                        // 
                                        const TABLE_HEADER_ROW = 5;
                                        const headerRow = ws.getRow(TABLE_HEADER_ROW);
                                        headerRow.height = Math.max(ROW_MIN_H, 22);

                                        colConfig.forEach((c, i) => {
                                            const cell = headerRow.getCell(i + 1);
                                            cell.value = c.header;
                                            cell.font = { name: 'Montserrat', bold: true, size: 10, color: { argb: 'FFFFFFFF' } };
                                            cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF' + COR_HEADER_BG } };
                                            cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: false };
                                            cell.border = {
                                                top: { style: 'medium', color: { argb: 'FFFFFFFF' } },
                                                bottom: { style: 'medium', color: { argb: 'FFFFFFFF' } },
                                                left: { style: 'thin', color: { argb: 'FF2E7D32' } },
                                                right: { style: 'thin', color: { argb: 'FF2E7D32' } },
                                            };
                                        });

                                        // 
                                        // LINHAS DE DADOS
                                        // 
                                        rows.forEach((d, idx) => {
                                            const metaSt = getMetaSt(d);
                                            const metaDate = getMetaDate(d)?.toLocaleDateString('pt-BR') || '';
                                            const abert = dateParaInput(d.dataAbertura);
                                            const dias = (d.dataAbertura instanceof Date)
                                                ? Math.floor((new Date() - d.dataAbertura) / (1000 * 60 * 60 * 24))
                                                : null;

                                            const rowNum = TABLE_HEADER_ROW + 1 + idx;
                                            const dataRow = ws.getRow(rowNum);

                                            // Ajuste Dinâmico de Altura para Legibilidade (Folga na Altura)
                                            const descText = d.descricao || '';
                                            const numLines = Math.max(1, Math.ceil(descText.length / 75), (descText.match(/\n/g) || []).length + 1);
                                            if (numLines > 1) {
                                                dataRow.height = (numLines * 15) + 12; // Folga proporcional
                                            } else {
                                                dataRow.height = 22; // Altura padrão com folga
                                            }

                                            const cellsData = [
                                                { v: isPrioritario(d) ? 'Sim' : 'Não', hz: 'center', bold: isPrioritario(d) },
                                                { v: String(d.processo || ''), hz: 'center', bold: true, font: 9.5 },
                                                { v: metaSt, hz: 'center' },
                                                { v: metaDate, hz: 'center' },
                                                { v: formatStatusDisplay(d.status) || '', hz: 'left' },
                                                { v: d.analista || '', hz: 'center' },
                                                { v: abert, hz: 'center' },
                                                { v: dias, hz: 'center' },
                                                { v: d.contratante || '', hz: 'center' },
                                                { v: d.contratada || '', hz: 'left' },
                                                { v: d.descricao || '', hz: 'justify' },
                                            ];

                                            cellsData.forEach((cd, ci) => {
                                                const cell = dataRow.getCell(ci + 1);
                                                cell.value = (cd.v !== null && cd.v !== '') ? cd.v : '';
                                                cell.font = {
                                                    name: 'Montserrat',
                                                    size: cd.font || 9,
                                                    bold: cd.bold || false,
                                                    color: { argb: 'FF222222' }
                                                };
                                                cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFFFFF' } };
                                                cell.alignment = {
                                                    vertical: 'middle',
                                                    horizontal: cd.hz || 'left',
                                                    wrapText: true  // Permitir ajuste na altura
                                                };
                                                cell.border = {
                                                    top: { style: 'hair', color: { argb: 'FFDDDDDD' } },
                                                    bottom: { style: 'hair', color: { argb: 'FFDDDDDD' } },
                                                    left: { style: 'hair', color: { argb: 'FFDDDDDD' } },
                                                    right: { style: 'hair', color: { argb: 'FFDDDDDD' } },
                                                };
                                                if (ci === 7 && typeof cd.v === 'number') { cell.numFmt = '0'; }
                                                if (ci === 1) { cell.value = String(cd.v); cell.numFmt = '@'; }
                                            });

                                            // Prioritário: apenas realça o texto da célula "Sim" em verde
                                            if (isPrioritario(d)) {
                                                dataRow.getCell(1).font = { name: 'Montserrat', bold: true, size: 9, color: { argb: 'FF008F3D' } };
                                            }
                                        });

                                        // 
                                        // FREEZE PANES  congelar até linha 5 (cabeçalho)
                                        // 
                                        ws.views = [{
                                            state: 'frozen',
                                            xSplit: 0,
                                            ySplit: TABLE_HEADER_ROW,
                                            topLeftCell: `A${TABLE_HEADER_ROW + 1}`,
                                            activeCell: 'A6'
                                        }];

                                        // 
                                        // AUTOFILTER na linha do cabeçalho da tabela
                                        // 
                                        ws.autoFilter = {
                                            from: { row: TABLE_HEADER_ROW, column: 1 },
                                            to: { row: TABLE_HEADER_ROW, column: totalCols }
                                        };

                                        // 
                                        // GERAR E BAIXAR ARQUIVO
                                        // 
                                        const dateStr = now.toISOString().split('T')[0];
                                        const hh = String(now.getHours()).padStart(2, '0');
                                        const mm = String(now.getMinutes()).padStart(2, '0');
                                        const fileName = `Processos_GECOPE_${dateStr}_${hh}${mm}.xlsx`;

                                        const buffer = await workbook.xlsx.writeBuffer();
                                        const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
                                        const url = URL.createObjectURL(blob);
                                        const a = document.createElement('a');
                                        a.href = url;
                                        a.download = fileName;
                                        document.body.appendChild(a);
                                        a.click();
                                        setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 800); // Reduced cleanup delay

                                        if (btn) { btn.disabled = false; btn.innerHTML = '<i class="bi bi-file-earmark-excel"></i> Exportar'; }
                                        // Feedback discreto (sem alert que interrompe)
                                        btn && (btn.innerHTML = '<i class="bi bi-check-lg text-success"></i> Exportado!');
                                        setTimeout(() => { if (btn) btn.innerHTML = '<i class="bi bi-file-earmark-excel"></i> Exportar'; }, 2000); // Reduced feedback time

                                    } catch (err) {
                                        console.error("Erro na exportação ExcelJS:", err);
                                        if (btn) { btn.disabled = false; btn.innerHTML = '<i class="bi bi-file-earmark-excel"></i> Excel'; }
                                        alert(" Ocorreu um erro ao gerar a planilha. Verifique o console para detalhes.");
                                    }
                                }

                                async function exportarProcessosPDF() {
                                    const rows = window.currentVisibleRows || [];
                                    if (rows.length === 0) {
                                        alert("Nenhum dado visível para exportar.");
                                        return;
                                    }

                                    const btn = document.getElementById('btn-reuniao-pdf');
                                    if (btn) { btn.disabled = true; btn.innerHTML = '<span class="spinner-border spinner-border-sm"></span>...'; }

                                    try {
                                        await window.carregarBiblioteca('jspdf');
                                        const { jsPDF } = window.jspdf;
                                        const doc = new jsPDF('l', 'mm', 'a4'); // Paisagem

                                        // Título e Metadados
                                        const now = new Date();
                                        const dateStr = now.toLocaleDateString('pt-BR') + ' ' + now.toLocaleTimeString('pt-BR');

                                        doc.setFontSize(16);
                                        doc.setTextColor(0, 143, 61); // Verde SOP
                                        doc.text('RELATÓRIO DE PROCESSOS - GECOPE', 14, 15);

                                        doc.setFontSize(10);
                                        doc.setTextColor(100);
                                        doc.text(`Exportado em: ${dateStr}`, 14, 22);
                                        doc.text(`Total de registros: ${rows.length}`, 14, 27);

                                        const tableData = rows.map(d => [
                                            isPrioritario(d) ? 'SIM' : 'NÃO',
                                            d.processo || '-',
                                            getMetaSt(d),
                                            getMetaDate(d)?.toLocaleDateString('pt-BR') || '-',
                                            formatStatusDisplay(d.status) || '-',
                                            d.analista || '-',
                                            d.dataAbertura instanceof Date ? d.dataAbertura.toLocaleDateString('pt-BR') : '-',
                                            d.dataAbertura instanceof Date ? Math.floor((new Date() - d.dataAbertura) / (1000 * 60 * 60 * 24)) : '-',
                                            d.contratante || '-',
                                            d.contratada || '-',
                                            d.descricao || '-'
                                        ]);

                                        doc.autoTable({
                                            startY: 32,
                                            head: [['Prior.', 'Processo', 'Meta', 'Data Meta', 'Status', 'Analista', 'Abertura', 'Dias', 'Contratante', 'Contratada', 'Descrição']],
                                            body: tableData,
                                            theme: 'grid',
                                            headStyles: { fillColor: [27, 94, 32], textColor: [255, 255, 255], fontSize: 8 },
                                            styles: { fontSize: 7, cellPadding: 1, overflow: 'linebreak' },
                                            columnStyles: {
                                                0: { cellWidth: 10 },
                                                1: { cellWidth: 25 },
                                                4: { cellWidth: 35 },
                                                10: { cellWidth: 'auto' }
                                            },
                                            margin: { left: 10, right: 10 }
                                        });

                                        const fileName = `Processos_GECOPE_${now.toISOString().split('T')[0]}.pdf`;
                                        doc.save(fileName);

                                        if (btn) { btn.disabled = false; btn.innerHTML = '<i class="bi bi-file-earmark-pdf"></i> PDF'; }
                                    } catch (err) {
                                        console.error("Erro na exportação PDF:", err);
                                        if (btn) { btn.disabled = false; btn.innerHTML = '<i class="bi bi-file-earmark-pdf"></i> PDF'; }
                                        alert("Erro ao gerar PDF.");
                                    }
                                }
