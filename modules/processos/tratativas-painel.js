/* ============================================================================
 * Painel de Tratativas com a Fiscalização (03/12/2026) — window.GecopeTratativasPainel
 *
 * Quarta aba da página Processos ("Tratativas"), ao lado de Em tramitação / Aprovados /
 * Arquivados. Visão geral, para os gestores, de TODAS as tratativas registradas na janela de
 * cada processo (modules/processos/tratativas.js, tabela processo_tratativas):
 *
 *   - Indicadores: prazos vencidos, que vencem nos próximos 7 dias, em aberto no prazo,
 *     % de prazos cumpridos no prazo no período e tratativas registradas no período.
 *   - Fila de acompanhamento: todo compromisso em aberto, do mais urgente ao mais folgado,
 *     com o número da repactuação; clique abre a janela de tratativas do processo.
 *   - Próximos 14 dias: agenda de prazos por dia (clique filtra a fila).
 *   - Por fiscal: em aberto, vencidos, cumprimento no prazo e atraso médio (clique filtra).
 *   - Evolução mensal dos prazos (pelo mês do prazo): cumpridos no prazo × não cumpridos × em aberto.
 *   - Pontos de atenção: vencidos há mais de 15 dias, 2+ repactuações e processos em
 *     tramitação sem contato há 30+ dias.
 *   - Últimas tratativas registradas.
 *   - "Copiar cobrança": lista dos vencidos por fiscal no formato do WhatsApp.
 *
 * Só leitura: nada é gravado daqui. A regra de "vencido / cumprido no prazo / não cumprido" é
 * a da janela (GecopeTratativas.situacao). A visibilidade é a do banco: o fiscal só recebe as
 * tratativas dos seus processos (RLS de processo_tratativas).
 * ========================================================================== */
(function () {
    'use strict';

    const MESES_CURTOS = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
    const SEMANA = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];
    const PERIODOS = { 30: 'Últimos 30 dias', 90: 'Últimos 90 dias', 180: 'Últimos 6 meses', 365: 'Últimos 12 meses', 0: 'Todo o histórico' };
    const FILAS = { todos: 'Todos em aberto', vencido: 'Vencidos', semana: 'Vencem em até 7 dias', prazo: 'No prazo' };
    const SEM_FISCAL = 'Fiscal não informado';
    const SEM_DISTRITO = 'Distrito não informado';
    const ATENCAO_VENCIDO_DIAS = 15;
    const ATENCAO_SEM_CONTATO_DIAS = 30;
    const CAMPOS = 'id, processo_id, data_contato, meio, relato, compromisso_tipo, compromisso_descricao, compromisso_prazo, '
        + 'compromisso_situacao, cumprido_em, cumprido_por, repactua_id, autor_nome, autor_email, created_at';

    const P = {
        itens: [], porProc: new Map(), porId: new Map(),
        carregadoEm: 0, carregando: null, erro: '', visivel: false, montado: false,
        f: { busca: '', distrito: '', fiscal: '', periodo: 90, fila: 'todos', dia: null }
    };

    // ---------------------------------------------------------------- utilidades
    const T = () => window.GecopeTratativas;
    const esc = (s) => (typeof escapeHTML === 'function'
        ? escapeHTML(s == null ? '' : s)
        : String(s == null ? '' : s).replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m])));
    const pad = n => String(n).padStart(2, '0');
    const isoLocal = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    const hojeISO = () => isoLocal(new Date());
    const somarDias = (iso, n) => { const d = new Date(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)); d.setDate(d.getDate() + n); return isoLocal(d); };
    const diasEntre = (a, b) => T().diasEntre(String(a).slice(0, 10), String(b).slice(0, 10));
    const fmt = iso => (iso ? String(iso).slice(0, 10).split('-').reverse().join('/') : '—');
    const fmtCurto = iso => (iso ? fmt(iso).slice(0, 5) : '');
    const plural = (n, s, p) => `${n} ${n === 1 ? s : p}`;
    const papel = () => (typeof getCurrentUserRole === 'function' ? getCurrentUserRole() : '');
    const ehGestor = () => ['admin', 'gerente'].includes(papel());
    const limpa = v => String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
    const norm = v => limpa(v).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
    const statusEncerrado = st => /^(APROVADO|ARQUIVADO|EXCLU[IÍ]DO)/.test(limpa(st).toUpperCase());

    function mapaProcessos() {
        const m = new Map();
        (window.allData || []).forEach(r => { if (r && r.id) m.set(r.id, r); });
        return m;
    }

    // ---------------------------------------------------------------- dados
    async function recarregar() {
        if (P.carregando) return P.carregando;
        P.carregando = (async () => {
            const todos = [];
            const PAG = 1000;
            for (let de = 0; ; de += PAG) {
                const { data, error } = await sbClient.from('processo_tratativas').select(CAMPOS)
                    .order('created_at', { ascending: false }).range(de, de + PAG - 1);
                if (error) {
                    P.erro = /does not exist|schema cache/i.test(error.message || '')
                        ? 'O registro de tratativas ainda não foi ativado no banco (falta aplicar sql/create_processo_tratativas.sql).'
                        : 'Não foi possível carregar as tratativas: ' + error.message;
                    return;
                }
                todos.push(...(data || []));
                if (!data || data.length < PAG) break;
            }
            P.erro = '';
            P.itens = todos;
            P.porProc = new Map();
            P.porId = new Map();
            todos.forEach(t => {
                P.porId.set(t.id, t);
                if (!P.porProc.has(t.processo_id)) P.porProc.set(t.processo_id, []);
                P.porProc.get(t.processo_id).push(t);
            });
            P.carregadoEm = Date.now();
        })().finally(() => { P.carregando = null; });
        return P.carregando;
    }

    // Quantas vezes o compromisso já foi repactuado (cadeia repactua_id para trás).
    function nRepactuacoes(t) {
        let n = 0, cur = t;
        const vistos = new Set();
        while (cur && cur.repactua_id && !vistos.has(cur.repactua_id)) {
            vistos.add(cur.repactua_id);
            cur = P.porId.get(cur.repactua_id);
            n++;
        }
        return n;
    }

    // Dias de atraso de um compromisso "perdido" (vencido em aberto, cumprido depois do prazo ou
    // repactuado depois de vencer).
    function atrasoDe(t, hoje) {
        if (t.compromisso_situacao === 'pendente') return Math.max(0, diasEntre(t.compromisso_prazo, hoje));
        if (t.compromisso_situacao === 'cumprido' && t.cumprido_em) return Math.max(0, diasEntre(t.compromisso_prazo, t.cumprido_em));
        if (t.compromisso_situacao === 'repactuado') {
            const novo = (P.porProc.get(t.processo_id) || []).find(x => x.repactua_id === t.id);
            if (novo) return Math.max(0, diasEntre(t.compromisso_prazo, novo.data_contato));
        }
        return 0;
    }

    // Enriquecido: cada tratativa com o processo, fiscal, distrito e a situação calculada.
    function enriquecer() {
        const procs = mapaProcessos();
        const hoje = hojeISO();
        return P.itens.map(t => {
            const d = procs.get(t.processo_id) || null;
            const s = T().situacao(t, P.porProc.get(t.processo_id) || []);
            return {
                t, d, s,
                fiscal: limpa(d && d.fiscal) || SEM_FISCAL,
                distrito: limpa(d && d.distritoOperacional) || SEM_DISTRITO,
                dias: t.compromisso_situacao === 'pendente' && t.compromisso_prazo ? diasEntre(hoje, t.compromisso_prazo) : null
            };
        });
    }

    function passaFiltros(e) {
        const f = P.f;
        if (f.fiscal && e.fiscal !== f.fiscal) return false;
        if (f.distrito && e.distrito !== f.distrito) return false;
        if (f.busca) {
            const alvo = norm([e.d && e.d.processo, e.d && e.d.descricao, e.fiscal, e.distrito, e.t.compromisso_descricao,
                T().TIPOS[e.t.compromisso_tipo], e.t.relato, e.t.autor_nome].join(' '));
            if (!norm(f.busca).split(' ').every(p => alvo.includes(p))) return false;
        }
        return true;
    }

    // ---------------------------------------------------------------- cálculo
    function calcular() {
        const hoje = hojeISO();
        const inicio = P.f.periodo ? somarDias(hoje, -P.f.periodo) : '';
        const todos = enriquecer();
        const F = todos.filter(passaFiltros);

        const pend = F.filter(e => e.t.compromisso_situacao === 'pendente' && e.t.compromisso_prazo)
            .sort((a, b) => a.t.compromisso_prazo.localeCompare(b.t.compromisso_prazo) || (a.d ? a.d.processo : '').localeCompare(b.d ? b.d.processo : ''));
        const vencidos = pend.filter(e => e.dias < 0);
        const semana = pend.filter(e => e.dias >= 0 && e.dias <= 7);
        const noPrazo = pend.filter(e => e.dias > 7);

        // Prazos avaliados no período: já se sabe se foram cumpridos no prazo ou não.
        const avaliados = F.filter(e => e.s && (e.s.grupo === 'cumprido' || e.s.grupo === 'perdido')
            && (!inicio || e.t.compromisso_prazo >= inicio));
        const cumpridosNoPrazo = avaliados.filter(e => e.s.grupo === 'cumprido').length;
        const perdidos = avaliados.filter(e => e.s.grupo === 'perdido');
        const atrasoMedio = perdidos.length ? Math.round(perdidos.reduce((s, e) => s + atrasoDe(e.t, hoje), 0) / perdidos.length) : null;
        const registradas = F.filter(e => !inicio || String(e.t.data_contato) >= inicio);

        // Por fiscal
        const porFiscal = new Map();
        const fx = nome => {
            if (!porFiscal.has(nome)) porFiscal.set(nome, { nome, tratativas: 0, processos: new Set(), aberto: 0, vencidos: 0, maiorAtraso: 0, noPrazo: 0, avaliados: 0, somaAtraso: 0, nPerdidos: 0 });
            return porFiscal.get(nome);
        };
        F.forEach(e => {
            const r = fx(e.fiscal);
            if (!inicio || String(e.t.data_contato) >= inicio) r.tratativas++;
            r.processos.add(e.t.processo_id);
        });
        pend.forEach(e => {
            const r = fx(e.fiscal);
            r.aberto++;
            if (e.dias < 0) { r.vencidos++; r.maiorAtraso = Math.max(r.maiorAtraso, -e.dias); }
        });
        avaliados.forEach(e => {
            const r = fx(e.fiscal);
            r.avaliados++;
            if (e.s.grupo === 'cumprido') r.noPrazo++;
            else { r.nPerdidos++; r.somaAtraso += atrasoDe(e.t, hoje); }
        });
        const fiscais = [...porFiscal.values()]
            .sort((a, b) => b.vencidos - a.vencidos || b.aberto - a.aberto || b.tratativas - a.tratativas || a.nome.localeCompare(b.nome, 'pt-BR'));

        // Evolução mensal: 5 meses para trás, o atual e o próximo (pelo mês do prazo).
        const h = new Date();
        const meses = [];
        for (let i = -5; i <= 1; i++) {
            const d = new Date(h.getFullYear(), h.getMonth() + i, 1);
            meses.push({ chave: `${d.getFullYear()}-${pad(d.getMonth() + 1)}`, rot: MESES_CURTOS[d.getMonth()], ano: d.getFullYear(), atual: i === 0, cumprido: 0, perdido: 0, aberto: 0 });
        }
        const porMes = new Map(meses.map(m => [m.chave, m]));
        F.forEach(e => {
            if (!e.s || !e.t.compromisso_prazo) return;
            const m = porMes.get(e.t.compromisso_prazo.slice(0, 7));
            if (!m) return;
            if (e.s.grupo === 'cumprido') m.cumprido++;
            else if (e.s.grupo === 'perdido') m.perdido++;
            else if (e.s.grupo === 'aberto') m.aberto++;
        });

        // Agenda: próximos 14 dias
        const agenda = [];
        for (let i = 0; i < 14; i++) {
            const iso = somarDias(hoje, i);
            agenda.push({ iso, n: pend.filter(e => e.t.compromisso_prazo === iso).length });
        }

        // Pontos de atenção
        const vencidosLongos = vencidos.filter(e => -e.dias > ATENCAO_VENCIDO_DIAS);
        const repactuados = pend.map(e => ({ e, n: nRepactuacoes(e.t) })).filter(x => x.n >= 2).sort((a, b) => b.n - a.n);
        const semContato = [];
        const ultimoPorProc = new Map();
        F.forEach(e => {
            const u = ultimoPorProc.get(e.t.processo_id);
            if (!u || String(e.t.data_contato) > String(u.t.data_contato)) ultimoPorProc.set(e.t.processo_id, e);
        });
        ultimoPorProc.forEach(e => {
            if (!e.d || statusEncerrado(e.d.status)) return;
            const dias = diasEntre(e.t.data_contato, hoje);
            if (dias >= ATENCAO_SEM_CONTATO_DIAS) semContato.push({ e, dias });
        });
        semContato.sort((a, b) => b.dias - a.dias);

        const recentes = F.slice().sort((a, b) => String(b.t.created_at).localeCompare(String(a.t.created_at))).slice(0, 8);

        return {
            hoje, inicio, todos, F, pend, vencidos, semana, noPrazo, avaliados, cumpridosNoPrazo, perdidos, atrasoMedio,
            registradas, fiscais, meses, agenda, vencidosLongos, repactuados, semContato, recentes
        };
    }

    // ---------------------------------------------------------------- estrutura
    function raiz() { return document.getElementById('proc-painel-trt'); }

    function montar() {
        const el = raiz();
        if (!el || P.montado) return;
        P.montado = true;
        el.innerHTML = `
          <div class="tpn">
            <div class="tpn-cab">
              <div class="tpn-cab-txt">
                <h2><i class="bi bi-journal-text" aria-hidden="true"></i> Tratativas com a Fiscalização</h2>
                <p id="tpnSub">Acompanhamento dos prazos combinados entre a GECOPE e a Fiscalização.</p>
              </div>
              <div class="tpn-cab-acoes">
                <button type="button" class="tpn-btn" data-acao="copiar" id="tpnCopiar" hidden title="Copia a lista dos prazos vencidos, por fiscal, no formato do WhatsApp">
                  <i class="bi bi-whatsapp"></i> Copiar cobrança</button>
                <button type="button" class="tpn-btn" data-acao="atualizar" title="Buscar de novo no banco"><i class="bi bi-arrow-clockwise"></i> Atualizar</button>
              </div>
            </div>
            <div class="tpn-filtros" role="search">
              <label class="tpn-busca"><i class="bi bi-search" aria-hidden="true"></i>
                <input type="search" id="tpnBusca" placeholder="Buscar por processo, obra, fiscal ou compromisso" aria-label="Buscar nas tratativas"></label>
              <label class="tpn-campo"><span>Distrito</span><select id="tpnDistrito"></select></label>
              <label class="tpn-campo"><span>Fiscal</span><select id="tpnFiscal"></select></label>
              <label class="tpn-campo"><span>Período dos indicadores</span><select id="tpnPeriodo">
                ${Object.entries(PERIODOS).map(([k, v]) => `<option value="${k}"${+k === P.f.periodo ? ' selected' : ''}>${v}</option>`).join('')}
              </select></label>
              <button type="button" class="tpn-limpar" data-acao="limpar" id="tpnLimpar" hidden><i class="bi bi-x-circle"></i> Limpar filtros</button>
            </div>
            <div id="tpnConteudo" aria-live="polite"></div>
            <div class="tpn-tip" id="tpnTip" role="tooltip" hidden></div>
          </div>`;

        el.addEventListener('click', aoClicar);
        let tBusca = null;
        el.querySelector('#tpnBusca').addEventListener('input', ev => {
            clearTimeout(tBusca);
            tBusca = setTimeout(() => { P.f.busca = ev.target.value.trim(); render(); }, 220);
        });
        el.querySelector('#tpnDistrito').addEventListener('change', ev => { P.f.distrito = ev.target.value; render(); });
        el.querySelector('#tpnFiscal').addEventListener('change', ev => { P.f.fiscal = ev.target.value; render(); });
        el.querySelector('#tpnPeriodo').addEventListener('change', ev => { P.f.periodo = +ev.target.value; render(); });

        // Dica do gráfico mensal e da agenda
        el.addEventListener('mouseover', ev => {
            const alvo = ev.target.closest('[data-tip]');
            const tip = document.getElementById('tpnTip');
            if (!alvo || !tip) { if (tip) tip.hidden = true; return; }
            tip.innerHTML = alvo.dataset.tip;
            tip.hidden = false;
            const r = alvo.getBoundingClientRect();
            const base = el.querySelector('.tpn').getBoundingClientRect();
            const w = tip.offsetWidth;
            tip.style.left = `${Math.max(4, Math.min(base.width - w - 4, r.left - base.left + r.width / 2 - w / 2))}px`;
            tip.style.top = `${r.top - base.top - tip.offsetHeight - 8}px`;
        });
        el.addEventListener('mouseleave', () => { const tip = document.getElementById('tpnTip'); if (tip) tip.hidden = true; });
    }

    function opcoesSelect(sel, valores, todosRot, atual) {
        if (!sel) return;
        const lista = [...new Set(valores)].sort((a, b) => a.localeCompare(b, 'pt-BR'));
        if (atual && !lista.includes(atual)) lista.unshift(atual);
        sel.innerHTML = `<option value="">${todosRot}</option>` + lista.map(v => `<option value="${esc(v)}"${v === atual ? ' selected' : ''}>${esc(v)}</option>`).join('');
    }

    // ---------------------------------------------------------------- desenho
    function render() {
        const el = raiz();
        if (!el || !P.visivel) return;
        montar();
        const cont = document.getElementById('tpnConteudo');
        const tip = document.getElementById('tpnTip');
        if (tip) tip.hidden = true;

        if (!T()) { cont.innerHTML = '<div class="tpn-vazio">Módulo de tratativas não carregado.</div>'; return; }
        if (P.erro) { cont.innerHTML = `<div class="tpn-vazio is-erro">${esc(P.erro)}</div>`; return; }
        if (!P.carregadoEm) { cont.innerHTML = '<div class="tpn-vazio"><span class="spinner-border spinner-border-sm" aria-hidden="true"></span> Carregando tratativas…</div>'; return; }

        const C = calcular();
        const f = P.f;

        // filtros: opções vêm de tudo o que foi carregado (não do recorte), para não sumirem
        opcoesSelect(document.getElementById('tpnDistrito'), C.todos.map(e => e.distrito), 'Todos', f.distrito);
        opcoesSelect(document.getElementById('tpnFiscal'), C.todos.filter(e => !f.distrito || e.distrito === f.distrito).map(e => e.fiscal), 'Todos', f.fiscal);
        document.getElementById('tpnLimpar').hidden = !(f.busca || f.distrito || f.fiscal || f.dia || f.fila !== 'todos');
        document.getElementById('tpnCopiar').hidden = !(ehGestor() && C.vencidos.length);
        const sub = document.getElementById('tpnSub');
        const hora = new Date(P.carregadoEm);
        sub.textContent = `${plural(P.itens.length, 'tratativa registrada', 'tratativas registradas')} em ${plural(P.porProc.size, 'processo', 'processos')} · atualizado às ${pad(hora.getHours())}:${pad(hora.getMinutes())}`;

        if (!P.itens.length) {
            cont.innerHTML = `<div class="tpn-vazio is-grande"><i class="bi bi-chat-square-text" aria-hidden="true"></i>
                <b>Nenhuma tratativa registrada ainda</b>
                <span>As tratativas são registradas pelo botão <i class="bi bi-chat-square-text"></i> da coluna Ações, em cada processo.</span></div>`;
            return;
        }

        cont.innerHTML = kpisHTML(C)
            // A fila ocupa a largura toda, para a descrição do processo aparecer inteira.
            + `<section class="tpn-card tpn-fila-card">${filaHTML(C)}</section>
               <div class="tpn-grade is-meio">
                 <section class="tpn-card">${agendaHTML(C)}</section>
                 <section class="tpn-card">${atencaoHTML(C)}</section>
               </div>
               <div class="tpn-grade is-meio">
                 <section class="tpn-card">${fiscaisHTML(C)}</section>
                 <section class="tpn-card">${mesesHTML(C)}</section>
               </div>
               <section class="tpn-card">${recentesHTML(C)}</section>`;
    }

    function kpisHTML(C) {
        const f = P.f;
        const procsVenc = new Set(C.vencidos.map(e => e.t.processo_id)).size;
        const maior = C.vencidos.length ? Math.max(...C.vencidos.map(e => -e.dias)) : 0;
        const hojeAmanha = C.semana.filter(e => e.dias <= 1).length;
        const taxa = C.avaliados.length ? Math.round(100 * C.cumpridosNoPrazo / C.avaliados.length) : null;
        const per = PERIODOS[f.periodo].toLowerCase();
        const procsReg = new Set(C.registradas.map(e => e.t.processo_id)).size;
        const kpi = (fila, cls, ico, rot, n, subt) => `<button type="button" class="tpn-kpi is-${cls}${f.fila === fila ? ' is-ativo' : ''}" data-acao="fila" data-fila="${fila}" aria-pressed="${f.fila === fila}">
                <span class="tpn-kpi-rot"><i class="bi ${ico}" aria-hidden="true"></i>${rot}</span><b>${n}</b><span class="tpn-kpi-sub">${subt}</span></button>`;
        return `<div class="tpn-kpis">
            ${kpi('vencido', 'vencido', 'bi-alarm-fill', 'Prazos vencidos', C.vencidos.length,
                C.vencidos.length ? `em ${plural(procsVenc, 'processo', 'processos')} · maior atraso ${plural(maior, 'dia', 'dias')}` : 'nenhum prazo vencido')}
            ${kpi('semana', 'proximo', 'bi-hourglass-split', 'Vencem em até 7 dias', C.semana.length,
                C.semana.length ? `${hojeAmanha ? `${hojeAmanha} hoje ou amanhã` : 'nenhum hoje ou amanhã'}` : 'nada vence esta semana')}
            ${kpi('prazo', 'prazo', 'bi-calendar2-check', 'Em aberto no prazo', C.noPrazo.length, 'vencem daqui a mais de 7 dias')}
            <div class="tpn-kpi is-taxa">
                <span class="tpn-kpi-rot"><i class="bi bi-check2-circle" aria-hidden="true"></i>Cumpridos no prazo</span>
                <b>${taxa == null ? '—' : taxa + '%'}</b>
                <span class="tpn-kpi-sub">${C.avaliados.length ? `${C.cumpridosNoPrazo} de ${plural(C.avaliados.length, 'prazo encerrado', 'prazos encerrados')} · ${per}` : `sem prazo encerrado · ${per}`}</span>
                ${taxa == null ? '' : `<span class="tpn-kpi-barra" aria-hidden="true"><i style="width:${taxa}%"></i></span>`}
            </div>
            <div class="tpn-kpi is-total">
                <span class="tpn-kpi-rot"><i class="bi bi-journal-text" aria-hidden="true"></i>Tratativas registradas</span>
                <b>${C.registradas.length}</b>
                <span class="tpn-kpi-sub">${C.registradas.length ? `em ${plural(procsReg, 'processo', 'processos')} · ` : ''}${per}${C.atrasoMedio != null ? ` · atraso médio dos não cumpridos: ${plural(C.atrasoMedio, 'dia', 'dias')}` : ''}</span>
            </div>
        </div>`;
    }

    function badgeDias(e) {
        const d = e.dias;
        if (d < 0) return `<span class="tpn-dias is-vencido"><b>${-d}</b><small>${-d === 1 ? 'dia' : 'dias'} de atraso</small></span>`;
        if (d === 0) return '<span class="tpn-dias is-proximo"><b>Hoje</b><small>vence</small></span>';
        if (d === 1) return '<span class="tpn-dias is-proximo"><b>1</b><small>amanhã</small></span>';
        return `<span class="tpn-dias ${d <= 7 ? 'is-proximo' : 'is-prazo'}"><b>${d}</b><small>dias</small></span>`;
    }

    function filaHTML(C) {
        const f = P.f;
        let lista = f.fila === 'vencido' ? C.vencidos : f.fila === 'semana' ? C.semana : f.fila === 'prazo' ? C.noPrazo : C.pend;
        if (f.dia) lista = lista.filter(e => e.t.compromisso_prazo === f.dia);
        const n = { todos: C.pend.length, vencido: C.vencidos.length, semana: C.semana.length, prazo: C.noPrazo.length };
        const seg = Object.entries(FILAS).map(([k, rot]) => `<button type="button" class="tpn-seg-btn is-${k}${f.fila === k ? ' is-ativo' : ''}" data-acao="fila" data-fila="${k}" aria-pressed="${f.fila === k}">${rot} <span>${n[k]}</span></button>`).join('');
        const tagDia = f.dia ? `<button type="button" class="tpn-tag" data-acao="limpar-dia">Prazo em ${fmt(f.dia)} <i class="bi bi-x"></i></button>` : '';

        let corpo;
        if (!lista.length) {
            corpo = `<div class="tpn-vazio">${C.pend.length ? 'Nenhum compromisso em aberto neste recorte.' : 'Nenhum compromisso em aberto. Todos os prazos combinados foram encerrados.'}</div>`;
        } else {
            corpo = `<div class="tpn-tabela-wrap"><table class="tpn-tabela">
                <thead><tr><th scope="col">Situação</th><th scope="col">Processo</th><th scope="col">Fiscal</th><th scope="col">Compromisso</th><th scope="col">Prazo</th><th scope="col"><span class="visually-hidden">Abrir</span></th></tr></thead>
                <tbody>${lista.map(e => {
                    const d = e.d || {};
                    const rep = nRepactuacoes(e.t);
                    const suite = limpa(d.suite).toUpperCase();
                    return `<tr class="is-${e.dias < 0 ? 'vencido' : e.dias <= 7 ? 'proximo' : 'prazo'}" data-acao="abrir" data-pid="${esc(e.t.processo_id)}">
                        <td>${badgeDias(e)}</td>
                        <td class="tpn-proc"><b>${esc(d.processo || 'Processo indisponível')}</b><span title="${esc(d.descricao || '')}">${esc(d.descricao || '')}</span></td>
                        <td class="tpn-fisc"><span>${esc(e.fiscal)}</span><small>${esc(e.distrito)}</small></td>
                        <td class="tpn-comp"><span>${esc(T().TIPOS[e.t.compromisso_tipo] || 'Compromisso')}${e.t.compromisso_descricao ? ` — ${esc(e.t.compromisso_descricao)}` : ''}</span>
                            <small>combinado em ${fmt(e.t.data_contato)}${suite ? ` · no SUITE: ${esc(suite)}` : ''}</small>
                            ${rep ? `<span class="tpn-rep" title="Este prazo já foi repactuado ${plural(rep, 'vez', 'vezes')}"><i class="bi bi-arrow-repeat"></i> ${rep}ª repactuação</span>` : ''}</td>
                        <td class="tpn-prazo">${fmt(e.t.compromisso_prazo)}<small>${SEMANA[new Date(e.t.compromisso_prazo + 'T12:00').getDay()]}</small></td>
                        <td class="tpn-abrir"><button type="button" class="tpn-ico-btn" data-acao="abrir" data-pid="${esc(e.t.processo_id)}" title="Abrir as tratativas do processo ${esc(d.processo || '')}" aria-label="Abrir as tratativas do processo ${esc(d.processo || '')}"><i class="bi bi-box-arrow-up-right"></i></button></td>
                    </tr>`;
                }).join('')}</tbody></table></div>`;
        }
        return `<div class="tpn-card-cab"><h3>Fila de acompanhamento</h3><span class="tpn-card-nota">compromissos em aberto, do mais urgente ao mais folgado</span></div>
            <div class="tpn-seg" role="group" aria-label="Recorte da fila">${seg}${tagDia}</div>
            ${corpo}`;
    }

    function agendaHTML(C) {
        const max = Math.max(1, ...C.agenda.map(a => a.n));
        const dias = C.agenda.map((a, i) => {
            const dt = new Date(a.iso + 'T12:00');
            const cls = ['tpn-ag-dia'];
            if (i === 0) cls.push('is-hoje');
            if (P.f.dia === a.iso) cls.push('is-sel');
            if (dt.getDay() === 0 || dt.getDay() === 6) cls.push('is-fds');
            const tip = `<b>${SEMANA[dt.getDay()]}, ${fmt(a.iso)}</b><br>${a.n ? plural(a.n, 'prazo vence', 'prazos vencem') : 'nenhum prazo'}`;
            return `<button type="button" class="${cls.join(' ')}" data-acao="dia" data-dia="${a.iso}" data-tip="${esc(tip)}" ${a.n ? '' : 'disabled'} aria-label="${fmt(a.iso)}: ${a.n ? plural(a.n, 'prazo', 'prazos') : 'nenhum prazo'}" aria-pressed="${P.f.dia === a.iso}">
                <span class="tpn-ag-sem">${i === 0 ? 'hoje' : SEMANA[dt.getDay()]}</span>
                <span class="tpn-ag-barra"><i style="height:${a.n ? Math.max(14, Math.round(100 * a.n / max)) : 0}%"></i></span>
                <b>${a.n || ''}</b>
                <span class="tpn-ag-num">${dt.getDate()}</span>
            </button>`;
        }).join('');
        const total = C.agenda.reduce((s, a) => s + a.n, 0);
        return `<div class="tpn-card-cab"><h3>Próximos 14 dias</h3><span class="tpn-card-nota">${total ? plural(total, 'prazo', 'prazos') : 'sem prazos'}</span></div>
            <div class="tpn-agenda">${dias}</div>
            ${C.vencidos.length ? `<button type="button" class="tpn-ag-venc" data-acao="fila" data-fila="vencido"><i class="bi bi-alarm-fill"></i> Além destes, ${plural(C.vencidos.length, 'prazo já venceu', 'prazos já venceram')} e ${C.vencidos.length === 1 ? 'segue' : 'seguem'} em aberto</button>` : ''}`;
    }

    function atencaoHTML(C) {
        const blocos = [];
        const item = (e, txt) => `<li><button type="button" data-acao="abrir" data-pid="${esc(e.t.processo_id)}"><b>${esc((e.d && e.d.processo) || '—')}</b><span>${esc(e.fiscal)}</span><em>${txt}</em></button></li>`;
        const bloco = (ico, cls, tit, itens) => {
            if (!itens.length) return;
            const mostra = itens.slice(0, 4);
            blocos.push(`<div class="tpn-at is-${cls}"><div class="tpn-at-tit"><i class="bi ${ico}" aria-hidden="true"></i> ${tit} <span>${itens.length}</span></div>
                <ul>${mostra.join('')}</ul>${itens.length > mostra.length ? `<div class="tpn-at-mais">e mais ${itens.length - mostra.length}</div>` : ''}</div>`);
        };
        bloco('bi-exclamation-octagon-fill', 'vencido', `Vencidos há mais de ${ATENCAO_VENCIDO_DIAS} dias`,
            C.vencidosLongos.map(e => item(e, `${-e.dias} dias · prazo ${fmtCurto(e.t.compromisso_prazo)}`)));
        bloco('bi-arrow-repeat', 'proximo', 'Prazo repactuado 2 vezes ou mais',
            C.repactuados.map(x => item(x.e, `${x.n} repactuações`)));
        bloco('bi-telephone-x', 'neutro', `Em tramitação, sem contato há ${ATENCAO_SEM_CONTATO_DIAS}+ dias`,
            C.semContato.map(x => item(x.e, `último contato há ${x.dias} dias`)));
        return `<div class="tpn-card-cab"><h3>Pontos de atenção</h3></div>`
            + (blocos.length ? blocos.join('') : '<div class="tpn-vazio is-ok"><i class="bi bi-check2-circle"></i> Nada fora do normal neste recorte.</div>');
    }

    function fiscaisHTML(C) {
        const per = PERIODOS[P.f.periodo].toLowerCase();
        if (!C.fiscais.length) return '<div class="tpn-card-cab"><h3>Por fiscal</h3></div><div class="tpn-vazio">Nenhum fiscal neste recorte.</div>';
        const linhas = C.fiscais.map(r => {
            const taxa = r.avaliados ? Math.round(100 * r.noPrazo / r.avaliados) : null;
            const atraso = r.nPerdidos ? Math.round(r.somaAtraso / r.nPerdidos) : null;
            const sel = P.f.fiscal === r.nome;
            return `<tr class="${sel ? 'is-sel' : ''}" data-acao="fiscal" data-fiscal="${esc(r.nome)}" title="${sel ? 'Tirar o filtro deste fiscal' : 'Filtrar o painel por este fiscal'}">
                <th scope="row"><span>${esc(r.nome)}</span><small>${plural(r.processos.size, 'processo', 'processos')}</small></th>
                <td class="tpn-num">${r.tratativas}</td>
                <td class="tpn-num">${r.aberto || '<span class="tpn-zero">0</span>'}</td>
                <td class="tpn-num">${r.vencidos ? `<span class="tpn-pill is-vencido">${r.vencidos}</span>` : '<span class="tpn-zero">0</span>'}${r.vencidos ? `<small>até ${r.maiorAtraso} d</small>` : ''}</td>
                <td class="tpn-taxa">${taxa == null ? '<span class="tpn-zero">—</span>'
                    : `<span class="tpn-taxa-barra" aria-hidden="true"><i style="width:${taxa}%"></i></span><b>${taxa}%</b><small>${r.noPrazo}/${r.avaliados}</small>`}</td>
                <td class="tpn-num">${atraso == null ? '<span class="tpn-zero">—</span>' : `${atraso} d`}</td>
            </tr>`;
        }).join('');
        return `<div class="tpn-card-cab"><h3>Por fiscal</h3><span class="tpn-card-nota">tratativas, cumprimento e atraso: ${per}</span></div>
            <div class="tpn-tabela-wrap"><table class="tpn-tabela tpn-fiscais">
                <thead><tr><th scope="col">Fiscal</th><th scope="col" class="tpn-num">Tratativas</th><th scope="col" class="tpn-num">Em aberto</th><th scope="col" class="tpn-num">Vencidos</th><th scope="col">Cumpridos no prazo</th><th scope="col" class="tpn-num" title="Atraso médio dos prazos não cumpridos">Atraso médio</th></tr></thead>
                <tbody>${linhas}</tbody></table></div>`;
    }

    function mesesHTML(C) {
        const max = Math.max(1, ...C.meses.map(m => m.cumprido + m.perdido + m.aberto));
        // Ordem da pilha (de baixo para cima): verde, azul, vermelho — verde e vermelho não ficam
        // lado a lado (indistinguíveis para daltônicos); o vermelho ainda leva textura listrada.
        const SERIES = [['cumprido', 'Cumpridos no prazo'], ['aberto', 'Em aberto, no prazo'], ['perdido', 'Não cumpridos']];
        const colunas = C.meses.map(m => {
            const tot = m.cumprido + m.perdido + m.aberto;
            const tip = `<b>Prazos de ${m.rot}/${m.ano}</b>` + SERIES.map(([k, r]) => `<br><i class="tpn-leg-pt is-${k}"></i>${r}: ${m[k]}`).join('');
            const segs = SERIES.filter(([k]) => m[k]).map(([k]) => `<i class="is-${k}" style="height:${(100 * m[k] / max).toFixed(2)}%"></i>`).reverse().join('');
            return `<div class="tpn-mes${m.atual ? ' is-atual' : ''}" data-tip="${esc(tip)}" tabindex="0" aria-label="${m.rot} de ${m.ano}: ${SERIES.map(([k, r]) => `${r} ${m[k]}`).join(', ')}">
                <span class="tpn-mes-tot">${tot || ''}</span>
                <span class="tpn-mes-pilha">${segs}</span>
                <span class="tpn-mes-rot">${m.rot}${m.atual ? '<small>atual</small>' : ''}</span>
            </div>`;
        }).join('');
        const legenda = SERIES.map(([k, r]) => `<span><i class="tpn-leg-pt is-${k}"></i>${r}</span>`).join('');
        return `<div class="tpn-card-cab"><h3>Prazos por mês</h3><span class="tpn-card-nota">pelo mês do prazo prometido</span></div>
            <div class="tpn-legenda">${legenda}</div>
            <div class="tpn-meses" role="img" aria-label="Prazos por mês: cumpridos no prazo, não cumpridos e em aberto">${colunas}</div>`;
    }

    function recentesHTML(C) {
        if (!C.recentes.length) return '<div class="tpn-card-cab"><h3>Últimas tratativas</h3></div><div class="tpn-vazio">Nenhuma tratativa neste recorte.</div>';
        const hoje = C.hoje;
        const itens = C.recentes.map(e => {
            const [meio, ico] = T().MEIOS[e.t.meio] || T().MEIOS.outro;
            const dias = diasEntre(e.t.data_contato, hoje);
            const quando = dias === 0 ? 'hoje' : dias === 1 ? 'ontem' : `há ${dias} dias`;
            const s = e.s;
            return `<li><button type="button" data-acao="abrir" data-pid="${esc(e.t.processo_id)}">
                <span class="tpn-rec-ico" title="${esc(meio)}"><i class="bi ${ico}" aria-hidden="true"></i></span>
                <span class="tpn-rec-txt"><span class="tpn-rec-l1"><b>${esc((e.d && e.d.processo) || '—')}</b> · ${esc(e.fiscal)} · ${fmt(e.t.data_contato)} (${quando})</span>
                    <span class="tpn-rec-l2">${esc(limpa(e.t.relato).slice(0, 220))}</span></span>
                ${s ? `<span class="tpn-pill is-${s.cls}">${esc(s.curto)}</span>` : '<span class="tpn-pill is-conversa">Sem prazo</span>'}
            </button></li>`;
        }).join('');
        return `<div class="tpn-card-cab"><h3>Últimas tratativas</h3><span class="tpn-card-nota">as 8 registradas mais recentemente</span></div>
            <ul class="tpn-recentes">${itens}</ul>`;
    }

    // ---------------------------------------------------------------- cobrança (WhatsApp)
    function textoCobranca(C) {
        const porFiscal = new Map();
        C.vencidos.forEach(e => {
            if (!porFiscal.has(e.fiscal)) porFiscal.set(e.fiscal, []);
            porFiscal.get(e.fiscal).push(e);
        });
        const linhas = [`*Prazos da Fiscalização vencidos — ${fmt(C.hoje)}*`, ''];
        [...porFiscal.entries()].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0], 'pt-BR')).forEach(([fiscal, itens]) => {
            linhas.push(`*${fiscal}* (${itens.length})`);
            itens.forEach(e => {
                const tipo = T().TIPOS[e.t.compromisso_tipo] || 'Compromisso';
                linhas.push(`- ${(e.d && e.d.processo) || '—'}: ${tipo}${e.t.compromisso_descricao ? ` (${e.t.compromisso_descricao})` : ''} — prazo ${fmt(e.t.compromisso_prazo)}, ${plural(-e.dias, 'dia', 'dias')} de atraso`);
            });
            linhas.push('');
        });
        return linhas.join('\n').trim();
    }

    // ---------------------------------------------------------------- eventos
    async function aoClicar(ev) {
        const alvo = ev.target.closest('[data-acao]');
        if (!alvo || !raiz().contains(alvo)) return;
        const acao = alvo.dataset.acao;
        switch (acao) {
            case 'abrir':
                if (alvo.dataset.pid && T()) {
                    if (!(window.allData || []).some(r => r.id === alvo.dataset.pid)) break;
                    T().abrir(alvo.dataset.pid);
                }
                break;
            case 'fila':
                P.f.fila = P.f.fila === alvo.dataset.fila && alvo.dataset.fila !== 'todos' ? 'todos' : alvo.dataset.fila;
                render();
                if (alvo.classList.contains('tpn-kpi') || alvo.classList.contains('tpn-ag-venc')) {
                    const card = raiz().querySelector('.tpn-fila-card');
                    if (card) card.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
                }
                break;
            case 'dia':
                P.f.dia = P.f.dia === alvo.dataset.dia ? null : alvo.dataset.dia;
                if (P.f.dia) P.f.fila = 'todos';
                render(); break;
            case 'limpar-dia': P.f.dia = null; render(); break;
            case 'fiscal':
                P.f.fiscal = P.f.fiscal === alvo.dataset.fiscal ? '' : alvo.dataset.fiscal;
                render(); break;
            case 'limpar':
                Object.assign(P.f, { busca: '', distrito: '', fiscal: '', fila: 'todos', dia: null });
                document.getElementById('tpnBusca').value = '';
                render(); break;
            case 'atualizar':
                alvo.disabled = true;
                await recarregar();
                alvo.disabled = false;
                render(); break;
            case 'copiar': {
                const C = calcular();
                const rotulo = alvo.innerHTML;
                try {
                    await navigator.clipboard.writeText(textoCobranca(C));
                    alvo.innerHTML = '<i class="bi bi-check-lg"></i> Copiado';
                } catch (e) { alvo.innerHTML = '<i class="bi bi-x-lg"></i> Não foi possível copiar'; }
                setTimeout(() => { alvo.innerHTML = rotulo; }, 2200);
                break;
            }
        }
    }

    // ---------------------------------------------------------------- aba
    async function mostrar() {
        const pane = document.getElementById('pane-reuniao');
        const el = raiz();
        if (!pane || !el) return;
        P.visivel = true;
        ['btn-tab-ativos', 'btn-tab-aprovados', 'btn-tab-arquivados'].forEach(id => document.getElementById(id)?.classList.remove('active'));
        document.getElementById('btn-tab-tratativas')?.classList.add('active');
        pane.classList.add('is-painel-trt');
        // Mesa de trabalho (mesa.css): marca a fila "Atas" e ajusta o cabeçalho da área principal.
        const mesa = document.getElementById('proc-mesa');
        if (mesa) mesa.dataset.aba = 'atas';
        [['pmesa-sobre', 'Acompanhamento'], ['pmesa-titulo', 'Atas e tratativas'],
         ['pmesa-desc', 'Prazos combinados com a Fiscalização e o que já venceu.']].forEach(([id, txt]) => {
            const t = document.getElementById(id);
            if (t) t.textContent = txt;
        });
        el.hidden = false;
        render();
        // Dados com mais de 1 minuto são buscados de novo ao abrir a aba.
        if (!P.carregadoEm || Date.now() - P.carregadoEm > 60000) {
            await recarregar();
            render();
        }
    }

    function esconder() {
        P.visivel = false;
        document.getElementById('pane-reuniao')?.classList.remove('is-painel-trt');
        const mesa = document.getElementById('proc-mesa');
        if (mesa && mesa.dataset.aba === 'atas') mesa.dataset.aba = window.currentProcessesTab || 'ativos';
        document.getElementById('btn-tab-tratativas')?.classList.remove('active');
        const el = raiz();
        if (el) el.hidden = true;
    }

    // Número da aba: processos com prazo da Fiscalização vencido (resumo leve de tratativas.js).
    function atualizarAba() {
        const btn = document.getElementById('btn-tab-tratativas');
        if (!btn || !T()) return;
        btn.hidden = !T().disponivel;
        const n = (window.allData || []).filter(d => d && d.id && !d.apensadoA && T().ehVencido(d.id)).length;
        const selo = document.getElementById('n-tab-tratativas');
        if (selo) {
            selo.textContent = n;
            selo.hidden = n === 0;
            selo.title = n ? `${plural(n, 'processo', 'processos')} com prazo da Fiscalização vencido` : '';
        }
    }

    document.addEventListener('gecope:tratativas-alteradas', async () => {
        if (!P.visivel) { P.carregadoEm = 0; return; }
        await recarregar();
        render();
    });

    window.GecopeTratativasPainel = { mostrar, esconder, atualizarAba, recarregar, get visivel() { return P.visivel; } };
})();
