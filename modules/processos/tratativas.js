/* ============================================================================
 * Tratativas com a Fiscalização (03/12/2026) — window.GecopeTratativas
 *
 * Pequenas atas das conversas da GECOPE com o fiscal sobre um processo, com compromisso de
 * prazo opcional. Banco: sql/create_processo_tratativas.sql (tabela processo_tratativas).
 *
 *   - Lista de Processos: `botaoHTML(d)` desenha o botão da coluna Ações; ele "acende"
 *     (vermelho, pulsando) quando há compromisso pendente com o prazo vencido.
 *     `carregar()` traz só o resumo leve (processo_id, prazo, situação) de todos os processos.
 *   - Janela: `abrir(processoId)` — calendário do mês (contatos e prazos), resumo do
 *     histórico, compromissos em aberto e linha do tempo das atas.
 *   - Quem registra/altera: só admin (o banco também barra). Fiscal e gerente só leem.
 *   - "Vencido" é calculado aqui (pendente e prazo < hoje, dias corridos), nunca gravado.
 *   - Cumprimento automático (chegada à GECOPE pelo SUITE, APROVADO ou ARQUIVADO) é feito por
 *     gatilho no banco; a tela só mostra.
 * ========================================================================== */
(function () {
    'use strict';

    const TIPOS = {
        despacho: 'Despacho do processo à GECOPE',
        documento: 'Envio de documento',
        planilha: 'Correção de planilha',
        outro: 'Outra providência'
    };
    const MEIOS = {
        reuniao: ['Reunião presencial', 'bi-people-fill'],
        telefone: ['Telefone', 'bi-telephone-fill'],
        whatsapp: ['WhatsApp', 'bi-whatsapp'],
        email: ['E-mail', 'bi-envelope-fill'],
        videochamada: ['Videochamada', 'bi-camera-video-fill'],
        outro: ['Outro', 'bi-chat-dots-fill']
    };
    const MESES = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'];
    const SEMANA = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];
    const FILTROS = {
        aberto: 'Prazos em aberto',
        cumprido: 'Cumpridos no prazo',
        perdido: 'Prazos não cumpridos'
    };

    // processo_id -> { total, pendentes: [prazoISO, ...] }
    let resumo = new Map();
    // false quando a tabela ainda não existe no banco (SQL não aplicado): o botão não aparece.
    let disponivel = true;
    let carregando = null;

    // Estado da janela aberta
    // original: ids cujas atas estruturadas estão mostrando o texto digitado
    const J = { pid: null, itens: [], abertos: new Set(), original: new Set(), organizando: new Set(), ano: 0, mes: 0, dia: null, filtro: null, modo: 'lista', form: null, seq: 0, focoAntes: null };

    // ---------------------------------------------------------------- utilidades
    const esc = (s) => (typeof escapeHTML === 'function'
        ? escapeHTML(s == null ? '' : s)
        : String(s == null ? '' : s).replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m])));
    const pad = n => String(n).padStart(2, '0');
    const isoLocal = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    const hojeISO = () => isoLocal(new Date());
    const fmt = iso => (iso ? String(iso).slice(0, 10).split('-').reverse().join('/') : '—');
    const fmtCurto = iso => (iso ? fmt(iso).slice(0, 5) : '');
    // b − a em dias corridos (datas ISO yyyy-mm-dd)
    const diasEntre = (a, b) => Math.round((Date.UTC(+b.slice(0, 4), +b.slice(5, 7) - 1, +b.slice(8, 10)) - Date.UTC(+a.slice(0, 4), +a.slice(5, 7) - 1, +a.slice(8, 10))) / 86400000);
    const plural = (n, s, p) => `${n} ${n === 1 ? s : p}`;
    const ehAdmin = () => (typeof getCurrentUserRole === 'function' ? getCurrentUserRole() : '') === 'admin';
    const meuEmail = () => (typeof getCurrentUserEmail === 'function' ? getCurrentUserEmail() : '').toLowerCase();
    const processoDe = pid => (window.allData || []).find(r => r.id === pid) || null;
    const tabelaAusente = err => /does not exist|schema cache|relation .*processo_tratativas/i.test((err && err.message) || '');

    function atualizarLista() {
        if (typeof updateReuniao === 'function') {
            try { updateReuniao(); } catch (e) { console.warn('[Tratativas] updateReuniao:', e); }
        }
        // Painel geral (tratativas-painel.js): número da aba e, se estiver aberto, os dados.
        if (window.GecopeTratativasPainel) {
            try { GecopeTratativasPainel.atualizarAba(); } catch (e) { /* o painel nunca bloqueia a lista */ }
        }
    }

    function atividade(texto, d) {
        if (typeof registrarAtividade !== 'function' || !d) return;
        try { registrarAtividade('PROCESSO', `${texto} no processo Nº ${d.processo}`, d.processo, d.descricao || '', d.fiscal || ''); } catch (e) { /* o registro de atividade nunca bloqueia */ }
    }

    // ---------------------------------------------------------------- resumo da lista
    async function carregar() {
        if (carregando) return carregando;
        carregando = (async () => {
            const novo = new Map();
            const PAG = 1000;
            for (let de = 0; ; de += PAG) {
                const { data, error } = await sbClient
                    .from('processo_tratativas')
                    .select('processo_id, compromisso_prazo, compromisso_situacao')
                    .range(de, de + PAG - 1);
                if (error) {
                    if (tabelaAusente(error)) disponivel = false;
                    console.warn('[Tratativas] resumo não carregou:', error.message);
                    return;
                }
                (data || []).forEach(t => {
                    const r = novo.get(t.processo_id) || { total: 0, pendentes: [] };
                    r.total++;
                    if (t.compromisso_situacao === 'pendente' && t.compromisso_prazo) r.pendentes.push(t.compromisso_prazo);
                    novo.set(t.processo_id, r);
                });
                if (!data || data.length < PAG) break;
            }
            disponivel = true;
            resumo = novo;
            atualizarLista();
        })().finally(() => { carregando = null; });
        return carregando;
    }

    function resumirItens(pid, itens) {
        if (!itens.length) { resumo.delete(pid); return; }
        resumo.set(pid, {
            total: itens.length,
            pendentes: itens.filter(t => t.compromisso_situacao === 'pendente' && t.compromisso_prazo).map(t => t.compromisso_prazo)
        });
    }

    // nivel: nenhum | registros | prazo | proximo | vencido
    function estado(pid) {
        const r = resumo.get(pid);
        if (!r) return { nivel: 'nenhum', total: 0 };
        if (r.pendentes.length) {
            const prazo = r.pendentes.slice().sort()[0];
            const dias = diasEntre(hojeISO(), prazo);
            return { nivel: dias < 0 ? 'vencido' : dias <= 1 ? 'proximo' : 'prazo', prazo, dias, total: r.total, nPend: r.pendentes.length };
        }
        return { nivel: 'registros', total: r.total };
    }

    const ehVencido = pid => estado(pid).nivel === 'vencido';

    // Botão da lista: só o ícone (cabe na barra de ações da linha). O estado vem da cor e do selo
    // no canto: número de tratativas (cinza), dias restantes (azul/âmbar) ou "!" (vencido, pulsando).
    function botaoHTML(d) {
        if (!disponivel || !d || !d.id) return '';
        const e = estado(d.id);
        let ico = 'bi-chat-square-text', selo = '', titulo;
        if (e.nivel === 'nenhum') {
            titulo = ehAdmin() ? 'Registrar tratativa com a Fiscalização' : 'Nenhuma tratativa com a Fiscalização';
        } else if (e.nivel === 'registros') {
            ico = 'bi-chat-square-text-fill';
            selo = String(e.total);
            titulo = `${plural(e.total, 'tratativa registrada', 'tratativas registradas')} com a Fiscalização, sem prazo em aberto`;
        } else {
            ico = e.nivel === 'vencido' ? 'bi-alarm-fill' : 'bi-hourglass-split';
            selo = e.dias < 0 ? '!' : String(e.dias);
            const quando = e.dias < 0 ? `venceu há ${plural(-e.dias, 'dia', 'dias')}`
                : e.dias === 0 ? 'vence hoje' : e.dias === 1 ? 'vence amanhã' : `faltam ${e.dias} dias`;
            titulo = `Prazo da Fiscalização: ${fmt(e.prazo)} (${quando})`
                + (e.nPend > 1 ? ` · ${e.nPend} compromissos em aberto` : '');
        }
        return `<button type="button" class="proc-acao-btn trt-btn is-${e.nivel}" onclick="GecopeTratativas.abrir('${esc(d.id)}')" title="${esc(titulo)}" aria-label="${esc(titulo)}">`
            + `<i class="bi ${ico}" aria-hidden="true"></i>${selo ? `<span class="trt-selo">${esc(selo)}</span>` : ''}</button>`;
    }

    // ---------------------------------------------------------------- situação de um compromisso
    // Devolve { cls, txt, grupo } — grupo: aberto | cumprido | perdido | neutro
    function situacao(t, itens) {
        if (!t.compromisso_tipo) return null;
        const hoje = hojeISO();
        const p = t.compromisso_prazo;
        const s = t.compromisso_situacao;
        if (s === 'pendente') {
            const d = diasEntre(hoje, p);
            if (d < 0) return { cls: 'vencido', grupo: 'perdido', txt: `Vencido há ${plural(-d, 'dia', 'dias')}`, curto: `Vencido há ${plural(-d, 'dia', 'dias')}`, ico: 'bi-alarm' };
            if (d === 0) return { cls: 'proximo', grupo: 'aberto', txt: 'Vence hoje', curto: 'Vence hoje', ico: 'bi-hourglass-split' };
            if (d === 1) return { cls: 'proximo', grupo: 'aberto', txt: 'Vence amanhã', curto: 'Vence amanhã', ico: 'bi-hourglass-split' };
            return { cls: 'prazo', grupo: 'aberto', txt: `Faltam ${d} dias`, curto: `Faltam ${d} dias`, ico: 'bi-hourglass-split' };
        }
        if (s === 'cumprido') {
            const atraso = diasEntre(p, t.cumprido_em);
            const origem = t.cumprido_por === 'SUITE' ? ' · chegada à GECOPE no SUITE'
                : /^STATUS:/.test(t.cumprido_por || '') ? ` · processo ${t.cumprido_por.slice(8).toLowerCase()}`
                    : '';
            if (atraso > 0) return { cls: 'atraso', grupo: 'perdido', txt: `Cumprido em ${fmt(t.cumprido_em)}, ${plural(atraso, 'dia', 'dias')} após o prazo${origem}`, curto: 'Cumprido com atraso', ico: 'bi-exclamation-circle' };
            return { cls: 'cumprido', grupo: 'cumprido', txt: `Cumprido em ${fmt(t.cumprido_em)}${origem}`, curto: 'Cumprido no prazo', ico: 'bi-check2-circle' };
        }
        if (s === 'repactuado') {
            const novo = itens.find(x => x.repactua_id === t.id);
            const perdeu = novo && novo.data_contato > p;
            const npz = novo && novo.compromisso_prazo ? ` para ${fmt(novo.compromisso_prazo)}` : '';
            return perdeu
                ? { cls: 'atraso', grupo: 'perdido', txt: `Não cumprido · repactuado${npz} depois de vencer`, curto: 'Não cumprido', ico: 'bi-exclamation-circle' }
                : { cls: 'neutro', grupo: 'neutro', txt: `Repactuado${npz} antes de vencer`, curto: 'Repactuado', ico: 'bi-arrow-repeat' };
        }
        return { cls: 'neutro', grupo: 'neutro', txt: 'Compromisso cancelado', curto: 'Cancelado', ico: 'bi-x-circle' };
    }

    // ---------------------------------------------------------------- janela
    function garantirJanela() {
        let fundo = document.getElementById('trtFundo');
        if (fundo) return fundo;
        fundo = document.createElement('div');
        fundo.id = 'trtFundo';
        fundo.className = 'trt-fundo';
        fundo.hidden = true;
        fundo.innerHTML = `
          <div class="trt-janela" role="dialog" aria-modal="true" aria-labelledby="trtTitulo">
            <header class="trt-topo">
              <span class="trt-topo-ico" aria-hidden="true"><i class="bi bi-journal-text"></i></span>
              <div class="trt-topo-txt">
                <h2 id="trtTitulo">Tratativas com a Fiscalização</h2>
                <div class="trt-topo-sub" id="trtSub"></div>
              </div>
              <button type="button" class="trt-fechar" data-acao="fechar" aria-label="Fechar"><i class="bi bi-x-lg"></i></button>
            </header>
            <div class="trt-corpo">
              <aside class="trt-lado">
                <div class="trt-cal-nav">
                  <div class="trt-cal-mes" id="trtMes" aria-live="polite"></div>
                  <button type="button" class="trt-cal-hoje" data-acao="hoje">Hoje</button>
                  <button type="button" class="trt-cal-seta" data-acao="mes-ant" aria-label="Mês anterior"><i class="bi bi-chevron-left"></i></button>
                  <button type="button" class="trt-cal-seta" data-acao="mes-prox" aria-label="Próximo mês"><i class="bi bi-chevron-right"></i></button>
                </div>
                <div class="trt-cal" id="trtCal"></div>
                <div class="trt-cal-legenda" aria-hidden="true">
                  <span><i class="trt-pt is-contato"></i>Contato</span>
                  <span><i class="trt-pt is-prazo"></i>Prazo</span>
                  <span><i class="trt-pt is-vencido"></i>Vencido</span>
                  <span><i class="trt-pt is-cumprido"></i>Cumprido</span>
                </div>
                <div class="trt-chips" id="trtChips"></div>
              </aside>
              <main class="trt-principal" id="trtPrincipal"></main>
            </div>
          </div>`;
        document.body.appendChild(fundo);

        fundo.addEventListener('mousedown', ev => { if (ev.target === fundo && J.modo === 'lista') fechar(); });
        fundo.addEventListener('keydown', ev => {
            if (ev.key === 'Escape' && !document.querySelector('.swal2-container')) { ev.preventDefault(); fechar(); }
        });
        fundo.addEventListener('click', aoClicar);
        return fundo;
    }

    async function abrir(pid) {
        const d = processoDe(pid);
        if (!d) return;
        const fundo = garantirJanela();
        const seq = ++J.seq;
        const h = new Date();
        Object.assign(J, { pid, itens: [], abertos: new Set(), ano: h.getFullYear(), mes: h.getMonth(), dia: null, filtro: null, modo: 'lista', form: null });
        J.focoAntes = document.activeElement;

        document.getElementById('trtSub').innerHTML = `<span class="trt-nup">${esc(d.processo)}</span>`
            + `<span><i class="bi bi-person-fill"></i> ${esc(d.fiscal || 'Fiscal não informado')}</span>`
            + (d.descricao ? `<span class="trt-desc" title="${esc(d.descricao)}">${esc(d.descricao)}</span>` : '');
        document.getElementById('trtPrincipal').innerHTML = '<div class="trt-vazio-cheio"><p>Carregando…</p></div>';
        fundo.querySelector('.trt-janela').classList.add('is-vazia');
        fundo.querySelector('.trt-janela').classList.remove('is-form');
        fundo.hidden = false;
        document.body.classList.add('trt-aberta');
        renderLado();
        fundo.querySelector('.trt-fechar').focus();

        const ok = await recarregarItens(seq);
        if (!ok || seq !== J.seq) return;
        // Começa no mês do prazo em aberto mais urgente, se houver.
        const pend = J.itens.filter(t => t.compromisso_situacao === 'pendente').map(t => t.compromisso_prazo).sort()[0];
        if (pend) { J.ano = +pend.slice(0, 4); J.mes = +pend.slice(5, 7) - 1; }
        render();
    }

    async function recarregarItens(seq) {
        const { data, error } = await sbClient
            .from('processo_tratativas')
            .select('*')
            .eq('processo_id', J.pid)
            .order('data_contato', { ascending: false })
            .order('created_at', { ascending: false });
        if (seq !== undefined && seq !== J.seq) return false;
        if (error) {
            const msg = tabelaAusente(error)
                ? 'O registro de tratativas ainda não foi ativado no banco (falta aplicar sql/create_processo_tratativas.sql).'
                : 'Não foi possível carregar as tratativas: ' + error.message;
            document.getElementById('trtPrincipal').innerHTML = `<div class="trt-vazio is-erro">${esc(msg)}</div>`;
            return false;
        }
        J.itens = data || [];
        resumirItens(J.pid, J.itens);
        return true;
    }

    function fechar() {
        const fundo = document.getElementById('trtFundo');
        if (!fundo || fundo.hidden) return;
        if (J.modo === 'form' && J.form && J.form.sujo && !confirm('Descartar o registro que está sendo escrito?')) return;
        fundo.hidden = true;
        document.body.classList.remove('trt-aberta');
        J.seq++;
        J.modo = 'lista';
        atualizarLista();
        // Avisa o painel geral para recarregar (algo pode ter mudado na janela).
        document.dispatchEvent(new CustomEvent('gecope:tratativas-alteradas', { detail: { processoId: J.pid } }));
        if (J.focoAntes && document.contains(J.focoAntes)) try { J.focoAntes.focus(); } catch (e) { /* noop */ }
    }

    function render() {
        // Sem nenhuma tratativa: janela compacta, só a mensagem (e o botão de registrar, para admin).
        const janela = document.querySelector('#trtFundo .trt-janela');
        if (janela) {
            janela.classList.toggle('is-vazia', !J.itens.length);
            janela.classList.toggle('is-form', J.modo === 'form');
        }
        renderLado();
        if (J.modo === 'form') renderFormulario(); else renderPrincipal();
    }

    // ---------------------------------------------------------------- lado: calendário + resumo
    function marcasDoMes() {
        const marcas = new Map(); // iso -> Set de classes
        const add = (iso, cls) => {
            if (!iso) return;
            const k = String(iso).slice(0, 10);
            if (!marcas.has(k)) marcas.set(k, new Set());
            marcas.get(k).add(cls);
        };
        J.itens.forEach(t => {
            add(t.data_contato, 'is-contato');
            const s = situacao(t, J.itens);
            if (!s) return;
            if (t.compromisso_situacao === 'pendente') add(t.compromisso_prazo, s.cls === 'vencido' ? 'is-vencido' : 'is-prazo');
            else if (t.compromisso_situacao === 'cumprido') {
                add(t.compromisso_prazo, s.grupo === 'perdido' ? 'is-vencido' : 'is-prazo-ok');
                add(t.cumprido_em, 'is-cumprido');
            } else if (s.grupo === 'perdido') add(t.compromisso_prazo, 'is-vencido');
        });
        return marcas;
    }

    function renderLado() {
        const mesEl = document.getElementById('trtMes');
        if (!mesEl) return;
        mesEl.innerHTML = `${MESES[J.mes]} <small>${J.ano}</small>`;

        const marcas = marcasDoMes();
        const hoje = hojeISO();
        const primeiro = new Date(J.ano, J.mes, 1);
        const nDias = new Date(J.ano, J.mes + 1, 0).getDate();
        let html = SEMANA.map(s => `<span class="trt-cal-sem">${s}</span>`).join('');
        for (let i = 0; i < primeiro.getDay(); i++) html += '<span></span>';
        for (let dia = 1; dia <= nDias; dia++) {
            const iso = `${J.ano}-${pad(J.mes + 1)}-${pad(dia)}`;
            const m = marcas.get(iso);
            const cls = ['trt-cal-dia'];
            if (iso === hoje) cls.push('is-hoje');
            if (iso === J.dia) cls.push('is-sel');
            if (m) cls.push('tem-marca');
            const pts = m ? `<span class="trt-cal-pts">${['is-contato', 'is-prazo', 'is-prazo-ok', 'is-vencido', 'is-cumprido'].filter(c => m.has(c)).map(c => `<i class="trt-pt ${c}"></i>`).join('')}</span>` : '';
            const rotulo = `${dia} de ${MESES[J.mes]}${m ? ', com registros' : ''}`;
            html += `<button type="button" class="${cls.join(' ')}" data-acao="dia" data-dia="${iso}" aria-label="${rotulo}" aria-pressed="${iso === J.dia}"${m ? '' : ' tabindex="-1"'}>${dia}${pts}</button>`;
        }
        document.getElementById('trtCal').innerHTML = html;

        // Resumo (clicável: filtra o histórico)
        const cont = { aberto: 0, cumprido: 0, perdido: 0 };
        J.itens.forEach(t => { const s = situacao(t, J.itens); if (s && cont[s.grupo] !== undefined) cont[s.grupo]++; });
        const chip = (chave, ico, rot, n) => `<button type="button" class="trt-chip is-${chave}${J.filtro === chave ? ' is-ativo' : ''}" data-acao="filtro" data-filtro="${chave}" aria-pressed="${J.filtro === chave}"${n ? '' : ' disabled'}>`
            + `<span class="trt-chip-ico"><i class="bi ${ico}"></i></span><span class="trt-chip-rot">${rot}</span><b>${n}</b></button>`;
        document.getElementById('trtChips').innerHTML =
            `<div class="trt-chip is-total"><span class="trt-chip-ico"><i class="bi bi-journal-text"></i></span><span class="trt-chip-rot">Tratativas</span><b>${J.itens.length}</b></div>`
            + chip('aberto', 'bi-hourglass-split', FILTROS.aberto, cont.aberto)
            + chip('cumprido', 'bi-check2-circle', FILTROS.cumprido, cont.cumprido)
            + chip('perdido', 'bi-exclamation-triangle', FILTROS.perdido, cont.perdido);
    }

    // ---------------------------------------------------------------- principal: ficha + cards
    // Cada tratativa é um card fechado de uma linha (o que foi combinado, quando e a situação).
    // O clique abre o detalhe no próprio card, com as ações. Os compromissos em aberto vêm primeiro.
    function renderPrincipal() {
        const d = processoDe(J.pid) || {};
        const admin = ehAdmin();

        if (!J.itens.length) {
            document.getElementById('trtPrincipal').innerHTML = `<div class="trt-vazio-cheio">
                <span class="trt-vazio-ico" aria-hidden="true"><i class="bi bi-chat-square-text"></i></span>
                <h3>Nenhuma tratativa registrada</h3>
                <p>Ainda não há registro de conversa da GECOPE com a Fiscalização sobre este processo.</p>
                ${admin ? '<button type="button" class="trt-acao is-primario" data-acao="nova"><i class="bi bi-plus-lg"></i> Registrar tratativa</button>' : ''}
            </div>`;
            return;
        }

        const sigla = d.suite ? String(d.suite).toUpperCase().trim() : '';
        let suiteTxt = sigla || '—';
        if (sigla && d.suite_data_chegada) {
            const dias = diasEntre(isoLocal(new Date(d.suite_data_chegada)), hojeISO());
            if (dias >= 0) suiteTxt += ` · há ${plural(dias, 'dia', 'dias')}`;
        }
        let metaTxt = '—';
        try { const md = typeof getMetaDate === 'function' ? getMetaDate(d) : null; if (md) metaTxt = fmt(md.toISOString().slice(0, 10)); } catch (e) { /* sem meta */ }
        const status = typeof formatStatusDisplay === 'function' ? formatStatusDisplay(d.status) : (d.status || '—');
        const ficha = `<div class="trt-ficha">
            <div><span>Status</span><b>${esc(status || '—')}</b></div>
            <div><span>Setor no SUITE</span><b>${esc(suiteTxt)}</b></div>
            <div><span>Meta GECOPE</span><b>${esc(metaTxt)}</b></div>
        </div>`;

        let lista = J.itens;
        const filtros = [];
        if (J.dia) {
            lista = lista.filter(t => [t.data_contato, t.compromisso_prazo, t.cumprido_em].some(x => x && String(x).slice(0, 10) === J.dia));
            filtros.push(`<button type="button" class="trt-tag" data-acao="limpar-dia">${fmt(J.dia)} <i class="bi bi-x"></i></button>`);
        }
        if (J.filtro) {
            lista = lista.filter(t => { const s = situacao(t, J.itens); return s && s.grupo === J.filtro; });
            filtros.push(`<button type="button" class="trt-tag" data-acao="limpar-filtro">${esc(FILTROS[J.filtro])} <i class="bi bi-x"></i></button>`);
        }
        const abertos = lista.filter(t => t.compromisso_situacao === 'pendente')
            .sort((a, b) => a.compromisso_prazo.localeCompare(b.compromisso_prazo));
        const demais = lista.filter(t => t.compromisso_situacao !== 'pendente');

        let corpo;
        if (!lista.length) {
            corpo = `<div class="trt-vazio">${J.itens.length ? 'Nenhuma tratativa neste recorte.' : 'Nenhuma tratativa registrada com a Fiscalização para este processo.'}</div>`;
        } else {
            corpo = (abertos.length ? `<div class="trt-grupo">Em aberto</div><div class="trt-cards">${abertos.map(cardHTML).join('')}</div>` : '')
                + (demais.length ? `<div class="trt-grupo">${abertos.length ? 'Anteriores' : 'Tratativas'}</div><div class="trt-cards">${demais.map(cardHTML).join('')}</div>` : '');
        }

        document.getElementById('trtPrincipal').innerHTML = `${ficha}
            <div class="trt-secao-barra">
                <h3>Tratativas</h3>
                ${filtros.join('')}
                ${admin ? '<button type="button" class="trt-acao is-primario trt-nova" data-acao="nova"><i class="bi bi-plus-lg"></i> Nova tratativa</button>' : ''}
            </div>
            ${corpo}`;
    }

    function cardHTML(t) {
        const [meio, icoMeio] = MEIOS[t.meio] || MEIOS.outro;
        const s = situacao(t, J.itens);
        const aberto = J.abertos.has(t.id);
        const autor = t.autor_nome || t.autor_email || '—';
        const pendente = t.compromisso_situacao === 'pendente';
        const cls = s ? s.cls : 'conversa';

        let lead;
        if (pendente) {
            const dias = diasEntre(hojeISO(), t.compromisso_prazo);
            lead = `<span class="trt-card-lead is-num"><b>${dias === 0 ? 'Hoje' : Math.abs(dias)}</b>${dias === 0 ? '' : `<small>${dias < 0 ? 'atraso' : (Math.abs(dias) === 1 ? 'dia' : 'dias')}</small>`}</span>`;
        } else {
            lead = `<span class="trt-card-lead"><i class="bi ${s ? s.ico : icoMeio}"></i></span>`;
        }
        const titulo = s
            ? `${esc(TIPOS[t.compromisso_tipo] || 'Compromisso')}${t.compromisso_descricao ? `<span class="trt-card-det"> — ${esc(t.compromisso_descricao)}</span>` : ''}`
            : esc(t.relato);
        const sub = [fmt(t.data_contato), meio, autor].concat(s ? [`prazo ${fmt(t.compromisso_prazo)}`] : []).map(esc).join(' · ');
        const pill = s ? `<span class="trt-pill">${esc(s.curto)}</span>` : '';

        return `<article class="trt-card is-${cls}${aberto ? ' is-aberto' : ''}">
            <button type="button" class="trt-card-cab" data-acao="expandir" data-id="${t.id}" aria-expanded="${aberto}">
                ${lead}
                <span class="trt-card-txt"><span class="trt-card-tit">${titulo}</span><span class="trt-card-sub">${sub}</span></span>
                ${pill}
                <i class="bi bi-chevron-down trt-card-seta" aria-hidden="true"></i>
            </button>
            ${aberto ? detalheHTML(t, s, meio, icoMeio, autor) : ''}
        </article>`;
    }

    function detalheHTML(t, s, meio, icoMeio, autor) {
        const admin = ehAdmin();
        const anterior = t.repactua_id ? J.itens.find(x => x.id === t.repactua_id) : null;
        const podeCorrigir = admin && meuEmail() && meuEmail() === String(t.autor_email || '').toLowerCase()
            && (Date.now() - new Date(t.created_at).getTime()) < 24 * 3600 * 1000;
        const campo = (rot, html) => `<div class="trt-det-campo"><dt>${rot}</dt><dd>${html}</dd></div>`;

        let compromisso = '';
        if (s) {
            compromisso = `<div class="trt-det-comp">
                <div class="trt-det-comp-l1"><i class="bi bi-flag-fill"></i> ${esc(TIPOS[t.compromisso_tipo] || 'Compromisso')}${t.compromisso_descricao ? ` — ${esc(t.compromisso_descricao)}` : ''}</div>
                <div class="trt-det-comp-grade">
                    <div><span>Prazo prometido</span><b>${fmt(t.compromisso_prazo)}</b></div>
                    <div><span>Combinado em</span><b>${fmt(t.data_contato)}</b></div>
                    <div><span>Situação</span><b class="trt-sit">${esc(s.txt)}</b></div>
                </div>
                ${anterior ? `<div class="trt-det-comp-rep"><i class="bi bi-arrow-return-right"></i> Repactua o prazo de ${fmt(anterior.compromisso_prazo)}, combinado em ${fmt(anterior.data_contato)}</div>` : ''}
            </div>`;
        }

        let acoes = '';
        if (admin) {
            const esq = [];
            if (t.compromisso_situacao === 'pendente') {
                esq.push(`<button type="button" class="trt-acao is-ok" data-acao="cumprir" data-id="${t.id}"><i class="bi bi-check-lg"></i> Marcar como cumprido</button>`);
                esq.push(`<button type="button" class="trt-acao" data-acao="repactuar" data-id="${t.id}"><i class="bi bi-calendar2-week"></i> Repactuar prazo</button>`);
                esq.push(`<button type="button" class="trt-acao is-texto" data-acao="cancelar" data-id="${t.id}">Cancelar prazo</button>`);
            } else if (t.compromisso_situacao === 'cumprido' || t.compromisso_situacao === 'cancelado') {
                esq.push(`<button type="button" class="trt-acao" data-acao="reabrir" data-id="${t.id}"><i class="bi bi-arrow-counterclockwise"></i> Reabrir prazo</button>`);
            }
            const dir = [];
            if (podeCorrigir) dir.push(`<button type="button" class="trt-acao is-icone" data-acao="corrigir" data-id="${t.id}" title="Corrigir (até 24 h depois do registro)" aria-label="Corrigir"><i class="bi bi-pencil"></i></button>`);
            dir.push(`<button type="button" class="trt-acao is-icone is-perigo" data-acao="excluir" data-id="${t.id}" title="Excluir esta tratativa" aria-label="Excluir"><i class="bi bi-trash3"></i></button>`);
            acoes = `<div class="trt-det-acoes"><div>${esq.join('')}</div><div>${dir.join('')}</div></div>`;
        }

        const temAta = !!(t.ata_estruturada && String(t.ata_estruturada).trim());
        const verOriginal = temAta && J.original.has(t.id);
        const camposDigitados = `<dl class="trt-det-dl">
                ${campo('Conversado', esc(t.relato))}
                ${t.definido ? campo('Ficou definido', esc(t.definido)) : ''}
                ${t.participantes ? campo('Participantes', esc(t.participantes)) : ''}
                ${campo('Registro', `<i class="bi ${icoMeio}"></i> ${esc(meio)} em ${fmt(t.data_contato)}, por ${esc(autor)}`)}
            </dl>`;
        const texto = temAta ? `
            <div class="trt-ata-barra">
                <button type="button" class="trt-acao is-texto" data-acao="ver-original" data-id="${t.id}">
                    <i class="bi ${verOriginal ? 'bi-stars' : 'bi-file-text'}"></i> ${verOriginal ? 'Ver registro organizado' : 'Ver texto original'}</button>
                ${verOriginal ? '' : `<button type="button" class="trt-acao is-texto" data-acao="copiar-ata" data-id="${t.id}" title="Copiar no formato do WhatsApp"><i class="bi bi-clipboard"></i> Copiar</button>`}
            </div>
            ${verOriginal ? camposDigitados : `<div class="trt-ata">${ataHTML(t.ata_estruturada)}</div>`}` : camposDigitados;

        const aguarde = J.organizando.has(t.id)
            ? '<div class="trt-ata-aguarde"><span class="spinner-border spinner-border-sm" aria-hidden="true"></span> Organizando o texto…</div>' : '';

        return `<div class="trt-det">
            ${compromisso}
            ${aguarde}
            ${texto}
            ${acoes}
        </div>`;
    }

    // Texto da IA (estilo WhatsApp) -> HTML: *negrito* e tópicos "- ". Escapa antes de formatar.
    // A IA às vezes usa o negrito do Markdown (**x**); o padrão aqui é o do WhatsApp (*x*).
    const normalizarAta = txt => String(txt || '').replace(/\*\*([^*\n]+?)\*\*/g, '*$1*').replace(/\*{2,}/g, '*');

    function ataHTML(txt) {
        return normalizarAta(txt).split('\n').map(linha => {
            let h = esc(linha).replace(/\*([^*\n]+)\*/g, '<b>$1</b>');
            if (/^\s*[-•]\s+/.test(linha)) h = `<span class="trt-ata-item">${h.replace(/^\s*[-•]\s+/, '')}</span>`;
            return h;
        }).join('\n');
    }

    // ---------------------------------------------------------------- texto estruturado (IA)
    // Depois de salvar: pede o texto organizado e grava em ata_estruturada. Enquanto isso o
    // card mostra "Organizando o texto…". Falha não desfaz nada: fica o texto digitado.
    async function organizarEmSegundoPlano(id, v, autor) {
        J.organizando.add(id);
        J.abertos.add(id);
        if (J.modo === 'lista') renderPrincipal();
        const r = await estruturarTexto(v, autor);
        let falha = r.erro;
        if (r.ata) {
            const { error } = await sbClient.from('processo_tratativas').update({ ata_estruturada: r.ata }).eq('id', id);
            if (error) falha = /ata_estruturada/i.test(error.message || '')
                ? 'a coluna ata_estruturada ainda não existe no banco (rode sql/add_tratativas_ata_estruturada.sql)'
                : error.message;
        }
        J.organizando.delete(id);
        if (falha) {
            console.warn('[Tratativas] texto não organizado:', falha);
            if (window.Swal) Swal.fire({ toast: true, position: 'top-end', timer: 8000, showConfirmButton: false, icon: 'warning',
                title: 'Tratativa salva, mas o texto não foi organizado', text: falha });
        }
        if (J.pid) { await recarregarItens(); if (J.modo === 'lista') renderPrincipal(); }
    }

    // Chama a Edge Function estruturar-tratativa. Nunca lança: devolve { ata } ou { erro }.
    async function estruturarTexto(v, autor) {
        try {
            const { data: { session } } = await sbClient.auth.getSession();
            if (!session || !window.SUPABASE_URL) return { erro: 'sessão não encontrada' };
            const ctrl = new AbortController();
            const timer = setTimeout(() => ctrl.abort(), 90000);
            const resp = await fetch(`${window.SUPABASE_URL}/functions/v1/estruturar-tratativa`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'apikey': window.SUPABASE_KEY,
                    'Authorization': `Bearer ${session.access_token}`
                },
                body: JSON.stringify({
                    data_contato: v.data_contato, meio: v.meio, participantes: v.participantes || '',
                    relato: v.relato, definido: v.definido || '', autor: autor || '',
                    compromisso: v.compromisso_tipo ? { tipo: v.compromisso_tipo, prazo: v.compromisso_prazo, descricao: v.compromisso_descricao || '' } : null
                }),
                signal: ctrl.signal
            }).finally(() => clearTimeout(timer));
            const r = await resp.json().catch(() => null);
            if (r && r.ok && r.ata) return { ata: String(r.ata) };
            if (resp.status === 404) return { erro: 'a função estruturar-tratativa não está publicada no Supabase' };
            return { erro: (r && (r.detalhe || r.erro || r.message || r.msg)) || `HTTP ${resp.status}` };
        } catch (e) {
            const tempo = e && e.name === 'AbortError';
            return { erro: tempo ? 'a IA demorou demais para responder' : 'não foi possível chamar a função estruturar-tratativa (não publicada ou sem conexão)' };
        }
    }

    // ---------------------------------------------------------------- formulário
    // opts: { repactuar: item } | { corrigir: item } | {}
    function abrirFormulario(opts) {
        const d = processoDe(J.pid) || {};
        const base = opts.corrigir || null;
        const rep = opts.repactuar || null;
        const nome = (sessionStorage.getItem('sop_user_name') || '').trim();
        J.form = {
            modo: base ? 'corrigir' : rep ? 'repactuar' : 'nova',
            id: base ? base.id : null,
            repactua: rep,
            sujo: false,
            v: base ? {
                data_contato: base.data_contato, meio: base.meio, participantes: base.participantes || '',
                relato: base.relato || '', definido: base.definido || '',
                comp: !!base.compromisso_tipo, tipo: base.compromisso_tipo || 'despacho',
                descricao: base.compromisso_descricao || '', prazo: base.compromisso_prazo || ''
            } : {
                data_contato: hojeISO(), meio: 'reuniao',
                participantes: [nome ? `GECOPE: ${nome}` : '', d.fiscal ? `Fiscalização: ${d.fiscal}` : ''].filter(Boolean).join('; '),
                relato: '', definido: '',
                comp: !!rep, tipo: rep ? rep.compromisso_tipo : 'despacho',
                descricao: rep ? (rep.compromisso_descricao || '') : '', prazo: ''
            }
        };
        J.modo = 'form';
        render();
        const r = document.getElementById('trtRelato');
        if (r) r.focus();
    }

    function renderFormulario() {
        const F = J.form, v = F.v;
        const titulo = F.modo === 'corrigir' ? 'Corrigir tratativa' : F.modo === 'repactuar' ? 'Repactuar prazo' : 'Nova tratativa';
        const aviso = F.repactua
            ? `<div class="trt-aviso"><i class="bi bi-arrow-repeat"></i> O prazo de <b>${fmt(F.repactua.compromisso_prazo)}</b> (${esc(TIPOS[F.repactua.compromisso_tipo] || '')}) ficará como <b>repactuado</b>${F.repactua.compromisso_prazo < hojeISO() ? ' e contará como <b>não cumprido</b>, porque já venceu' : ''}. Registre a conversa e o novo prazo.</div>`
            : '';
        const opt = (obj, sel) => Object.entries(obj).map(([k, val]) => `<option value="${k}"${k === sel ? ' selected' : ''}>${esc(Array.isArray(val) ? val[0] : val)}</option>`).join('');
        const travaComp = !!F.repactua || !!(F.id && (J.itens.find(x => x.id === F.id) || {}).repactua_id);
        document.getElementById('trtPrincipal').innerHTML = `
          <form class="trt-form" id="trtForm" novalidate>
            <h3><i class="bi bi-pencil-square"></i> ${titulo}</h3>
            ${aviso}
            <div class="trt-form-linha">
              <label class="trt-campo"><span>Data do contato</span>
                <input type="date" name="data_contato" value="${esc(v.data_contato)}" max="${hojeISO()}" required></label>
              <label class="trt-campo"><span>Meio</span>
                <select name="meio">${opt(MEIOS, v.meio)}</select></label>
            </div>
            <label class="trt-campo"><span>Participantes</span>
              <input type="text" name="participantes" value="${esc(v.participantes)}" maxlength="400" placeholder="Quem participou da conversa"></label>
            <label class="trt-campo"><span>O que foi conversado <em>*</em></span>
              <textarea id="trtRelato" name="relato" rows="3" maxlength="4000" required placeholder="Situação do processo, dificuldades relatadas pelo fiscal, pendências...">${esc(v.relato)}</textarea></label>
            <label class="trt-campo"><span>O que ficou definido</span>
              <textarea name="definido" rows="2" maxlength="4000" placeholder="Encaminhamentos combinados">${esc(v.definido)}</textarea></label>
            <fieldset class="trt-form-comp${v.comp ? ' is-ligado' : ''}">
              <label class="trt-check"><input type="checkbox" name="comp"${v.comp ? ' checked' : ''}${travaComp ? ' disabled' : ''}>
                <span>A Fiscalização se comprometeu com um prazo</span></label>
              <div class="trt-form-linha trt-form-comp-campos">
                <label class="trt-campo"><span>Compromisso</span>
                  <select name="tipo">${opt(TIPOS, v.tipo)}</select></label>
                <label class="trt-campo"><span>Prazo prometido <em>*</em></span>
                  <input type="date" name="prazo" value="${esc(v.prazo)}"></label>
              </div>
              <label class="trt-campo trt-form-comp-campos"><span>Detalhe do compromisso</span>
                <input type="text" name="descricao" value="${esc(v.descricao)}" maxlength="300" placeholder="Opcional (obrigatório em &quot;Outra providência&quot;)"></label>
              <p class="trt-dica"><i class="bi bi-info-circle"></i> O despacho é dado como cumprido sozinho quando o processo chega à GECOPE pelo SUITE. Todos os prazos se encerram quando o processo é aprovado ou arquivado.</p>
            </fieldset>
            <div class="trt-form-msg" id="trtFormMsg" role="alert"></div>
            <div class="trt-form-acoes">
              <button type="button" class="trt-acao is-texto" data-acao="form-cancelar">Cancelar</button>
              <button type="submit" class="trt-acao is-primario" id="trtSalvar"><i class="bi bi-check-lg"></i> Salvar tratativa</button>
            </div>
          </form>`;
        const form = document.getElementById('trtForm');
        form.addEventListener('input', () => { F.sujo = true; });
        form.comp.addEventListener('change', () => form.querySelector('.trt-form-comp').classList.toggle('is-ligado', form.comp.checked));
        form.addEventListener('submit', ev => { ev.preventDefault(); salvarFormulario(form); });
    }

    async function salvarFormulario(form) {
        const F = J.form;
        const msg = document.getElementById('trtFormMsg');
        const erro = (t, campo) => { msg.textContent = t; if (campo && form[campo]) form[campo].focus(); };
        const v = {
            data_contato: form.data_contato.value,
            meio: form.meio.value,
            participantes: form.participantes.value.trim() || null,
            relato: form.relato.value.trim(),
            definido: form.definido.value.trim() || null
        };
        const comp = form.comp.disabled ? true : form.comp.checked;
        if (!v.data_contato) return erro('Informe a data do contato.', 'data_contato');
        if (v.data_contato > hojeISO()) return erro('A data do contato não pode ser futura.', 'data_contato');
        if (!v.relato) return erro('Descreva o que foi conversado.', 'relato');
        if (comp) {
            v.compromisso_tipo = form.tipo.value;
            v.compromisso_prazo = form.prazo.value || null;
            v.compromisso_descricao = form.descricao.value.trim() || null;
            if (!v.compromisso_prazo) return erro('Informe o prazo prometido pela Fiscalização.', 'prazo');
            if (v.compromisso_prazo < v.data_contato) return erro('O prazo prometido não pode ser anterior à data do contato.', 'prazo');
            if (v.compromisso_tipo === 'outro' && !v.compromisso_descricao) return erro('Descreva a providência combinada.', 'descricao');
        } else {
            Object.assign(v, { compromisso_tipo: null, compromisso_prazo: null, compromisso_descricao: null });
        }

        const btn = document.getElementById('trtSalvar');
        const rotuloBtn = btn.innerHTML;
        btn.disabled = true;
        msg.textContent = '';
        const d = processoDe(J.pid);
        const orig = F.modo === 'corrigir' ? (J.itens.find(x => x.id === F.id) || {}) : {};

        // Texto estruturado pela IA: organizado DEPOIS de salvar, em segundo plano (a IA pode
        // levar vários segundos e não deve segurar o registro). Na correção, só refaz se algo do
        // texto mudou — e, nesse caso, apaga o texto organizado antigo, que ficou desatualizado.
        const textoIgual = F.modo === 'corrigir' && orig.ata_estruturada
            && ['data_contato', 'meio', 'participantes', 'relato', 'definido', 'compromisso_tipo', 'compromisso_prazo', 'compromisso_descricao']
                .every(k => (orig[k] || null) === (v[k] || null));
        if (F.modo === 'corrigir' && !textoIgual && orig.ata_estruturada) v.ata_estruturada = null;

        const gravar = async () => {
            if (F.modo === 'corrigir') return sbClient.from('processo_tratativas').update(v).eq('id', F.id).select('id').single();
            return sbClient.from('processo_tratativas').insert(v).select('id').single();
        };
        let error;
        if (F.modo === 'corrigir') {
            if (comp && !orig.compromisso_tipo) v.compromisso_situacao = 'pendente';
            if (!comp) Object.assign(v, { compromisso_situacao: null, cumprido_em: null, cumprido_por: null });
        } else {
            v.processo_id = J.pid;
            v.autor_email = meuEmail();
            v.autor_nome = (sessionStorage.getItem('sop_user_name') || '').trim() || null;
            if (comp) v.compromisso_situacao = 'pendente';
            if (F.repactua) v.repactua_id = F.repactua.id;
        }
        let data;
        ({ data, error } = await gravar());
        // Coluna ainda não criada no banco (sql/add_tratativas_ata_estruturada.sql): salva sem ela.
        if (error && 'ata_estruturada' in v && /ata_estruturada/i.test(error.message || '')) {
            delete v.ata_estruturada;
            ({ data, error } = await gravar());
        }
        if (error) {
            btn.disabled = false;
            btn.innerHTML = rotuloBtn;
            return erro('Não foi possível salvar: ' + error.message);
        }
        const idSalvo = (data && data.id) || F.id;
        if (idSalvo && !textoIgual) {
            const autor = F.modo === 'corrigir' ? (orig.autor_nome || orig.autor_email) : (v.autor_nome || meuEmail());
            organizarEmSegundoPlano(idSalvo, Object.assign({}, v), autor);
        }
        atividade(F.modo === 'corrigir' ? 'Usuário corrigiu uma tratativa com a Fiscalização'
            : F.modo === 'repactuar' ? `Usuário repactuou com a Fiscalização o prazo de ${fmt(F.repactua.compromisso_prazo)} para ${fmt(v.compromisso_prazo)}`
                : `Usuário registrou tratativa com a Fiscalização${comp ? ` (prazo ${fmt(v.compromisso_prazo)})` : ''}`, d);
        J.modo = 'lista';
        J.form = null;
        J.dia = null; J.filtro = null;
        await recarregarItens();
        if (v.compromisso_prazo) { J.ano = +v.compromisso_prazo.slice(0, 4); J.mes = +v.compromisso_prazo.slice(5, 7) - 1; }
        render();
    }

    // ---------------------------------------------------------------- ações sobre um registro
    async function mudarSituacao(t, campos, textoAtividade) {
        const { error } = await sbClient.from('processo_tratativas').update(campos).eq('id', t.id);
        if (error) {
            if (window.Swal) Swal.fire({ icon: 'error', title: 'Não foi possível salvar', text: error.message });
            else alert('Não foi possível salvar: ' + error.message);
            return;
        }
        atividade(textoAtividade, processoDe(J.pid));
        await recarregarItens();
        render();
    }

    async function cumprir(t) {
        const hoje = hojeISO();
        let data = hoje;
        if (window.Swal) {
            const r = await Swal.fire({
                title: 'Compromisso cumprido',
                text: `${TIPOS[t.compromisso_tipo] || ''} · prazo ${fmt(t.compromisso_prazo)}`,
                input: 'date',
                inputLabel: 'Cumprido em',
                inputAttributes: { max: hoje },
                inputValue: hoje,
                showCancelButton: true,
                confirmButtonText: 'Confirmar',
                cancelButtonText: 'Voltar',
                inputValidator: val => (!val ? 'Informe a data.' : val > hoje ? 'A data não pode ser futura.' : null)
            });
            if (!r.isConfirmed) return;
            data = r.value;
        } else if (!confirm('Marcar este compromisso como cumprido hoje?')) return;
        await mudarSituacao(t, { compromisso_situacao: 'cumprido', cumprido_em: data, cumprido_por: meuEmail() },
            `Usuário marcou como cumprido o prazo de ${fmt(t.compromisso_prazo)} da Fiscalização`);
    }

    async function confirmar(titulo, texto, botao) {
        if (!window.Swal) return confirm(`${titulo}\n\n${texto}`);
        const r = await Swal.fire({ icon: 'warning', title: titulo, text: texto, showCancelButton: true, confirmButtonText: botao, cancelButtonText: 'Voltar', confirmButtonColor: '#c0392b' });
        return r.isConfirmed;
    }

    async function aoClicar(ev) {
        const alvo = ev.target.closest('[data-acao]');
        if (!alvo) return;
        const acao = alvo.dataset.acao;
        const t = alvo.dataset.id ? J.itens.find(x => x.id === alvo.dataset.id) : null;
        switch (acao) {
            case 'fechar': fechar(); break;
            case 'mes-ant': case 'mes-prox': {
                J.mes += acao === 'mes-ant' ? -1 : 1;
                if (J.mes < 0) { J.mes = 11; J.ano--; } else if (J.mes > 11) { J.mes = 0; J.ano++; }
                renderLado(); break;
            }
            case 'hoje': { const h = new Date(); J.ano = h.getFullYear(); J.mes = h.getMonth(); renderLado(); break; }
            case 'dia': {
                if (J.modo === 'form') break;
                J.dia = J.dia === alvo.dataset.dia ? null : alvo.dataset.dia;
                render(); break;
            }
            case 'ir-dia': {
                const iso = alvo.dataset.dia;
                J.ano = +iso.slice(0, 4); J.mes = +iso.slice(5, 7) - 1; J.dia = iso;
                render(); break;
            }
            case 'expandir': {
                const id = alvo.dataset.id;
                if (J.abertos.has(id)) J.abertos.delete(id); else J.abertos.add(id);
                renderPrincipal();
                const cab = document.querySelector(`.trt-card-cab[data-id="${id}"]`);
                // devolve o foco só para quem abriu pelo teclado (clique de mouse tem detail > 0)
                if (cab && ev.detail === 0) cab.focus();
                break;
            }
            case 'ver-original': {
                const id = alvo.dataset.id;
                if (J.original.has(id)) J.original.delete(id); else J.original.add(id);
                renderPrincipal(); break;
            }
            case 'copiar-ata': {
                if (!t || !t.ata_estruturada) break;
                try {
                    await navigator.clipboard.writeText(normalizarAta(t.ata_estruturada));
                    alvo.innerHTML = '<i class="bi bi-check-lg"></i> Copiado';
                } catch (e) { alvo.innerHTML = '<i class="bi bi-x-lg"></i> Não foi possível copiar'; }
                break;
            }
            case 'limpar-dia': J.dia = null; render(); break;
            case 'filtro': J.filtro = J.filtro === alvo.dataset.filtro ? null : alvo.dataset.filtro; render(); break;
            case 'limpar-filtro': J.filtro = null; render(); break;
            case 'nova': abrirFormulario({}); break;
            case 'repactuar': if (t) abrirFormulario({ repactuar: t }); break;
            case 'corrigir': if (t) abrirFormulario({ corrigir: t }); break;
            case 'form-cancelar':
                if (J.form && J.form.sujo && !confirm('Descartar o que foi escrito?')) break;
                J.modo = 'lista'; J.form = null;
                render(); break;
            case 'cumprir': if (t) await cumprir(t); break;
            case 'cancelar':
                if (t && await confirmar('Cancelar o compromisso?', `O prazo de ${fmt(t.compromisso_prazo)} deixa de ser cobrado e não conta como cumprido nem como descumprido. Use quando o compromisso deixou de fazer sentido.`, 'Cancelar compromisso')) {
                    await mudarSituacao(t, { compromisso_situacao: 'cancelado' }, `Usuário cancelou o prazo de ${fmt(t.compromisso_prazo)} combinado com a Fiscalização`);
                }
                break;
            case 'reabrir':
                if (t && await confirmar('Reabrir o compromisso?', `O prazo de ${fmt(t.compromisso_prazo)} volta a ficar em aberto.`, 'Reabrir')) {
                    await mudarSituacao(t, { compromisso_situacao: 'pendente', cumprido_em: null, cumprido_por: null }, `Usuário reabriu o prazo de ${fmt(t.compromisso_prazo)} combinado com a Fiscalização`);
                }
                break;
            case 'excluir':
                if (t && await confirmar('Excluir esta tratativa?', `O registro de ${fmt(t.data_contato)} será apagado de vez, inclusive o compromisso ligado a ele.`, 'Excluir')) {
                    const { error } = await sbClient.from('processo_tratativas').delete().eq('id', t.id);
                    if (error) { await confirmar('Não foi possível excluir', error.message, 'OK'); break; }
                    atividade(`Usuário excluiu a tratativa de ${fmt(t.data_contato)} com a Fiscalização`, processoDe(J.pid));
                    await recarregarItens();
                    render();
                }
                break;
        }
    }

    // situacao/TIPOS/MEIOS/diasEntre/hojeISO: usados pelo painel geral (tratativas-painel.js), para que
    // "vencido", "cumprido no prazo" e "não cumprido" sigam exatamente a mesma regra da janela.
    window.GecopeTratativas = {
        carregar, botaoHTML, abrir, fechar, estado, ehVencido, situacao, diasEntre, hojeISO, TIPOS, MEIOS,
        get disponivel() { return disponivel; }
    };
})();
