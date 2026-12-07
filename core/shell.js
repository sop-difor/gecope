// core/shell.js — chrome/UI compartilhada: home, painéis (showPane), tema, bootstrap de carregamento inicial.
// Extraído de main.js (Fase 2 da reorganização modular).

// Bug conhecido do Bootstrap 5: Modal.hide() sempre remove a classe "modal-open"
// do <body> ao terminar de fechar, mesmo que OUTRO modal continue aberto por trás
// (ex.: fechar o modal do checklist, salvo automaticamente, com GERENCIAR PROCESSO
// ainda aberto). Sem "modal-open" no body, o empilhamento/scroll do modal que
// permanece aberto fica bagunçado, e o próximo modal aberto a partir dele (ex.: o
// Relatório de Análise Documental) não aparece corretamente. Aqui a gente restaura
// a classe se, ao um modal fechar, ainda sobrar algum outro .modal.show na tela.
document.addEventListener('hidden.bs.modal', function () {
    if (document.querySelector('.modal.show')) {
        document.body.classList.add('modal-open');
    }
});

// Pré-carrega a página de destino (HTML + assets) assim que o mouse passa por cima
// do botão de navegação, para a troca de aba parecer instantânea ao clicar.
function prefetchPagina(url) {
    if (document.querySelector(`link[rel="prefetch"][href="${url}"]`)) return;
    const link = document.createElement('link');
    link.rel = 'prefetch';
    link.href = url;
    document.head.appendChild(link);
}

function toggleLanding(show) {
    const landing = document.getElementById('landingOverlay');
    const appContent = document.getElementById('app-content');
    if (show) {
        if (landing) landing.style.display = 'flex';
        if (appContent) appContent.style.display = 'none';
        document.body.classList.add('login-active');
    } else {
        if (landing) landing.style.display = 'none';
        if (appContent) appContent.style.display = 'block';
        document.body.classList.remove('login-active');
    }
}

function hideAdminPendings() {
    const sec = document.getElementById('admin-pending-section');
    if (sec) sec.style.display = 'none';
    const closeBtn = document.getElementById('admin-pending-close-btn');
    if (closeBtn) {
        const icon = closeBtn.querySelector('i');
        if (icon) icon.className = 'bi bi-chevron-down';
    }
}

function renderLastUpdate() {
    const el = document.getElementById("lastUpdateInfo");
    if (el) {
        const now = new Date();
        const str = now.toLocaleDateString('pt-BR') + ' ' + now.toLocaleTimeString('pt-BR');
        el.textContent = `ltima atualização: ${str}`;
    }
}

function updateHome() {
    const elHome = document.getElementById('pane-home');
    if (!elHome) return;

    // 1. Update Welcome Message
    const userName = sessionStorage.getItem('sop_user_name') || 'Usuário';
    const elName = document.getElementById('home-user-name');
    if (elName) elName.textContent = userName;

    // 1b. Update Recent Activities Summary
    carregarAtividadesResumoHome();

    // 2. Update Date
    const elDate = document.getElementById('home-current-date');
    if (elDate) {
        const agora = new Date();
        const diasSemana = ["Domingo", "Segunda-feira", "Terça-feira", "Quarta-feira", "Quinta-feira", "Sexta-feira", "Sábado"];
        const meses = ["Janeiro", "Fevereiro", "Março", "Abril", "Maio", "Junho", "Julho", "Agosto", "Setembro", "Outubro", "Novembro", "Dezembro"];
        elDate.textContent = `${diasSemana[agora.getDay()]}, ${agora.getDate()} de ${meses[agora.getMonth()]} de ${agora.getFullYear()}`;
    }

    // 3. Update Statistics
    updateHomeStats();
}

// Só os três contadores da Início — separados de updateHome() para poderem ser pintados assim
// que window.allData chega, sem refazer saudação, data e a consulta de atividades.
function updateHomeStats() {
    // Apensos não contam: o principal carrega o acompanhamento (sql/add_apensamento_processos.sql).
    const rows = (window.allData || []).filter(d => !d.apensadoA);

    // Em Andamento (não aprovado, não cancelado, etc)
    const emAndamento = rows.filter(d => {
        const s = (d.status || "").toUpperCase();
        return !s.includes("APROVADO") && !s.includes("EXCLUÍDO") && !s.includes("EXCLUIDO") && !s.includes("CANCELADO") && !s.includes("ARQUIVADO");
    }).length;
    const elAndamento = document.getElementById('stat-proc-andamento');
    if (elAndamento) elAndamento.textContent = emAndamento;

    // Processos Em Análise (Apenas 'Em Análise' ou 'Em Reanálise')
    const emAnalise = rows.filter(d => {
        const s = (d.status || "").toUpperCase();
        const isAnalise = s.includes("EM ANÁLISE") || s.includes("EM ANALISE");
        const isReanalise = s.includes("EM REANÁLISE") || s.includes("EM REANALISE");
        const isAguardando = s.includes("AGUARD");
        return (isAnalise || isReanalise) && !isAguardando;
    }).length;
    const elAnalise = document.getElementById('stat-proc-analise');
    if (elAnalise) elAnalise.textContent = emAnalise;

    // Aditivos Aprovados no Mês
    const agora = new Date();
    const mesCorrente = agora.getMonth();
    const anoCorrente = agora.getFullYear();
    const aprovadosMes = rows.filter(d => {
        const s = (d.status || "").toUpperCase();
        const dt = d.dataAprovacao;
        return s.includes("APROVADO") && dt instanceof Date && dt.getMonth() === mesCorrente && dt.getFullYear() === anoCorrente;
    }).length;
    const elAprovMes = document.getElementById('stat-proc-aprovados');
    if (elAprovMes) elAprovMes.textContent = aprovadosMes;
    const rotAprovMes = document.getElementById('stat-proc-aprovados-rotulo');
    if (rotAprovMes) rotAprovMes.textContent = aprovadosMes === 1 ? 'aprovado no mês' : 'aprovados no mês';
}

// Atalhos dos números no cartão Processos da Início: abrem a lista já recortada.
//   andamento -> aba "Em tramitação" (a mesma lista que o número conta);
//   analise   -> "Em tramitação" só com os status Em análise/Em reanálise (mesma regra do
//                número, sem os "aguardando");
//   aprovados -> aba "Aprovados" (a aba não filtra por mês: mostra todos os aprovados).
// Cartão bloqueado para o perfil não abre nada.
function abrirProcessosDaInicio(filtro) {
    const card = document.querySelector('.home-action-card[data-pane="pane-reuniao"]');
    if (card && card.classList.contains('locked-module')) return;
    showPane('pane-reuniao');
    if (typeof switchProcessTab === 'function') switchProcessTab(filtro === 'aprovados' ? 'aprovados' : 'ativos');
    if (filtro !== 'analise') return;
    const sel = document.getElementById('meetingStatusSelect');
    if (!sel) return;
    Array.from(sel.options).forEach(o => {
        const s = (o.value || '').toUpperCase();
        const analise = s.includes('EM ANÁLISE') || s.includes('EM ANALISE') || s.includes('EM REANÁLISE') || s.includes('EM REANALISE');
        o.selected = !!o.value && analise && !s.includes('AGUARD');
    });
    if (typeof renderMultiSelectUI === 'function') renderMultiSelectUI(sel);
    sel.dispatchEvent(new Event('change'));
    if (typeof updateReuniao === 'function') updateReuniao();
}

// Tema claro/escuro do conteúdo das abas (persistido em localStorage).
// O painel Início mantém sempre o visual escuro do hero; este alternador afeta
// o restante do sistema (tabelas, cards, formulários das demais abas).
function updateThemeToggleUI() {
    const isDark = document.body.classList.contains('theme-dark');
    const icon = document.getElementById('theme-toggle-icon');
    const label = document.getElementById('theme-toggle-label');
    if (icon) icon.className = isDark ? 'bi bi-sun' : 'bi bi-moon';
    if (label) label.textContent = isDark ? 'Claro' : 'Escuro';
}

function toggleAppTheme() {
    const isDark = document.body.classList.toggle('theme-dark');
    try { localStorage.setItem('gecope_theme', isDark ? 'dark' : 'light'); } catch (e) { /* noop */ }
    updateThemeToggleUI();
    // Os módulos embutidos (iframes) têm tema próprio; avisa a troca para eles acompanharem.
    document.querySelectorAll('.frame-modulo').forEach(frame => {
        if (frame.contentWindow) frame.contentWindow.postMessage({ tipo: 'gecope-tema', dark: isDark }, window.location.origin);
    });
    // Os gráficos Plotly do Financeiro fixam cor de fonte/grade no momento do
    // render (Plotly não lê variáveis CSS), então precisam ser redesenhados ao
    // trocar de tema, senão ficam com as cores do tema anterior até o próximo filtro.
    const paneFinanceiro = document.getElementById('pane-financeiro');
    if (paneFinanceiro && paneFinanceiro.classList.contains('active') && typeof window.updateFinanceiro === 'function') {
        window.updateFinanceiro();
    }
}

document.addEventListener('DOMContentLoaded', updateThemeToggleUI);

// A tela cheia (botão ao lado do tema) vive em shared/fullscreen.js, carregado
// em todas as páginas para sobreviver à navegação entre elas.

// No painel Início, a saudação ("Olá, Nome") aparece dentro do próprio hero de fotos,
// substituindo o título genérico do subheader (que é usado nas demais páginas).
function setHeroContext(paneId) {
    const subheader = document.getElementById('panel-subheader');
    const greeting = document.getElementById('hero-home-greeting');
    const isHome = paneId === 'pane-home';
    if (subheader) subheader.style.display = isHome ? 'none' : 'flex';
    if (greeting) greeting.style.display = isHome ? 'block' : 'none';

}

// Módulos embutidos (Contratos, Atividades, Assistente): cada um é uma página própria
// num iframe ?embed=1 (ver shared/embed.js). O iframe ocupa o que sobra da janela
// abaixo do cabeçalho; o src só é definido na primeira abertura.
const MODULOS_EMBUTIDOS = {
    'pane-contratos': {
        frame: 'frame-contratos'
    },
    'pane-cronograma': {
        frame: 'frame-cronograma'
    },
    'pane-assistente': {
        frame: 'frame-assistente'
    }
};

function frameAberto() {
    return document.querySelector('.tab-pane.active .frame-modulo');
}

function ajustarAlturaModulo() {
    const frame = frameAberto();
    if (!frame || !frame.offsetParent) return;
    const topo = frame.getBoundingClientRect().top + window.scrollY;
    frame.style.height = Math.max(480, window.innerHeight - topo - 12) + 'px';
}
window.addEventListener('resize', ajustarAlturaModulo);
document.addEventListener('fullscreenchange', () => setTimeout(ajustarAlturaModulo, 100));

// O mapa mostra "Base atualizada em ..." no cabeçalho dele, que fica escondido no modo
// embutido; copia o texto (e o aviso de dados incompletos) para a barra compacta do index (#cb-base).
function observarBaseContratos(frame) {
    const copiar = () => {
        try {
            const doc = frame.contentDocument;
            const tempo = doc && doc.getElementById('syncTime');
            const aviso = doc && doc.getElementById('syncWarn');
            if (!tempo) return;
            const destino = document.getElementById('cb-base');
            const texto = (tempo.textContent || '').trim();
            if (destino) {
                destino.textContent =
                    'Base atualizada em ' + (texto || '—') + (aviso && !aviso.hidden ? ' · ⚠ dados incompletos' : '');
            }
        } catch (e) { /* iframe ainda não pronto */ }
    };
    frame.addEventListener('load', () => {
        copiar();
        try {
            const doc = frame.contentDocument;
            const obs = new MutationObserver(copiar);
            ['syncTime', 'syncWarn'].forEach(id => {
                const el = doc.getElementById(id);
                if (el) obs.observe(el, { childList: true, characterData: true, subtree: true, attributes: true });
            });
        } catch (e) { /* noop */ }
    });
}

function showPane(paneId) {
    const tabBtn = document.querySelector(`#dashboardTabs [data-bs-target="#${paneId}"]`);
    if (tabBtn) {
        // não tenta abrir abas que foram escondidas por permissões
        const container = tabBtn.closest('li');
        if (container && container.style.display === 'none') {
            console.warn(`Acesso negado ao painel ${paneId}`);
            return;
        }
        tabBtn.click();
        // Scroll suave para o topo para dar feedback visual de mudança de tela
        window.scrollTo({ top: 0, behavior: 'smooth' });
    }

    const backBtn = document.getElementById('nav-back-container');
    if (backBtn) {
        // O "Painel Principal" agora mora na barra compacta; esta linha só sobra na Curva ABC,
        // onde ela guarda o botão "Processos"/"Voltar" (ao lado do processo de origem).
        backBtn.style.display = (paneId === 'pane-curva-abc') ? 'flex' : 'none';
    }
    const processosBtn = document.getElementById('nav-processos-btn');
    if (processosBtn) {
        if (paneId === 'pane-curva-abc' && curvaAbcProcessoState.vindoDoModal) {
            // Curva ABC aberta a partir de GERENCIAR PROCESSO (Análise Técnica): em vez de
            // levar à lista geral de Processos, volta a reabrir o mesmo processo.
            processosBtn.style.display = '';
            processosBtn.classList.add('btn-back-minimal');
            processosBtn.classList.remove('btn-forward-minimal');
            processosBtn.innerHTML = '<span>Voltar</span><i class="bi bi-arrow-right ms-1"></i>';
            processosBtn.onclick = () => { if (typeof voltarCurvaAbcParaProcesso === 'function') voltarCurvaAbcParaProcesso(); };
        } else {
            processosBtn.style.display = (paneId === 'pane-curva-abc') ? '' : 'none';
            processosBtn.classList.add('btn-forward-minimal');
            processosBtn.innerHTML = '<span>Processos</span><i class="bi bi-arrow-right"></i>';
            processosBtn.onclick = () => showPane('pane-reuniao');
        }
        if (paneId !== 'pane-curva-abc') curvaAbcProcessoState.vindoDoModal = false;
    }

    setHeroContext(paneId);

    // Atualiza o título do subheader
    const titles = {
        'pane-home': 'Painel Gerencial — Aditivos de Obras',
        'pane-financeiro': 'Painel Financeiro',
        'pane-curva-abc': 'Curva ABC',
        'pane-reuniao': 'Processos',
        'pane-orcamentos': 'Orçamentos',
        'pane-composicoes': 'Composições',
        'pane-tabelas': 'Tabelas',
        'pane-admin': 'Administração',
        'pane-atividades': 'Atividades Recentes',
        'pane-contratos': 'Contratos',
        'pane-cronograma': 'Atividades',
        'pane-assistente': 'Assistente de Dados'
    };
    const titleEl = document.getElementById('main-subheader-title');
    if (titleEl && titles[paneId]) {
        titleEl.textContent = titles[paneId];
    }
    const barraTitulo = document.getElementById('cb-titulo');
    if (barraTitulo && titles[paneId]) barraTitulo.textContent = titles[paneId];

    // Lógica específica de carregamento por painel
    // (orcamentos e composicoes têm cache: só carregam na primeira visita)
    if (paneId === 'pane-home') {
        if (typeof updateHome === 'function') updateHome();
    }
    if (paneId === 'pane-admin') {
        if (typeof loadAllUsers === 'function') loadAllUsers();
        // also ensure close button hidden if no pendings
        try { const cb = document.getElementById('admin-pending-close-btn'); if (cb) cb.style.display = 'none'; } catch (e) { }
    }
    if (paneId === 'pane-atividades') {
        if (typeof carregarAtividades === 'function') carregarAtividades();
    }
    if (paneId === 'pane-orcamentos') {
        if (typeof carregarOrcamentos === 'function' && !window._orcamentosCarregados) {
            window._orcamentosCarregados = true;
            carregarOrcamentos();
        }
    }
    if (paneId === 'pane-composicoes') {
        if (typeof carregarComposicoes === 'function' && !window._composicoesCarregadas) {
            window._composicoesCarregadas = true;
            carregarComposicoes();
        }
    }
    if (paneId === 'pane-reuniao') {
        // Menu de filas sempre recolhido ao entrar na aba (abre só a pedido do usuário).
        if (typeof recolherMenuFilas === 'function') recolherMenuFilas();
        // Reset filtros estáticos ao abrir a aba para evitar filtros residuais
        try {
            if (window.mt) {
                if (window.mt.meta) window.mt.meta.value = "";
                if (window.mt.prioritario) window.mt.prioritario.value = "";
                if (window.mt.search) window.mt.search.value = "";
            }
        } catch (e) { console.warn('Erro ao resetar filtros de reunião', e); }
        if (typeof updateReuniao === 'function') updateReuniao();
    }
    if (paneId === 'pane-financeiro') {
        if (typeof updateFinanceiro === 'function') updateFinanceiro();
    }
    const modulo = MODULOS_EMBUTIDOS[paneId];
    // Cabeçalho compacto em todos os módulos (decisão de 06/10/2026: dados e mapa com o
    // protagonismo); só o Início mantém o cabeçalho grande com as fotos. Ver style.css (.cb-*).
    document.body.classList.toggle('modo-compacto', paneId !== 'pane-home');
    document.body.classList.toggle('modo-contratos', paneId === 'pane-contratos');
    // Marca o módulo Processos (as filas Em tramitação / Aprovados / Arquivados / Atas ficam no menu
    // lateral da própria aba, modules/processos/mesa.css).
    document.body.classList.toggle('modo-processos', paneId === 'pane-reuniao');
    document.body.classList.toggle('modo-embutido', !!modulo);
    if (modulo) {
        const frame = document.getElementById(modulo.frame);
        if (frame && !frame.getAttribute('src')) {
            if (paneId === 'pane-contratos') observarBaseContratos(frame);
            frame.setAttribute('src', frame.dataset.src);
        }
        // O painel só aparece depois da troca de aba; mede a altura já no layout final.
        setTimeout(ajustarAlturaModulo, 0);
    }

    // Redimensiona gráficos Plotly após animação da aba
    setTimeout(() => {
        const activePane = document.getElementById(paneId);
        if (activePane) {
            activePane.querySelectorAll('.chart-placeholder').forEach(c => {
                if (window.Plotly) Plotly.Plots.resize(c);
            });
        }
    }, 300);
}

function updateDashboard() {
    if (typeof updateHome === 'function') updateHome();
    if (typeof updateReuniao === 'function') updateReuniao();
    if (typeof updateFinanceiro === 'function') updateFinanceiro();
}

// --- 6. EVENT LISTENERS E MÁSCARAS ---
document.addEventListener('DOMContentLoaded', () => {
    const landing = document.getElementById('landingOverlay');

    // Só busca automaticamente aqui se ESTA ABA já tinha uma sessão aplicada (recarregou
    // a página já logado: ver IIFE de restauração em processos.js, perto do fim do
    // arquivo). O JWT do Supabase persiste 30 dias no localStorage, mas o papel do
    // usuário só é conhecido depois do login (sessionStorage, que morre quando a aba
    // fecha) — sem essa checagem, toda ABA NOVA baixava a tabela inteira aqui E DE NOVO
    // no login (auth.js), porque as duas rodavam sem saber uma da outra. Egress,
    // 18/09/2026 — ver docs/auditoria-egress-2026-09.md, item 2.
    // 30/09/2026: o disparo saiu daqui. Este handler só roda depois de TODAS as bibliotecas `defer`
    // (alguns MB de PDF/Excel/gráficos) terminarem, e a Início ficava com os números zerados esse
    // tempo todo. Agora processos.js dispara a carga assim que carrega (aba já logada) e só a
    // montagem de interface espera este evento — ver _interfacePronta em processos.js.

    // carregarListaFiscais() NÃO fica aqui: auth.js já chama a mesma função no próprio
    // DOMContentLoaded dele, de forma incondicional (roda em toda carga de página, aba
    // nova ou não) — ter as duas chamadas duplicava a consulta em toda visita.

    document.querySelectorAll('.mask-date').forEach(input => {
        input.addEventListener('input', function (e) {
            let v = e.target.value.replace(/\D/g, "");
            if (v.length > 8) v = v.substring(0, 8);
            if (v.length >= 5) { v = v.replace(/^(\d{2})(\d{2})(\d+)/, "$1/$2/$3"); }
            else if (v.length >= 3) { v = v.replace(/^(\d{2})(\d+)/, "$1/$2"); }
            e.target.value = v;
        });
    });

    // --- MÁSCARA DE MOEDA E CÁLCULO DE REPERCUSSÃO ---
    document.querySelectorAll('.mask-money').forEach(input => {
        input.addEventListener('input', e => {
            // 1. Aplicar Máscara
            let v = e.target.value.replace(/\D/g, '');
            if (v === "") {
                e.target.value = "";
            } else {
                v = (parseInt(v) / 100).toFixed(2).replace(".", ",").replace(/(\d)(?=(\d{3})+(?!\d))/g, "$1.");
                const lowId = e.target.id.toLowerCase();
                if (lowId.includes('supres') && v !== "0,00") { v = "-" + v; }
                e.target.value = v;
            }

            // 2. Disparar Cálculo de Repercussão
            calcularRepercussao();
        });
    });

    wireEvents();
    applyRBACToPainels();
    verificarAdminSalvo();
    // Orçamentos NÃO carrega aqui: essa era uma carga eager que baixava a tabela inteira
    // no boot para TODO usuário, mesmo quem nunca abre a aba. showPane (linha ~223) já
    // carrega sob demanda, com cache, na primeira vez que a aba Orçamentos é aberta —
    // egress, 18/09/2026 (item 3 da auditoria).
});

// --- FUNO PARA APLICAR RBAC NOS PAINIS ---
function applyRBACToPainels() {
    const role = getCurrentUserRole();

    if (role === 'fiscal') {
        // Ocultar filtro de Fiscal para Fiscal (Painel Financeiro)
        if (fin.fiscal && fin.fiscal.parentElement) {
            fin.fiscal.parentElement.parentElement.style.display = 'none';
        }

        // Desabilitar botão Limpar para Fiscal (Painel Financeiro)
        if (fin.clear) {
            fin.clear.disabled = true;
            fin.clear.title = 'Filtro automático por fiscal - não pode ser alterado';
        }

    }
}

function wireEvents() {
    fin.status.addEventListener("change", updateFinanceiro); fin.fiscal.addEventListener("change", updateFinanceiro);
    fin.contratada.addEventListener("change", updateFinanceiro); fin.contratante.addEventListener("change", updateFinanceiro); fin.ano.addEventListener("change", updateFinanceiro);
    fin.clear.addEventListener("click", (e) => { e.preventDefault(); clearFinanceiro(); });
    fin.diffMetric.addEventListener("change", updateFinanceiro);
    mt.meta.addEventListener("change", updateReuniao); mt.prioritario.addEventListener("change", updateReuniao); mt.fiscal.addEventListener("change", updateReuniao); mt.status.addEventListener("change", updateReuniao);
    // Distrito primeiro refaz a lista de fiscais (cascata) e só então redesenha a tabela.
    if (mt.distrito) mt.distrito.addEventListener("change", () => { sincronizarFiscaisComDistrito(); updateReuniao(); });
    mt.contratante.addEventListener("change", updateReuniao); mt.contratada.addEventListener("change", updateReuniao);
    // Debounce no search de reunião
    mt.search.addEventListener("input", debounce(updateReuniao, 300));

    document.getElementById("btn-reuniao-clear").addEventListener("click", (e) => {
        e.preventDefault();
        if (mt && mt.search) mt.search.value = "";
        [mt.meta, mt.prioritario, mt.distrito, mt.fiscal, mt.status, mt.contratante, mt.contratada].forEach(el => {
            if (!el) return;
            if (el.multiple) {
                Array.from(el.options).forEach(o => { if (o.value) o.selected = true; });
                if (typeof renderMultiSelectUI === 'function') renderMultiSelectUI(el);
            } else {
                // Select simples: voltar para 'Todos' (valor vazio)
                el.value = "";
            }
        });
        // Com Distrito em "Todos", a lista de fiscais volta a ter todo mundo.
        if (typeof sincronizarFiscaisComDistrito === 'function') sincronizarFiscaisComDistrito();
        if (typeof limparFiltroTratativasVencidas === 'function') limparFiltroTratativasVencidas();
        currentSort = []; updateReuniao();
    });

    // Busca de Orçamentos: o único ouvinte fica em modules/orcamentos/orcamentos.js (perto
    // do cache que ele filtra). Havia dois ouvintes no mesmo campo — cada pausa de digitação
    // disparava a consulta duas vezes (egress, 18/09/2026; item 3 da auditoria).

    // Listeners de Tabelas (BDI/Desconto/Busca) com Debounce
    document.getElementById('busca-bdi')?.addEventListener('input', debounce(recalcTabela, 300));
    document.getElementById('busca-desc')?.addEventListener('input', debounce(recalcTabela, 300));

    document.querySelectorAll('.nav-link').forEach(t => t.addEventListener('shown.bs.tab', (e) => {
        const targetSel = e.target.getAttribute('data-bs-target');
        const p = document.querySelector(targetSel);
        if (p) p.querySelectorAll('.chart-placeholder').forEach(c => Plotly.Plots.resize(c));

        // showPane() é o único lugar que carrega Orçamentos/Composições sob demanda — mas
        // as abas de cima usam data-bs-toggle="tab" nativo do Bootstrap, clicáveis
        // diretamente sem passar por showPane(). Antes disso não importava porque as duas
        // listas eram baixadas inteiras no boot para todo mundo (removido em 18/09/2026 —
        // docs/auditoria-egress-2026-09.md, itens 3 e 4); sem aquela carga eager, quem abre
        // Orçamentos ou Composições direto pela aba do topo (sem passar pela Home antes)
        // veria o painel vazio. Mesma checagem de flag que showPane() usa — se showPane()
        // já carregou (fluxo pela Home), isto não refaz a consulta.
        const paneId = (targetSel || '').replace('#', '');
        if (paneId === 'pane-orcamentos' && typeof carregarOrcamentos === 'function' && !window._orcamentosCarregados) {
            window._orcamentosCarregados = true;
            carregarOrcamentos();
        }
        if (paneId === 'pane-composicoes' && typeof carregarComposicoes === 'function' && !window._composicoesCarregadas) {
            window._composicoesCarregadas = true;
            carregarComposicoes();
        }
    }));
}

// Silencia console.log/info em produção (extraído de main.js).
// Set `IS_PROD` to false during debugging to restore console output.
(function () {
    const IS_PROD = true;
    if (IS_PROD && typeof window.console === 'object') {
        console.log = function () { };
        console.info = function () { };
    }
})();
