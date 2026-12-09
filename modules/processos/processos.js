
/**
 * Calcular Dias Devolução - Função faltava, adicionada
 */
function calcularDiasDevolucao() {
    try {
        const elDevolucao = document.getElementById('det_data_devolucao');
        const elBadge = document.getElementById('det_badge_dias_dev');

        if (!elDevolucao || !elBadge) {
            console.warn('[WARN] Elementos não encontrados para calcularDiasDevolucao');
            return;
        }

        const strDataDevolucao = elDevolucao.value;

        if (!strDataDevolucao) {
            elBadge.textContent = ' dias';
            return;
        }

        const dataDevolucao = isoParaDate(dataParaISO(strDataDevolucao));

        if (dataDevolucao && !isNaN(dataDevolucao)) {
            const hoje = new Date();
            hoje.setHours(0, 0, 0, 0);
            const devDate = new Date(dataDevolucao);
            devDate.setHours(0, 0, 0, 0);
            const dias = Math.round((hoje - devDate) / (1000 * 60 * 60 * 24));
            elBadge.textContent = dias + ' dias';
        }
    } catch (err) {
        console.error('[ERRO] calcularDiasDevolucao:', err);
    }
}


// --- AUTOMAÇÃO DE STATUS: NÃO MORA MAIS AQUI ---
// O antigo `window.StatusSync.verificarEAtualizarStatus` foi removido na revisão de
// 22/09/2026. Era uma cópia cliente das REGRA 1-5 de transição de status, sem nenhum
// chamador desde que o polling saiu do navegador — ou seja, 88 linhas de regra de negócio
// que só podiam divergir da regra de verdade com o tempo.
//
// A automação de status roda hoje SÓ no servidor, no job `sincronizar-suite`
// (supabase/functions/sincronizar-suite/index.ts, função `decidirNovoStatus`), disparado
// pelo pg_cron. O navegador apenas LÊ `processos.suite` e `processos.status` da tabela.
//
// Se precisar mudar uma regra de status, é lá — e baixe a versão publicada antes de editar.

// --- ALERTA DE PRÉ-DILIGÊNCIA ---
// Setores da SOP por onde um processo já APROVADO pode voltar a tramitar antes de
// retornar formalmente à GECOPE (o que hoje só é detectado quando o SUITE marca sigla = GECOPE,
// gerando o status DILIGÊNCIA). Avisar aqui permite intervir antes de o processo chegar.
const SETORES_RISCO_DILIGENCIA = ['DIFOR', 'GEFOE', 'DIRED', 'GEDOP'];

function isSetorRiscoDiligencia(sigla) {
    const s = String(sigla || '').toUpperCase().trim();
    if (!s || s === 'GECOPE') return false;
    return SETORES_RISCO_DILIGENCIA.some(setor => s.startsWith(setor));
}

// Consulta `.in()` FATIADA. O supabase-js manda a lista na URL (GET): com milhares de códigos/ids
// a URL estoura o limite do gateway (414/400) — e, mesmo quando cabe, o PostgREST devolve no
// máximo `max-rows` (1000) linhas SEM avisar, truncando o resultado em silêncio. Fatias pequenas
// resolvem as duas coisas; correm em paralelo, no máximo `concorrencia` por vez (o navegador
// já limita conexões por host, e fila demais só atrasa a primeira resposta).
// `consulta(fatia)` devolve a promessa do builder do supabase-js; o resultado é a concatenação
// de todos os `data`. Qualquer fatia com erro faz a chamada inteira falhar (quem chama decide).
// Cada fatia é paginada por `.range()` até vir uma página incompleta: uma fatia cujo resultado
// passe do `max-rows` do PostgREST (1000) não é mais cortada em silêncio. A consulta precisa
// ter ordem determinística para a paginação ser estável. — 01/10/2026
async function consultaEmFatias(valores, tamanho, consulta, concorrencia = 6) {
    const PAGINA = 1000;
    const fatias = [];
    for (let i = 0; i < valores.length; i += tamanho) fatias.push(valores.slice(i, i + tamanho));
    const saida = new Array(fatias.length);
    let proximo = 0;
    const trabalhador = async () => {
        while (proximo < fatias.length) {
            const idx = proximo++;
            const linhas = [];
            for (let de = 0; ; de += PAGINA) {
                const { data, error } = await consulta(fatias[idx]).range(de, de + PAGINA - 1);
                if (error) throw error;
                linhas.push(...(data || []));
                if (!data || data.length < PAGINA) break;
            }
            saida[idx] = linhas;
        }
    };
    await Promise.all(Array.from({ length: Math.min(concorrencia, fatias.length) }, trabalhador));
    return saida.flat();
}

// Busca, em lote, o comentário mais recente de justificativa do alerta de retorno
// para cada processo de window.allData, e anexa em d.alertaRetornoUltimo.
async function carregarAlertasRetornoComentarios() {
    if (!sbClient || !window.allData || !window.allData.length) return;
    try {
        // Só processo com status APROVADO chega a LER alertaRetornoUltimo — veja
        // aplicarAlertaPreDiligencia logo abaixo: emRiscoBruto exige stTxt.includes('APROVADO').
        // Para os demais, o campo fica null e nunca é consultado, então baixar o histórico
        // deles aqui era desperdício. Colunas explícitas: created_at só ordena no servidor,
        // não precisa vir na resposta. Egress, 18/09/2026 — docs/auditoria-egress-2026-09.md,
        // item 8.
        const ids = window.allData
            .filter(d => d.id && (d.status || '').toString().toUpperCase().includes('APROVADO'))
            .map(d => String(d.id));
        if (!ids.length) return;

        // Fatiado (ver consultaEmFatias): as fatias têm processos distintos, então a ordem
        // created_at desc dentro de cada uma basta para pegar o comentário mais recente.
        const data = await consultaEmFatias(ids, 200, fatia => sbClient
            .from('alerta_retorno_comentarios')
            .select('processo_id, sigla, comentario')
            .in('processo_id', fatia)
            .order('created_at', { ascending: false }));

        const ultimoPorProcesso = {};
        (data || []).forEach(reg => {
            if (!ultimoPorProcesso[reg.processo_id]) ultimoPorProcesso[reg.processo_id] = reg;
        });

        window.allData.forEach(d => {
            d.alertaRetornoUltimo = ultimoPorProcesso[String(d.id)] || null;
        });
    } catch (e) {
        console.error('[ERRO] Falha ao carregar comentários de alerta de retorno:', e);
    }
}

function montarAlertaIconeHTML(d) {
    if (d.alerta_pre_diligencia) {
        const siglaTxt = d.suite_sigla_risco ? escapeHTML(d.suite_sigla_risco) : 'setor de risco';
        return ` <i class="bi bi-exclamation-triangle-fill text-alerta-diligencia ms-1" style="cursor:pointer;" onclick="abrirModalAlertaRetorno('${escapeHTML(d.processo)}')" title="Atenção: processo aprovado tramitando em ${siglaTxt} — risco de retornar para diligência antes de chegar à GECOPE. Clique para registrar o motivo."></i>`;
    }
    if (d.alerta_retorno_resolvido && d.alertaRetornoUltimo) {
        const comentarioTxt = escapeHTML(d.alertaRetornoUltimo.comentario);
        return ` <i class="bi bi-check-circle-fill text-success ms-1" style="cursor:pointer;" onclick="abrirModalAlertaRetorno('${escapeHTML(d.processo)}')" title="${comentarioTxt}"></i>`;
    }
    return '';
}

// Atualiza o flag de risco de um processo (na linha em tela, se houver, e no window.allData)
// e mantém o contador da aba "Aprovados" sincronizado. Um processo já comentado para a
// sigla atual conta como resolvido (ícone check); se a sigla mudar para outro setor de
// risco diferente do último comentário, o alerta reabre (ícone exclamação de novo).
// Índice processo -> linha de window.allData, para não varrer o vetor inteiro a cada
// chamada. Invalidado sempre que window.allData é substituído. — 22/09/2026
let _indiceAllDataPorProcesso = null;
let _indiceAllDataOrigem = null;

/** Força a reconstrução do índice. Necessário para quem MUTA window.allData no lugar
 *  (push/unshift/splice), porque a invalidação abaixo compara identidade de vetor. */
function invalidarIndiceAllData() {
    _indiceAllDataPorProcesso = null;
    _indiceAllDataOrigem = null;
}

function linhaGlobalPorProcesso(numeroProcesso) {
    const base = window.allData;
    if (!base) return null;
    if (_indiceAllDataOrigem !== base) {
        _indiceAllDataPorProcesso = new Map();
        base.forEach(x => { if (x && x.processo) _indiceAllDataPorProcesso.set(x.processo, x); });
        _indiceAllDataOrigem = base;
    }
    return _indiceAllDataPorProcesso.get(numeroProcesso) || null;
}

/**
 * @param {boolean} adiarBadge  quando true, NÃO atualiza o contador da aba Aprovados.
 *   Usado pelos laços que chamam esta função uma vez por linha: o contador varria
 *   window.allData inteiro a cada chamada (e chamava mais duas varreduras dentro de
 *   atualizarBadgeAbaAprovados), dando ~3n² varreduras por render. Quem adia é responsável
 *   por chamar atualizarBadgeAbaAprovados() uma única vez ao terminar.
 */
function aplicarAlertaPreDiligencia(d, tr, alertaIcone, sigla, stTxtParam, adiarBadge) {
    const stTxt = (stTxtParam || d.status || '').toString().toUpperCase();
    const emRiscoBruto = stTxt.includes('APROVADO') && isSetorRiscoDiligencia(sigla);

    const ultimo = d.alertaRetornoUltimo;
    const resolvidoParaEstaSigla = !!(emRiscoBruto && ultimo && ultimo.sigla === sigla);

    d.alerta_pre_diligencia = emRiscoBruto && !resolvidoParaEstaSigla;
    d.alerta_retorno_resolvido = resolvidoParaEstaSigla;
    d.suite_sigla_risco = emRiscoBruto ? sigla : null;

    const globalRow = linhaGlobalPorProcesso(d.processo);
    if (globalRow && globalRow !== d) {
        globalRow.alerta_pre_diligencia = d.alerta_pre_diligencia;
        globalRow.alerta_retorno_resolvido = d.alerta_retorno_resolvido;
        globalRow.suite_sigla_risco = d.suite_sigla_risco;
    }

    if (tr && alertaIcone) {
        const html = montarAlertaIconeHTML(d);
        alertaIcone.innerHTML = html;
        alertaIcone.style.display = html ? 'inline' : 'none';
        tr.classList.toggle('tr-alerta-pre-diligencia', d.alerta_pre_diligencia);
    }

    if (!adiarBadge) atualizarBadgeAbaAprovados();
}

// Flag de reentrância: `atualizarBadgeAbaAprovados` pode chamar `updateReuniao()`, que por
// sua vez remonta a tabela e volta a chamar esta função. Quando isso acontecia no meio de um
// render, o laço externo continuava escrevendo em <tr> que já tinham sido descartados do DOM
// — a coluna SUITE e os ícones de alerta das linhas restantes iam parar em nós órfãos.
// Agora, se o pedido de re-render chegar durante um render, ele é adiado para depois. — 22/09/2026
let _renderReuniaoEmAndamento = false;

// Contador de alerta exibido no botão da aba "Aprovados"
function atualizarBadgeAbaAprovados() {
    // Apensos ficam escondidos dentro do principal na lista: contá-los aqui daria um número
    // que o filtro não consegue mostrar.
    const qtd = (window.allData || []).filter(d => d.alerta_pre_diligencia && !d.apensadoA).length;

    const badge = document.getElementById('badge-alerta-aprovados');
    if (badge) {
        const contador = badge.querySelector('span');
        if (qtd > 0) {
            if (contador) contador.textContent = qtd > 9 ? '9+' : String(qtd);
            badge.title = `${qtd} processo(s) aprovado(s) já tramitando em setor de risco (DIFOR/GEFOE/DIRED/GEDOP) — provável retorno para diligência`;
            badge.style.display = 'inline-flex';
        } else {
            badge.style.display = 'none';
        }
    }

    const contadorFiltro = document.getElementById('contador-filtro-alerta');
    if (contadorFiltro) contadorFiltro.textContent = String(qtd);

    // Se o filtro estava ativo e o alerta zerou (ex.: processo saiu do setor de risco), desliga sozinho
    if (qtd === 0 && window.filtroSomenteAlertaDiligencia) {
        window.filtroSomenteAlertaDiligencia = false;
        const btnFiltroAlerta = document.getElementById('btn-filtro-alerta-diligencia');
        if (btnFiltroAlerta) btnFiltroAlerta.classList.remove('active');
        if (window.currentProcessesTab === 'aprovados' && typeof updateReuniao === 'function') {
            // Nunca remontar a tabela no meio de um render: agenda para o próximo tique.
            if (_renderReuniaoEmAndamento) setTimeout(() => updateReuniao(), 0);
            else updateReuniao();
        }
    }

    // `qtd` já está calculado — evita a terceira varredura de window.allData por chamada.
    atualizarVisibilidadeBtnFiltroAlerta(qtd);
}

// O botão só aparece na aba Aprovados e apenas quando existe ao menos 1 processo com alerta
function atualizarVisibilidadeBtnFiltroAlerta(qtdConhecida) {
    const btnFiltroAlerta = document.getElementById('btn-filtro-alerta-diligencia');
    if (!btnFiltroAlerta) return;
    const qtd = (typeof qtdConhecida === 'number')
        ? qtdConhecida
        : (window.allData || []).filter(d => d.alerta_pre_diligencia).length;
    const deveMostrar = window.currentProcessesTab === 'aprovados' && qtd > 0;
    btnFiltroAlerta.style.display = deveMostrar ? 'flex' : 'none';
}

function montarHistoricoAlertaRetornoHTML(lista) {
    if (!lista || lista.length === 0) {
        return '<em class="text-muted">Nenhum comentário registrado ainda.</em>';
    }
    return lista.map(reg => {
        const dt = new Date(reg.created_at).toLocaleString('pt-BR');
        return `
            <div class="mb-2 pb-2 border-bottom border-light">
                <div class="d-flex justify-content-between">
                    <span class="fw-bold text-dark">${escapeHTML(reg.sigla)}</span>
                    <span class="text-muted" style="font-size: 0.75rem;">${dt}</span>
                </div>
                <div>${escapeHTML(reg.comentario)}</div>
                <div class="text-muted" style="font-size: 0.75rem;">${escapeHTML(reg.autor_nome || '')}</div>
            </div>
        `;
    }).join('');
}

async function abrirModalAlertaRetorno(processoStr) {
    const d = (window.allData || []).find(x => x.processo === processoStr);
    if (!d) { alert('Erro: processo não localizado.'); return; }

    document.getElementById('alerta_processo_id').value = d.id || '';
    document.getElementById('alerta_processo_nup').value = d.processo || '';
    document.getElementById('alerta_processo_label').textContent = d.processo || '';
    document.getElementById('alerta_sigla_atual').textContent = d.suite_sigla_risco || 'setor de risco';
    document.getElementById('alerta_novo_comentario').value = '';

    const podeEscrever = typeof canSeeProcessActions === 'function' && canSeeProcessActions();
    document.getElementById('alerta_form_novo_comentario').style.display = podeEscrever ? '' : 'none';
    document.getElementById('btn-salvar-alerta-retorno').style.display = podeEscrever ? '' : 'none';

    const elHistorico = document.getElementById('alerta_historico');
    elHistorico.innerHTML = '<em class="text-muted">Carregando histórico...</em>';

    bootstrap.Modal.getOrCreateInstance(document.getElementById('modalAlertaRetorno')).show();

    try {
        const { data, error } = await sbClient
            .from('alerta_retorno_comentarios')
            .select('*')
            .eq('processo_id', String(d.id))
            .order('created_at', { ascending: false });
        if (error) throw error;
        elHistorico.innerHTML = montarHistoricoAlertaRetornoHTML(data);
    } catch (err) {
        console.error('Erro ao carregar histórico do alerta de retorno:', err);
        elHistorico.innerHTML = '<em class="text-danger">Erro ao carregar histórico.</em>';
    }
}

async function salvarAlertaRetornoComentario() {
    const processoNup = document.getElementById('alerta_processo_nup').value;
    const processoId = document.getElementById('alerta_processo_id').value;
    const textarea = document.getElementById('alerta_novo_comentario');
    const comentario = textarea.value.trim();

    if (!comentario) {
        alert('Escreva um comentário antes de salvar.');
        textarea.focus();
        return;
    }

    const d = (window.allData || []).find(x => x.processo === processoNup);
    if (!d) { alert('Erro: processo não localizado.'); return; }

    const payload = {
        processo_id: String(processoId),
        processo_nup: processoNup,
        sigla: d.suite_sigla_risco || 'DESCONHECIDA',
        comentario: comentario,
        autor_nome: sessionStorage.getItem('sop_user_name') || 'Usuário Desconhecido',
        autor_email: getCurrentUserEmail()
    };

    const btn = document.getElementById('btn-salvar-alerta-retorno');
    if (btn) {
        btn.disabled = true;
        btn.innerHTML = 'Salvando...';
    }

    // Sem o try/catch, uma falha de rede deixava o botão preso em "SALVANDO..." e
    // desabilitado para sempre, sem nenhuma mensagem. — 22/09/2026
    let data = null, error = null;
    try {
        const res = await sbClient.from('alerta_retorno_comentarios').insert([payload]).select().single();
        data = res.data;
        error = res.error;
    } catch (e) {
        error = { message: (e && e.message) ? e.message : String(e) };
    }

    if (btn) {
        btn.disabled = false;
        btn.innerHTML = '<i class="bi bi-check-circle me-1"></i> Registrar Comentário';
    }

    if (error) {
        alert('Erro ao salvar comentário: ' + error.message);
        return;
    }

    d.alertaRetornoUltimo = data;
    textarea.value = '';

    // O navegador guarda o atributo já DECODIFICADO, então re-escapar antes de procurar
    // fazia a busca falhar em silêncio para qualquer NUP com & < > " ' — e ainda abria
    // espaço para injeção no seletor. `CSS.escape` é o jeito correto. — 22/09/2026
    const tr = document.querySelector(`#meetingTableBody [data-numero="${CSS.escape(String(processoNup || ''))}"]`);
    const alertaIcone = tr ? tr.querySelector('.alerta-icone') : null;
    aplicarAlertaPreDiligencia(d, tr, alertaIcone, d.suite_sigla_risco, d.status);

    const elHistorico = document.getElementById('alerta_historico');
    try {
        const { data: historico, error: errHist } = await sbClient
            .from('alerta_retorno_comentarios')
            .select('*')
            .eq('processo_id', String(processoId))
            .order('created_at', { ascending: false });
        if (errHist) throw errHist;
        elHistorico.innerHTML = montarHistoricoAlertaRetornoHTML(historico);
    } catch (err) {
        console.error('Erro ao recarregar histórico do alerta de retorno:', err);
    }

    alert('Comentário registrado com sucesso!');
}

// Varredura em segundo plano: verifica TODOS os processos APROVADO no SUITE, mesmo que a
// aba "Aprovados" não esteja aberta na tela, para que o alerta apareça antes de o usuário
// precisar navegar até lá. Lê a sigla direto de window.allData (sem chamadas de rede).
let varreduraDiligenciaEmAndamento = false;
async function varrerRiscoDiligenciaSegundoPlano() {
    if (varreduraDiligenciaEmAndamento) return;
    varreduraDiligenciaEmAndamento = true;
    try {
        const candidatos = (window.allData || []).filter(d => (d.status || '').toString().toUpperCase().trim() === 'APROVADO');
        if (!candidatos.length) return;

        const trPorNumero = new Map();
        document.querySelectorAll('#meetingTableBody [data-numero]').forEach(tr => {
            trPorNumero.set(tr.getAttribute('data-numero'), tr);
        });

        // Lê a sigla já vinda da tabela `processos` (mantida pelo job central sincronizar-suite).
        // Zero chamadas à Edge Function.
        candidatos.forEach(d => {
            const sigla = d.suite ? String(d.suite).toUpperCase().trim() : null;
            if (!sigla) return;
            const tr = trPorNumero.get(d.processo);
            const alertaIcone = tr ? tr.querySelector('.alerta-icone') : null;
            // adiarBadge = true: o contador é atualizado uma vez só, ao fim da varredura.
            aplicarAlertaPreDiligencia(d, tr, alertaIcone, sigla, d.status, true);
        });
        atualizarBadgeAbaAprovados();
    } catch (e) {
        console.error('[Alerta Pré-Diligência] erro na varredura:', e);
    } finally {
        varreduraDiligenciaEmAndamento = false;
    }
}

function iniciarVarreduraRiscoDiligencia() {
    varrerRiscoDiligenciaSegundoPlano();
    // Polling removido: a sigla do SUITE vem da tabela `processos`, atualizada pelo
    // job central sincronizar-suite. Sem chamadas à Edge Function no cliente.
}

// NOTE: Supabase client initialization moved to database.js (loaded before main.js)

window.dynamicUsers = [];
// Lista canônica de fiscais: [{ matricula, nome }] — nome já em CAIXA ALTA, sem espaços nas pontas.
// Fonte única: app_users, todo mundo (usuário, 2026-09-17 — gerente/admin também fiscalizam
// processos). O <option>.value do dropdown de Fiscal passa a ser a
// matrícula (gravada em processos.fiscal_matricula, FK -> app_users.matricula); processos.fiscal
// (texto) continua sendo gravado a partir do rótulo, para as telas que ainda leem o nome.
window.fiscais = [];
let _fiscaisPromise = null;

async function carregarListaFiscais() {
    try {
        // Sem filtro de role (usuário, 2026-09-17): gerente/admin também aparecem como fiscal
        // em processos reais (ex.: matrícula 70024810, role 'gerente', fiscal de 7 processos) e
        // ficavam de fora do dropdown, obrigando alteração só por SQL direto.
        const { data, error } = await sbClient
            .from('app_users')
            .select('matricula, nome, sobrenome, full_name');
        if (error) throw error;

        window.fiscais = (data || [])
            .map(u => ({
                matricula: (u.matricula || '').trim(),
                nome: (u.full_name || `${u.nome || ''} ${u.sobrenome || ''}`).trim().toUpperCase()
            }))
            .filter(f => f.matricula && f.nome)
            .sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));

        // Compat: admin.js e findFiscalNameInList ainda consomem window.dynamicUsers (só nomes).
        window.dynamicUsers = window.fiscais.map(f => f.nome);
        atualizarDropdownsFiscais();
    } catch (e) {
        console.error('Erro carregarListaFiscais:', e);
    }
}

// Garante que window.fiscais esteja carregado antes de usar o dropdown de Fiscal — evita a
// corrida em que o modal (abrirDetalhes / cadastro) abre antes de carregarListaFiscais()
// terminar e todo fiscal cai no fallback "fora do cadastro". Reaproveita a chamada em voo.
async function garantirFiscaisCarregados() {
    if (window.fiscais && window.fiscais.length) return;
    if (!_fiscaisPromise) _fiscaisPromise = carregarListaFiscais().finally(() => { _fiscaisPromise = null; });
    await _fiscaisPromise;
}

// Resolve um fiscal por matrícula (exato) ou por nome (normalizado) contra window.fiscais.
function fiscalPorMatricula(mat) {
    if (!mat) return null;
    const alvo = normalizarMatriculaFiscal(mat);
    return window.fiscais.find(f => normalizarMatriculaFiscal(f.matricula) === alvo) || null;
}
function fiscalPorNome(nome) {
    if (!nome) return null;
    const alvo = normalizarNomeFiscal(nome);
    if (!alvo) return null;
    return window.fiscais.find(f => normalizarNomeFiscal(f.nome) === alvo)
        || window.fiscais.find(f => {
            const fn = normalizarNomeFiscal(f.nome);
            return fn.startsWith(alvo + ' ') || alvo.startsWith(fn + ' ');
        })
        || null;
}

function adicionarFiscalDaComissao({ matricula = null, nome = null } = {}) {
    const matriculaTexto = String(matricula || '').trim();
    const nomeTexto = String(nome || '').trim().toUpperCase();
    if (!matriculaTexto || !nomeTexto || fiscalPorMatricula(matriculaTexto)) return;
    window.fiscais.push({ matricula: matriculaTexto, nome: nomeTexto });
    window.fiscais.sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));
    window.dynamicUsers = window.fiscais.map(f => f.nome);
    atualizarDropdownsFiscais();
}

// Popula um <select> de Fiscal com as opções (value=matrícula, texto=nome), mantendo a 1ª
// opção ("Selecione...") se existir.
function preencherSelectFiscais(selectEl) {
    if (!selectEl) return;
    const firstOpt = selectEl.options[0] && !selectEl.options[0].value ? selectEl.options[0] : null;
    selectEl.innerHTML = '';
    if (firstOpt) selectEl.appendChild(firstOpt);
    window.fiscais.forEach(f => {
        const opt = document.createElement('option');
        opt.value = f.matricula;
        opt.textContent = f.nome;
        selectEl.appendChild(opt);
    });
}

// Seleciona no <select> o fiscal por { matricula } (preferencial) ou por { nome } (resolvido
// contra a lista). Se não resolver, insere uma opção-sentinela p/ não zerar o campo:
//  - lista carregada e nome não bate  -> "⚠ <nome> (fora do cadastro)" (desabilitada)
//  - lista ainda vazia (corrida/erro) -> "<nome>" simples (habilitada), sem alarme
// Idealmente chamado depois de `await garantirFiscaisCarregados()`.
function selecionarFiscal(selectEl, { matricula = null, nome = null } = {}) {
    if (!selectEl) return;
    if (!selectEl.options.length || (selectEl.options.length === 1 && !selectEl.options[0].value)) {
        preencherSelectFiscais(selectEl);
    }
    let alvo = matricula ? fiscalPorMatricula(matricula) : null;
    if (!alvo && nome) alvo = fiscalPorNome(nome);
    if (alvo) { selectEl.value = alvo.matricula; return; }

    if (nome) {
        const listaVazia = !window.fiscais || !window.fiscais.length;
        if (listaVazia) console.warn('[Fiscal] lista de fiscais vazia ao selecionar', nome);
        const SENT = '__fiscal_fora_cadastro__';
        let opt = Array.from(selectEl.options).find(o => o.value === SENT);
        if (!opt) { opt = document.createElement('option'); opt.value = SENT; selectEl.appendChild(opt); }
        opt.textContent = listaVazia ? nome : `⚠ ${nome} (fora do cadastro)`;
        opt.disabled = !listaVazia;
        selectEl.value = SENT;
    } else {
        selectEl.selectedIndex = 0;
    }
}

// Lê o par { matricula, nome } selecionado num <select> de Fiscal. matricula = null quando
// nada válido está selecionado (inclui a opção-sentinela de fiscal fora do cadastro).
function lerFiscalSelecionado(selectEl) {
    if (!selectEl) return { matricula: null, nome: null };
    const opt = selectEl.selectedOptions && selectEl.selectedOptions[0];
    const val = selectEl.value;
    const valido = val && val !== '__fiscal_fora_cadastro__';
    return {
        matricula: valido ? val : null,
        nome: opt ? opt.textContent.replace(/^⚠\s*/, '').replace(/\s*\(fora do cadastro\)$/, '').trim() : null
    };
}

function normalizarNomeFiscal(nome) {
    return (nome || '').toString().normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/\s+/g, ' ').trim();
}

function normalizarMatriculaFiscal(matricula) {
    return String(matricula || '').trim().toUpperCase().replace(/[.\-\/\s]+/g, '');
}

// REMOVIDAS na revisão de 22/09/2026, ambas sem nenhum chamador no repositório:
//   - `mesclarDuplicatasPorAcento`: fundia "AGABE SOUSA" (app_users, sem acento) com
//     "ÁGABE SOUSA" (comissao_fiscalizacao, com acento) numa entrada só do dropdown.
//   - `colapsarVariantesFiscais`: colapsava "DIEGO DEMÉTRIO" e "DIEGO DEMÉTRIO TORRES".
// O dropdown de fiscais é montado por matrícula (`fiscalPorMatricula`), não por nome, então
// a deduplicação por grafia deixou de ser necessária quando essa mudança aconteceu.

// --- INTEGRAÇÃO COM CONTRATOS SOP (SIGSOP) — busca de obra por código para autopreencher o cadastro ---

// Classifica o "tipo" de um integrante da comissão de fiscalização, usando a
// hierarquia para decidir quem aparece como fiscal responsável:
// Fiscal > 1º Membro > Presidente > 2º/3º Membro > Suplente.
function classifyComissaoProcesso(tipoRaw) {
    const norm = (tipoRaw || '').toString().normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/[^A-Z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
    if (norm.includes('FISCAL')) return { label: 'FISCAL', rank: 7 };
    // Precisa vir antes dos testes de dígito: "1º Suplente" contém "1", então SUPLENTE
    // tem que ser checado primeiro — senão seria classificado como titular "1º Membro".
    if (norm.includes('SUPLENTE')) return { label: 'SUPLENTE', rank: 1 };
    if (norm.includes('1') || norm.includes('PRIMEIRO')) return { label: '1º MEMBRO', rank: 6 };
    if (norm.includes('PRESIDENTE')) return { label: 'PRESIDENTE', rank: 5 };
    if (norm.includes('2') || norm.includes('SEGUNDO')) return { label: '2º MEMBRO', rank: 4 };
    if (norm.includes('3') || norm.includes('TERCEIRO')) return { label: '3º MEMBRO', rank: 3 };
    if (norm.includes('MEMBRO')) return { label: 'MEMBRO', rank: 0 };
    return { label: tipoRaw ? String(tipoRaw).toUpperCase() : 'MEMBRO', rank: -1 };
}

function selecionarComissaoVigente(comissao) {
    if (!Array.isArray(comissao) || !comissao.length) return [];
    const datas = comissao
        .map(m => String(m.atualizado_em || '').slice(0, 10))
        .filter(Boolean)
        .sort();
    if (!datas.length) return comissao;
    const dataVigente = datas[datas.length - 1];
    return comissao.filter(m => String(m.atualizado_em || '').slice(0, 10) === dataVigente);
}

// Busca uma obra em contratos_edificacao pelo Código da Obra e sua comissão de
// fiscalização em comissao_fiscalizacao, para pré-preencher o cadastro/vínculo de
// processos. Nunca lança: quem chama trata { encontrado:false } como "não achou, segue
// manual" — código não encontrado nunca deve bloquear o cadastro do processo.
async function buscarObraPorCodigo(codigo) {
    const cod = (codigo || '').trim();
    if (!cod) return { encontrado: false };
    try {
        const { data: obra, error } = await sbClient
            .from('contratos_edificacao')
            .select('id_obra, codigo_obra, nr_contrato_sop, descricao_obra, contratada, contratante, distrito_operacional, municipio')
            .eq('codigo_obra', cod)
            .maybeSingle();

        if (error || !obra) return { encontrado: false };

        // Fontes irmãs: outros códigos do mesmo contrato com a mesma descrição de obra (o SIGSOP
        // separa as fontes de recurso de uma obra em códigos distintos). Falha aqui não bloqueia.
        let fontesIrmas = [];
        if (obra.nr_contrato_sop) {
            const { data: irmas, error: errIrm } = await sbClient
                .from('contratos_edificacao').select('codigo_obra, descricao_obra')
                .eq('nr_contrato_sop', obra.nr_contrato_sop).neq('codigo_obra', obra.codigo_obra);
            if (!errIrm && irmas) {
                fontesIrmas = irmas.filter(o => mesmaDescricaoObra(o.descricao_obra, obra.descricao_obra))
                    .map(o => o.codigo_obra).sort();
            }
        }

        let comissaoCompleta = [];
        if (obra.id_obra != null) {
            const { data: comissao, error: errCom } = await sbClient
                .from('comissao_fiscalizacao')
                .select('nome_completo, nome_referencia, tipo, matricula, atualizado_em')
                .eq('id_obra', obra.id_obra);
            if (!errCom && comissao) {
                comissaoCompleta = selecionarComissaoVigente(comissao)
                    .map(m => ({
                        nome: (m.nome_completo || m.nome_referencia || '').trim(),
                        matricula: (m.matricula || '').trim() || null,
                        ...classifyComissaoProcesso(m.tipo)
                    }))
                    .filter(m => m.nome)
                    .sort((a, b) => b.rank - a.rank);
            }
        }

        return {
            encontrado: true,
            descricao_obra: obra.descricao_obra || '',
            contratante: obra.contratante || '',
            contratada: obra.contratada || '',
            distrito_operacional: obra.distrito_operacional || '',
            municipio: obra.municipio || '',
            fiscalSugerido: comissaoCompleta[0] ? comissaoCompleta[0].nome : '',
            fiscalSugeridoMatricula: comissaoCompleta[0] ? comissaoCompleta[0].matricula : null,
            comissaoCompleta,
            fontesIrmas
        };
    } catch (e) {
        console.error('[ERRO] buscarObraPorCodigo:', e);
        return { encontrado: false };
    }
}

async function sincronizarFiscaisDosProcessos() {
    const codigos = [...new Set(window.allData.map(row => row.codigoObra).filter(Boolean))];
    if (!codigos.length) return;
    // Fatiado (ver consultaEmFatias). Antes eram dois `.in()` com TODOS os códigos/ids de uma vez:
    // acima de alguns milhares a URL estourava, o erro era engolido por um `return` silencioso e o
    // fiscal ficava com o valor antigo; e o PostgREST truncava em 1000 linhas sem avisar.
    const obras = await consultaEmFatias(codigos, 400, fatia => sbClient
        .from('contratos_edificacao')
        .select('id_obra, codigo_obra')
        .in('codigo_obra', fatia)
        .order('id_obra', { ascending: true }));
    if (!obras.length) return;

    const idsObra = obras.map(obra => obra.id_obra).filter(id => id != null);
    const comissao = await consultaEmFatias(idsObra, 500, fatia => sbClient
        .from('comissao_fiscalizacao')
        .select('id_obra, nome_completo, nome_referencia, tipo, matricula, atualizado_em')
        .in('id_obra', fatia)
        .order('id', { ascending: true }));

    const porObra = new Map();
    obras.forEach(obra => porObra.set(obra.codigo_obra, []));
    const codigoPorObra = new Map(obras.map(obra => [obra.id_obra, obra.codigo_obra]));
    const grupos = new Map();
    comissao.forEach(membro => {
        const grupo = grupos.get(membro.id_obra) || [];
        grupo.push(membro);
        grupos.set(membro.id_obra, grupo);
    });
    grupos.forEach((membros, idObra) => {
        const vigentes = selecionarComissaoVigente(membros);
        const fiscal = vigentes
            .map(membro => ({ ...membro, ...classifyComissaoProcesso(membro.tipo) }))
            .sort((a, b) => b.rank - a.rank)[0];
        if (fiscal) porObra.set(codigoPorObra.get(idObra), fiscal);
    });
    window.allData.forEach(row => {
        const fiscal = porObra.get(row.codigoObra);
        if (!fiscal) return;
        row.fiscal = (fiscal.nome_completo || fiscal.nome_referencia || '').trim();
        row.fiscalMatricula = (fiscal.matricula || '').trim() || null;
    });
}

// (Removido garantirOpcaoFiscal — o dropdown de Fiscal agora é chaveado por matrícula;
//  usar selecionarFiscal({ matricula } | { nome }).)

// Monta os botões da comissão completa (mostrados quando há mais de 1 integrante), para
// o usuário poder trocar o Fiscal sugerido (1º da hierarquia) por outro nome da comissão.
// O primeiro (rank mais alto) já nasce marcado como selecionado, pois é quem
// garantirOpcaoFiscal já deixou selecionado no campo Fiscal Responsável.
function montarListaComissaoHTML(comissaoCompleta, onClickFnName) {
    return comissaoCompleta.map((m, idx) =>
        `<button type="button" class="btn btn-sm ${idx === 0 ? 'btn-outline-primary' : 'btn-outline-secondary'}" onclick="${onClickFnName}(this, '${escapeHTML(m.nome).replace(/'/g, "\\'")}', '${escapeHTML(m.matricula || '').replace(/'/g, "\\'")}')">${escapeHTML(m.label)}: ${escapeHTML(m.nome)}</button>`
    ).join('');
}

// --- Cadastro (NOVO PROCESSO): busca por Código da Obra ---
// Fontes irmãs achadas na última busca; só valem se o código do campo continuar o mesmo.
let cadObrasAdicionais = { codigo: '', lista: [] };
async function buscarObraCadastro() {
    await garantirFiscaisCarregados();
    const codigo = document.getElementById('cad_codigo_obra').value;
    const statusEl = document.getElementById('cad_obra_status');
    const wrapComissao = document.getElementById('cad_comissao_wrap');
    const listaComissao = document.getElementById('cad_comissao_lista');
    const btn = document.getElementById('btn-buscar-obra');

    if (!codigo || !codigo.trim()) {
        statusEl.className = 'form-text text-muted';
        statusEl.textContent = 'Informe o Código da Obra para buscar.';
        return;
    }

    btn.disabled = true;
    const textoOriginal = btn.innerHTML;
    btn.innerHTML = '<span class="spinner-border spinner-border-sm"></span>';

    const resultado = await buscarObraPorCodigo(codigo);

    btn.disabled = false;
    btn.innerHTML = textoOriginal;

    if (!resultado.encontrado) {
        statusEl.className = 'form-text text-warning';
        statusEl.textContent = 'Código não encontrado na base de contratos — preencha os campos manualmente.';
        wrapComissao.style.display = 'none';
        return;
    }

    document.getElementById('cad_descricao').value = resultado.descricao_obra;
    document.getElementById('cad_contratante').value = resultado.contratante;
    document.getElementById('cad_contratada').value = resultado.contratada;
    document.getElementById('cad_distrito').value = resultado.distrito_operacional;
    document.getElementById('cad_municipio').value = resultado.municipio;
    adicionarFiscalDaComissao({
        matricula: resultado.fiscalSugeridoMatricula,
        nome: resultado.fiscalSugerido
    });
    selecionarFiscal(document.getElementById('cad-fiscal'), {
        matricula: resultado.fiscalSugeridoMatricula,
        nome: resultado.fiscalSugerido
    });

    // Fontes irmãs entram junto no cadastro (o vínculo pode ser ajustado depois no Gerenciar processo).
    cadObrasAdicionais = { codigo: codigo.trim().toUpperCase(), lista: resultado.fontesIrmas || [] };
    const descCurta = (resultado.descricao_obra || '').slice(0, 80);
    statusEl.className = 'form-text text-success';
    statusEl.textContent = `Obra encontrada: ${descCurta}${(resultado.descricao_obra || '').length > 80 ? '…' : ''}`
        + (cadObrasAdicionais.lista.length ? ` · Outras fontes da mesma obra incluídas: ${cadObrasAdicionais.lista.join(', ')}` : '');

    if (resultado.comissaoCompleta.length > 1) {
        listaComissao.innerHTML = montarListaComissaoHTML(resultado.comissaoCompleta, 'selecionarFiscalCadastro');
        wrapComissao.style.display = '';
    } else {
        wrapComissao.style.display = 'none';
    }
}

function selecionarFiscalCadastro(btnEl, nome, matricula) {
    adicionarFiscalDaComissao({ matricula, nome });
    selecionarFiscal(document.getElementById('cad-fiscal'), { matricula, nome });
    // Marcação sutil de qual integrante está selecionado: o botão clicado troca para o
    // mesmo estilo outline-primary usado no resto do app, os demais voltam a secondary.
    if (btnEl && btnEl.parentElement) {
        btnEl.parentElement.querySelectorAll('button').forEach(b => {
            b.classList.remove('btn-outline-primary');
            b.classList.add('btn-outline-secondary');
        });
        btnEl.classList.remove('btn-outline-secondary');
        btnEl.classList.add('btn-outline-primary');
    }
}

// --- Gerenciar Processo: base de cálculo dos percentuais da Análise financeira ---
// Acréscimo, Supressão e Repercussão são mostrados também como % do "valor inicial atualizado"
// do contrato = valor original + reajuste + realinhamento (NUNCA o valor atual do SIGSOP, que
// já embute os aditivos — comparar um aditivo com um valor que o contém subestimaria o peso dele).
//
// Escopo: quando a obra pertence a um contrato com ficha (ficha_contrato), a base é a do CONTRATO
// inteiro (original e realinhamento da ficha + soma do reajuste das obras do contrato — a ficha
// não guarda reajuste). Sem ficha (obras antigas, sem id_contrato), a base é a da própria obra.
// Em ambos os casos o resultado reproduz valor_atual − total_aditivo, conferido no banco em
// 09/10/2026 (245 de 247 contratos). A origem aparece na tela para o usuário saber qual valeu.
// Tudo é calculado no navegador; nada é gravado. Leitura liberada a todos os papéis do app
// (contratos_edificacao_pode_ler), então não há migração.
//
// Aditivos: a composição também lista os aditivos de valor já formalizados (aditivos_contrato). A tabela
// NÃO tem id_obra — a chave é o nr_contrato_sop —, então em contrato com várias obras a lista é
// do contrato inteiro. A mesma leitura liberada vale (política "leitura autenticada aditivos_contrato").
const BASE_CONTRATO_TTL_MS = 10 * 60 * 1000;
const GP_ADIT_COLS = 'nr_aditivo,nr_protocolo,tipo_aditivo,valor_aprovado,valor_supressao,valor_repercussao,data_publicacao,data_assinatura';
const baseContratoCache = new Map(); // codigo_obra -> { em, base } (só bases válidas)
let baseContratoDetalhes = { estado: 'vazio', motivo: 'sem-codigo' };
let baseContratoReq = 0; // descarta resposta de uma consulta que ficou velha (modal reaberto/Vincular)

// Aditivos de valor formalizados do contrato (SIGSOP). Devolve { valor } ou null (a consulta falhou).
// - valor: aditivos DE VALOR, do mais recente ao mais antigo — tipo_aditivo começando em "Valor"
//   (Valor; Valor e vigência; Valor e execução; Valor, vigência e execução). Ficam de fora os de
//   prazo/execução/vigência e os reajustes: o reajuste já compõe a base, listá-lo duplicaria.
// O reajuste de medição (parcela D da base) NÃO vem daqui: é contratos_edificacao.total_reajuste,
// formalizado ou não (decisão do usuário, 06/11/2026 — o SIGSOP do 05832025SEDUC usa D = 739.064,44
// sem nenhum aditivo "Reajuste de Medição"). Antes somavam-se só os aditivos formalizados.
// Sem número de contrato => { valor: [] }.
async function buscarAditivosDoContrato(nrContrato) {
    const nr = (nrContrato || '').toString().trim();
    if (!nr) return { valor: [] };
    try {
        const { data, error } = await sbClient.from('aditivos_contrato').select(GP_ADIT_COLS)
            .eq('nr_contrato_sop', nr)
            .ilike('tipo_aditivo', 'valor%');
        if (error) throw error;
        const dataDe = a => a.data_publicacao || a.data_assinatura || '';
        const valor = (data || []).slice().sort((a, b) => dataDe(b).localeCompare(dataDe(a)));
        return { valor };
    } catch (e) {
        console.error('[ERRO] buscarAditivosDoContrato:', e);
        return null;
    }
}

// Obras/fontes tratadas pelo processo (05/11/2026). O processo guarda a obra principal em
// `codigo_obra` e as demais DO MESMO CONTRATO em `obras_adicionais` (sql/add_obras_adicionais_processos.sql).
// No SIGSOP, uma obra paga por duas fontes de recurso vira dois códigos com a mesma descrição
// (06882026SEDUC01 = Tesouro, 06882026SEDUC02 = Convênio): são as "fontes irmãs".
const OBRAS_CONTRATO_COLS = 'id_obra, id_contrato, codigo_obra, nr_contrato_sop, descricao_obra, fonte_recurso, status_obra, valor_original, total_reajuste, total_realinhado, valor_atual';

function normalizarListaObras(lista) {
    const vistos = new Set();
    return (lista || []).map(c => String(c || '').trim().toUpperCase()).filter(c => c && !vistos.has(c) && vistos.add(c));
}

function mesmaDescricaoObra(a, b) {
    const t = s => String(s || '').replace(/\s+/g, ' ').trim().toUpperCase();
    return !!t(a) && t(a) === t(b);
}

// Base de cálculo dos percentuais = CONTRATO INTEIRO, ainda que o processo vincule só parte das
// obras (decisão do usuário, 09/11/2026 — revoga a de 05/11/2026, que usava a soma das obras
// vinculadas). Pela ficha_contrato (original + reajuste de preço) + Σ total_reajuste das obras
// (reajuste de medição); sem ficha, Σ (valor_original + total_reajuste + total_realinhado) das obras.
// Nomes dos campos: `reajuste` = reajuste de MEDIÇÃO (total_reajuste); `realinhamento` = reajuste
// de PREÇO (total_realinhado). `totalContrato` = `total` (mantido para quem já o lê).
async function buscarBaseContrato(codigo, adicionais) {
    const cod = (codigo || '').trim().toUpperCase();
    if (!cod) return { estado: 'vazio', motivo: 'sem-codigo' };
    const extras = normalizarListaObras(adicionais).filter(c => c !== cod);
    const chave = [cod, ...[...extras].sort()].join('|');
    const emCache = baseContratoCache.get(chave);
    if (emCache && Date.now() - emCache.em < BASE_CONTRATO_TTL_MS) return emCache.base;

    const n = v => Number(v) || 0;
    const r2 = v => Number(v.toFixed(2));
    try {
        const { data: obra, error } = await sbClient
            .from('contratos_edificacao').select(OBRAS_CONTRATO_COLS)
            .eq('codigo_obra', cod).maybeSingle();
        if (error) throw error;
        if (!obra) return { estado: 'vazio', motivo: 'nao-encontrada' };

        // Dispara já: corre em paralelo com a ficha. Nunca rejeita (trata o próprio erro).
        const pAditivos = buscarAditivosDoContrato(obra.nr_contrato_sop);

        // Obras do contrato: pelo nº do contrato (chave também dos aditivos); sem ele, pelo id.
        let qObras = null;
        if (obra.nr_contrato_sop) qObras = sbClient.from('contratos_edificacao').select(OBRAS_CONTRATO_COLS).eq('nr_contrato_sop', obra.nr_contrato_sop);
        else if (obra.id_contrato != null) qObras = sbClient.from('contratos_edificacao').select(OBRAS_CONTRATO_COLS).eq('id_contrato', obra.id_contrato);
        const [rFicha, rObras] = await Promise.all([
            obra.id_contrato != null
                ? sbClient.from('ficha_contrato').select('valor_original, total_realinhado').eq('id_contrato', obra.id_contrato).maybeSingle()
                : Promise.resolve({ data: null, error: null }),
            qObras ? qObras.order('codigo_obra', { ascending: true }) : Promise.resolve({ data: [obra], error: null })
        ]);
        if (rFicha.error) throw rFicha.error;
        if (rObras.error) throw rObras.error;
        const ficha = rFicha.data;
        const obrasDoContrato = (rObras.data && rObras.data.length) ? rObras.data : [obra];

        const ads = await pAditivos;
        if (ads === null) return { estado: 'erro' };

        const porCodigo = new Map(obrasDoContrato.map(o => [String(o.codigo_obra || '').toUpperCase(), o]));
        const vinculadas = [obra, ...extras.map(c => porCodigo.get(c)).filter(Boolean)];
        const foraDoContrato = extras.filter(c => !porCodigo.has(c));
        const todas = vinculadas.length >= obrasDoContrato.length;

        // Base do contrato inteiro.
        const somaObras = (lista, campo) => r2(lista.reduce((s, o) => s + n(o[campo]), 0));
        let contrato;
        if (ficha && n(ficha.valor_original) > 0) {
            contrato = { original: n(ficha.valor_original), reajuste: somaObras(obrasDoContrato, 'total_reajuste'), realinhamento: n(ficha.total_realinhado) };
        } else {
            contrato = { original: somaObras(obrasDoContrato, 'valor_original'), reajuste: somaObras(obrasDoContrato, 'total_reajuste'), realinhamento: somaObras(obrasDoContrato, 'total_realinhado') };
        }
        contrato.total = r2(contrato.original + contrato.reajuste + contrato.realinhamento);

        // Base = sempre o contrato inteiro (decisão do usuário, 09/11/2026), mesmo com só parte das
        // obras vinculadas. `todas` só muda o texto de origem.
        const base = { origem: (obrasDoContrato.length > 1 || ficha) ? 'contrato' : 'obra', todasVinculadas: todas, ...contrato };
        if (!(base.original > 0)) return { estado: 'vazio', motivo: 'sem-valor', obrasDoContrato, codigoObra: cod, vinculadas: vinculadas.map(o => o.codigo_obra) };

        Object.assign(base, {
            estado: 'ok', numero: obra.nr_contrato_sop || '', codigo: cod, codigoObra: cod,
            obras: obrasDoContrato.length, totalContrato: contrato.total,
            vinculadas: vinculadas.map(o => o.codigo_obra), foraDoContrato,
            obrasDoContrato, aditivos: ads.valor,
            // fontes irmãs da principal que o processo ainda NÃO vinculou
            irmasFora: obrasDoContrato.filter(o => o.codigo_obra !== obra.codigo_obra
                && mesmaDescricaoObra(o.descricao_obra, obra.descricao_obra)
                && !vinculadas.some(v => v.codigo_obra === o.codigo_obra)).map(o => o.codigo_obra)
        });
        baseContratoCache.set(chave, { em: Date.now(), base });
        return base;
    } catch (e) {
        console.error('[ERRO] buscarBaseContrato:', e);
        return { estado: 'erro' };
    }
}

// Lê as obras adicionais do campo escondido do Gerenciar processo ("COD1, COD2").
function lerObrasAdicionaisDetalhes() {
    const el = document.getElementById('det_obras_adicionais');
    return el ? normalizarListaObras(el.value.split(',')) : [];
}

function escreverObrasAdicionaisDetalhes(lista) {
    const el = document.getElementById('det_obras_adicionais');
    if (el) el.value = normalizarListaObras(lista).join(', ');
}

// Zera a faixa (estado "carregando"), busca a base do código e repinta quando a resposta chega.
// `adicionais` omitido = lê do campo escondido (obras já vinculadas ao processo).
function carregarBaseContratoDetalhes(codigo, adicionais) {
    const req = ++baseContratoReq;
    baseContratoDetalhes = { estado: 'carregando' };
    const comp = document.getElementById('det_base_comp');
    if (comp) comp.classList.remove('show');
    renderBaseContratoDetalhes();
    atualizarPercentuaisDetalhes();
    const extras = adicionais === undefined ? lerObrasAdicionaisDetalhes() : adicionais;
    return buscarBaseContrato(codigo, extras).then(base => {
        if (req !== baseContratoReq) return;
        baseContratoDetalhes = base;
        renderBaseContratoDetalhes();
        renderObrasVinculadasDetalhes();
        atualizarPercentuaisDetalhes();
        if (typeof gpAtualizarResumo === 'function') gpAtualizarResumo();
    });
}

// Lista de obras do contrato com caixa de marcar (camada de edição do cartão "Obra vinculada") e
// o resumo de leitura. A principal vem marcada e travada (troca-se pelo campo Código da Obra).
// As caixas não têm id de propósito: ficam fora de GP_CAMPO_SEL/FormData; quem guarda a escolha é
// o campo escondido det_obras_adicionais (entra no "alterado"/Cancelar da seção como qualquer campo).
function renderObrasVinculadasDetalhes() {
    const lista = document.getElementById('det_obras_lista');
    const view = document.getElementById('det_obras_view');
    const aviso = document.getElementById('det_obras_aviso');
    const b = baseContratoDetalhes;
    const obras = (b && b.obrasDoContrato) || [];
    const principal = ((document.getElementById('det_codigo_obra') || {}).value || '').trim().toUpperCase();
    const marcadas = new Set(lerObrasAdicionaisDetalhes());
    const reais = v => 'R$ ' + formatCurrencyValue(Number(v) || 0);
    const el = (tag, cls, txt) => { const e = document.createElement(tag); if (cls) e.className = cls; if (txt !== undefined) e.textContent = txt; return e; };
    const pObra = obras.find(o => String(o.codigo_obra).toUpperCase() === principal);
    const rotulo = o => {
        const partes = [o.fonte_recurso || 'Fonte não informada', reais(o.valor_original)];
        if (pObra && !mesmaDescricaoObra(o.descricao_obra, pObra.descricao_obra)) partes.push(String(o.descricao_obra || '').slice(0, 90));
        return partes.join(' · ');
    };

    if (lista) {
        lista.replaceChildren();
        if (obras.length > 1) {
            const podeAlterar = gpEhAdmin;
            obras.forEach(o => {
                const cod = String(o.codigo_obra || '').toUpperCase();
                const li = el('li', 'gp-obra-item');
                const lab = el('label', 'gp-obra-lab');
                const cb = document.createElement('input');
                cb.type = 'checkbox';
                cb.className = 'form-check-input';
                cb.value = cod;
                cb.checked = cod === principal || marcadas.has(cod);
                cb.disabled = cod === principal || !podeAlterar;
                cb.addEventListener('change', () => {
                    // Desmarcar uma fonte com valores lançados tira esses valores do total.
                    if (!cb.checked && gpFonteTemValor(gpLerValoresFontes()[cod])
                        && !confirm(`A obra/fonte ${cod} tem acréscimo/supressão lançados na Análise financeira. Desvinculá-la tira esses valores do total do processo. Continuar?`)) {
                        cb.checked = true;
                        return;
                    }
                    const atual = new Set(lerObrasAdicionaisDetalhes());
                    if (cb.checked) atual.add(cod); else atual.delete(cod);
                    escreverObrasAdicionaisDetalhes([...atual]);
                    gpFontesAjustarLista();
                    carregarBaseContratoDetalhes(principal);
                    gpAtualizarResumo();
                });
                lab.appendChild(cb);
                lab.appendChild(el('span', 'gp-obra-cod', o.codigo_obra + (cod === principal ? ' (principal)' : '')));
                lab.appendChild(el('span', 'gp-obra-det', rotulo(o)));
                li.appendChild(lab);
                lista.appendChild(li);
            });
        }
        lista.hidden = obras.length <= 1;
        const wrap = document.getElementById('det_obras_wrap');
        if (wrap) wrap.hidden = obras.length <= 1;
    }

    if (view) {
        const extras = [...marcadas].filter(c => c !== principal);
        view.replaceChildren();
        if (!extras.length) {
            view.textContent = obras.length > 1 ? 'Só a obra principal' : '—';
            view.classList.add('is-vazio');
        } else {
            view.classList.remove('is-vazio');
            extras.forEach(c => {
                const o = obras.find(x => String(x.codigo_obra).toUpperCase() === c);
                const linha = el('div', 'gp-obra-view-item');
                linha.appendChild(el('strong', '', c));
                if (o) linha.appendChild(el('span', 'gp-obra-det', ' · ' + rotulo(o)));
                view.appendChild(linha);
            });
        }
    }

    if (aviso) {
        const msgs = [];
        if (b && b.estado === 'ok' && b.irmasFora && b.irmasFora.length) {
            const v = b.irmasFora.length > 1;
            msgs.push(`Esta obra tem ${v ? 'outras fontes' : 'outra fonte'} de recurso no SIGSOP (${b.irmasFora.join(', ')}), fora do vínculo deste processo. Para incluir, clique em Editar e marque ${v ? 'as fontes' : 'a fonte'} em "Obras e fontes do contrato".`);
        }
        if (b && b.foraDoContrato && b.foraDoContrato.length) {
            msgs.push(`Fora do contrato da obra principal, ignorado no cálculo: ${b.foraDoContrato.join(', ')}.`);
        }
        aviso.textContent = msgs.join(' ');
        aviso.hidden = !msgs.length;
    }
    // Rótulos e base de cada fonte do seletor da Análise financeira dependem das obras carregadas.
    gpFontesRender();
}

function renderBaseContratoDetalhes() {
    const box = document.getElementById('det_base');
    if (!box) return;
    const b = baseContratoDetalhes;
    const reais = v => 'R$ ' + formatCurrencyValue(v);
    const set = (id, txt) => { const el = document.getElementById(id); if (el) el.textContent = txt; };
    box.dataset.estado = b.estado;

    // Origem: em estado ok, etiquetas curtas (ícone · rótulo · valor); nos demais, uma frase.
    // Tudo por textContent — os códigos vêm do banco.
    const origemEl = document.getElementById('det_base_origem');
    const etiquetas = [];
    let mensagem = '';
    if (b.estado === 'carregando') mensagem = 'Carregando…';
    else if (b.estado === 'erro') mensagem = 'Não foi possível carregar a base. Feche e abra o processo para tentar de novo.';
    else if (b.estado === 'vazio') {
        mensagem = b.motivo === 'sem-valor'
            ? 'Sem base: a obra não tem valor original cadastrado.'
            : 'Sem base: vincule a obra pelo Código da Obra.';
    } else if (b.origem === 'contrato') {
        etiquetas.push(['Contrato', b.numero || '—']);
        if (b.obras <= 1) etiquetas.push(['', '1 obra']);
        else if (b.todasVinculadas) etiquetas.push(['', `todas as ${b.obras} obras/fontes`]);
        else {
            const lista = b.vinculadas || [b.codigo];
            etiquetas.push(['', `${b.obras} obras/fontes`]);
            etiquetas.push([lista.length > 1 ? 'Obras' : 'Obra', lista.join(' + ')]);
        }
    } else {
        etiquetas.push(['Obra', b.codigo || '—']);
        etiquetas.push(['', 'sem ficha de contrato']);
    }
    // O valor da base saiu do destaque: vai para a dica do ⓘ (e para a linha de total da composição).
    const ajuda = document.getElementById('det_base_ajuda');
    if (ajuda) {
        const dica = (b.estado === 'ok' ? `Base de cálculo: ${reais(b.total)}. ` : '')
            + 'É sobre ela que se calculam os percentuais de acréscimo, supressão e repercussão: '
            + 'valor original + reajuste de medição + reajuste de preço do contrato inteiro.';
        ajuda.title = dica;
        ajuda.setAttribute('aria-label', dica);
    }
    if (origemEl) {
        origemEl.replaceChildren();
        origemEl.classList.toggle('is-msg', !etiquetas.length);
        if (!etiquetas.length) origemEl.textContent = mensagem;
        // Linha única com reticências se faltar espaço: a dica guarda o texto completo.
        origemEl.title = etiquetas.length
            ? etiquetas.map(([r, v]) => (r ? r + ' ' : '') + v).join(' · ')
                + (b.origem === 'contrato' && b.obras > 1 && !b.todasVinculadas ? ' (obras tratadas por este processo)' : '')
            : '';
        // "Contrato 08742024SOP · 18 obras/fontes · Obra do processo 08742024SOP04"
        etiquetas.forEach(([rotulo, valor]) => {
            const item = document.createElement('span');
            item.className = 'gp-base-item';
            if (rotulo) item.appendChild(document.createTextNode(rotulo + ' '));
            const v = document.createElement('strong');
            v.textContent = valor;
            item.appendChild(v);
            origemEl.appendChild(item);
        });
    }
    set('det_base_valor', b.estado === 'ok' ? reais(b.total) : '—');
    set('det_base_original', b.estado === 'ok' ? reais(b.original) : '—');
    set('det_base_reajuste', b.estado === 'ok' ? reais(b.reajuste) : '—');
    set('det_base_realinhamento', b.estado === 'ok' ? reais(b.realinhamento) : '—');

    const toggle = document.getElementById('det_base_toggle');
    if (toggle) toggle.hidden = b.estado !== 'ok';
    renderAditivosBaseDetalhes();
}

// "+R$ 1.234,56" / "−R$ 1.234,56" / "R$ 0,00"
function gpReaisComSinal(v) {
    const n = Number(v) || 0;
    if (Math.abs(n) < 0.005) return 'R$ 0,00';
    return (n < 0 ? '−' : '+') + 'R$ ' + formatCurrencyValue(Math.abs(n));
}

function gpDataBr(iso) {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || '');
    return m ? `${m[3]}/${m[2]}/${m[1]}` : '—';
}

// Dentro de "Ver composição" da Base de cálculo: uma lista enxuta dos aditivos de valor já
// formalizados do contrato — processo, status atual, data de aprovação e valor. O processo é o
// do aditivo (nr_protocolo); o status e a data vêm do processo correspondente no GECOPE
// (window.allData, sem consulta). Abaixo, só se houver, os demais processos da obra que ainda
// não viraram aditivo. Tudo por textContent — o conteúdo é dado do banco.
function renderAditivosBaseDetalhes() {
    const blocoAd = document.getElementById('det_base_aditivos');
    const blocoPr = document.getElementById('det_base_outros');
    if (!blocoAd || !blocoPr) return;
    const b = baseContratoDetalhes;
    const el = (tag, cls, txt) => {
        const e = document.createElement(tag);
        if (cls) e.className = cls;
        if (txt !== undefined) e.textContent = txt;
        return e;
    };
    const classeValor = v => 'gp-adit-valor' + (v < -0.004 ? ' gp-val-neg' : v > 0.004 ? ' gp-val-pos' : '');
    // Uma linha: processo | status | aprovação | valor.
    const linha = ({ processo, dica, status, selo, data, dataDica, valor }) => {
        const li = el('li', 'gp-adit-item');
        const nome = el('span', 'gp-adit-nome', processo);
        if (dica) nome.title = dica;
        li.appendChild(nome);
        const s = el('span', 'gp-adit-selo ' + (selo || ''), status);
        li.appendChild(s);
        const d = el('span', 'gp-adit-data', data || '—');
        if (dataDica) d.title = dataDica;
        li.appendChild(d);
        li.appendChild(el('span', classeValor(valor), gpReaisComSinal(valor)));
        return li;
    };

    if (b.estado !== 'ok') { blocoAd.hidden = true; blocoPr.hidden = true; return; }

    const todos = window.allData || [];
    const porNumero = new Map();
    todos.forEach(r => {
        const k = String(r.processo || '').trim();
        if (k && r.status !== 'EXCLUÍDO') porNumero.set(k, r);
    });

    // (1) aditivos formalizados
    const listaAd = document.getElementById('det_base_adit_lista');
    const resumoAd = document.getElementById('det_base_adit_resumo');
    const notaAd = document.getElementById('det_base_adit_nota');
    blocoAd.hidden = false;
    listaAd.replaceChildren();
    notaAd.textContent = '';
    const ads = b.aditivos;
    const jaListados = new Set();
    if (ads === null || ads === undefined) {
        resumoAd.textContent = 'Não foi possível carregar os aditivos.';
    } else if (!ads.length) {
        resumoAd.textContent = 'Nenhum aditivo de valor formalizado neste contrato.';
    } else {
        // Acumulado (10/11/2026): Acréscimo, Supressão e Repercussão somados com os valores
        // APROVADOS PELA GECOPE do processo de cada aditivo (acresc_/supress_/reperc_gecope) — são
        // eles que vão para a formalização. Só quando o processo não está no GECOPE (ou não tem
        // valor GECOPE) vale o que o SIGSOP registrou no aditivo. Supressão sempre negativa (no
        // processo já é; em aditivos_contrato vem positiva, com repercussão = aprovado − supressão).
        const valoresAditivo = (a, proc) => {
            if (proc && (Math.abs(Number(proc.acrescGecope) || 0) > 0.004 || Math.abs(Number(proc.supressGecope) || 0) > 0.004)) {
                const acr = Number(proc.acrescGecope) || 0;
                const sup = -Math.abs(Number(proc.supressGecope) || 0);
                return { acr, sup, rep: Number((acr + sup).toFixed(2)), fonte: 'GECOPE' };
            }
            const acr = Number(a.valor_aprovado) || 0;
            const sup = -Math.abs(Number(a.valor_supressao) || 0);
            const rep = a.valor_repercussao !== null && a.valor_repercussao !== undefined
                ? Number(a.valor_repercussao) || 0 : Number((acr + sup).toFixed(2));
            return { acr, sup, rep, fonte: 'SIGSOP' };
        };
        const acum = { acr: 0, sup: 0, rep: 0 };
        let usouSigsop = false;
        const linhas = ads.map(a => {
            const protocolo = String(a.nr_protocolo || '').trim();
            const proc = protocolo ? porNumero.get(protocolo) : null;
            if (protocolo) jaListados.add(protocolo);
            const v = valoresAditivo(a, proc);
            acum.acr += v.acr; acum.sup += v.sup; acum.rep += v.rep;
            if (v.fonte === 'SIGSOP') usouSigsop = true;
            const dataProc = proc ? dateParaInput(proc.dataAprovacao) : '';
            const dataAd = gpDataBr(a.data_publicacao || a.data_assinatura);
            // Linha da tabela: processo | status | acréscimo | supressão | repercussão.
            // Aditivo, tipo e data ficam na dica do processo; valor vindo do SIGSOP ganha um "*".
            const tr = el('tr');
            const tdNome = el('td', 'gp-adit-nome');
            tdNome.appendChild(document.createTextNode(
                protocolo || (a.nr_aditivo ? `Aditivo ${a.nr_aditivo}` : 'Aditivo')));
            if (v.fonte === 'SIGSOP') tdNome.appendChild(el('span', 'gp-adit-tab-ast', '*'));
            const dataTxt = dataProc ? `Aprovado em ${dataProc}` : (dataAd !== '—' ? `Publicado em ${dataAd}` : '');
            tdNome.title = [a.nr_aditivo ? `${a.nr_aditivo}º aditivo` : '', a.tipo_aditivo || '', dataTxt,
                v.fonte === 'SIGSOP' ? (proc ? 'Processo sem valores GECOPE lançados: valores do SIGSOP'
                    : 'Processo não encontrado no GECOPE: valores do SIGSOP') : '']
                .filter(Boolean).join(' · ');
            tr.appendChild(tdNome);
            const tdSt = el('td');
            tdSt.appendChild(el('span', 'gp-adit-selo ' + (proc ? classeBadgeStatus(proc.status) : ''),
                proc ? (proc.status || '—') : 'Formalizado'));
            tr.appendChild(tdSt);
            [v.acr, v.sup, v.rep].forEach(val => tr.appendChild(el('td', classeValor(val), gpReaisComSinal(val))));
            return tr;
        });
        ['acr', 'sup', 'rep'].forEach(k => { acum[k] = Number(acum[k].toFixed(2)); });
        // Os aditivos são do contrato inteiro: o % é sobre a base do contrato.
        const pct = v => b.totalContrato > 0 ? formatarPercentualBase(v, b.totalContrato).texto : '';
        resumoAd.replaceChildren();
        const qtd = ads.length;
        resumoAd.appendChild(el('div', 'gp-adit-acum-intro',
            `Soma ${qtd > 1 ? `dos ${qtd} aditivos formalizados` : 'do aditivo formalizado'}`
            + `${b.origem === 'contrato' && b.obras > 1 ? ' no contrato (todas as obras/fontes)' : ''}, `
            + 'considerando os valores aprovados pela GECOPE em cada processo — os que efetivamente '
            + 'foram levados à formalização.'
            + (usouSigsop ? ' Onde o processo não tem esses valores no GECOPE, vale o registrado no SIGSOP (marcado com *).' : '')));
        const grade = el('div', 'gp-adit-acum gp-adit-acum-total');
        [['Acréscimo acumulado', acum.acr], ['Supressão acumulada', acum.sup], ['Repercussão acumulada', acum.rep]]
            .forEach(([rotulo, valor]) => {
                const item = el('div', 'gp-adit-acum-item');
                item.appendChild(el('span', 'gp-adit-acum-rotulo', rotulo));
                const linhaValor = el('span', 'gp-adit-acum-linha');
                linhaValor.appendChild(el('span', classeValor(valor), gpReaisComSinal(valor)));
                const p = pct(valor);
                if (p) {
                    linhaValor.appendChild(el('span', 'gp-adit-acum-pct', p));
                    const info = el('i', 'bi bi-info-circle gp-adit-acum-info');
                    const dicaPct = `Percentual calculado sobre o valor do contrato inteiro (base de cálculo: R$ ${formatCurrencyValue(b.totalContrato)}).`;
                    info.title = dicaPct;
                    info.setAttribute('aria-label', dicaPct);
                    info.setAttribute('role', 'img');
                    info.tabIndex = 0;
                    linhaValor.appendChild(info);
                }
                item.appendChild(linhaValor);
                grade.appendChild(item);
            });
        resumoAd.appendChild(grade);
        const tabela = el('table', 'gp-adit-tabela');
        const thead = el('thead');
        const trH = el('tr');
        [['Processo', ''], ['Status', ''], ['Acréscimo', 'is-num'], ['Supressão', 'is-num'], ['Repercussão', 'is-num']]
            .forEach(([t, cls]) => { const th = el('th', cls, t); th.scope = 'col'; trH.appendChild(th); });
        thead.appendChild(trH);
        tabela.appendChild(thead);
        const tbody = el('tbody');
        linhas.forEach(tr => tbody.appendChild(tr));
        tabela.appendChild(tbody);
        listaAd.appendChild(tabela);
    }

    // (2) outros processos desta obra no GECOPE que ainda não são aditivo formalizado
    const listaPr = document.getElementById('det_base_outros_lista');
    listaPr.replaceChildren();
    const atual = ((document.getElementById('det_processo') || {}).value || '').trim();
    // "Desta obra" = qualquer obra/fonte vinculada a este processo, como principal ou adicional.
    const codigos = new Set((b.vinculadas || [b.codigoObra]).map(c => String(c || '').trim().toUpperCase()).filter(Boolean));
    const tocaObra = r => [r.codigoObra, ...(r.obrasAdicionais || [])]
        .some(c => c && codigos.has(String(c).trim().toUpperCase()));
    // Apensos ficam fora: o valor deles está no principal (decisão de 05/11/2026).
    const outros = codigos.size ? todos.filter(r =>
        tocaObra(r) && r.processo !== atual && !r.apensadoA
        && r.status !== 'EXCLUÍDO' && !jaListados.has(String(r.processo || '').trim())) : [];
    if (!outros.length) { blocoPr.hidden = true; return; }
    blocoPr.hidden = false;
    outros.sort((x, y) => ((y.dataAbertura && y.dataAbertura.getTime && y.dataAbertura.getTime()) || 0)
        - ((x.dataAbertura && x.dataAbertura.getTime && x.dataAbertura.getTime()) || 0));
    outros.forEach(r => {
        listaPr.appendChild(linha({
            processo: r.processo || '—',
            status: r.status || '—',
            selo: classeBadgeStatus(r.status),
            data: dateParaInput(r.dataAprovacao),
            dataDica: 'Data de aprovação',
            valor: Number(r.repercGecope) || 0
        }));
    });
}

// "+4,87%", "−0,08%", "0,00%" — sinal sempre explícito (menos tipográfico), 2 casas.
function formatarPercentualBase(valor, base) {
    const p = Math.round((valor / base) * 10000) / 100;
    if (p === 0) return { texto: '0,00%', sinal: 0 };
    const abs = Math.abs(p).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return { texto: (p > 0 ? '+' : '−') + abs + '%', sinal: p > 0 ? 1 : -1 };
}

// Repinta os 6 percentuais (Fiscalização/GECOPE × Acréscimo/Supressão/Repercussão) a partir dos
// campos de valor. Chamada a cada tecla (via calcularRepercussao) e quando a base muda.
function atualizarPercentuaisDetalhes() {
    // Com uma fonte escolhida no seletor da Análise financeira, a base é a daquela fonte.
    const b = gpBaseSelecao();
    const temBase = b.estado === 'ok' && b.total > 0;
    const reais = v => 'R$ ' + formatCurrencyValue(v);
    const valorDe = id => { const el = document.getElementById(id); return el ? parseMoneyInput(el.value) : 0; };

    ['f', 'g'].forEach(col => {
        const vA = valorDe(`det_acresc_${col}`);
        const vS = valorDe(`det_supress_${col}`);
        const itens = [['acresc', vA], ['supress', vS], ['reperc', Number((vA + vS).toFixed(2))]];
        itens.forEach(([chave, valor]) => {
            const el = document.getElementById(`pct_${chave}_${col}`);
            if (!el) return;
            el.classList.remove('is-pos', 'is-neg', 'is-zero', 'is-na');
            if (temBase) {
                const { texto, sinal } = formatarPercentualBase(valor, b.total);
                el.textContent = texto;
                el.classList.add(sinal > 0 ? 'is-pos' : sinal < 0 ? 'is-neg' : 'is-zero');
                el.title = `${reais(valor)} ÷ ${reais(b.total)} (base de cálculo)`;
            } else {
                el.textContent = b.estado === 'carregando' ? '…' : '—';
                el.classList.add('is-na');
                el.title = b.estado === 'carregando' ? 'Calculando a base…' : 'Sem base de cálculo para o percentual';
            }
        });
    });
    // A camada de leitura da Análise financeira espelha estes spans (ver gpAtualizarResumo).
    if (typeof gpAtualizarResumo === 'function') gpAtualizarResumo();
}

// --- Gerenciar Processo: vincular/atualizar obra de um processo já cadastrado (admin) ---
async function buscarObraDetalhes() {
    await garantirFiscaisCarregados();
    const codigo = document.getElementById('det_codigo_obra').value;
    const statusEl = document.getElementById('det_obra_status');

    if (!codigo || !codigo.trim()) {
        statusEl.className = 'form-text text-muted';
        statusEl.textContent = 'Informe o Código da Obra para vincular.';
        return;
    }

    const btn = document.getElementById('btn-vincular-obra');
    btn.disabled = true;
    const textoOriginal = btn.innerHTML;
    btn.innerHTML = '<span class="spinner-border spinner-border-sm"></span>';

    const resultado = await buscarObraPorCodigo(codigo);

    btn.disabled = false;
    btn.innerHTML = textoOriginal;

    if (!resultado.encontrado) {
        statusEl.className = 'form-text text-warning';
        statusEl.textContent = 'Código não encontrado na base de contratos.';
        return;
    }

    document.getElementById('det_descricao').value = resultado.descricao_obra;
    document.getElementById('det_contratante').value = resultado.contratante;
    document.getElementById('det_contratada').value = resultado.contratada;
    document.getElementById('det_distrito').value = resultado.distrito_operacional;
    document.getElementById('det_municipio').value = resultado.municipio;
    adicionarFiscalDaComissao({
        matricula: resultado.fiscalSugeridoMatricula,
        nome: resultado.fiscalSugerido
    });
    selecionarFiscal(document.getElementById('det_fiscal'), {
        matricula: resultado.fiscalSugeridoMatricula,
        nome: resultado.fiscalSugerido
    });

    // Obra trocada: as adicionais passam a ser as fontes irmãs da nova principal (mesma obra no
    // SIGSOP com outra fonte de recurso). Outras obras do contrato o admin marca na lista.
    escreverObrasAdicionaisDetalhes(resultado.fontesIrmas || []);
    gpFontesAjustarLista();
    statusEl.className = 'form-text text-success';
    statusEl.textContent = 'Obra encontrada — revise os campos e clique em "Salvar Alterações" para confirmar o vínculo.'
        + ((resultado.fontesIrmas || []).length ? ` Fontes da mesma obra incluídas: ${resultado.fontesIrmas.join(', ')}.` : '');
    carregarBaseContratoDetalhes(codigo);
    // Os campos preenchidos acima moram em várias seções (Responsáveis, Descrição, Obra): a
    // camada de leitura delas precisa refletir o vínculo e marcá-las como alteradas.
    gpAtualizarResumo();
}

// --- LIMPAR ARQUIVOS DE COMENTÁRIOS RESOLVIDOS ---
async function limparArquivosComentariosResolvidos(table, storageBucket, comentarios) {
    if (!comentarios || !Array.isArray(comentarios)) return;

    const arquivosParaDeletar = [];

    for (const comentario of comentarios) {
        // Só deleta arquivos de comentários que foram resolvidos (atendidos ou recusados)
        if (comentario.arquivo && (comentario.decisao === 'atendido' || comentario.decisao === 'recusado')) {
            const path = extrairPathDoStorage(comentario.arquivo);
            if (path) {
                arquivosParaDeletar.push(path);
            }
        }
    }

    if (arquivosParaDeletar.length > 0) {
        try {
            const { error } = await sbClient.storage.from(storageBucket).remove(arquivosParaDeletar);
            if (error) {
                console.error('Erro ao deletar arquivos:', error);
            }
        } catch (err) {
            console.error('Erro ao limpar arquivos:', err);
        }
    }
}

// --- LISTENERS GLOBAIS REMOVIDOS (CONSOLIDADO NO DOMCONTENTLOADED) ---

function atualizarDropdownsFiscais() {
    // Popula os dropdowns estáticos de Fiscal (value=matrícula, texto=nome) a partir de window.fiscais.
    // Preserva a seleção atual quando ela ainda existe na lista.
    ['cad-fiscal', 'det_fiscal'].forEach(id => {
        const sel = document.getElementById(id);
        if (!sel) return;
        const valAtual = sel.value;
        preencherSelectFiscais(sel);
        if (valAtual && Array.from(sel.options).some(o => o.value === valAtual)) sel.value = valAtual;
    });
}

// --- FUNO: ENCONTRAR FISCAL NA LISTA (MATCHING INTELIGENTE) ---
function findFiscalNameInList(nomeCompleto) {
    if (!nomeCompleto || nomeCompleto.trim() === '') return null;

    const normalizar = (str) => {
        return str
            .trim()
            .toUpperCase()
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '') // Remove acentos
            .replace(/[\s\.\-]+/g, ' '); // Normaliza espaços e hífens
    };

    const inputNormal = normalizar(nomeCompleto);

    // 1. Procura exata (depois de normalizar)
    for (const fiscal of window.dynamicUsers) {
        if (normalizar(fiscal) === inputNormal) {
            return fiscal;
        }
    }

    // 2. Procura por partes: todos os nomes do input devem estar no fiscal
    const partes = inputNormal.split(/\s+/).filter(p => p.length > 0);
    for (const fiscal of window.dynamicUsers) {
        const fiscalNormal = normalizar(fiscal);
        if (partes.every(parte => fiscalNormal.includes(parte))) {
            return fiscal;
        }
    }

    // 3. Procura reversa: todos os nomes do fiscal devem estar no input
    for (const fiscal of window.dynamicUsers) {
        const fiscalNormal = normalizar(fiscal);
        const partesFiscal = fiscalNormal.split(/\s+/).filter(p => p.length > 0);
        if (partesFiscal.every(parte => inputNormal.includes(parte))) {
            return fiscal;
        }
    }

    // 4. Procura por iniciais: se o input começa com as iniciais do fiscal
    const iniciaisInput = partes.map(p => p[0]).join('');
    for (const fiscal of window.dynamicUsers) {
        const fiscalNormal = normalizar(fiscal);
        const partesFiscal = fiscalNormal.split(/\s+/).filter(p => p.length > 0);
        const iniciaisFiscal = partesFiscal.map(p => p[0]).join('');
        if (iniciaisInput === iniciaisFiscal && inputNormal.length < fiscalNormal.length) {
            return fiscal;
        }
    }

    return null;
}

window.allData = window.allData || [];
window.financeiroData = window.financeiroData || [];
let currentTabelaData = []; // Cache para recálculo de BDI/Desconto

// escapeHTML() é definida em utils.js (carregado antes deste arquivo) e exposta em
// window.escapeHTML — não redeclarar aqui para evitar duas cópias idênticas.

// `calcularDiasNoStatus` foi REMOVIDA na revisão de 22/09/2026.
// Era chamada uma vez por linha no laço que monta a tabela, para preencher a variável
// `labelDias` — que nunca era usada: a célula destinada a ela está vazia no HTML (a <div>
// de altura 1.1rem logo abaixo do badge de status). Cada chamada normalizava acentos e
// alocava três objetos Date, tudo descartado em seguida. Nenhum outro arquivo a chamava.
// Se o "dias no status" voltar a ser exibido, a regra (com a heurística de transição para
// dados anteriores a 30/04/2026) está no histórico do git.

// `debounce()` é definida em utils.js e exposta em window.debounce — a cópia idêntica que
// existia aqui foi removida na revisão de 22/09/2026. Como processos.js é o ÚLTIMO script
// carregado (ver index.html), a cópia daqui sobrescrevia a de utils.js para o aplicativo
// inteiro (shell.js, composicoes.js e orcamentos.js chamam `debounce`) — duas definições da
// mesma coisa, com a de menor visibilidade vencendo. Mesmo motivo já documentado logo acima
// para escapeHTML().

// --- 3. CORE: CARREGAMENTO DE DADOS (READ) ---

function mapProcessoRow(r) {
    const dataAbertura = isoParaDate(r.data_abertura);
    const dataAprov = isoParaDate(r.data_aprovacao_gecope);
    let prazoDias = null;
    if (dataAbertura && dataAprov) {
        prazoDias = Math.round((dataAprov - dataAbertura) / (1000 * 60 * 60 * 24));
    }

    // Sigla → nome pelo cadastro da Administração (shared/analistas.js). A lista é carregada
    // antes de mapear as linhas (carregarDadosSupabase / atualizarLinhaProcessoLocal).
    const nomeAnalista = window.GecopeAnalistas ? GecopeAnalistas.nome(r.analista) : r.analista;

    return {
        id: r.id,
        processo: r.processo,
        status: r.status || "Não informado",
        tipo: r.tipo || "Não informado",
        descricao: r.descricao || "",
        fiscal: r.fiscal || "Não informado",
        fiscalMatricula: r.fiscal_matricula || null,
        contratada: r.contratada || "Não informado",
        contratante: r.contratante || "Não informado",
        codigoObra: r.codigo_obra || null,
        // Demais obras/fontes do mesmo contrato tratadas pelo processo (sql/add_obras_adicionais_processos.sql).
        obrasAdicionais: Array.isArray(r.obras_adicionais) ? r.obras_adicionais.filter(Boolean) : [],
        distritoOperacional: r.distrito_operacional || null,
        municipio: r.municipio || null,
        analista: r.analista,
        nomeAnalista: nomeAnalista,
        dataAbertura: dataAbertura,
        anoAbertura: dataAbertura ? dataAbertura.getFullYear() : null,
        mesAbertura: dataAbertura ? (dataAbertura.getMonth() + 1) : null,
        dataRecebimento: isoParaDate(r.data_recebimento),
        dataCompromissoFiscal: isoParaDate(r.data_compromisso_fiscal),
        dataAprovacao: dataAprov,
        dataDevolucaoCorrecoes: isoParaDate(r.data_devolucao_correcoes),
        prazoDias: prazoDias,
        acrescFiscal: Number(r.acresc_fiscal) || 0,
        supressFiscal: Number(r.supress_fiscal) || 0,
        repercFiscal: Number(r.reperc_fiscal) || 0,
        acrescGecope: Number(r.acresc_gecope) || 0,
        supressGecope: Number(r.supress_gecope) || 0,
        repercGecope: Number(r.reperc_gecope) || 0,
        // Divisão por fonte (sql/add_valores_por_fonte_processos.sql); os campos acima são o total.
        valoresPorFonte: (r.valores_por_fonte && typeof r.valores_por_fonte === 'object') ? r.valores_por_fonte : null,
        analiseAprofundada: r.analise_aprofundada !== undefined ? !!r.analise_aprofundada : true,
        prioritario: r.prioritario || false,
        avisoAtrasoEnviado: r.aviso_atraso_enviado || false,
        suite: r.suite || null,
        suite_data_chegada: r.suite_data_chegada || null,
        // Apensamento (sql/add_apensamento_processos.sql): id do processo PRINCIPAL, ou null.
        apensadoA: r.apensado_a || null,
        apensadoEm: isoParaDate(r.apensado_em),
        apensadoPor: r.apensado_por || null,
        criador: r.criador,
        created_at: isoParaDate(r.created_at),
        atualizado_por: r.atualizado_por,
        ultima_atualizacao: isoParaDate(r.ultima_atualizacao),
        excluido_por: r.excluido_por,
        data_exclusao: r.data_exclusao
    };
}

// Mesma sequência de atualização de tela que o final de carregarDadosSupabase() roda,
// sem refazer nenhuma consulta de rede que uma edição/exclusão pontual não precisa
// (processos inteiro, contratos_edificacao, comissao_fiscalizacao, alerta_retorno_
// comentarios em lote). carregarDadosFinanceiro() já é só cálculo em memória sobre
// window.allData (ver financeiro.js) — chamar de novo aqui é barato.
async function atualizarPainelAposEdicaoLocal() {
    await carregarDadosFinanceiro();
    populateAllTabFilters({ renderizarReuniao: false }); // updateDashboard() abaixo já renderiza a Reunião
    renderLastUpdate();
    // updateDashboard() já cobre updateHome() (atividades) e updateFinanceiro().
    updateDashboard();
    iniciarVarreduraRiscoDiligencia();
}

// Busca só a LINHA recém-gravada (não a tabela inteira) e mescla no objeto que já existe
// em window.allData — Object.assign, não substituição, para preservar campos que outras
// rotinas anexam ao objeto por fora do mapProcessoRow (ex.: alertaRetornoUltimo,
// alerta_pre_diligencia, suite_sigla_risco — recalculados de qualquer forma por
// iniciarVarreduraRiscoDiligencia() dentro de atualizarPainelAposEdicaoLocal(), mas só
// para ESTA linha se ela sobreviver aqui). Usa o mesmo mapProcessoRow que o carregamento
// completo usa, para garantir a mesma forma e os mesmos tipos (Date/Number) dos campos.
// Se a busca falhar, cai para o full reload em vez de arriscar deixar a tela com dado
// velho. Egress, 18/09/2026 — docs/auditoria-egress-2026-09.md, item 5.
async function atualizarLinhaProcessoLocal(id) {
    // Revisão 22/09/2026 — `atualizarPainelAposEdicaoLocal()` estava DENTRO deste try, então
    // qualquer erro de renderização (updateDashboard, updateFinanceiro, populateAllTabFilters)
    // caía no catch e disparava uma varredura completa da tabela — exatamente o egress que
    // esta função existe para evitar. Agora o catch cobre só a busca da linha; falha de
    // renderização é reportada, não vira recarga.
    try {
        await GecopeAnalistas.carregar();
        const { data, error } = await sbClient.from('processos').select('*').eq('id', id).single();
        if (error || !data) throw error || new Error('Linha não encontrada após salvar.');

        const fresh = mapProcessoRow(data);
        window.allData = window.allData || [];
        const idx = window.allData.findIndex(d => d.id === id);
        if (idx === -1) {
            window.allData.unshift(fresh);
            // `unshift` MUTA o vetor sem trocar a referência, e o índice de
            // linhaGlobalPorProcesso() invalida por identidade — sem esta linha, o processo
            // recém-criado fica fora do índice até a próxima carga completa. — 22/09/2026
            invalidarIndiceAllData();
        } else {
            Object.assign(window.allData[idx], fresh);
        }
    } catch (e) {
        console.error('[ERRO] Falha ao buscar a linha do processo, recarregando tudo:', e);
        await carregarDadosSupabase();
        return;
    }

    await atualizarPainelAposEdicaoLocal();
}

// Exclusão de processo é lógica (status='EXCLUÍDO'): carregarDadosSupabase() já filtra
// esse status ao montar window.allData, então remover a linha localmente reproduz
// exatamente o efeito de uma recarga completa.
async function removerProcessoLocal(id) {
    window.allData = (window.allData || []).filter(d => d.id !== id);
    await atualizarPainelAposEdicaoLocal();
}

// Guarda de chamada concorrente. `carregarDadosSupabase` é disparada de três lugares
// independentes (core/auth.js após o login, core/shell.js no DOMContentLoaded, e o fallback
// de erro de `atualizarLinhaProcessoLocal`), que podiam sobrepor-se: duas varreduras
// completas da tabela ao mesmo tempo, as duas atribuindo `window.allData`, e as alterações
// locais feitas entre uma e outra perdidas. Mesmo padrão que `garantirFiscaisCarregados` já
// usava neste arquivo. — 22/09/2026
let _carregarDadosPromise = null;

// Resolve depois do DOMContentLoaded — que só ocorre depois de as bibliotecas `defer` do
// index.html (Plotly, SweetAlert, DOMPurify; as de PDF/Excel são sob demanda) baixarem e
// executarem — e depois de os demais handlers de DOMContentLoaded
// (wireEvents, RBAC, máscaras) rodarem. A carga dos processos dispara ANTES disso, no fim deste
// arquivo, e só a montagem de interface espera por esta promessa: a rede não precisa esperar
// por bibliotecas de PDF/Excel para começar. — 30/09/2026
const _interfacePronta = (document.readyState === 'loading'
    ? new Promise(r => document.addEventListener('DOMContentLoaded', r, { once: true }))
    : Promise.resolve()
).then(() => new Promise(r => setTimeout(r, 0)));
function aguardarInterfacePronta() { return _interfacePronta; }

// Monta as opções de "Analista Designado" (cadastro e detalhes) a partir do cadastro da
// Administração. O de detalhes é refeito a cada abertura, com o valor do processo.
function preencherSelectsAnalista() {
    GecopeAnalistas.preencherSelect(document.getElementById('cad_analista'), '');
    const det = document.getElementById('det_analista');
    if (det) GecopeAnalistas.preencherSelect(det, det.value);
}
window.preencherSelectsAnalista = preencherSelectsAnalista;

async function carregarDadosSupabase() {
    if (_carregarDadosPromise) return _carregarDadosPromise;
    _carregarDadosPromise = _carregarDadosSupabaseInterno()
        .finally(() => { _carregarDadosPromise = null; });
    return _carregarDadosPromise;
}

async function _carregarDadosSupabaseInterno() {
    const loader = document.getElementById("load-error");
    if (loader) loader.style.display = "none";

    // Identificação do fiscal logado (só papel 'fiscal'): consulta minúscula e independente da
    // varredura de `processos`, então roda EM PARALELO a ela em vez de depois (era mais uma ida e
    // volta em série no caminho até a Início). O resultado só é lido depois do `await` abaixo.
    const identificacaoFiscalP = (async () => {
        const userRole = (sessionStorage.getItem('sop_role') || 'guest').toString().trim().toLowerCase();
        const userEmail = sessionStorage.getItem('sop_user');
        const isFiscal = userRole === 'fiscal';

        if (isFiscal && userEmail) {
            try {
                let fiscalName = null;
                const { data: userData, error: userError } = await sbClient
                    .from('app_users')
                    .select('nome, sobrenome')
                    .eq('email', userEmail)
                    .single();

                if (!userError && userData && userData.nome) {
                    fiscalName = (userData.nome + (userData.sobrenome ? ' ' + userData.sobrenome : '')).trim().toUpperCase();
                }

                if (!fiscalName) {
                    const namePart = userEmail.split('@')[0];
                    fiscalName = namePart.replace(/\./g, ' ').toUpperCase();
                }

                sessionStorage.setItem('sop_fiscal_name', fiscalName);
            } catch (e) {
                console.error('Erro ao identificar nome do fiscal:', e);
            }
        }
    })();

    // Cadastro de analistas (sigla → nome) para mapProcessoRow; também em paralelo à varredura.
    const analistasP = GecopeAnalistas.carregar();

    let data = null;
    try {
        // Paginação explícita. Antes era um `select('*')` único, sem `.limit()` nem `.range()`:
        // o PostgREST corta a resposta no `max-rows` do servidor (tipicamente 1000 linhas) SEM
        // erro nenhum, então o aplicativo simplesmente pararia de enxergar os processos mais
        // antigos e ninguém ficaria sabendo. O laço busca em blocos até a tabela acabar.
        //
        // O descarte de EXCLUÍDO segue no navegador de propósito: no servidor,
        // `not.in.(EXCLUÍDO,EXCLUIDO)` também descartaria as linhas com status NULO, porque em
        // SQL `NOT (NULL IN (...))` não é verdadeiro — esconderia processos sem status
        // preenchido. Ver a pendência registrada em docs/revisoes/2026-09-22-processos.md.
        // O desempate por `id` NÃO é decorativo: `created_at` não é único, e cada bloco é uma
        // consulta nova. Em Postgres `now()` é por transação, então carga em lote grava dezenas
        // de linhas com o mesmo instante; se um grupo empatado cruzar a fronteira do bloco, a
        // ordem entre as duas consultas é indefinida e a mesma linha pode vir duas vezes
        // enquanto outra não vem nenhuma — em silêncio, que é a falha que esta paginação veio
        // justamente matar.
        //
        // O passo do laço é `bloco.length`, e não `TAMANHO_BLOCO`: se o `max-rows` do servidor
        // for MENOR que 1000, o primeiro bloco volta curto e um laço que comparasse com 1000
        // pararia ali, ressuscitando a truncagem silenciosa. Assim funciona com qualquer
        // `max-rows`, inclusive um que mude no servidor sem ninguém avisar. — 22/09/2026
        const TAMANHO_BLOCO = 1000;
        // Teto de segurança: o laço só sai sozinho com bloco vazio. Se o `Range` deixar de ser
        // honrado em algum ponto do caminho (proxy, CDN, mudança de configuração do PostgREST),
        // toda volta devolveria o MESMO conjunto não vazio e a aba travaria acumulando memória.
        // 200 blocos = 200 mil processos, muito acima de qualquer cenário real desta tabela.
        const MAX_BLOCOS = 200;
        const buscarBloco = async (inicio, fim, contar) => {
            const opts = contar ? { count: 'exact' } : undefined;
            const { data: bloco, error, count } = await sbClient
                .from('processos')
                .select('*', opts)
                .order('created_at', { ascending: false })
                .order('id', { ascending: false })
                .range(inicio, fim);
            if (error) throw new Error(`Tabela "processos" não acessível: ${error.message}`);
            if (!Array.isArray(bloco)) throw new Error('Tipo de dados inválido: esperado array');
            return { bloco, count };
        };

        // 1ª página + contagem total (`count: 'exact'`, Content-Range). Com o total em mãos, as
        // páginas restantes são conhecidas de antemão e vão TODAS em paralelo — antes era um laço
        // que esperava página a página (ceil(N/1000)+1 idas e voltas em série, a última só para
        // descobrir que a tabela tinha acabado), e esse tempo era somado ao da Início.
        // A ordenação (created_at desc, id desc) é total, então páginas em paralelo são
        // consistentes entre si. O passo é `bloco.length`, e não TAMANHO_BLOCO: se o `max-rows`
        // do servidor for menor que 1000, a 1ª página volta curta e saltar de 1000 em 1000
        // ressuscitaria a truncagem silenciosa. — 22/09/2026 (passo) e 30/09/2026 (paralelo)
        const primeiro = await buscarBloco(0, TAMANHO_BLOCO - 1, true);
        const acumulado = [...primeiro.bloco];
        const passo = primeiro.bloco.length;
        if (passo > 0 && typeof primeiro.count === 'number' && primeiro.count > passo) {
            const total = primeiro.count;
            if (Math.ceil(total / passo) > MAX_BLOCOS) {
                throw new Error('Carga de processos interrompida: limite de blocos atingido. '
                    + 'A paginação não está avançando — avise o administrador do sistema.');
            }
            const pedidos = [];
            for (let inicio = passo; inicio < total; inicio += passo) {
                pedidos.push(buscarBloco(inicio, inicio + passo - 1, false));
            }
            (await Promise.all(pedidos)).forEach(r => acumulado.push(...r.bloco));
        } else if (passo > 0 && typeof primeiro.count !== 'number') {
            // Sem contagem (cabeçalho ausente): volta ao laço sequencial de sempre.
            for (let inicio = passo, volta = 1; ; volta++) {
                if (volta >= MAX_BLOCOS) {
                    throw new Error('Carga de processos interrompida: limite de blocos atingido. '
                        + 'A paginação não está avançando — avise o administrador do sistema.');
                }
                const { bloco } = await buscarBloco(inicio, inicio + TAMANHO_BLOCO - 1, false);
                acumulado.push(...bloco);
                if (bloco.length === 0) break;
                inicio += bloco.length;
            }
        }

        // De-duplicação por id: se um processo for inserido/apagado enquanto as páginas paralelas
        // estão em voo, a fronteira entre duas páginas desloca uma linha e ela pode vir repetida
        // (a que sumiu entra na próxima recarga). Sem isto, contadores e totais ficavam inflados.
        // — 01/10/2026
        const vistos = new Set();
        data = acumulado.filter(d => {
            if (d.status === 'EXCLUÍDO' || d.status === 'EXCLUIDO') return false;
            if (d.id == null) return true;
            if (vistos.has(d.id)) return false;
            vistos.add(d.id);
            return true;
        });
    } catch (err) {
        console.error('[ERRO] Falha ao carregar dados:', err);
        if (loader) {
            loader.style.display = "block";
            // `err.message` pode ecoar valores enviados pelo próprio usuário (o PostgREST faz
            // isso em erro de sintaxe), então vai escapado. — 22/09/2026
            loader.innerHTML = `<strong>Erro ao carregar dados:</strong><br><code>${escapeHTML(err.message)}</code>`;
        }
        return;
    }

    await identificacaoFiscalP;
    await analistasP;
    preencherSelectsAnalista();

    if (!Array.isArray(data)) return;

    window.allData = data.map(r => {
        const obj = mapProcessoRow(r);

        // Garantir que metas locais obsoletas sejam removidas
        try {
            const key = `meta:${r.processo}`;
            const st = (r.status || "").toString().toUpperCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
            const isAnaliseFiscal = st.includes("FISCAL") && st.includes("ANALIS");

            // Se o banco não tem meta ou o status atual não é Análise Fiscal,
            // removemos qualquer meta armazenada localmente para evitar persistência indevida.
            if (!r.data_compromisso_fiscal || !isAnaliseFiscal) {
                localStorage.removeItem(key);
                // sincroniza também o objeto em memória
                obj.dataCompromissoFiscal = null;
            }
        } catch (e) { /* noop */ }

        return obj;
    });

    // Os números da Início (Em Andamento / Em Análise / Aprovados no mês) só dependem de
    // status e dataAprovacao, que já estão em window.allData. Pintá-los AGORA, antes do "rabo" da
    // carga (sincronia de fiscais, comentários de alerta, metas automáticas e a montagem dos
    // painéis), tira esse tempo todo do caminho do que o usuário vê primeiro ao entrar.
    if (typeof updateHomeStats === 'function') updateHomeStats();

    // Sincronia de fiscais e comentários do alerta de retorno são consultas independentes (um
    // grava d.fiscal, o outro d.alertaRetornoUltimo) — rodavam uma depois da outra. Ambas
    // precisam terminar ANTES de qualquer polling do SUITE, para que aplicarAlertaPreDiligencia
    // já saiba se a situação atual já foi comentada ou não.
    await Promise.all([
        sincronizarFiscaisDosProcessos().catch(e => {
            console.warn('[Fiscal] Não foi possível sincronizar comissões vigentes:', e);
        }),
        carregarAlertasRetornoComentarios()
    ]);

    // Daqui em diante é montagem de interface (Plotly, filtros, tabelas): precisa esperar o
    // DOMContentLoaded, que só ocorre depois das bibliotecas `defer` do index.html. A parte de
    // REDE acima já não espera por elas (ver o disparo antecipado no fim deste arquivo).
    await aguardarInterfacePronta();

    try {
        // Auto-estabelecer metas para processos em 'ANÁLISE FISCAL' sem meta
        try {
            let pendingMeta = [];
            for (const row of window.allData) {
                const st = (row.status || "").toString().toUpperCase();
                const isAnaliseFiscal = st.includes("ANÁLISE FISCAL") || (st.includes("ANALISE") && st.includes("FISCAL"));
                const isReanalise = st.includes("REANÁLISE") || st.includes("REANALISE") || st.includes("DEVOLVIDO");
                // Revisão 22/09/2026 — este trecho calculava `base`, `dias` e
                // `calcularDataMeta(base, dias)` só para decidir se precisava recalcular, e em
                // seguida recalculava os TRÊS de novo, com código idêntico copiado.
                // `calcularDataMeta` percorre dias úteis consultando a tabela de feriados, ou
                // seja, era o dobro do trabalho para cada processo em ANÁLISE FISCAL.
                // Agora calcula uma vez só.
                if (!isAnaliseFiscal || !row.id) continue;

                // Reanálise: conta a partir da devolução para correção, 10 dias.
                // Cadastro comum: conta a partir da entrada no GECOPE, 20 dias.
                const dias = isReanalise ? 10 : 20;
                const base = isReanalise
                    ? (row.dataDevolucaoCorrecoes || row.created_at || new Date())
                    : (row.created_at || new Date());

                // O descarte de quem já tem meta vem ANTES do cálculo de propósito:
                // `calcularDataMeta` percorre dias úteis consultando a tabela de feriados, e
                // rodava para todo processo em ANÁLISE FISCAL só para ter o resultado jogado
                // fora na linha seguinte. — 22/09/2026
                const jaTemMeta = !!row.dataCompromissoFiscal;
                if (jaTemMeta) continue;

                const metaDate = calcularDataMeta(base, dias);
                if (!metaDate) continue;

                const iso = metaDate.toISOString().substring(0, 10);
                // Atualiza objeto em memória para UI imediata
                row.dataCompromissoFiscal = isoParaDate(iso);
                const baseDate = base instanceof Date ? base : new Date(base);
                if (isNaN(baseDate.getTime())) continue;
                const est = baseDate.toISOString().substring(0, 10);
                pendingMeta.push({ id: row.id, data_compromisso_fiscal: iso, registros: est });
            }
            // Achado do rev-correcao (Fase 4): meta é só-Admin no banco agora (RLS) —
            // pra qualquer outro papel, o UPDATE abaixo seria recusado silenciosamente
            // (a Promise resolve com {error}, não lança), e o código continuaria dizendo
            // "metas automáticas salvas" e gravando isso no histórico como se tivesse
            // funcionado. Em vez de tentar e mascarar a falha, só tenta persistir quando
            // for Admin — pros demais papéis, o cálculo em memória acima já mostra a meta
            // sugerida na tela (só não fica salva até um Admin abrir o painel).
            if (pendingMeta.length > 0 && getCurrentUserRole() === 'admin') {
                // Persistir no banco (em paralelo).
                // O supabase-js resolve com `{ error }` em vez de rejeitar, então um
                // `Promise.all` cru dava "salvas com sucesso" mesmo com todas as gravações
                // recusadas — e o histórico logo abaixo era escrito como se tivesse dado certo.
                // Agora as falhas são contadas e o histórico só registra o que realmente foi
                // gravado. — 22/09/2026
                // Pool limitado (6 por vez): centenas de PATCH simultâneos enchiam a fila de
                // conexões do navegador e atrasavam a primeira tela. — 01/10/2026
                const resultados = new Array(pendingMeta.length);
                let proxMeta = 0;
                const gravarMetas = async () => {
                    while (proxMeta < pendingMeta.length) {
                        const i = proxMeta++;
                        const u = pendingMeta[i];
                        try {
                            const { error } = await sbClient.from('processos')
                                .update({ data_compromisso_fiscal: u.data_compromisso_fiscal })
                                .eq('id', u.id);
                            resultados[i] = { u, ok: !error, erro: error ? error.message : null };
                        } catch (e) {
                            resultados[i] = { u, ok: false, erro: (e && e.message) ? e.message : String(e) };
                        }
                    }
                };
                await Promise.all(Array.from({ length: Math.min(6, pendingMeta.length) }, gravarMetas));

                const falhas = resultados.filter(r => !r.ok);
                if (falhas.length > 0) {
                    console.error(`[AutoMeta] ${falhas.length} de ${pendingMeta.length} metas NÃO foram salvas. `
                        + `Primeiro erro: ${falhas[0].erro}`);
                }

                // Só entra no histórico o que de fato foi gravado.
                pendingMeta = resultados.filter(r => r.ok).map(r => r.u);

                // Gravar histórico de metas em lote
                if (pendingMeta.length > 0) try {
                    const linhaPorId = new Map(window.allData.map(r => [r.id, r]));
                    const logs = pendingMeta.map(u => {
                        const row = linhaPorId.get(u.id);
                        const st = row ? (row.status || "").toString().toUpperCase() : "";
                        const isReanalise = st.includes("REANÁLISE") || st.includes("REANALISE") || st.includes("DEVOLVIDO");
                        return {
                            processo_id: u.id,
                            registros: u.registros || u.data_estabelecimento,
                            dias_estipulados: isReanalise ? 10 : 20,
                            meta: u.data_compromisso_fiscal,
                            autor: 'Sistema'
                        };
                    });
                    // upsert idempotente: o índice historico_metas_conteudo_key
                    // (processo_id, registros, meta, dias_estipulados — SEM autor) impede a
                    // reinserção da mesma meta numa recarga/corrida e também a repetição dela
                    // por outro autor (o "Sistema" e quem salvou o processo gravavam a mesma
                    // meta automática duas vezes). Ver sql/fix_historico_metas_duplicatas_e_exclusao.sql.
                    await sbClient.from('historico_metas').upsert(logs, {
                        onConflict: 'processo_id,registros,meta,dias_estipulados',
                        ignoreDuplicates: true
                    });
                } catch (errBatch) {
                    console.error('[AutoMeta] falha ao registrar lote no historico_metas:', errBatch);
                }
            }
        } catch (e) {
            console.error('[AutoMeta] falha ao estabelecer metas automáticas:', e);
        }

        await carregarDadosFinanceiro();

        populateAllTabFilters({ renderizarReuniao: false }); // updateDashboard() abaixo já renderiza a Reunião
        renderLastUpdate();
        // updateDashboard() já chama updateHome() (que dispara carregarAtividadesResumoHome) e
        // updateFinanceiro(). Chamar as duas de novo logo depois redesenhava duas vezes todos os
        // gráficos Plotly do Financeiro e repetia a consulta de atividades. — 30/09/2026
        // Não chamar clearFinanceiro() aqui: isso forçava "Todos" nos filtros do
        // Financeiro em toda recarga de dados (inclusive após criar/editar/excluir
        // qualquer processo em outra aba), descartando a seleção manual do usuário.
        // populateAllTabFilters() já popula/preserva os filtros; clearFinanceiro()
        // continua disponível só no botão explícito "Limpar filtros".
        updateDashboard();
        iniciarVarreduraRiscoDiligencia();
        if (window.GecopeTratativas) GecopeTratativas.carregar();
    } catch (e) {
        console.error('Erro ao atualizar UI:', e);
    }
}

// --- 4. CORE: SALVAR NOVO PROCESSO (CREATE) ---
async function enviarParaPlanilha() {
    const form = document.getElementById('formCadastro');
    const btn = document.getElementById('btn-salvar');
    const msg = document.getElementById('msg-feedback');

    if (!form.checkValidity()) { form.reportValidity(); return; }

    const formData = new FormData(form);

    // Validações obrigatórias adicionais (campos essenciais)
    const requiredFields = [
        { key: 'PROCESSO N.', label: 'Número do Processo' },
        { key: 'STATUS', label: 'Status Inicial' },
        { key: 'TIPO', label: 'Tipologia' },
        { key: 'FISCAL', label: 'Fiscal Responsável' },
        { key: 'DESCRIÇÃO', label: 'Descrição do Objeto' },
        { key: 'CONTRATANTE', label: 'Contratante' },
        { key: 'CONTRATADA', label: 'Contratada' },
        { key: 'DATA DE ABERTURA', label: 'Data de Abertura' }
    ];

    for (const f of requiredFields) {
        const v = formData.get(f.key);
        if (!v || (typeof v === 'string' && v.trim() === '')) {
            alert(`Campo obrigatório: ${f.label}`);
            return;
        }
    }
    const numProcessoRaw = formData.get("PROCESSO N.");
    const numProcesso = numProcessoRaw ? numProcessoRaw.trim() : "";

    // 1. Validação de Formato Rigorosa (00000.000000/0000-00)
    const formatRegex = /^\d{5}\.\d{6}\/\d{4}-\d{2}$/;
    if (!formatRegex.test(numProcesso)) {
        alert("Formato inválido!\nO número deve seguir estritamente o padrão: 00000.000000/0000-00");
        return;
    }

    // 2. Verificação Local (Feedback Instantâneo)
    // Usando .trim() para evitar que falhas passadas (espaços no banco) mascarem duplicidade
    const numProcessoLimpo = numProcesso.replace(/\s+/g, "");
    const existeLocal = (window.allData || []).some(d => (d.processo || "").replace(/\s+/g, "") === numProcessoLimpo);
    if (existeLocal) {
        alert("Este número de processo já consta na lista local.");
        return;
    }

    // Salva texto/estado do botão
    btn.disabled = true;
    const btnTextoOriginal = btn.innerText;
    btn.innerHTML = '<span class="spinner-border spinner-border-sm"></span> VERIFICANDO...';

    // 3. Verificação no Servidor (Garantia de Unicidade)
    try {
        const { data: dbCheck, error: checkError } = await sbClient
            .from('processos')
            .select('id')
            .like('processo', `${numProcesso}%`)
            .limit(1)
            .maybeSingle();

        if (checkError) {
            throw checkError; // Joga para o catch
        }

        if (dbCheck) {
            alert("ERRO CRÍTICO: Este processo já existe no banco de dados.");
            btn.disabled = false;
            btn.innerHTML = btnTextoOriginal;
            return;
        }

    } catch (err) {
        console.error("Erro ao verificar duplicidade:", err);
        alert("Erro de conexão/verificação. Tente novamente.");
        btn.disabled = false;
        btn.innerHTML = btnTextoOriginal;
        return;
    }

    btn.innerHTML = '<span class="spinner-border spinner-border-sm"></span> Salvando...';

    const safeVal = (id) => { const el = document.getElementById(id); return el ? el.value : ''; };

    // O <select> de Fiscal agora carrega a matrícula no value; o nome vem do rótulo da opção.
    const fiscalCad = lerFiscalSelecionado(document.getElementById('cad-fiscal'));

    const payload = {
        processo: numProcesso,
        tipo: formData.get("TIPO"),
        status: formData.get("STATUS"),
        descricao: formData.get("DESCRIÇÃO"),
        contratante: formData.get("CONTRATANTE"),
        contratada: formData.get("CONTRATADA"),
        fiscal: fiscalCad.nome,
        fiscal_matricula: fiscalCad.matricula,
        analista: formData.get("ANALISTA"),
        codigo_obra: safeVal('cad_codigo_obra').trim() || null,
        // Só as fontes achadas para ESTE código (o usuário pode ter trocado o código depois de buscar).
        obras_adicionais: (cadObrasAdicionais.codigo && cadObrasAdicionais.codigo === safeVal('cad_codigo_obra').trim().toUpperCase())
            ? cadObrasAdicionais.lista : [],
        distrito_operacional: safeVal('cad_distrito').trim() || null,
        municipio: safeVal('cad_municipio').trim() || null,

        data_abertura: dataParaISO(formData.get("DATA DE ABERTURA")),
        data_recebimento: dataParaISO(formData.get("DATA RECEBIMENTO")),
        data_compromisso_fiscal: dataParaISO(formData.get("DATA COMPROMISSO FISCAL")),

        acresc_fiscal: parseMoneyInput(safeVal('acresc_fisc')),
        supress_fiscal: parseMoneyInput(safeVal('supress_fisc')),
        reperc_fiscal: parseMoneyInput(safeVal('reperc_fisc')),
        acresc_gecope: parseMoneyInput(safeVal('acresc_gec')),
        supress_gecope: parseMoneyInput(safeVal('supress_gec')),
        reperc_gecope: parseMoneyInput(safeVal('reperc_gec')),

        // Audit: Criação
        criador: sessionStorage.getItem('sop_user_name') || 'Sistema',
        ultima_atualizacao: new Date().toISOString()
    };

    // Nota: meta será estabelecida a partir do created_at retornado pelo banco
    // (ou data_devolucao_correcoes para reanálises). Não definimos meta antes do insert
    // para garantir que a base usada seja a data de cadastro persistida.

    let data = null; let error = null;
    try {
        if (!window.sbClient) throw new Error('Supabase client não inicializado');
        const res = await sbClient.from('processos').insert([payload]);
        data = res.data; error = res.error;
    } catch (e) {
        console.error('Erro ao inserir processo:', e);
        msg.style.display = 'block';
        msg.className = 'alert alert-danger mt-3';
        msg.innerHTML = `Erro ao salvar: ${escapeHTML(e && e.message ? e.message : String(e))}`;
        btn.disabled = false;
        btn.innerHTML = 'Salvar';
        return;
    }

    if (error) {
        console.error(error);
        msg.style.display = 'block';
        msg.className = 'alert alert-danger mt-3';
        // A mensagem do PostgREST costuma ecoar o valor que o usuário enviou, então vai
        // escapada antes de entrar como HTML. — 22/09/2026
        msg.innerHTML = `Erro ao salvar: ${escapeHTML(error.message)}`;
        btn.disabled = false;
        btn.innerHTML = 'Salvar';
    } else {
        msg.style.display = 'block';
        msg.className = 'alert alert-success mt-3';
        msg.innerHTML = ' Salvo com sucesso no Banco de Dados!';

        // Calcula a meta antes de notificar o fiscal. Antes isto rodava em paralelo e o
        // WhatsApp recebia a data digitada (normalmente vazia), não a meta calculada.
        let metaInicialIso = payload.data_compromisso_fiscal || null;
        try {
            const { data: pData, error: errP } = await sbClient.from('processos').select('id, data_devolucao_correcoes, created_at, status').eq('processo', numProcesso).maybeSingle();
            if (errP) throw errP;
            if (pData && pData.id) {
                const st = (pData.status || '').toString().toUpperCase();
                const isReanalise = st.includes('REANÁLISE') || st.includes('REANALISE') || st.includes('DEVOLVIDO');
                const dias = isReanalise ? 10 : 20;
                const baseStr = (isReanalise && pData.data_devolucao_correcoes) ? pData.data_devolucao_correcoes : pData.created_at;
                const baseDate = baseStr ? isoParaDate(baseStr) : new Date();
                const metaDate = calcularDataMeta(baseDate, dias);
                if (metaDate) {
                    const iso = metaDate.toISOString().substring(0, 10);
                    // Atualiza processo com a meta correta calculada a partir do created_at
                    const { error: errUp } = await sbClient.from('processos').update({ data_compromisso_fiscal: iso }).eq('id', pData.id);
                    if (errUp) console.error('[ERRO] Falha ao atualizar processo com meta calculada:', errUp.message);
                    else metaInicialIso = iso;

                    // Inserir histórico de metas registrando o 'registro' (data da base) e dias
                    const est = baseDate.toISOString().substring(0, 10);
                    const { error: errHist } = await sbClient.from('historico_metas').upsert([{
                        processo_id: pData.id,
                        registros: est,
                        dias_estipulados: dias,
                        meta: iso,
                        autor: 'Sistema'
                    }], { onConflict: 'processo_id,registros,meta,dias_estipulados', ignoreDuplicates: true });
                    if (errHist) console.error('[ERRO] Falha ao registrar log de meta inicial:', errHist.message);
                }
            }
        } catch (e) {
            console.error('[ERRO] Ao calcular/gravar meta pós-inserção:', e);
        }

        // Log de Atividade
        registrarAtividade('PROCESSO', `cadastrou o processo Nº ${numProcesso}`, numProcesso, formData.get("DESCRIÇÃO"), fiscalCad.nome);

        // Notificação WhatsApp (Apenas se entrar em Análise Fiscal)
        const statusInicial = formData.get("STATUS");

        // Localiza o id recém-criado — precisa dele sempre agora (não só quando nasce em
        // AGUAR. APROVAÇÃO, para abrir o checklist), pois o setTimeout abaixo usa o id
        // para atualizar só essa linha em vez de recarregar toda a tabela (egress,
        // 18/09/2026 — mesmo padrão de atualizarLinhaProcessoLocal/removerProcessoLocal
        // já usado em editar/excluir).
        let processoIdRecemCriado = null;
        try {
            const { data: pRow, error: errRow } = await sbClient.from('processos').select('id').eq('processo', numProcesso).maybeSingle();
            if (!errRow && pRow) processoIdRecemCriado = pRow.id;
        } catch (e) {
            console.error('[ERRO] Ao localizar processo recém-criado:', e);
        }

        const metaFormatada = metaInicialIso ? metaInicialIso.split('-').reverse().join('/') : 'Não definida';
        if (statusInicial === 'ANÁLISE FISCAL') {
            processarNotificacao('novo_processo', {
                NOME_FISCAL: fiscalCad.nome || 'Fiscal',
                NUP_PROCESSO: numProcesso,
                NOME_OBRA: formData.get("DESCRIÇÃO") || 'Obra não informada',
                DATA_META: metaFormatada
            });
        }

        // Notificação para o analista designado (qualquer um do cadastro da Administração)
        const siglaAnalista = formData.get("ANALISTA") || "";
        const analistaNome = String(GecopeAnalistas.nome(siglaAnalista) || "").toUpperCase();
        const usuarioAtual = (sessionStorage.getItem('sop_user_name') || "").toUpperCase();

        // Dispara se for um analista cadastrado e não for auto-atribuição
        if (GecopeAnalistas.existe(siglaAnalista)) {
            const ehAutoAtribuicao = usuarioAtual && (analistaNome.includes(usuarioAtual) || usuarioAtual.includes(analistaNome));

            if (!ehAutoAtribuicao) {
                processarNotificacao('analista_designado', {
                    ANALISTA: analistaNome,
                    NUP_PROCESSO: numProcesso,
                    NOME_OBRA: formData.get("DESCRIÇÃO") || 'Obra não informada',
                    NOVO_STATUS: 'Em Análise',
                    DATA_META: metaFormatada
                });
            }
        }

        setTimeout(() => {
            const modal = bootstrap.Modal.getInstance(document.getElementById('modalCadastro'));
            if (modal) modal.hide();
            form.reset();
            msg.style.display = 'none';
            btn.disabled = false;
            btn.innerHTML = 'Salvar';
            const elObraStatus = document.getElementById('cad_obra_status');
            if (elObraStatus) elObraStatus.textContent = '';
            const elComissaoWrap = document.getElementById('cad_comissao_wrap');
            if (elComissaoWrap) elComissaoWrap.style.display = 'none';
            // Busca só a linha recém-criada em vez de recarregar toda a tabela — mesmo
            // padrão do editar/excluir. Se o id não foi localizado por algum motivo, cai
            // para o reload completo em vez de deixar a tela sem o processo novo.
            if (processoIdRecemCriado) atualizarLinhaProcessoLocal(processoIdRecemCriado);
            else carregarDadosSupabase();

            // Checklist de documentação do aditivo só faz sentido para quem já nasce em
            // AGUAR. APROVAÇÃO (fecha a brecha do cadastro) — processoIdRecemCriado agora
            // é buscado sempre (linha acima também usa), não é mais um proxy dessa
            // condição, então o status precisa ser checado aqui de novo.
            if (processoIdRecemCriado && statusInicial === 'AGUAR. APROVAÇÃO') {
                checklistAditivoState = {
                    processoStr: numProcesso,
                    processoId: processoIdRecemCriado,
                    descricao: formData.get("DESCRIÇÃO") || "",
                    sessionFinalized: false,
                    latestChecklist: null
                };
                abrirModalChecklistAditivo();
            }
        }, 1500);
    }
}

// --- 5. CORE: DETALHES, ATUALIZAR E EXCLUIR ---

// Ativa uma das abas de GERENCIAR PROCESSO (Geral/Financeiro/Documental/Técnica/
// Histórico) via API de Tab do Bootstrap. Usado ao reabrir o modal (sempre começa
// em "Geral") e para levar o usuário até a aba certa quando a validação falha num
// campo que está numa aba não visível no momento.
function mostrarAbaGerenciarProcesso(tabBtnId) {
    const btn = document.getElementById(tabBtnId);
    if (btn && typeof bootstrap !== 'undefined' && bootstrap.Tab) {
        bootstrap.Tab.getOrCreateInstance(btn).show();
    }
}

// IDs das abas/painéis de GERENCIAR PROCESSO, na ordem em que aparecem.
const GP_TABS = [
    { btn: 'gp-tab-geral-btn', pane: 'gp-pane-geral' },
    { btn: 'gp-tab-documental-btn', pane: 'gp-pane-documental' },
    { btn: 'gp-tab-tecnica-btn', pane: 'gp-pane-tecnica' },
    { btn: 'gp-tab-historico-btn', pane: 'gp-pane-historico' }
];

// Volta para a aba "Geral" via manipulação direta de classes (sem passar pela API
// animada bootstrap.Tab.show()). É usada ANTES do modal.show(), com o modal ainda
// oculto (display:none) — nesse estado a transição CSS do Bootstrap nunca dispara um
// transitionend real, e o fallback por timeout do bootstrap.Tab pode terminar de
// aplicar as classes só depois do modal já estar visível, deixando por um instante
// (ou, em alguns casos, permanentemente) nenhuma aba marcada como ativa — e por isso
// nenhum conteúdo aparece. Setando as classes na hora, isso não pode acontecer.
function resetarAbasGerenciarProcesso() {
    GP_TABS.forEach((tab, i) => {
        const btn = document.getElementById(tab.btn);
        const pane = document.getElementById(tab.pane);
        if (btn) {
            btn.classList.toggle('active', i === 0);
            btn.setAttribute('aria-selected', i === 0 ? 'true' : 'false');
        }
        if (pane) {
            pane.classList.toggle('active', i === 0);
            pane.classList.toggle('show', i === 0);
        }
    });
}

// Mostra/oculta o badge numérico no rótulo de uma aba (ex.: pendências/inconsistências).
function atualizarBadgeAba(elId, count) {
    const el = document.getElementById(elId);
    if (!el) return;
    if (count > 0) {
        el.textContent = count;
        el.style.display = '';
    } else {
        el.style.display = 'none';
    }
}

// --- GERENCIAR PROCESSO: ficha em modo leitura, edição seção a seção ---
// A janela abre como uma ficha: cada seção ([data-gp-secao]) mostra os dados formatados
// (camada .gp-view) e só revela os campos (camada .gp-edit) quando a pessoa clica em "Editar",
// o único botão de edição, no rodapé: ele abre todas as seções de uma vez.
// Os campos continuam sendo os mesmos — ids `det_*` e names intactos —, porque a validação,
// o payload de executarAcaoDetalhes e as automações leem por eles. A camada de leitura é só
// um espelho: gpAtualizarResumo() a repinta a partir dos campos.
//
// "Cancelar edição" (rodapé) devolve os campos ao que eram ao clicar em "Editar" e volta à
// leitura. Quem grava é o botão "Salvar alterações" do rodapé (uma validação, um UPDATE).
//
// Armadilha: nunca trocar `display:none` por `disabled` para esconder campo. Campo desabilitado
// some do FormData, e o payload é montado com `new FormData(form)`.
const GP_CAMPO_SEL = 'input[id], select[id], textarea[id]';
const GP_TXT_VAZIO = 'Não informado';
let gpBaseline = {};                // id do campo -> valor ao abrir o processo
let gpEhAdmin = false;              // seções data-gp-requer="admin" só abrem para admin
const gpSnapshots = new WeakMap();  // seção -> valores ao entrar em edição (para Cancelar)

function gpModal() { return document.getElementById('modalDetalhes'); }

function gpSecoes() {
    const modal = gpModal();
    return modal ? Array.from(modal.querySelectorAll('[data-gp-secao]')) : [];
}

function gpCamposDe(secao) { return Array.from(secao.querySelectorAll(GP_CAMPO_SEL)); }

function gpLerCampos(secao) {
    const valores = {};
    gpCamposDe(secao).forEach(el => { valores[el.id] = el.value; });
    return valores;
}

// Devolve os valores aos campos e refaz o que depende deles (cor do status, repercussão,
// contagem de dias) — mexer em `.value` por script não dispara os handlers de `input`.
function gpAplicarCampos(valores) {
    Object.keys(valores).forEach(id => {
        const el = document.getElementById(id);
        if (el) el.value = valores[id];
    });
    aplicarCorStatusSelect(document.getElementById('det_status'));
    // Divisão por fonte restaurada: os campos visíveis voltam a mostrar a fonte escolhida.
    if ('det_valores_fontes' in valores) gpFontesAjustarLista({ silencioso: true });
    calcularRepercussao();
    calcularDiasDevolucao();
    // Cancelar no cartão "Obra vinculada": as caixas e a base dependem das obras restauradas.
    if ('det_obras_adicionais' in valores || 'det_codigo_obra' in valores) {
        carregarBaseContratoDetalhes((document.getElementById('det_codigo_obra') || {}).value);
    }
}

function gpCapturarBaseline() {
    gpBaseline = {};
    gpSecoes().forEach(secao => {
        gpCamposDe(secao).forEach(el => { gpBaseline[el.id] = el.value; });
    });
}

function gpSecaoAlterada(secao) {
    // Campos marcados data-gp-fonte-espelho são só a vista da fonte escolhida: quem diz se a
    // Análise financeira mudou, nesse caso, é o JSON det_valores_fontes.
    return gpCamposDe(secao).some(el =>
        el.id !== 'det_processo' && !el.dataset.gpFonteEspelho
        && (el.id in gpBaseline) && gpBaseline[el.id] !== el.value);
}

function gpResetarModos() {
    gpSecoes().forEach(secao => {
        secao.dataset.gpModo = 'leitura';
        secao.dataset.gpSujo = '0';
        gpSnapshots.delete(secao);
    });
    gpSincronizarRodape();
}

// data-gp-editando no modal diz ao CSS qual dos dois botões do rodapé mostrar: "Editar" (nenhuma
// seção aberta) ou "Cancelar edição". Derivado das seções, para não sair de sincronia.
function gpSincronizarRodape() {
    const modal = gpModal();
    if (!modal) return;
    const editando = gpSecoes().some(secao => secao.dataset.gpModo === 'edicao');
    modal.dataset.gpEditando = editando ? '1' : '0';
}

function gpEditar(secao, { focar = true } = {}) {
    if (!secao || secao.dataset.gpModo === 'edicao') return;
    gpSnapshots.set(secao, gpLerCampos(secao));
    secao.dataset.gpModo = 'edicao';
    gpSincronizarRodape();
    if (!focar) return;
    const primeiro = gpCamposDe(secao).find(el => !el.disabled && !el.readOnly && el.offsetParent !== null);
    if (primeiro) primeiro.focus();
}

// Abre a ficha inteira para edição (botão "Editar" do rodapé). A seção restrita a admin fica
// de fora para os demais perfis; o banco continua sendo quem decide de verdade.
function gpEditarTudo() {
    const abertas = gpSecoes().filter(secao =>
        secao.dataset.gpRequer !== 'admin' || gpEhAdmin);
    abertas.forEach(secao => gpEditar(secao, { focar: false }));
    for (const secao of abertas) {
        const primeiro = gpCamposDe(secao).find(el => !el.disabled && !el.readOnly && el.offsetParent !== null);
        if (primeiro) { primeiro.focus(); break; }
    }
}

function gpConcluir(secao) {
    if (!secao) return;
    secao.dataset.gpModo = 'leitura';
    gpSnapshots.delete(secao);
    gpSincronizarRodape();
    gpAtualizarResumo();
}

function gpCancelarEdicao() {
    gpSecoes().forEach(secao => {
        if (secao.dataset.gpModo === 'edicao') gpCancelar(secao);
    });
}

function gpCancelar(secao) {
    if (!secao) return;
    const snap = gpSnapshots.get(secao);
    if (snap) gpAplicarCampos(snap);
    gpConcluir(secao);
}

// Abre a seção que contém o campo, para a validação poder apontar para ele. Sem isto, um
// campo obrigatório vazio ficaria escondido atrás da camada de leitura.
function gpRevelarCampo(idOuEl) {
    const el = typeof idOuEl === 'string' ? document.getElementById(idOuEl) : idOuEl;
    const secao = el && el.closest ? el.closest('[data-gp-secao]') : null;
    if (secao && secao.dataset.gpModo !== 'edicao') gpEditar(secao, { focar: false });
}

// Permissões da tela. O banco é quem decide de verdade (política `processos_update`); isto só
// evita oferecer um botão que levaria a um erro.
function gpAplicarPermissoes(podeEditar, isAdmin) {
    const modal = gpModal();
    if (!modal) return;
    modal.dataset.gpSomenteLeitura = podeEditar ? '0' : '1';
    gpEhAdmin = !!isAdmin;
    modal.querySelectorAll('.gp-restrito-nota').forEach(el => { el.hidden = gpEhAdmin; });
}

function gpPreencherValor(el) {
    const src = document.getElementById(el.dataset.gpV);
    let txt = '';
    if (src) {
        if (src.tagName === 'SELECT') {
            const opt = src.selectedOptions && src.selectedOptions[0];
            txt = (opt && src.value) ? opt.textContent.trim() : '';
        } else {
            txt = (src.value || '').trim();
        }
    }

    el.classList.remove('gp-val-neg', 'gp-val-pos');
    if (el.dataset.gpFmt === 'money' && txt) {
        const n = parseMoneyInput(txt);
        txt = (n < 0 ? '−' : '') + 'R$ ' + formatCurrencyValue(Math.abs(n));
        if ('gpSinal' in el.dataset) {
            if (n < -0.004) el.classList.add('gp-val-neg');
            else if (n > 0.004) el.classList.add('gp-val-pos');
        }
    }

    // Complemento ao lado do valor (ex.: "12 dias" da Devolução p/ correções), só quando há valor.
    if (txt && el.dataset.gpExtra) {
        const extra = document.getElementById(el.dataset.gpExtra);
        const extraTxt = extra ? extra.textContent.replace(/\s+/g, ' ').trim() : '';
        if (extraTxt && /\d/.test(extraTxt)) txt += ' (' + extraTxt + ')';
    }

    el.classList.toggle('is-vazio', !txt);
    el.textContent = txt || GP_TXT_VAZIO;
}

// Cor de destaque de cada situação, na mesma família do badge de status — tons mais
// escuros/dessaturados que os do badge, para não pesar. Usada no cabeçalho de grupo e no filete
// do cartão da lista (_updateReuniaoInterno) e no filete do cabeçalho da janela Gerenciar
// processo (gpAtualizarResumo → --st-cor em #modalDetalhes).
const COR_DESTAQUE_STATUS = {
    "badge-status-devolvido": "#a33a44",
    "badge-status-diligencia": "#a33a44",
    "badge-status-light-blue": "#3d68a3",
    "badge-status-em-reanalise": "#3f7d5c",
    "badge-status-em-analise": "#a1801f",
    "badge-status-aguar-reanalise": "#a1801f",
    "badge-status-fiscal": "#6c757d",
    "badge-status-dark-blue": "#3d68a3",
    "badge-status-aprovado": "#3f7d5c",
    "badge-status-contratante": "#8a9200",
    "badge-status-arquivado": "#7c8ba1",
};

// Repinta toda a camada de leitura, o selo de status, os percentuais espelhados, o marcador
// "alterado" de cada seção e o aviso do rodapé. Barato (≈30 campos): pode rodar a cada tecla.
function gpAtualizarResumo() {
    const modal = gpModal();
    if (!modal) return;

    modal.querySelectorAll('[data-gp-v]').forEach(gpPreencherValor);

    const sel = document.getElementById('det_status');
    const pill = document.getElementById('det_status_view');
    if (sel && pill) {
        GP_STATUS_BADGE_CLASSES.forEach(c => pill.classList.remove(c));
        const cls = classeBadgeStatus(sel.value);
        if (cls) pill.classList.add(cls);
        const opt = sel.selectedOptions && sel.selectedOptions[0];
        pill.textContent = opt ? opt.textContent.trim() : (sel.value || GP_TXT_VAZIO);
        // Filete do cabeçalho da janela com a cor da situação, igual ao do cartão na lista
        const cor = cls && COR_DESTAQUE_STATUS[cls];
        if (cor) modal.style.setProperty('--st-cor', cor); else modal.style.removeProperty('--st-cor');
    }

    // Percentuais: quem calcula é atualizarPercentuaisDetalhes (nos spans da camada de edição);
    // aqui só se copia o resultado para a leitura.
    modal.querySelectorAll('[data-gp-espelha]').forEach(el => {
        const src = document.getElementById(el.dataset.gpEspelha);
        if (!src) return;
        el.textContent = src.textContent;
        el.title = src.title;
        ['is-pos', 'is-neg', 'is-zero', 'is-na'].forEach(c => el.classList.toggle(c, src.classList.contains(c)));
    });

    let alteradas = 0;
    gpSecoes().forEach(secao => {
        const alterada = gpSecaoAlterada(secao);
        secao.dataset.gpSujo = alterada ? '1' : '0';
        if (alterada) alteradas++;
    });
    const aviso = document.getElementById('gp-aviso-sujo');
    if (aviso) aviso.hidden = alteradas === 0;

    gpAtualizarIndicadores();
    gpAtualizarCabecalho();
    gpAjustarObjeto();
}

// Data dd/mm/aaaa dos campos da ficha → Date (null se vazia ou inválida).
function gpDataCampo(id) {
    const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(String((document.getElementById(id) || {}).value || '').trim());
    return m ? new Date(+m[3], +m[2] - 1, +m[1]) : null;
}

// Situação da Meta fiscal a partir dos campos da ficha (acompanha a edição). Mesma regra de
// getMetaSt na lista: aprovado = cumprida; data passada = atrasada.
function gpEstadoMeta() {
    const meta = gpDataCampo('det_data_compromisso');
    const status = String((document.getElementById('det_status') || {}).value || '').toUpperCase();
    if (status.includes('APROVADO') && !status.includes('AGUAR')) return { meta, rotulo: 'Cumprido', cls: 'badge-meta-cumprido', texto: 'Cumprida' };
    if (!meta) return { meta, rotulo: 'Sem meta', cls: 'badge-meta-sem', texto: '' };
    const hoje = new Date(); hoje.setHours(0, 0, 0, 0);
    const dias = Math.round((meta - hoje) / 86400000);
    if (dias < 0) return { meta, rotulo: 'Atrasado', cls: 'badge-meta-atrasado', texto: `Atrasada há ${-dias} ${dias === -1 ? 'dia' : 'dias'}` };
    return { meta, rotulo: 'No prazo', cls: 'badge-meta-prazo', texto: dias === 0 ? 'Vence hoje' : `Faltam ${dias} ${dias === 1 ? 'dia' : 'dias'}` };
}

// Cabeçalho da janela no formato do cartão da lista (.pcard): NUP, pessoas e as colunas
// Situação · Meta · Está em · Aberto há. Lê os campos/espelhos da ficha (não o allData), para
// acompanhar a edição; do allData vêm só os dados que a ficha não edita (SUITE e a data da
// última troca de situação).
function gpAtualizarCabecalho() {
    const nupEl = document.getElementById('gp-cab-nup');
    if (!nupEl) return;
    const nup = (document.getElementById('det_processo') || {}).value || '';
    const row = (window.allData || []).find(d => d.processo === nup) || {};
    const espelho = id => {
        const el = document.querySelector(`#modalDetalhes [data-gp-v="${id}"]`);
        return el && !el.classList.contains('is-vazio') ? el.textContent.trim() : '';
    };
    const dias = desde => Math.max(0, Math.floor((Date.now() - desde.getTime()) / 86400000));
    const diasTxt = n => n === 0 ? 'Hoje' : `${n} dia${n > 1 ? 's' : ''}`;

    nupEl.textContent = nup || '—';
    const tipo = espelho('det_tipo');
    document.getElementById('gp-cab-tipo').textContent = tipo ? ` · ${tipo}` : '';

    // Copiar + SUITE: refeitos só quando o processo muda. Esta função roda a cada tecla (via
    // gpAtualizarResumo); refazer sempre apagaria o "Copiado!" do botão. O clique do copiar é
    // tratado pelo ouvinte de #gp-cab-botoes, logo abaixo desta função.
    const botoes = document.getElementById('gp-cab-botoes');
    if (botoes.dataset.nup !== nup) {
        botoes.dataset.nup = nup;
        const nupLimpo = nup.replace(/\D/g, '');
        botoes.innerHTML = nup
            ? botaoCopiarProcessoHTML({ processo: nup })
              + `<a href="https://suite.ce.gov.br/consultar-processo/${nupLimpo}" target="_blank" rel="noopener noreferrer" class="gp-cab-suite" title="Abrir no SUITE"><i class="bi bi-box-arrow-up-right" aria-hidden="true"></i>SUITE</a>`
            : '';
    }

    const contratada = espelho('det_contratada');
    const fiscal = espelho('det_fiscal');
    const analista = espelho('det_analista');
    const iniciais = analista.split(/\s+/).filter(Boolean).slice(0, 2).map(p => p[0].toUpperCase()).join('') || '-';
    const vazio = t => `<span class="pcard-vazio">${t}</span>`;
    document.getElementById('gp-cab-pessoas').innerHTML = `
        <span class="pcard-pessoa" title="Contratada"><i class="bi bi-building" aria-hidden="true"></i>${escapeHTML(contratada) || vazio('Contratada não informada')}</span>
        <span class="pcard-pessoa" title="Fiscal"><i class="bi bi-person-badge" aria-hidden="true"></i>${escapeHTML(fiscal.toUpperCase()) || vazio('Sem fiscal')}</span>
        <span class="pcard-pessoa" title="Analista da GECOPE"><span class="proc-avatar proc-avatar-sm" aria-hidden="true">${escapeHTML(iniciais)}</span>${escapeHTML(analista) || vazio('Sem analista')}</span>`;

    // Situação
    const sel = document.getElementById('det_status');
    const stTxt = sel ? (sel.selectedOptions[0]?.textContent.trim() || sel.value) : '';
    const stCls = classeBadgeStatus(sel ? sel.value : '') || 'text-bg-light';
    const pill = document.getElementById('det_status_view');
    const desdeSit = (row.ultima_atualizacao instanceof Date && !isNaN(row.ultima_atualizacao)) ? row.ultima_atualizacao : null;
    // Status trocado na edição e ainda não salvo: a contagem "nesta situação" não vale mais.
    const mesmaSit = sel && String(row.status || '') === sel.value;

    // Meta
    const m = gpEstadoMeta();

    // Está em (SUITE)
    const sigla = row.suite ? String(row.suite).toUpperCase().trim() : '';
    const chegada = row.suite_data_chegada ? new Date(row.suite_data_chegada) : null;

    // Aberto há
    const abertura = gpDataCampo('det_data_abertura');
    const idade = abertura ? dias(abertura) : null;
    const faixa = idade === null ? '' : FX_FAIXAS_DIAS[FX_FAIXAS_DIAS.findIndex(f => idade <= f.ate)].cls;

    document.getElementById('gp-cab-dados').innerHTML = `
        <div class="pcard-dado pcard-situacao"${pill && pill.title ? ` title="${escapeHTML(pill.title)}"` : ''}>
            <span class="pcard-dado-rot">Situação</span>
            <span class="pcard-status"><span class="badge rounded-pill ${stCls} badge-custom-size">${escapeHTML(stTxt || '—')}</span></span>
            ${desdeSit && mesmaSit ? `<span class="pcard-dado-sub" title="Nesta situação desde ${desdeSit.toLocaleDateString('pt-BR')}"><i class="bi bi-hourglass-split" aria-hidden="true"></i>${diasTxt(dias(desdeSit))}</span>` : ''}
        </div>
        <div class="pcard-dado" title="${escapeHTML(m.texto || 'Meta fiscal')}">
            <span class="pcard-dado-rot">Meta</span>
            <span class="badge rounded-pill ${m.cls} badge-meta-size">${m.rotulo}</span>
            <span class="pcard-dado-sub"><i class="bi bi-calendar-event" aria-hidden="true"></i>${m.meta ? m.meta.toLocaleDateString('pt-BR') : 'Sem data'}</span>
        </div>
        <div class="pcard-dado suite-cell">
            <span class="pcard-dado-rot">Está em</span>
            <span class="badge rounded-pill bg-light text-dark border badge-custom-size">${escapeHTML(sigla || '—')}</span>
            ${sigla && chegada && !isNaN(chegada) ? `<span class="pcard-dado-sub" title="No setor desde ${chegada.toLocaleDateString('pt-BR')}"><i class="bi bi-clock-history" aria-hidden="true"></i>${diasTxt(dias(chegada))}</span>` : ''}
        </div>
        <div class="pcard-dado pcard-idade ${faixa}">
            <span class="pcard-dado-rot">Aberto há</span>
            <span class="pcard-dias">${idade === null ? '—' : idade}<small>${idade === 1 ? 'dia' : 'dias'}</small></span>
            <span class="pcard-dado-sub">${abertura ? abertura.toLocaleDateString('pt-BR') : '—'}</span>
        </div>`;
}
document.getElementById('gp-cab-botoes')?.addEventListener('click', (e) => {
    const btn = e.target.closest('.proc-copiar-btn');
    if (btn) copiarNumeroProcesso(btn);
});

// Faixa de indicadores do topo da aba Geral: os valores são espelhos (data-gp-v/espelha, acima);
// aqui só o que precisa de conta — a diferença GECOPE − Fiscalização. A situação da Meta fiscal
// saiu desta faixa em 08/12/2026: é a coluna Meta do cabeçalho (gpEstadoMeta/gpAtualizarCabecalho).
function gpAtualizarIndicadores() {
    // Coluna "Diferença" da tabela da Análise financeira: GECOPE − Fiscalização, linha a linha.
    const v = id => { const el = document.getElementById(id); return el ? parseMoneyInput(el.value) : 0; };
    // Valor zerado (e o % dele) fica em tom apagado: o olho vai para o que tem valor.
    document.querySelectorAll('.gp-fin-tabela td').forEach(td => {
        const val = td.querySelector('.gp-fin-valor[data-gp-v]');
        if (val) td.classList.toggle('is-zero', Math.abs(v(val.dataset.gpV)) < 0.005);
    });
    const b = gpBaseSelecao();
    const temBase = b && b.estado === 'ok' && b.total > 0;

    // Faixa do topo: sempre o total do processo (soma das fontes), sobre a base do processo.
    const bp = baseContratoDetalhes;
    const temBaseProc = bp && bp.estado === 'ok' && bp.total > 0;
    const tot = gpFontesParaSalvar().totais;
    [['f', tot.acresc_fiscal + tot.supress_fiscal], ['g', tot.acresc_gecope + tot.supress_gecope]].forEach(([col, bruto]) => {
        const r = Number(bruto.toFixed(2));
        const val = document.getElementById(`gp-kpi-reperc-${col}`);
        const pct = document.getElementById(`gp-kpi-reperc-${col}-pct`);
        if (val) {
            val.textContent = (r < 0 ? '−' : '') + 'R$ ' + formatCurrencyValue(Math.abs(r));
            val.classList.toggle('gp-val-neg', r < -0.004);
            val.classList.toggle('gp-val-pos', r > 0.004);
        }
        if (pct) {
            pct.classList.remove('is-pos', 'is-neg', 'is-zero', 'is-na');
            if (temBaseProc) {
                const { texto, sinal } = formatarPercentualBase(r, bp.total);
                pct.textContent = texto;
                pct.classList.add(sinal > 0 ? 'is-pos' : sinal < 0 ? 'is-neg' : 'is-zero');
            } else {
                pct.textContent = bp && bp.estado === 'carregando' ? '…' : '—';
                pct.classList.add('is-na');
            }
        }
    });
    const valores = {
        acresc: [v('det_acresc_f'), v('det_acresc_g')],
        supress: [v('det_supress_f'), v('det_supress_g')]
    };
    valores.reperc = [valores.acresc[0] + valores.supress[0], valores.acresc[1] + valores.supress[1]];
    Object.keys(valores).forEach(k => {
        const cel = document.getElementById(`gp-dif-${k}`);
        const pctEl = document.getElementById(`gp-dif-${k}-pct`);
        if (!cel) return;
        const [f, g] = valores[k];
        const d = Number((g - f).toFixed(2));
        const nada = Math.abs(f) < 0.005 && Math.abs(g) < 0.005;
        // Valores iguais (e não nulos): "Sem diferença" no lugar de R$ 0,00 / 0,00%.
        const igual = !nada && Math.abs(d) < 0.005;
        cel.classList.remove('gp-val-neg', 'gp-val-pos', 'is-vazio', 'is-igual');
        if (nada) cel.classList.add('is-vazio');
        else if (igual) cel.classList.add('is-igual');
        else if (d < -0.004) cel.classList.add('gp-val-neg');
        else if (d > 0.004) cel.classList.add('gp-val-pos');
        cel.textContent = nada ? '—' : igual ? 'Sem diferença' : gpReaisComSinal(d);
        if (pctEl) {
            pctEl.classList.remove('is-pos', 'is-neg', 'is-zero', 'is-na');
            if (!nada && !igual && temBase) {
                const { texto, sinal } = formatarPercentualBase(d, b.total);
                pctEl.textContent = texto;
                pctEl.classList.add(sinal > 0 ? 'is-pos' : sinal < 0 ? 'is-neg' : 'is-zero');
            } else {
                pctEl.textContent = '';
            }
        }
    });
}

// ── VALORES POR FONTE (06/11/2026) ─────────────────────────────────────────────────────────
// Processo com mais de uma obra/fonte vinculada (codigo_obra + obras_adicionais) lança acréscimo e
// supressão de cada fonte em separado. A divisão fica no campo escondido det_valores_fontes (JSON
// { codigo: { acresc_fiscal, supress_fiscal, acresc_gecope, supress_gecope } }) e é gravada em
// processos.valores_por_fonte; as seis colunas de sempre recebem o TOTAL (soma das fontes
// vinculadas), então Financeiro, painéis e relatórios não mudam.
// Os campos visíveis det_acresc_*/det_supress_* mostram o que está escolhido no seletor: "Total"
// (soma, só leitura) ou uma fonte (editável; cada tecla volta para o JSON). Com uma fonte só, nada
// disso aparece e os campos funcionam como antes.
const GP_FONTE_CAMPOS = {
    acresc_fiscal: 'det_acresc_f', supress_fiscal: 'det_supress_f',
    acresc_gecope: 'det_acresc_g', supress_gecope: 'det_supress_g'
};
let gpFonteSel = 'total';

function gpFontesLista() {
    const principal = ((document.getElementById('det_codigo_obra') || {}).value || '').trim();
    return normalizarListaObras([principal, ...lerObrasAdicionaisDetalhes()]);
}

function gpFontesMulti() { return gpFontesLista().length > 1; }

function gpLerValoresFontes() {
    const el = document.getElementById('det_valores_fontes');
    if (!el || !el.value) return {};
    try {
        const obj = JSON.parse(el.value);
        return (obj && typeof obj === 'object' && !Array.isArray(obj)) ? obj : {};
    } catch (_) { return {}; }
}

function gpEscreverValoresFontes(obj) {
    const el = document.getElementById('det_valores_fontes');
    if (el) el.value = obj && Object.keys(obj).length ? JSON.stringify(obj) : '';
}

const gpFonteZerada = () => ({ acresc_fiscal: 0, supress_fiscal: 0, acresc_gecope: 0, supress_gecope: 0 });

function gpFonteNormalizada(v) {
    const z = gpFonteZerada();
    Object.keys(z).forEach(k => { z[k] = Number((Number(v && v[k]) || 0).toFixed(2)); });
    return z;
}

function gpFonteTemValor(v) {
    return !!v && Object.keys(GP_FONTE_CAMPOS).some(k => Math.abs(Number(v[k]) || 0) >= 0.005);
}

// Soma só as fontes vinculadas agora (uma desmarcada sai do total, mas o valor fica no JSON
// enquanto a janela estiver aberta, para voltar se ela for marcada de novo).
function gpTotaisFontes(obj, lista) {
    const t = gpFonteZerada();
    (lista || gpFontesLista()).forEach(c => {
        const v = obj[c];
        if (v) Object.keys(t).forEach(k => { t[k] += Number(v[k]) || 0; });
    });
    Object.keys(t).forEach(k => { t[k] = Number(t[k].toFixed(2)); });
    return t;
}

function gpLerCamposValores() {
    const v = {};
    Object.entries(GP_FONTE_CAMPOS).forEach(([k, id]) => {
        const el = document.getElementById(id);
        v[k] = el ? parseMoneyInput(el.value) : 0;
    });
    return v;
}

// "Fonte 01" quando os códigos só diferem nos 2 dígitos finais (06882026SEDUC01/02, as fontes irmãs
// do SIGSOP); senão o próprio código (obras diferentes do mesmo contrato).
function gpRotuloFonte(cod, lista) {
    const prefixo = c => c.slice(0, -2);
    const irmas = lista.every(c => /\d{2}$/.test(c) && prefixo(c) === prefixo(lista[0]));
    return irmas ? `Fonte ${cod.slice(-2)}` : cod;
}

function gpObraDaFonte(cod) {
    const b = baseContratoDetalhes;
    const obras = (b && b.obrasDoContrato) || [];
    return obras.find(o => String(o.codigo_obra || '').toUpperCase() === cod) || null;
}

// Denominador dos percentuais do que está na tela. Também com uma fonte escolhida é a base do
// PROCESSO (soma das obras vinculadas / contrato), não a da obra: decisão do usuário, 06/11/2026 —
// assim o % de cada fonte soma direto no % do total.
function gpBaseSelecao() {
    return baseContratoDetalhes;
}

// Ao abrir o processo (antes do baseline). Sem divisão gravada e com valores já lançados, o que
// havia é atribuído à obra principal — até 06/11/2026 só dava para lançar uma fonte.
function gpFontesIniciar(row) {
    gpFonteSel = 'total';
    const obj = {};
    const salvo = row && row.valoresPorFonte;
    if (salvo) Object.keys(salvo).forEach(c => { obj[String(c).toUpperCase()] = gpFonteNormalizada(salvo[c]); });
    gpEscreverValoresFontes(obj);
    gpFontesAjustarLista({ silencioso: true });
}

// Garante uma entrada por fonte vinculada e repinta. Chamada ao abrir, ao marcar/desmarcar obra e
// ao trocar a principal. Passando de várias fontes para uma, a que sobrou volta a ser o campo comum.
function gpFontesAjustarLista({ silencioso = false } = {}) {
    const lista = gpFontesLista();
    const obj = gpLerValoresFontes();
    if (lista.length > 1) {
        if (!Object.keys(obj).some(c => lista.includes(c))) {
            // Ainda sem divisão: os valores que estão nos campos ficam com a principal.
            obj[lista[0]] = gpFonteNormalizada(gpLerCamposValores());
        }
        lista.forEach(c => { if (!obj[c]) obj[c] = gpFonteZerada(); });
        if (gpFonteSel !== 'total' && !lista.includes(gpFonteSel)) gpFonteSel = 'total';
        gpEscreverValoresFontes(obj);
    } else if (Object.keys(obj).length) {
        // Voltou a uma fonte só: os campos passam a ser os valores dela.
        const unica = lista[0] && obj[lista[0]] ? obj[lista[0]] : gpTotaisFontes(obj, lista);
        gpFonteSel = 'total';
        gpEscreverValoresFontes({});
        gpEscreverCamposValores(unica);
    }
    gpFontesAplicarSelecao({ silencioso });
}

function gpEscreverCamposValores(v) {
    const fmt = n => (Number(n) || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    Object.entries(GP_FONTE_CAMPOS).forEach(([k, id]) => {
        const el = document.getElementById(id);
        if (el) el.value = fmt(v[k]);
    });
}

function gpFontesAplicarSelecao({ silencioso = false } = {}) {
    const multi = gpFontesMulti();
    const campos = Object.values(GP_FONTE_CAMPOS).concat(['det_reperc_f', 'det_reperc_g'])
        .map(id => document.getElementById(id)).filter(Boolean);
    campos.forEach(el => {
        // Com divisão, quem diz se a seção foi alterada é o JSON; os campos são só a vista atual.
        if (multi) el.dataset.gpFonteEspelho = '1'; else delete el.dataset.gpFonteEspelho;
    });
    if (multi) {
        const obj = gpLerValoresFontes();
        gpEscreverCamposValores(gpFonteSel === 'total' ? gpTotaisFontes(obj) : gpFonteNormalizada(obj[gpFonteSel]));
    }
    Object.values(GP_FONTE_CAMPOS).forEach(id => {
        const el = document.getElementById(id);
        if (!el) return;
        const travado = multi && gpFonteSel === 'total';
        el.readOnly = travado;
        el.classList.toggle('bg-body-secondary', travado);
        el.title = travado ? 'Soma das fontes. Escolha uma fonte acima para lançar os valores dela.' : '';
    });
    gpFontesRender();
    calcularRepercussao();
    if (!silencioso) gpAtualizarResumo();
}

function gpFontesRender() {
    const box = document.getElementById('gp_fontes');
    const botoes = document.getElementById('gp_fontes_botoes');
    const nota = document.getElementById('gp_fontes_nota');
    if (!box || !botoes || !nota) return;
    const lista = gpFontesLista();
    box.hidden = lista.length <= 1;
    botoes.replaceChildren();
    nota.textContent = '';
    if (lista.length <= 1) return;

    const obj = gpLerValoresFontes();
    const botao = (chave, rotulo, dica, vazio) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'gp-fonte-btn';
        b.dataset.gpAcao = 'fonte';
        b.dataset.fonte = chave;
        b.textContent = rotulo;
        if (dica) b.title = dica;
        if (vazio) b.classList.add('is-vazia');
        b.setAttribute('aria-pressed', gpFonteSel === chave ? 'true' : 'false');
        botoes.appendChild(b);
    };
    botao('total', 'Total', 'Soma de todas as fontes vinculadas', false);
    lista.forEach(c => {
        const o = gpObraDaFonte(c);
        const dica = [c, o && o.fonte_recurso].filter(Boolean).join(' · ');
        botao(c, gpRotuloFonte(c, lista), dica, !gpFonteTemValor(obj[c]));
    });

    if (gpFonteSel === 'total') {
        const semValor = lista.filter(c => !gpFonteTemValor(obj[c])).map(c => gpRotuloFonte(c, lista));
        nota.textContent = `Soma das ${lista.length} fontes.`
            + (semValor.length ? ` Sem valores lançados: ${semValor.join(', ')}.` : '');
    } else {
        const o = gpObraDaFonte(gpFonteSel);
        nota.textContent = [gpFonteSel, o && o.fonte_recurso]
            .filter(Boolean).join(' · ');
    }
}

function gpFontesEscolher(chave) {
    if (!chave || chave === gpFonteSel) return;
    gpFonteSel = chave;
    gpFontesAplicarSelecao();
}

// Tecla num dos quatro campos com uma fonte escolhida: o valor volta para o JSON.
function gpFontesSincronizarCampo(ev) {
    const id = ev && ev.target && ev.target.id;
    if (!id || !Object.values(GP_FONTE_CAMPOS).includes(id)) return;
    if (!gpFontesMulti() || gpFonteSel === 'total') return;
    const obj = gpLerValoresFontes();
    obj[gpFonteSel] = gpFonteNormalizada(gpLerCamposValores());
    gpEscreverValoresFontes(obj);
    gpFontesRender();
}

// Para o payload de executarAcaoDetalhes: { totais, porFonte } — porFonte null com uma fonte só.
function gpFontesParaSalvar() {
    const lista = gpFontesLista();
    if (lista.length <= 1) return { totais: gpLerCamposValores(), porFonte: null };
    const obj = gpLerValoresFontes();
    const porFonte = {};
    lista.forEach(c => { porFonte[c] = gpFonteNormalizada(obj[c]); });
    return { totais: gpTotaisFontes(porFonte, lista), porFonte };
}

// Objeto recolhido em 3 linhas; o botão só aparece quando o texto não cabe. Só dá para medir com
// o modal visível, por isso também roda no 'shown.bs.modal' (gpInicializarFicha).
function gpAjustarObjeto() {
    const p = document.getElementById('gp-objeto-texto');
    const btn = document.getElementById('gp-objeto-toggle');
    if (!p || !btn || !p.offsetParent) return;
    if (p.classList.contains('is-aberto')) { btn.hidden = false; return; }
    btn.hidden = p.scrollHeight <= p.clientHeight + 2;
}

function gpAlternarObjeto(forcar) {
    const p = document.getElementById('gp-objeto-texto');
    const btn = document.getElementById('gp-objeto-toggle');
    if (!p || !btn) return;
    const aberto = typeof forcar === 'boolean' ? forcar : !p.classList.contains('is-aberto');
    p.classList.toggle('is-aberto', aberto);
    btn.setAttribute('aria-expanded', aberto ? 'true' : 'false');
    const rot = btn.querySelector('span');
    if (rot) rot.textContent = aberto ? 'Recolher descrição' : 'Ler descrição completa';
    gpAjustarObjeto();
}

function gpInicializarFicha() {
    const modal = gpModal();
    if (!modal || modal.dataset.gpFichaPronta) return;
    modal.dataset.gpFichaPronta = '1';

    modal.addEventListener('click', ev => {
        const btn = ev.target.closest ? ev.target.closest('[data-gp-acao]') : null;
        if (!btn || btn.disabled) return;
        switch (btn.dataset.gpAcao) {
            case 'editar-tudo': gpEditarTudo(); break;
            case 'cancelar-edicao': gpCancelarEdicao(); break;
            case 'objeto': gpAlternarObjeto(); break;
            case 'fonte': gpFontesEscolher(btn.dataset.fonte); break;
            case 'apenso-abrir': {
                const form = document.getElementById('det_apensos_form');
                gpAbrirFormApenso(!!(form && form.hidden));
                break;
            }
            case 'apenso-fechar': {
                const input = document.getElementById('det_apensar_nup');
                if (input) input.value = '';
                gpAbrirFormApenso(false);
                break;
            }
        }
    });
    modal.addEventListener('shown.bs.modal', gpAjustarObjeto);
    // Cada processo abre com o objeto recolhido.
    modal.addEventListener('hidden.bs.modal', () => gpAlternarObjeto(false));

    const form = document.getElementById('formDetalhes');
    if (form) {
        // Antes do resumo: o valor digitado numa fonte precisa estar no JSON quando ele repinta.
        form.addEventListener('input', gpFontesSincronizarCampo);
        form.addEventListener('input', gpAtualizarResumo);
        form.addEventListener('change', gpAtualizarResumo);
    }
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', gpInicializarFicha);
} else {
    gpInicializarFicha();
}

// ── APENSAMENTO ─────────────────────────────────────────────────────────────────────────
// Um processo apensado aponta para o PRINCIPAL em `processos.apensado_a` (uuid). Regras no
// banco (sql/add_apensamento_processos.sql, trigger trg_processos_apensamento): só admin/
// gerente alteram, sem cadeia (principal não é apenso; quem tem apensos não vira apenso), e
// principal excluído desapensa os filhos. Os vínculos antigos vêm do histórico do SUITE
// (evento "Processo Apensado"), preenchidos pelo bloco [3] do script.
// Aqui só a janela Gerenciar processo; a lista e as contagens (apenso escondido dentro do
// principal, valores só no principal) são a fase 2.
let apensosProcessoAtual = null;   // processo aberto no modal (objeto de window.allData)

function podeApensarProcessos() {
    return ['admin', 'gerente'].includes(getCurrentUserRole());
}

const _nupDigitos = s => String(s || '').replace(/\D/g, '');

function processoPorId(id) {
    return (window.allData || []).find(r => r.id === id) || null;
}

function apensosDe(id) {
    if (!id) return [];
    return (window.allData || []).filter(r => r.apensadoA === id && r.status !== 'EXCLUÍDO');
}

// "em 28/10/2026, detectado no SUITE" | "em 05/11/2026, por fulano@..."
function origemApensoTexto(r) {
    const quando = r.apensadoEm ? `em ${dateParaInput(r.apensadoEm)}` : '';
    const quem = r.apensadoPor === 'SUITE' ? 'detectado no SUITE' : (r.apensadoPor ? `por ${r.apensadoPor}` : '');
    return [quando, quem].filter(Boolean).join(', ');
}

// Troca o processo aberto no modal por outro (link para o principal ou para um apenso).
function gpAbrirOutroProcesso(nup) {
    const aviso = document.getElementById('gp-aviso-sujo');
    if (aviso && !aviso.hidden && !confirm('Há alterações não salvas neste processo. Abrir o outro processo e descartá-las?')) return;
    const el = gpModal();
    const inst = el && bootstrap.Modal.getInstance(el);
    if (!inst) { abrirDetalhes(nup); return; }
    el.addEventListener('hidden.bs.modal', () => abrirDetalhes(nup), { once: true });
    inst.hide();
}

// O campo de apensar fica fechado; o botão "Apensar processo" do cabeçalho do bloco o abre
// (decisão do usuário, 06/11/2026). Sem apensos, quem pode apensar vê só o botão.
function gpAbrirFormApenso(abrir) {
    const form = document.getElementById('det_apensos_form');
    const btn = document.getElementById('det_apensos_abrir');
    if (!form) return;
    form.hidden = !abrir;
    if (btn) btn.setAttribute('aria-expanded', abrir ? 'true' : 'false');
    if (abrir) {
        const input = document.getElementById('det_apensar_nup');
        if (input) input.focus();
    }
}

// `manterForm`: ao re-desenhar depois de apensar/desapensar, o campo continua como estava
// (aberto, com a mensagem de sucesso visível); ao abrir outro processo, começa fechado.
function renderApensosDetalhes(row, { manterForm = false } = {}) {
    apensosProcessoAtual = row;
    const aviso = document.getElementById('det_apensos_principal');
    const lista = document.getElementById('det_apensos_lista');
    const vazio = document.getElementById('det_apensos_vazio');
    const form = document.getElementById('det_apensos_form');
    const nota = document.getElementById('det_apensos_nota');
    const input = document.getElementById('det_apensar_nup');
    const msg = document.getElementById('det_apensos_msg');
    const btnAbrir = document.getElementById('det_apensos_abrir');
    if (!aviso || !lista || !vazio || !form) return;

    const pode = podeApensarProcessos();
    const formAberto = manterForm && !form.hidden;
    if (nota) nota.hidden = pode;
    if (btnAbrir) btnAbrir.hidden = true;
    aviso.replaceChildren();
    lista.replaceChildren();
    if (input) { input.value = ''; input.disabled = !pode; }
    if (msg) { msg.textContent = 'Processos da mesma obra aparecem primeiro nas sugestões.'; msg.classList.remove('text-danger', 'text-success'); }

    const el = (tag, cls, txt) => {
        const e = document.createElement(tag);
        if (cls) e.className = cls;
        if (txt !== undefined) e.textContent = txt;
        return e;
    };
    const botaoNup = (nup) => {
        const b = el('button', 'btn btn-link btn-sm p-0 gp-apenso-nup', nup);
        b.type = 'button';
        b.title = 'Abrir este processo';
        b.addEventListener('click', () => gpAbrirOutroProcesso(nup));
        return b;
    };
    const botaoDesapensar = (apenso) => {
        // Só o ícone (pedido do usuário, 06/11/2026); o nome vai no aria-label e na dica.
        const b = el('button', 'btn btn-outline-danger btn-sm gp-btn-icone');
        b.type = 'button';
        b.innerHTML = '<i class="bi bi-x-lg" aria-hidden="true"></i>';
        b.title = `Desapensar o processo ${apenso.processo}`;
        b.setAttribute('aria-label', b.title);
        b.addEventListener('click', () => desapensarProcesso(apenso.id));
        return b;
    };

    // Este processo é um APENSO: mostra o principal e nada mais (sem cadeia, não recebe apensos).
    if (row.apensadoA) {
        const pr = processoPorId(row.apensadoA);
        aviso.hidden = false;
        lista.hidden = true;
        vazio.hidden = true;
        form.hidden = true;
        const linha = el('div', 'gp-apenso-aviso-linha');
        linha.appendChild(el('i', 'bi bi-paperclip'));
        const txt = el('span');
        txt.appendChild(document.createTextNode('Este processo está apensado ao processo '));
        if (pr) txt.appendChild(botaoNup(pr.processo));
        else txt.appendChild(el('em', '', 'que você não tem acesso'));
        const origem = origemApensoTexto(row);
        if (origem) txt.appendChild(document.createTextNode(` (${origem})`));
        txt.appendChild(document.createTextNode('.'));
        linha.appendChild(txt);
        if (pode) linha.appendChild(botaoDesapensar(row));
        aviso.appendChild(linha);
        aviso.appendChild(el('div', 'gp-apenso-aviso-nota', 'O status, os valores e o acompanhamento são os do processo principal.'));
        return;
    }

    aviso.hidden = true;
    const filhos = apensosDe(row.id).sort((a, b) => String(a.processo).localeCompare(String(b.processo)));
    lista.hidden = filhos.length === 0;
    // Quem pode apensar não precisa do aviso "nenhum": o botão já diz o que dá para fazer.
    vazio.hidden = filhos.length > 0 || pode;
    filhos.forEach(f => {
        const li = el('li', 'gp-apenso-item');
        li.appendChild(botaoNup(f.processo));
        // Status do apenso = status do principal (trg_processos_apenso_status).
        const selo = el('span', 'gp-adit-selo ' + (classeBadgeStatus(row.status) || ''), formatStatusDisplay(row.status) || '—');
        li.appendChild(selo);
        const desc = el('span', 'gp-apenso-desc', f.descricao || '');
        desc.title = f.descricao || '';
        li.appendChild(desc);
        li.appendChild(el('span', 'gp-apenso-origem', origemApensoTexto(f)));
        li.appendChild(pode ? botaoDesapensar(f) : el('span'));
        lista.appendChild(li);
    });

    if (btnAbrir) btnAbrir.hidden = !pode;
    gpAbrirFormApenso(pode && formAberto);
    if (pode) preencherSugestoesApenso(row);
}

// Candidatos a apenso: não excluído, não é este, ainda não é apenso e não é principal de ninguém.
function preencherSugestoesApenso(row) {
    const dl = document.getElementById('det_apensar_sugestoes');
    if (!dl) return;
    const todos = window.allData || [];
    const principais = new Set(todos.filter(r => r.apensadoA).map(r => r.apensadoA));
    const cod = String(row.codigoObra || '').trim();
    const cands = todos.filter(r => r.id !== row.id && r.status !== 'EXCLUÍDO'
        && !r.apensadoA && !principais.has(r.id) && r.processo);
    const mesmaObra = r => cod && String(r.codigoObra || '').trim() === cod;
    cands.sort((a, b) => (mesmaObra(b) - mesmaObra(a)) || String(a.processo).localeCompare(String(b.processo)));
    const frag = document.createDocumentFragment();
    cands.forEach(r => {
        const o = document.createElement('option');
        o.value = r.processo;
        const desc = String(r.descricao || '').replace(/\s+/g, ' ').trim();
        o.label = (mesmaObra(r) ? '★ mesma obra · ' : '') + (desc.length > 70 ? desc.slice(0, 70) + '…' : desc);
        frag.appendChild(o);
    });
    dl.replaceChildren(frag);
}

function _mensagemErroApenso(error) {
    const m = String((error && error.message) || error || '');
    if (/apensado_a/.test(m) && /(does not exist|não existe|schema cache)/i.test(m)) {
        return 'O banco ainda não tem o apensamento. Aplique sql/add_apensamento_processos.sql.';
    }
    return m || 'Erro desconhecido.';
}

async function apensarProcessoDetalhes() {
    const row = apensosProcessoAtual;
    const input = document.getElementById('det_apensar_nup');
    const msg = document.getElementById('det_apensos_msg');
    const btn = document.getElementById('btn-apensar');
    if (!row || !input || !msg) return;
    const falha = (t) => { msg.textContent = t; msg.classList.remove('text-success'); msg.classList.add('text-danger'); };

    if (!podeApensarProcessos()) return falha('Apenas administradores e gerentes podem apensar processos.');
    const alvoDig = _nupDigitos(input.value);
    if (!alvoDig) return falha('Informe o NUP do processo a apensar.');

    const achados = (window.allData || []).filter(r => r.status !== 'EXCLUÍDO' && _nupDigitos(r.processo) === alvoDig);
    if (!achados.length) return falha('Processo não encontrado no GECOPE. Cadastre-o antes de apensar.');
    if (achados.length > 1) return falha('Há mais de um processo com esse NUP no GECOPE. Corrija o cadastro antes de apensar.');
    const alvo = achados[0];
    if (alvo.id === row.id) return falha('Um processo não pode ser apensado a ele mesmo.');
    if (alvo.apensadoA === row.id) return falha(`O processo ${alvo.processo} já está apensado a este.`);
    if (alvo.apensadoA) {
        const outro = processoPorId(alvo.apensadoA);
        return falha(`O processo ${alvo.processo} já está apensado ao ${outro ? outro.processo : 'outro processo'}. Desapense-o lá primeiro.`);
    }
    if (apensosDe(alvo.id).length) return falha(`O processo ${alvo.processo} tem apensos próprios e não pode ser apensado.`);

    if (btn) btn.disabled = true;
    msg.classList.remove('text-danger', 'text-success');
    msg.textContent = 'Apensando…';
    try {
        // `.select` confirma que a linha foi gravada: RLS que recusa UPDATE não dá erro, só 0 linhas.
        const { data, error } = await sbClient.from('processos')
            .update({ apensado_a: row.id }).eq('id', alvo.id).select('id');
        if (error) return falha('Não foi possível apensar: ' + _mensagemErroApenso(error));
        if (!data || !data.length) return falha('Não foi possível apensar: sem permissão para alterar esse processo.');

        if (typeof registrarAtividade === 'function') {
            try {
                await registrarAtividade('PROCESSO', `apensou o processo Nº ${alvo.processo} ao processo Nº ${row.processo}`,
                    row.processo, row.descricao || '', row.fiscal || '');
            } catch (e) { console.error('Erro ao registrar atividade de apensamento:', e); }
        }
        await atualizarLinhaProcessoLocal(alvo.id);
        renderApensosDetalhes(processoPorId(row.id) || row, { manterForm: true });
        msg.textContent = `Processo ${alvo.processo} apensado.`;
        msg.classList.add('text-success');
    } catch (e) {
        falha('Não foi possível apensar: ' + _mensagemErroApenso(e));
    } finally {
        if (btn) btn.disabled = false;
    }
}

async function desapensarProcesso(apensoId) {
    const apenso = processoPorId(apensoId);
    const aberto = apensosProcessoAtual;
    if (!apenso || !aberto) return;
    if (!podeApensarProcessos()) { alert('Apenas administradores e gerentes podem desapensar processos.'); return; }
    const principal = processoPorId(apenso.apensadoA);
    const nomePrincipal = principal ? principal.processo : 'principal';
    if (!confirm(`Desapensar o processo ${apenso.processo} do processo ${nomePrincipal}?\n\nEle volta a aparecer e a contar como um processo separado.`)) return;

    try {
        const { data, error } = await sbClient.from('processos')
            .update({ apensado_a: null }).eq('id', apenso.id).select('id');
        if (error) { alert('Não foi possível desapensar: ' + _mensagemErroApenso(error)); return; }
        if (!data || !data.length) { alert('Não foi possível desapensar: sem permissão para alterar esse processo.'); return; }

        if (typeof registrarAtividade === 'function') {
            try {
                await registrarAtividade('PROCESSO', `desapensou o processo Nº ${apenso.processo} do processo Nº ${nomePrincipal}`,
                    nomePrincipal, (principal && principal.descricao) || '', (principal && principal.fiscal) || '');
            } catch (e) { console.error('Erro ao registrar atividade de desapensamento:', e); }
        }
        await atualizarLinhaProcessoLocal(apenso.id);
        renderApensosDetalhes(processoPorId(aberto.id) || aberto, { manterForm: true });
    } catch (e) {
        alert('Não foi possível desapensar: ' + _mensagemErroApenso(e));
    }
}

async function abrirDetalhes(processoStr) {
    // garante que a role local esteja atualizada com o servidor
    await refreshUserRole();
    await garantirFiscaisCarregados();
    const row = (window.allData || []).find(d => d.processo === processoStr);
    if (!row) { alert("Erro: Dados não encontrados na memória."); return; }

    resetarAbasGerenciarProcesso();
    gpResetarModos();

    document.getElementById('det_processo').value = row.processo;
    document.getElementById('det_tipo').value = row.tipo;
    document.getElementById('det_status').value = row.status;
    aplicarCorStatusSelect(document.getElementById('det_status'));
    document.getElementById('det_descricao').value = row.descricao;

    // Reseta o estado da Curva ABC para este processo
    curvaAbcProcessoState = {
        processoStr: row.processo,
        processoId: row.id,
        descricao: row.descricao || "",
        vindoDoModal: false
    };

    // Reseta o estado do checklist de documentação para este processo
    checklistAditivoState = {
        processoStr: row.processo,
        processoId: row.id,
        descricao: row.descricao || "",
        sessionFinalized: false,
        latestChecklist: null
    };
    document.getElementById('det_contratante').value = row.contratante;
    document.getElementById('det_contratada').value = row.contratada;
    if (document.getElementById('det_codigo_obra')) document.getElementById('det_codigo_obra').value = row.codigoObra || '';
    if (document.getElementById('det_distrito')) document.getElementById('det_distrito').value = row.distritoOperacional || '';
    if (document.getElementById('det_municipio')) document.getElementById('det_municipio').value = row.municipio || '';
    if (document.getElementById('det_obra_status')) document.getElementById('det_obra_status').textContent = '';
    escreverObrasAdicionaisDetalhes(row.obrasAdicionais || []);
    carregarBaseContratoDetalhes(row.codigoObra, row.obrasAdicionais || []);
    renderApensosDetalhes(row);

    // Seleciona pelo vínculo estável (fiscal_matricula); cai no nome só para processos
    // antigos ainda sem matrícula. "Não informado" é fallback de exibição, não é nome real.
    selecionarFiscal(document.getElementById('det_fiscal'), {
        matricula: row.fiscalMatricula,
        nome: (row.fiscal && row.fiscal !== 'Não informado') ? row.fiscal : null
    });

    document.getElementById('det_data_abertura').value = dateParaInput(row.dataAbertura);
    document.getElementById('det_data_compromisso').value = dateParaInput(row.dataCompromissoFiscal);
    document.getElementById('det_data_aprovacao').value = dateParaInput(row.dataAprovacao);
    if (document.getElementById('det_data_recebimento')) document.getElementById('det_data_recebimento').value = dateParaInput(row.dataRecebimento);
    if (document.getElementById('det_analista')) GecopeAnalistas.preencherSelect(document.getElementById('det_analista'), row.analista || '');

    const elDevolucao = document.getElementById('det_data_devolucao');
    if (elDevolucao) { elDevolucao.value = dateParaInput(row.dataDevolucaoCorrecoes); calcularDiasDevolucao(); }

    const toInputMoney = (val) => val.toLocaleString('pt-BR', { minimumFractionDigits: 2 });
    document.getElementById('det_acresc_f').value = toInputMoney(row.acrescFiscal);
    document.getElementById('det_supress_f').value = toInputMoney(row.supressFiscal);
    document.getElementById('det_reperc_f').value = toInputMoney(row.repercFiscal);
    document.getElementById('det_acresc_g').value = toInputMoney(row.acrescGecope);
    document.getElementById('det_supress_g').value = toInputMoney(row.supressGecope);
    document.getElementById('det_reperc_g').value = toInputMoney(row.repercGecope);
    // Divisão por fonte (seletor Total/Fonte 01/Fonte 02 da Análise financeira).
    gpFontesIniciar(row);

    // Garante que o cálculo seja refletido visualmente logo ao abrir
    setTimeout(() => { calcularRepercussao('det'); }, 50);

    // Determina se o usuário atual é admin a partir da role mais recente
    const isAdmin = (getCurrentUserRole() === 'admin');
    // Revisão 22/09/2026 — os campos eram liberados só para admin, enquanto a política
    // `processos_update` do banco já autorizava gerente. Decisão do usuário: alinhar a tela
    // ao banco. As duas exceções só-admin (prioridade e meta manual) continuam valendo e
    // estão logo abaixo — ver podeEditarProcesso() em core/auth.js.
    const podeEditar = podeEditarProcesso();
    const inputs = document.querySelectorAll('#formDetalhes input, #formDetalhes select, #formDetalhes textarea');
    inputs.forEach(el => { el.disabled = !podeEditar; });

    // "Meta Fiscal" segue só-admin: o trigger `processos_restringir_prioridade_meta` recusa o
    // UPDATE quando `data_compromisso_fiscal` é a única coluna alterada. Sem este gate, o
    // gerente que mexesse só nesse campo levaria um erro do banco na cara ao salvar.
    //
    // ATENÇÃO — é `readOnly`, NUNCA `disabled`: campo desabilitado não entra no `FormData`,
    // e o payload de executarAcaoDetalhes é montado com `new FormData(form)`. Com `disabled`,
    // `formData.get("DATA COMPROMISSO FISCAL")` devolveria `null` e TODO salvamento de gerente
    // apagaria a meta do processo em silêncio. (O payload também é gateado, mais abaixo — as
    // duas proteções são deliberadas: esta preserva o valor, aquela garante que ele não seja
    // reenviado como alteração.) `readOnly` também mantém o `title` funcionando: navegador não
    // dispara evento de mouse em campo desabilitado, então o tooltip não abriria.
    const elMetaFiscal = document.getElementById('det_data_compromisso');
    if (elMetaFiscal) {
        const metaSoAdmin = !canMarkDateAsMeta();
        // As três atribuições são incondicionais de propósito: com um `if (metaSoAdmin)` o
        // estado não seria revertido se o papel mudasse na mesma sessão e o modal reabrisse.
        elMetaFiscal.readOnly = metaSoAdmin;
        elMetaFiscal.classList.toggle('bg-body-secondary', metaSoAdmin);
        elMetaFiscal.title = metaSoAdmin ? 'Definida automaticamente pelo status. Apenas administradores alteram manualmente.' : '';
    }

    // Botão "Vincular/Atualizar Obra" não é input/select/textarea, então precisa do
    // próprio gate — religar um processo legado a um contrato é uma correção de dados,
    // mesmo padrão de restrição a admin usado em excluirChecklistAditivo (contratos.js).
    const btnVincularObra = document.getElementById('btn-vincular-obra');
    if (btnVincularObra) btnVincularObra.disabled = !isAdmin;

    // ...e os três campos do MESMO bloco seguem o botão: são o vínculo com o contrato do
    // SIGSOP, que o texto fixo do formulário anuncia como restrito a administradores.
    // O laço acima os havia liberado junto com o resto do formulário quando o gerente passou
    // a editar (22/09/2026) — abertura não intencional, e pior que a contradição visual:
    // digitados à mão, eles pulam `buscarObraDetalhes()`, que é quem confere o código contra a
    // base de contratos e preenche distrito/município a partir do SIGSOP. Um erro de digitação
    // aqui desfaz o vínculo processo↔obra em silêncio — o mesmo vínculo que alimenta o painel
    // de desempenho e o mapa de obras.
    //
    // Aqui `disabled` é seguro (ao contrário da Meta Fiscal): estes três são lidos por
    // `getElementById().value` no payload, e `.value` continua legível em campo desabilitado.
    // Quem sai do FormData é só quem é lido POR ele.
    ['det_codigo_obra', 'det_distrito', 'det_municipio'].forEach(id => {
        const el = document.getElementById(id);
        if (el) {
            el.disabled = !isAdmin;
            el.title = isAdmin ? '' : 'Restrito a administradores — use o botão Vincular para alterar o vínculo com a obra.';
        }
    });

    // Apenso: o status é o do principal (trigger trg_processos_apenso_status,
    // sql/add_apensamento_status.sql — o banco troca qualquer outro valor pelo do principal).
    // Trava o select SEM `disabled`: campo desabilitado some do FormData e o payload lê
    // formData.get("STATUS"). Incondicional, para destravar ao reabrir um processo comum.
    const selStatus = document.getElementById('det_status');
    if (selStatus) {
        const herdado = !!row.apensadoA;
        const principal = herdado ? processoPorId(row.apensadoA) : null;
        selStatus.classList.toggle('gp-status-herdado', herdado);
        selStatus.tabIndex = herdado ? -1 : 0;
        if (herdado) selStatus.setAttribute('aria-disabled', 'true'); else selStatus.removeAttribute('aria-disabled');
        selStatus.title = herdado
            ? `Processo apensado: o status acompanha o principal${principal ? ' ' + principal.processo : ''}. Altere-o lá.`
            : '';
        const pill = document.getElementById('det_status_view');
        if (pill) pill.title = selStatus.title;
    }

    document.getElementById('msg-detalhes').style.display = 'none';

    // O botão SALVAR era escondido pela classe `.admin-only` no HTML (core/auth.js esconde
    // tudo que tem essa classe para quem não é admin). Com o gerente autorizado a editar, o
    // controle passou para cá — mesmo padrão do botão EXCLUIR logo abaixo.
    const btnSalvarModal = document.getElementById('btn-atualizar');
    if (btnSalvarModal) {
        btnSalvarModal.innerHTML = '<i class="bi bi-check-lg"></i> Salvar alterações';
        btnSalvarModal.disabled = !podeEditar;
        btnSalvarModal.style.display = podeEditar ? '' : 'none';
    }

    // Revisão 22/09/2026 — este trecho reabilitava o botão EXCLUIR para QUALQUER usuário que
    // conseguisse abrir o modal, inclusive quem não tinha autorização nenhuma, desfazendo a
    // intenção do `.admin-only` no HTML e entregando um erro do banco a quem clicasse. Agora o
    // botão aparece exatamente para quem o banco autoriza a excluir — admin, gerente ou a
    // autorização especial `processos_gravar`, pela política `processos_update`. A ligação
    // entre a tela e o banco está documentada em podeGravarProcessos() (core/auth.js).
    const btnExcluirModal = document.getElementById('btn-excluir');
    if (btnExcluirModal) {
        const podeExcluir = podeExcluirProcesso();
        btnExcluirModal.innerHTML = '<i class="bi bi-trash-fill"></i> Excluir processo';
        btnExcluirModal.disabled = !podeExcluir;
        btnExcluirModal.style.display = podeExcluir ? '' : 'none';
    }

    // Audit Info Display
    const dtCriacao = row.created_at ? new Date(row.created_at).toLocaleString('pt-BR') : '';
    const txtCriador = row.criador || 'Não Registrado';
    document.getElementById('det_criador').textContent = dtCriacao ? `${txtCriador} em ${dtCriacao}` : txtCriador;

    let txtUpdate = 'Sem alterações recentes';
    if (row.atualizado_por) {
        const dt = row.ultima_atualizacao ? new Date(row.ultima_atualizacao).toLocaleString('pt-BR') : '';
        txtUpdate = `${row.atualizado_por} em ${dt}`;
    }
    document.getElementById('det_atualizacao').textContent = txtUpdate;

    // Buscar histórico de prioridades
    carregarHistoricoPrioridades(processoStr);

    // Buscar checklist de documentação do aditivo (resumo + histórico)
    carregarChecklistAditivo(processoStr, row.id);

    // Buscar Curva ABC do processo (resumo + versões anteriores)
    if (typeof carregarCurvaAbcResumo === 'function') carregarCurvaAbcResumo(processoStr, row.id);

    // Ficha em leitura: a repercussão é recalculada AGORA (o setTimeout acima só a repete) para
    // o baseline já nascer com o valor final; senão ela apareceria como "alterada" ao abrir.
    calcularRepercussao('det');
    gpCapturarBaseline();
    gpAplicarPermissoes(podeEditar, isAdmin);
    gpAtualizarResumo();

    const modal = new bootstrap.Modal(document.getElementById('modalDetalhes'));
    modal.show();
}

async function carregarHistoricoPrioridades(processoStr) {
    const container = document.getElementById('det_historico_prioridade');
    if (!container) return;

    container.innerHTML = '<em class="text-muted">Carregando histórico...</em>';

    try {
        const { data, error } = await sbClient
            .from('app_atividades')
            .select('usuario, descricao, created_at')
            .eq('tipo', 'PROCESSO')
            .eq('contexto', processoStr)
            .ilike('descricao', '%prioritário%')
            .order('created_at', { ascending: false });

        if (error) throw error;

        if (!data || data.length === 0) {
            container.innerHTML = '<em class="text-muted">Nenhum registro de prioridade encontrado.</em>';
            return;
        }

        container.innerHTML = data.map(registro => {
            const dt = new Date(registro.created_at).toLocaleString('pt-BR');
            const desc = registro.descricao.toLowerCase();
            const isDesmarcar = desc.includes('desmarcou');
            const icon = !isDesmarcar ? '<i class="bi bi-star-fill text-warning me-1"></i>' : '<i class="bi bi-star text-secondary me-1"></i>';
            const actionText = !isDesmarcar ? 'Marcou como prioritário' : 'Desmarcou como prioritário';

            return `
                <div class="mb-2 pb-2 border-bottom border-light">
                    <div class="d-flex align-items-center mb-1">
                        ${icon} <span class="fw-bold text-dark">${escapeHTML(registro.usuario)}</span>
                    </div>
                    <div class="ps-3 text-muted" style="font-size: 0.75rem;">
                        ${actionText} em ${dt}
                    </div>
                </div>
            `;
        }).join('');
    } catch (err) {
        console.error("Erro ao carregar histórico de prioridades:", err);
        container.innerHTML = '<em class="text-danger">Erro ao carregar histórico.</em>';
    }
}

// Configuração dos itens Sim/Não do checklist (chave do radio -> coluna no banco)
// exigidoSupressao: true -> único(s) item(ns) cobrado(s) quando o processo é apenas de
// supressão (sem acréscimo); os demais ficam N/A nesse caso (ver contratos.js).
const CHECKLIST_ADITIVO_ITENS = [
    { key: 'chk_planilha', campo: 'planilha_orcamentaria_validada', obsCampo: 'planilha_orcamentaria_obs', label: 'Planilha Orçamentária Validada', obrigatorio: 'sempre', exigidoSupressao: true },
    { key: 'chk_memoria', campo: 'memoria_calculo', obsCampo: 'memoria_calculo_obs', label: 'Memória de Cálculo', obrigatorio: 'sempre' },
    { key: 'chk_parecer', campo: 'parecer_tecnico', obsCampo: 'parecer_tecnico_obs', label: 'Parecer Técnico', obrigatorio: 'sempre', exigidoSupressao: true },
    { key: 'chk_art_fiscalizacao', campo: 'art_fiscalizacao', obsCampo: 'art_fiscalizacao_obs', label: 'ART de Fiscalização', obrigatorio: 'primeiro_aditivo' },
    { key: 'chk_art_execucao', campo: 'art_execucao', obsCampo: 'art_execucao_obs', label: 'ART de Execução', obrigatorio: 'primeiro_aditivo' },
    { key: 'chk_portaria', campo: 'portaria_fiscalizacao', obsCampo: 'portaria_fiscalizacao_obs', label: 'Portaria de Fiscalização', obrigatorio: 'primeiro_aditivo' },
    { key: 'chk_curva_abc', campo: 'curva_abc', obsCampo: 'curva_abc_obs', label: 'Curva ABC', obrigatorio: 'sempre' },
    { key: 'chk_cronograma', campo: 'cronograma', obsCampo: 'cronograma_obs', label: 'Cronograma', obrigatorio: 'sempre' },
    { key: 'chk_parcela_compensatoria', campo: 'parcela_compensatoria', obsCampo: 'parcela_compensatoria_obs', label: 'Parcela Compensatória', obrigatorio: 'sempre' },
    { key: 'chk_ficha_obra', campo: 'ficha_obra_atualizada', obsCampo: 'ficha_obra_atualizada_obs', label: 'Ficha da Obra Atualizada', obrigatorio: 'sempre' },
    // pendenciaSeNao: false -> "Não" aqui só significa que a Composição Própria não foi
    // aprovada neste aditivo (nada a providenciar), então não conta como pendência nem
    // gera a observação automática de documento indispensável.
    { key: 'chk_comp_propria', campo: 'composicao_propria', obsCampo: 'composicao_propria_obs', label: 'Composição Própria (CXXXX)', obrigatorio: 'sempre', pendenciaSeNao: false },
    // Sub-pergunta condicional: só é obrigatória (e só aparece no formulário) quando
    // composicao_propria = true — se não houve Composição Própria aprovada, não faz
    // sentido perguntar se as composições estão de forma analítica.
    { key: 'chk_comp_analiticas', campo: 'composicoes_analiticas', obsCampo: 'composicoes_analiticas_obs', label: 'Composições Analíticas', obrigatorio: 'comp_propria' },
    { key: 'chk_docs_assinados', campo: 'docs_assinados_fiscalizacao', obsCampo: 'docs_assinados_fiscalizacao_obs', label: 'Documentos assinados pela Fiscalização', obrigatorio: 'sempre' }
];

function onChangeStatusDetalhes(selectEl) {
    aplicarCorStatusSelect(selectEl);
    if (!selectEl || selectEl.value !== 'AGUAR. APROVAÇÃO') return;
    if (getCurrentUserRole() !== 'admin') return;
    // Só força a abertura (e o reset) do checklist quando ele realmente precisar ser
    // refeito — evita interromper/limpar o formulário à toa quando já existe um
    // checklist válido para o processo (ver checklistValidoParaSalvar).
    if (checklistValidoParaSalvar(selectEl.value)) return;
    checklistAditivoState.sessionFinalized = false;
    abrirModalChecklistAditivo();
}

// Mesma classificação de cor por status já usada nos badges da tabela de processos
// (ver render da tabela de metas/prazos), reaproveitada aqui para colorir o próprio
// <select> de Status dentro de GERENCIAR PROCESSO — dá pra reconhecer o status de
// relance, sem precisar ler o texto.
const GP_STATUS_BADGE_CLASSES = ['badge-status-devolvido', 'badge-status-diligencia', 'badge-status-contratante',
    'badge-status-dark-blue', 'badge-status-fiscal', 'badge-status-aguar-reanalise', 'badge-status-light-blue',
    'badge-status-em-reanalise', 'badge-status-em-analise', 'badge-status-aprovado', 'badge-status-arquivado'];

function classeBadgeStatus(statusRaw) {
    const stTxt = (statusRaw || '').toString().toUpperCase().trim();
    if (stTxt.includes('DEVOLVIDO')) return 'badge-status-devolvido';
    if (stTxt.includes('DILIG')) return 'badge-status-diligencia';
    if (stTxt.includes('CONTRATANTE')) return 'badge-status-contratante';
    if (stTxt.includes('APROVAÇÃO')) return 'badge-status-dark-blue';
    if (stTxt.includes('FISCAL') && (stTxt.includes('ANÁLISE') || stTxt.includes('ANALISE'))) return 'badge-status-fiscal';
    if (stTxt.includes('AGUAR')) return stTxt.includes('REAN') ? 'badge-status-aguar-reanalise' : 'badge-status-light-blue';
    if (stTxt.startsWith('EM') && stTxt.includes('REANÁLISE')) return 'badge-status-em-reanalise';
    if (stTxt.startsWith('EM') && (stTxt.includes('ANÁLISE') || stTxt.includes('ANALISE'))) return 'badge-status-em-analise';
    if (stTxt.includes('APROVADO') || stTxt === 'SEDUC') return 'badge-status-aprovado';
    if (stTxt.includes('ARQUIVADO')) return 'badge-status-arquivado';
    return '';
}

function aplicarCorStatusSelect(selectEl) {
    if (!selectEl) return;
    GP_STATUS_BADGE_CLASSES.forEach(c => selectEl.classList.remove(c));
    const cls = classeBadgeStatus(selectEl.value);
    if (cls) selectEl.classList.add(cls);
}

async function executarAcaoDetalhes(actionType) {
    const form = document.getElementById('formDetalhes');
    const processoNome = document.getElementById('det_processo').value;

    const registroOriginal = (window.allData || []).find(d => d.processo === processoNome);
    if (!registroOriginal || !registroOriginal.id) {
        alert("Erro crítico: ID do processo não localizado.");
        return;
    }
    const idUnico = registroOriginal.id;

    if (actionType === 'delete') {
        // Revisão 22/09/2026 — antes, esta função não checava papel nenhum: a única barreira
        // era a classe CSS `.admin-only` no botão, que `abrirDetalhes()` reabilitava para
        // todo mundo que conseguisse abrir o modal. Quem não podia excluir chegava ao botão
        // e levava um erro do banco. A regra abaixo é a MESMA da política `processos_update`
        // no banco — admin, gerente ou a autorização especial `processos_gravar`. As duas
        // precisam continuar concordando; ver podeGravarProcessos() em core/auth.js.
        if (!podeExcluirProcesso()) {
            alert("Você não tem permissão para excluir processos.");
            return;
        }
        if (!confirm("TEM CERTEZA? O processo será movido para EXCLUÍDOS e sairá da lista principal.")) return;

        const btn = document.getElementById('btn-excluir');
        const rotuloOriginal = btn ? btn.innerHTML : '';
        if (btn) {
            btn.innerHTML = "EXCLUINDO...";
            btn.disabled = true;
        }

        // Soft Delete com Auditoria
        const userName = sessionStorage.getItem('sop_user_name') || 'Usuário Desconhecido';
        const updates = {
            status: 'EXCLUÍDO',
            excluido_por: userName,
            data_exclusao: new Date().toISOString()
        };

        try {
            const { error } = await sbClient.from('processos').update(updates).eq('id', idUnico);
            if (error) throw new Error(error.message);

            alert("Excluído com sucesso!");
            const modalEl = document.getElementById('modalDetalhes');
            if (modalEl) {
                const instancia = bootstrap.Modal.getInstance(modalEl);
                if (instancia) instancia.hide();
            }
            // Egress, 18/09/2026 — docs/auditoria-egress-2026-09.md, item 5.
            removerProcessoLocal(idUnico);
        } catch (e) {
            // Sem este catch, uma falha de rede deixava o botão preso em "EXCLUINDO..."
            // desabilitado para sempre, sem nenhuma mensagem ao usuário.
            alert("Erro ao excluir: " + (e && e.message ? e.message : e));
            if (btn) {
                btn.innerHTML = rotuloOriginal;
                btn.disabled = false;
            }
        }
        return;
    }

    if (actionType === 'update') {
        // Mesma guarda do ramo 'delete': a trava da tela é cosmética (o botão some), e quem
        // decide de verdade é a política `processos_update`. Esta checagem existe para que
        // quem não pode editar receba um aviso legível em vez de um erro do banco. — 22/09/2026
        if (!podeEditarProcesso()) {
            alert("Você não tem permissão para editar processos.");
            return;
        }

        // --- VALIDAÇÕES DE CAMPOS OBRIGATÓRIOS ---
        const camposObrigatorios = [
            { id: 'det_status', nome: 'Status Atual' },
            { id: 'det_tipo', nome: 'Tipologia' },
            { id: 'det_fiscal', nome: 'Fiscal Responsável', tab: 'gp-tab-geral-btn' },
            { id: 'det_descricao', nome: 'Descrição do Objeto', tab: 'gp-tab-geral-btn' },
            { id: 'det_contratante', nome: 'Contratante', tab: 'gp-tab-geral-btn' },
            { id: 'det_contratada', nome: 'Contratada', tab: 'gp-tab-geral-btn' }
        ];

        for (const campo of camposObrigatorios) {
            const el = document.getElementById(campo.id);
            if (!el || !el.value.trim()) {
                if (campo.tab) mostrarAbaGerenciarProcesso(campo.tab);
                gpRevelarCampo(el || campo.id);
                alert(`O campo "${campo.nome}" é obrigatório.`);
                // `el.focus()` sem guarda estourava justamente no caso `!el` (campo ausente
                // no HTML), trocando o aviso legível por um erro de script. — 22/09/2026
                if (el) el.focus();
                return;
            }
        }

        const statusAtual = document.getElementById('det_status').value;

        // 2.1 Se o Status for AGUAR. ANÁLISE, o campo RECEBIMENTO deve estar preenchido
        if (statusAtual === 'AGUAR. ANÁLISE') {
            const valRecebimento = document.getElementById('det_data_recebimento').value.trim();
            if (!valRecebimento) {
                mostrarAbaGerenciarProcesso('gp-tab-geral-btn');
                gpRevelarCampo('det_data_recebimento');
                alert("Para o status 'AGUAR. ANÁLISE', o campo 'Recebimento' é obrigatório.");
                document.getElementById('det_data_recebimento').focus();
                return;
            }
        }

        // 2.2 Se o Status for REANÁLISE FISCAL, o campo DEVOLUÇÃO PARA CORREÇÃO deve estar preenchido
        if (statusAtual === 'DEVOLVIDO P/ REANÁLISE FISCAL') {
            const valDevolucao = document.getElementById('det_data_devolucao').value.trim();
            if (!valDevolucao) {
                mostrarAbaGerenciarProcesso('gp-tab-geral-btn');
                gpRevelarCampo('det_data_devolucao');
                alert("Para o status 'REANÁLISE FISCAL', o campo 'Devolução p/ Correções' é obrigatório.");
                document.getElementById('det_data_devolucao').focus();
                return;
            }
        }

        // 2.3 Requisitos para aprovar (status AGUAR. APROVAÇÃO ou APROVADO): ACRÉSCIMO e
        // SUPRESSÃO (GECOPE), data de APROVAÇÃO GECOPE e ANALISTA (regra do analista desde
        // 11/11/2026). Vale também para AGUAR. APROVAÇÃO porque é dele que a sincronizar-suite
        // passa sozinha a APROVADO — barrar só o APROVADO deixaria a aprovação automática passar.
        const ehStatusDeAprovacao = statusAtual === 'AGUAR. APROVAÇÃO' || statusAtual === 'APROVADO';
        if (ehStatusDeAprovacao) {
            const valAcrescG = document.getElementById('det_acresc_g').value.trim();
            const valSupressG = document.getElementById('det_supress_g').value.trim();
            const valAprovacaoG = document.getElementById('det_data_aprovacao').value.trim();
            const elAnalista = document.getElementById('det_analista');
            const valAnalista = elAnalista ? elAnalista.value.trim() : '';

            const faltando = [];
            if (!valAcrescG) faltando.push('ACRÉSCIMO (GECOPE)');
            if (!valSupressG) faltando.push('SUPRESSÃO (GECOPE)');
            if (!valAprovacaoG) faltando.push('APROVAÇÃO GECOPE (data)');
            if (!valAnalista) faltando.push('ANALISTA DESIGNADO');

            if (faltando.length) {
                mostrarAbaGerenciarProcesso('gp-tab-geral-btn');
                // Abre as seções envolvidas (financeira, cronograma, responsáveis).
                if (!valAcrescG || !valSupressG) gpRevelarCampo('det_acresc_g');
                if (!valAprovacaoG) gpRevelarCampo('det_data_aprovacao');
                if (!valAnalista) gpRevelarCampo(elAnalista || 'det_analista');
                alert(`Para o status "${statusAtual}", preencha: ${faltando.join(', ')}.`);
                return;
            }
        }

        // 2.4 Checklist de Documentação do Aditivo obrigatório para AGUAR. APROVAÇÃO/APROVADO
        if (!checklistValidoParaSalvar(statusAtual)) {
            mostrarAbaGerenciarProcesso('gp-tab-documental-btn');
            alert('É obrigatório preencher o Checklist de Documentação do Aditivo antes de salvar o processo com este status.');
            abrirModalChecklistAditivo();
            return;
        }

        // 2.5 Curva ABC obrigatória para AGUAR. APROVAÇÃO/APROVADO (desde 11/11/2026):
        // o processo precisa ter Curva ABC importada e, na versão ATUAL (maior `versao`),
        // todos os itens da classe A analisados — status_analise "ok" ou "inconsistencia";
        // nenhum "pendente". A classe é a gravada na importação (curva_abc_itens.classe).
        // Consulta na hora de salvar (o resumo do cartão carrega em paralelo e pode não
        // ter terminado). Erro de leitura bloqueia: sem confirmar, não aprova.
        if (ehStatusDeAprovacao) {
            let versaoAtual = null;
            let pendentesA = 0;
            try {
                const { data: versoes, error } = await sbClient
                    .from('curva_abc_versoes')
                    .select('id, versao')
                    .eq('processo_id', String(idUnico))
                    .order('versao', { ascending: false })
                    .limit(1);
                if (error) throw error;
                versaoAtual = (versoes && versoes[0]) || null;

                if (versaoAtual) {
                    const { count, error: errItens } = await sbClient
                        .from('curva_abc_itens')
                        .select('id', { count: 'exact', head: true })
                        .eq('versao_id', versaoAtual.id)
                        .eq('classe', 'A')
                        .eq('status_analise', 'pendente');
                    if (errItens) throw errItens;
                    pendentesA = count || 0;
                }
            } catch (e) {
                console.error('Erro ao verificar Curva ABC do processo:', e);
                alert('Não foi possível verificar a Curva ABC do processo. Tente salvar novamente.');
                return;
            }
            if (!versaoAtual) {
                mostrarAbaGerenciarProcesso('gp-tab-tecnica-btn');
                alert(`Para o status "${statusAtual}", é obrigatório importar a Curva ABC do processo (aba Análise Técnica).`);
                return;
            }
            if (pendentesA > 0) {
                mostrarAbaGerenciarProcesso('gp-tab-tecnica-btn');
                const versaoTxt = String(versaoAtual.versao).padStart(2, '0');
                alert(`Para o status "${statusAtual}", todos os itens da classe A da Curva ABC (versão ${versaoTxt}) devem estar analisados. `
                    + `Ainda há ${pendentesA} item(ns) da classe A pendente(s) — marque cada um como OK ou Inconsistência.`);
                return;
            }
        }

        const formData = new FormData(form);

        const fiscalDet = lerFiscalSelecionado(document.getElementById('det_fiscal'));
        // Com mais de uma fonte, as colunas de valor recebem a SOMA das fontes (os campos da tela
        // podem estar mostrando só uma) e a divisão vai para valores_por_fonte.
        const fin = gpFontesParaSalvar();
        const t = fin.totais;
        const r2 = n => Number(n.toFixed(2));

        const updates = {
            tipo: formData.get("TIPO"),
            status: formData.get("STATUS"),
            descricao: formData.get("DESCRIÇÃO"),
            fiscal: fiscalDet.nome,
            fiscal_matricula: fiscalDet.matricula,
            contratante: formData.get("CONTRATANTE"),
            contratada: formData.get("CONTRATADA"),
            analista: document.getElementById('det_analista').value,
            codigo_obra: document.getElementById('det_codigo_obra').value.trim() || null,
            // A principal nunca se repete na lista de adicionais.
            obras_adicionais: lerObrasAdicionaisDetalhes()
                .filter(c => c !== document.getElementById('det_codigo_obra').value.trim().toUpperCase()),
            distrito_operacional: document.getElementById('det_distrito').value.trim() || null,
            municipio: document.getElementById('det_municipio').value.trim() || null,

            data_abertura: dataParaISO(formData.get("DATA DE ABERTURA")),
            data_recebimento: dataParaISO(formData.get("DATA RECEBIMENTO")),
            // `data_compromisso_fiscal` NÃO entra aqui — ver o gate logo depois do objeto.
            data_aprovacao_gecope: dataParaISO(formData.get("DATA APROVAÇÃO GECOPE")),
            data_devolucao_correcoes: dataParaISO(formData.get("DATA DEVOLUO CORREES")),

            acresc_fiscal: t.acresc_fiscal,
            supress_fiscal: t.supress_fiscal,
            reperc_fiscal: r2(t.acresc_fiscal + t.supress_fiscal),
            acresc_gecope: t.acresc_gecope,
            supress_gecope: t.supress_gecope,
            reperc_gecope: r2(t.acresc_gecope + t.supress_gecope),

            // Audit: Atualização (Mantém o registro de quem mexeu por último)
            atualizado_por: sessionStorage.getItem('sop_user_name') || 'Usuário Desconhecido'
            // A data 'ultima_atualizacao' não é definida aqui para não resetar o contador de dias sem mudança de status
        };

        // O `status` também é escrito pelo job `sincronizar-suite` (pg_cron), que roda com a
        // tela aberta. `registroOriginal` vem de window.allData, carregado quando a página abriu
        // (ou no último salvamento), e o formulário foi preenchido com ele — então reenviar o
        // status "sem ter mexido nele" desfazia, em silêncio, o que o SUITE tinha atualizado
        // nesse intervalo (ex.: editar só o fiscal e voltar o processo de AGUAR. ANÁLISE para o
        // status velho). Só vai para o banco se a pessoa realmente o alterou. — 08/10/2026
        // Só entra no payload quando há divisão (ou havia e deixou de haver): processo de uma
        // fonte nem toca na coluna.
        if (fin.porFonte || registroOriginal.valoresPorFonte) updates.valores_por_fonte = fin.porFonte;

        const statusEnviado = (updates.status || '').toString().trim().toUpperCase();
        const statusExibido = (registroOriginal.status || '').toString().trim().toUpperCase();
        if (statusEnviado === statusExibido) delete updates.status;

        // A meta é só-admin no banco (trigger `processos_restringir_prioridade_meta`), então
        // para quem não é admin a coluna nem entra no payload vindo do formulário. Reenviar o
        // valor seria inofensivo ENQUANTO fosse idêntico ao gravado — mas basta uma diferença
        // de formatação de data para o banco ler aquilo como alteração manual e recusar o
        // salvamento inteiro. O recálculo automático logo abaixo continua podendo gravar a
        // coluna: aí é efeito colateral de troca de status, que o trigger aceita de propósito
        // (ver o comentário dele em sql/rls_processos_composicoes_orcamentos.sql). — 22/09/2026
        if (canMarkDateAsMeta()) {
            updates.data_compromisso_fiscal = dataParaISO(formData.get("DATA COMPROMISSO FISCAL"));
        }

        // NOVA LÓGICA: Recalcular metas automáticas se o status mudar ou se a data de devolução for alterada
        const novoStatus = (updates.status || registroOriginal.status || "").toString().trim().toUpperCase();
        const statusAntigo = (registroOriginal.status || "").toString().trim().toUpperCase();
        const dataDevNova = updates.data_devolucao_correcoes;
        // Revisão 22/09/2026 — esta linha chamava `.toISOString()` direto no retorno de
        // `isoParaDate()`, que devolve null para valor não reconhecido: bastava uma data
        // inválida no registro para o salvamento estourar no meio, com o botão já em
        // "SALVANDO..." e nenhuma mensagem. Agora a conversão é verificada antes de usar.
        // (`registroOriginal.data_devolucao_correcoes` nunca existe — `mapProcessoRow` só
        //  produz `dataDevolucaoCorrecoes` —, mas o operando fica por segurança.)
        const dataDevOriginalBruta = registroOriginal.data_devolucao_correcoes || registroOriginal.dataDevolucaoCorrecoes || null;
        const dataDevOriginalDate = dataDevOriginalBruta ? isoParaDate(dataDevOriginalBruta) : null;
        const dataDevAntiga = (dataDevOriginalDate && !isNaN(dataDevOriginalDate.getTime()))
            ? dataDevOriginalDate.toISOString().substring(0, 10)
            : null;

        const statusMudou = novoStatus && novoStatus !== statusAntigo;
        const dataDevMudou = dataDevNova && dataDevNova !== dataDevAntiga;

        if (statusMudou) {
            updates.ultima_atualizacao = new Date().toISOString(); // Reinicia o contador de dias se o status mudar

            // Mantém `status_pre_arquivamento` consistente também quando o arquivamento/
            // desarquivamento é feito manualmente por aqui (não só pelo job sincronizar-suite):
            // guarda de onde veio ao arquivar, limpa ao sair do arquivado.
            if (novoStatus === 'ARQUIVADO') {
                updates.status_pre_arquivamento = registroOriginal.status || null;
            } else if (statusAntigo === 'ARQUIVADO') {
                updates.status_pre_arquivamento = null;
            }
        }

        // `calcularDataMeta` devolve null quando a data base não é reconhecida, e o código
        // antigo chamava `.toISOString()` no resultado sem conferir — o salvamento estourava
        // no meio, com o botão travado em "SALVANDO..." e sem mensagem nenhuma ao usuário.
        // Agora a meta só é gravada se a conta tiver dado certo. — 22/09/2026
        const metaISOouNulo = (base, dias) => {
            const d = base ? calcularDataMeta(base, dias) : null;
            return (d && !isNaN(d.getTime())) ? d.toISOString().substring(0, 10) : null;
        };

        if (statusMudou || dataDevMudou) {
            // Automação GECOPE: definir metas automáticas
            if (novoStatus === 'ANÁLISE FISCAL') {
                updates.data_compromisso_fiscal = metaISOouNulo(registroOriginal.created_at || new Date(), 20);
            } else if (novoStatus === 'DEVOLVIDO P/ REANÁLISE FISCAL' || novoStatus === 'REANÁLISE FISCAL') {
                // Para reanálises, usar a data de devolução informada no formulário.
                // `REANÁLISE FISCAL` (forma curta) não existe em nenhum dropdown, mas é aceita
                // aqui e na regra 3 do job sincronizar-suite — dado legado.
                const devolucaoFinal = updates.data_devolucao_correcoes || dataDevAntiga;
                const base = devolucaoFinal ? isoParaDate(devolucaoFinal) : new Date();
                updates.data_compromisso_fiscal = metaISOouNulo(base, 10);
            } else if (statusMudou) {
                // Remove a meta se o status mudou para algo que não tem meta automática
                updates.data_compromisso_fiscal = null;
                const key = `meta:${processoNome}`;
                localStorage.removeItem(key);
            }
        }

        const btn = document.getElementById('btn-atualizar');
        if (btn) {
            btn.innerHTML = "SALVANDO...";
            btn.disabled = true;
        }

        // Um erro de rede aqui (fetch rejeitado) não voltava como `{ error }`: era exceção,
        // e sem try/catch o botão ficava preso em "SALVANDO..." desabilitado, sem aviso.
        let error = null;
        try {
            const res = await sbClient.from('processos').update(updates).eq('id', idUnico);
            error = res.error;
        } catch (e) {
            error = { message: (e && e.message) ? e.message : String(e) };
        }

        if (btn) {
            btn.disabled = false;
            btn.innerHTML = '<i class="bi bi-check-lg"></i> Salvar alterações';
        }

        if (error) {
            alert("Erro ao atualizar: " + error.message);
        } else {
            const msg = document.getElementById('msg-detalhes');
            msg.style.display = 'block';
            msg.className = 'alert alert-success';
            msg.innerHTML = ' Dados atualizados!';

            // Gravar log no historico_metas se a meta mudou ou foi zerada
            // registroOriginal vem de window.allData (mapProcessoRow), que expõe a data como
            // Date em dataCompromissoFiscal — não existe campo data_compromisso_fiscal aqui.
            const dataLimiteOriginal = registroOriginal.dataCompromissoFiscal
                ? registroOriginal.dataCompromissoFiscal.toISOString().substring(0, 10)
                : null;
            // Quando a coluna não foi ao payload (não-admin — ver o gate acima) e o recálculo
            // automático também não a definiu, a meta simplesmente NÃO mudou. Ler `undefined`
            // como `null` faria o histórico registrar uma "meta zerada" que nunca aconteceu no
            // banco. Por isso o fallback é a data original, não `null`. — 22/09/2026
            const metaNoPayload = Object.prototype.hasOwnProperty.call(updates, 'data_compromisso_fiscal');
            const dataLimiteNova = metaNoPayload ? (updates.data_compromisso_fiscal || null) : dataLimiteOriginal;

            if (dataLimiteNova !== dataLimiteOriginal) {
                let dias = null;
                let baseDate = new Date();
                const statusNovo = (updates.status || registroOriginal.status || "").toString().trim().toUpperCase();

                if (statusNovo === 'ANÁLISE FISCAL') {
                    dias = 20;
                    // Regra de Cadastro: Usar a data de cadastro no GECOPE (created_at)
                    baseDate = registroOriginal.created_at || new Date();
                } else if (statusNovo === 'DEVOLVIDO P/ REANÁLISE FISCAL' || statusNovo === 'REANÁLISE FISCAL') {
                    dias = 10;
                    // Regra de Reanálise: Usar data de devolução para correção no cálculo da nova meta
                    const devDate = updates.data_devolucao_correcoes || registroOriginal.dataDevolucaoCorrecoes;
                    baseDate = devDate ? (devDate instanceof Date ? devDate : isoParaDate(devDate)) : new Date();
                } else if (dataLimiteNova) {
                    // Regra Manual: Usar a data de estabelecimento da meta (hoje/agora)
                    baseDate = new Date();
                    const diffTime = Math.abs(new Date(dataLimiteNova) - baseDate);
                    dias = Math.ceil(diffTime / (1000 * 60 * 60 * 24));
                }

                const autor = sessionStorage.getItem('sop_user_name') || 'Sistema';

                const estStr = (baseDate instanceof Date ? baseDate.toISOString().substring(0, 10) : (new Date(baseDate).toISOString().substring(0, 10)));
                sbClient.from('historico_metas').upsert([{
                    processo_id: idUnico,
                    registros: estStr,
                    dias_estipulados: dias,
                    meta: dataLimiteNova,
                    autor: autor
                }], { onConflict: 'processo_id,registros,meta,dias_estipulados', ignoreDuplicates: true }).then(({ error: errHist }) => {
                    if (errHist) console.error('[ERRO] Falha ao registrar log no historico_metas (Edição):', errHist.message);
                });
            }

            // Notificação WhatsApp (Apenas para Devolução para Reanálise)
            const statusAlvo = ['DEVOLVIDO P/ REANÁLISE FISCAL'];
            if (updates.status && updates.status !== registroOriginal.status && statusAlvo.includes(updates.status)) {
                const metaFormatada = dataLimiteNova ? String(dataLimiteNova).split('-').reverse().join('/') : 'Não definida';
                processarNotificacao('mudanca_status_processo', {
                    NUP_PROCESSO: processoNome,
                    NOME_OBRA: registroOriginal.descricao,
                    NOVO_STATUS: updates.status,
                    // Matrícula primeiro: casar o fiscal só pelo nome falhava quando o acento diferia
                    // entre processos.fiscal e app_users (JOSE×JOSÉ, TULIO×TÚLIO). E o destinatário é o
                    // fiscal que ficou no formulário, não o anterior, se ele foi trocado no mesmo salvamento.
                    MATRICULA_FISCAL: updates.fiscal_matricula || registroOriginal.fiscalMatricula || null,
                    NOME_FISCAL: updates.fiscal || registroOriginal.fiscal || 'Fiscal',
                    DATA_META: metaFormatada
                });
            }

            // Notificação para Analistas Específicos (Se mudou o analista ou se foi marcado agora)
            const siglaAtual = updates.analista || "";
            const analistaAtual = String(GecopeAnalistas.nome(siglaAtual) || "").toUpperCase();
            const analistaAnterior = String(GecopeAnalistas.nome(registroOriginal.analista || "") || "").toUpperCase();

            const usuarioAtual = (sessionStorage.getItem('sop_user_name') || "").toUpperCase();

            if (analistaAtual && analistaAtual !== analistaAnterior && GecopeAnalistas.existe(siglaAtual)) {
                const ehAutoAtribuicao = usuarioAtual && (analistaAtual.includes(usuarioAtual) || usuarioAtual.includes(analistaAtual));

                if (!ehAutoAtribuicao) {
                    const metaFormatada = dataLimiteNova ? String(dataLimiteNova).split('-').reverse().join('/') : 'Não definida';
                    processarNotificacao('analista_designado', {
                        ANALISTA: analistaAtual,
                        NUP_PROCESSO: processoNome,
                        NOME_OBRA: registroOriginal.descricao,
                        NOVO_STATUS: 'Em Análise',
                        DATA_META: metaFormatada
                    });
                }
            }
            setTimeout(() => {
                msg.style.display = 'none';
                bootstrap.Modal.getInstance(document.getElementById('modalDetalhes')).hide();
                // Não aguardado de propósito: igual ao antigo carregarDadosSupabase() que
                // estava aqui, o código abaixo lê registroOriginal (estado ANTES da
                // gravação) — atualizarLinhaProcessoLocal só muta window.allData depois
                // que a busca de rede (assíncrona) resolver, então esta comparação segue
                // vendo o valor antigo. Egress, 18/09/2026 — item 5 da auditoria.
                atualizarLinhaProcessoLocal(idUnico);

                // Log de Atividade (Apenas se status mudou, ou log geral)
                if (updates.status && updates.status !== registroOriginal.status) {
                    registrarAtividade('PROCESSO', `atualizou o status do processo Nº ${processoNome} para ${updates.status}`, processoNome, registroOriginal.descricao, registroOriginal.fiscal);
                }
            }, 1000);
        }
    }
}

// --- FUNES AUXILIARES RECUPERADAS ---

// `parseMoneyInput()` é definida em utils.js e exposta em window.parseMoneyInput — a cópia
// idêntica que existia aqui foi removida na revisão de 22/09/2026, pelo mesmo motivo do
// debounce() acima: processos.js carrega por último e sobrescrevia a versão de utils.js.

function calcularRepercussao() {
    try {
        const pairs = [
            { a: 'det_acresc_f', s: 'det_supress_f', r: 'det_reperc_f' },
            { a: 'det_acresc_g', s: 'det_supress_g', r: 'det_reperc_g' },
            { a: 'acresc_fisc', s: 'supress_fisc', r: 'reperc_fisc' },
            { a: 'acresc_gec', s: 'supress_gec', r: 'reperc_gec' }
        ];

        pairs.forEach(p => {
            const elA = document.getElementById(p.a);
            const elS = document.getElementById(p.s);
            const elR = document.getElementById(p.r);

            if (elA && elS && elR) {
                const vA = parseMoneyInput(elA.value);
                const vS = parseMoneyInput(elS.value);
                const total = Number((vA + vS).toFixed(2));

                elR.value = formatCurrencyValue(total);

                elR.classList.remove('text-danger', 'text-success', 'text-dark');
                if (total < -0.01) elR.classList.add('text-danger');
                else if (total > 0.01) elR.classList.add('text-success');
                else { elR.classList.add('text-dark'); elR.value = "0,00"; }
            }
        });
        atualizarPercentuaisDetalhes();
    } catch (err) {
        console.error('Erro no cálculo:', err);
    }
}

// calcularDiasDevolucao definida anteriormente (versão mais robusta)

// Dashboard/UI helpers moved to dashboard.js

// LOGIC: REUNIO
const mt = { meta: document.getElementById("meetingMetaSelect"), prioritario: document.getElementById("meetingPrioritarioSelect"), distrito: document.getElementById("meetingDistritoSelect"), fiscal: document.getElementById("meetingFiscalSelect"), status: document.getElementById("meetingStatusSelect"), contratante: document.getElementById("meetingContratanteSelect"), contratada: document.getElementById("meetingContratadaSelect"), search: document.getElementById("meetingSearch"), body: document.getElementById("meetingTableBody"), note: document.getElementById("meetingFooterNote") };
let mtBase = [];
window.currentProcessesTab = 'ativos';

window.filtroSomenteAlertaDiligencia = false;

function toggleFiltroAlertaDiligencia() {
    window.filtroSomenteAlertaDiligencia = !window.filtroSomenteAlertaDiligencia;
    const btn = document.getElementById('btn-filtro-alerta-diligencia');
    if (btn) btn.classList.toggle('active', window.filtroSomenteAlertaDiligencia);
    updateReuniao();
}

function switchProcessTab(tab) {
    window.currentProcessesTab = tab;
    const mesa = document.getElementById('proc-mesa');
    if (mesa) mesa.dataset.aba = tab;
    // Sai do painel de Tratativas (4ª aba, tratativas-painel.js), se estiver aberto.
    if (window.GecopeTratativasPainel) GecopeTratativasPainel.esconder();
    const tabIds = ['btn-tab-ativos', 'btn-tab-aprovados', 'btn-tab-arquivados'];
    tabIds.forEach(id => {
        const el = document.getElementById(id);
        if (!el) return;
        el.classList.toggle('active', id === 'btn-tab-' + tab);
    });

    // Botão de filtro "somente com alerta de retorno" só faz sentido na aba Aprovados
    if (tab !== 'aprovados') {
        window.filtroSomenteAlertaDiligencia = false;
        const btnFiltroAlerta = document.getElementById('btn-filtro-alerta-diligencia');
        if (btnFiltroAlerta) btnFiltroAlerta.classList.remove('active');
    }
    atualizarVisibilidadeBtnFiltroAlerta();
    // Ao trocar de aba, garantir que os filtros de reunião estejam em "Todos"
    try {
        if (typeof mt !== 'undefined' && mt) {
            window.isResettingFilters = true; // Previne que updateReuniao rode múltiplas vezes

            // Para multiselects (status, fiscal) recria as opções selecionadas (Todos)
            if (mt.status && typeof fillSelect === 'function' && Array.isArray(window.allData)) {
                fillSelect(mt.status, window.allData.map(d => d.status));
            }
            if (mt.distrito && typeof fillSelect === 'function' && Array.isArray(window.allData)) {
                fillSelect(mt.distrito, entidadesDoFiltro('distritoOperacional', window.allData));
            }
            if (mt.fiscal && typeof fillSelect === 'function' && Array.isArray(window.allData)) {
                fillSelect(mt.fiscal, window.allData.map(d => d.fiscal));
            }
            if (mt.contratante && typeof fillSelect === 'function' && Array.isArray(window.allData)) {
                fillSelect(mt.contratante, entidadesDoFiltro('contratante', window.allData));
            }
            if (mt.contratada && typeof fillSelect === 'function' && Array.isArray(window.allData)) {
                fillSelect(mt.contratada, entidadesDoFiltro('contratada', window.allData));
            }

            // Para selects simples (meta, prioritario) definir como vazio => Todos
            if (mt.meta) mt.meta.value = "";
            if (mt.prioritario) mt.prioritario.value = "";

            // Disparar eventos de change para atualizar labels/estado visual (ex: bootstrap-select)
            ['status', 'fiscal', 'contratante', 'contratada', 'meta', 'prioritario'].forEach(k => {
                try { mt[k]?.dispatchEvent(new Event('change')); } catch (e) { /* noop */ }
            });

            window.isResettingFilters = false;
        }
    } catch (e) {
        console.error('[switchProcessTab] erro ao resetar filtros', e);
        window.isResettingFilters = false;
    }

    updateReuniao();
}

// Data do "registro" no histórico de metas. A coluna é `date` ('2026-06-18'): `new Date()` nela
// lê meia-noite UTC e, em Fortaleza (UTC-3), mostrava o dia anterior (17/06). Valor só-data é
// formatado direto; timestamp completo (created_at do processo) continua indo pelo fuso local.
function _fmtDiaHistoricoMeta(v) {
    if (!v) return '-';
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(v));
    if (m) return `${m[3]}/${m[2]}/${m[1]}`;
    const d = new Date(v);
    return isNaN(d.getTime()) ? '-' : d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric' });
}

function getMetaDate(row, setD) {
    const key = `meta:${row.processo}`;
    if (setD !== undefined) {
        // RBAC: apenas admins podem definir/excluir metas
        if (!canMarkDateAsMeta()) {
            console.warn(`[RBAC] usuário não pode alterar meta do processo ${row.processo}`);
            return null;
        }

        const valSupabase = setD ? setD.toISOString().substring(0, 10) : null;

        // Achado do rev-produto (Fase 4): guarda o valor anterior pra poder
        // desfazer a atualização otimista abaixo — se o banco recusar (RLS:
        // meta é só-Admin), a tela não pode continuar mostrando a meta como
        // alterada quando na verdade não foi gravada.
        const valorAnteriorLS = localStorage.getItem(key);
        const dataAnterior = row.dataCompromissoFiscal;
        row._metaLsVazio = false;

        if (!setD) localStorage.removeItem(key);
        else localStorage.setItem(key, valSupabase);

        row.dataCompromissoFiscal = setD;

        // Sincroniza ativamente com o Supabase quando alterado pelo Painel (Tabela)
        sbClient.from('processos')
            .update({ data_compromisso_fiscal: valSupabase })
            .eq('id', row.id)
            .select('id')
            .then(({ data: updData, error }) => {
                if (error || !updData || updData.length === 0) {
                    // Desfaz a atualização otimista: sem isso, a tela continuaria
                    // mostrando a meta nova mesmo o banco tendo recusado a gravação.
                    if (valorAnteriorLS) localStorage.setItem(key, valorAnteriorLS);
                    else localStorage.removeItem(key);
                    row.dataCompromissoFiscal = dataAnterior;
                    alert('Não foi possível salvar a meta: ' + (error ? error.message : 'nenhum processo foi atualizado.'));
                    if (typeof updateReuniao === 'function') updateReuniao();
                }
                if (error) {
                    console.error('[ERRO] Falha ao sincronizar meta na base de dados: ', error.message);
                } else if (!updData || updData.length === 0) {
                    console.error('[ERRO] Nenhuma linha atualizada ao definir meta para o processo:', row.processo);
                } else {
                    try {
                        const acao = valSupabase ? `definiu a meta para ${valSupabase.split('-').reverse().join('/')}` : 'removeu a meta';
                        registrarAtividade('PROCESSO', `Usuário ${acao} no processo Nº ${row.processo}`, row.processo, (row && row.descricao) || '', (row && row.fiscal) || '');
                    } catch (e) { }

                    // Gravar histórico de metas
                    try {
                        const autor = sessionStorage.getItem('sop_user_name') || 'Usuário';
                        let dias = null;
                        if (valSupabase) {
                            const hoje = new Date();
                            hoje.setHours(0, 0, 0, 0);
                            const limite = new Date(valSupabase);
                            limite.setHours(0, 0, 0, 0);
                            const diffTime = limite.getTime() - hoje.getTime();
                            dias = Math.round(diffTime / (1000 * 60 * 60 * 24));
                        }

                        sbClient.from('historico_metas').upsert([{
                            processo_id: row.id,
                            registros: new Date().toISOString().substring(0, 10),
                            dias_estipulados: dias,
                            meta: valSupabase,
                            autor: autor
                        }], { onConflict: 'processo_id,registros,meta,dias_estipulados', ignoreDuplicates: true }).then(({ error: errHist }) => {
                            if (errHist) console.error('[ERRO] Falha ao registrar log no historico_metas:', errHist.message);
                        });
                    } catch (e) {
                        console.error('[ERRO] Falha ao registrar histórico de metas no getMetaDate:', e);
                    }
                }
            });

        return setD;
    }
    if (row.dataCompromissoFiscal instanceof Date) return row.dataCompromissoFiscal;
    // Cache negativo por linha: a maioria (Aprovados/Arquivados) não tem meta, e esta função roda
    // várias vezes por linha a cada render/filtro/ordenação — cada uma lia o localStorage
    // (síncrono). O localStorage só é gravado por este bloco (setD, que limpa o cache). — 01/10/2026
    if (row._metaLsVazio) return null;
    const ls = localStorage.getItem(key); if (ls) { const d = isoParaDate(ls); if (d) { row.dataCompromissoFiscal = d; return d; } }
    row._metaLsVazio = true;
    return null;
}
function getMetaSt(row) {
    const md = getMetaDate(row), st = (row.status || "").toUpperCase();
    if (st.includes("APROVADO")) return "Cumprido";
    if (!md) return "Sem meta";

    const mdTime = new Date(md.getFullYear(), md.getMonth(), md.getDate()).getTime();
    const todayTime = new Date().setHours(0, 0, 0, 0);
    return mdTime < todayTime ? "Atrasado" : "No prazo";
}
// Ordem ORIGINAL (para preservar a ordem de carregamento padrão da tela inicial)
function statusPriority(status) {
    const raw = (status || "").toString().toUpperCase().trim();
    const s = raw.normalize("NFD").replace(/[\u0300-\u036f]/g, "");

    // 0. DILIGÊNCIA (topo da lista: processo aprovado que retornou para correções, exige atenção prioritária)
    if (s.includes("DILIGEN")) return 0;
    // 1. EM REANÁLISE
    if (s.includes("EM REAN") || (s.startsWith("EM") && s.includes("REAN"))) return 1;
    // 2. EM ANÁLISE
    if ((s.includes("EM ANALIS") || s === "ANALISE") && !s.includes("FISCAL") && !s.includes("REAN")) return 2;
    // 3. AGUAR. REANÁLISE
    if (s.includes("AGUAR") && s.includes("REAN")) return 3;
    // 4. AGUAR. ANÁLISE
    if (s.includes("AGUAR") && s.includes("ANALIS") && !s.includes("FISCAL") && !s.includes("REAN")) return 4;
    // 5. AGUAR. APROVAÇÃO
    if (s.includes("AGUAR") && s.includes("APROVA")) return 5;
    // 6. REANÁLISE FISCAL (DEVOLVIDO P/ REANÁLISE FISCAL)
    if (s.includes("DEVOLVIDO") || (s.includes("REAN") && s.includes("FISCAL"))) return 6;
    // 7. ANÁLISE FISCAL
    if (s.includes("FISCAL") && s.includes("ANALIS") && !s.includes("DEVOLVIDO") && !s.includes("REAN")) return 7;
    // 8. CONTRATANTE
    if (s.includes("CONTRATANTE")) return 8;

    // Status adicionais (Aprovado e Arquivado)
    if (s === "APROVADO" || (s.includes("APROVADO") && !s.includes("AGUAR"))) return 9;
    if (s.includes("ARQUIVADO")) return 10;

    return 99;
}

// A função statusFilterPriority foi removida na revisão de 22/09/2026: era um repasse puro
// para statusPriority (`return statusPriority(status);`), e o comentário que a acompanhava
// dizia ser uma "ordem REVISADA, aplicada apenas ao filtro da coluna Status" — o que deixou
// de ser verdade quando as duas ordens foram unificadas. A chamada passou a ser direta.

// Funções para gerenciar processos prioritários
function isPrioritario(row) {
    return row.prioritario === true;
}

async function setPrioritario(processo, isPriority) {
    // RBAC guard - apenas administradores podem alterar prioridade
    if (!canMarkProcessAsPriority()) {
        const role = getCurrentUserRole();
        console.warn(`[RBAC] Usuário (${role}) não tem permissão para marcar como prioritário`);
        alert('Você não tem permissão para marcar processos como prioritário.');
        return;
    }

    // 1. Atualizar imediatamente em memória (feedback visual instantâneo)
    const row = (window.allData || []).find(d => d.processo === processo);
    const prioridadeAnterior = row ? row.prioritario : undefined;
    if (row) row.prioritario = isPriority;

    // 2. Realizar comunicação com o Supabase nos bastidores (Background Sync)
    try {
        const { error } = await sbClient
            .from('processos')
            .update({ prioritario: isPriority })
            .eq('processo', processo);

        if (error) {
            console.error('[ERRO] Falha ao marcar processo prioritário: ', error.message);
            // Achado do rev-produto (Fase 4): a mensagem fixa "falha de conexão"
            // mascarava a causa real (ex.: RLS recusando por não ser Admin) —
            // mostra o erro de verdade, e desfaz a atualização otimista da linha 2263.
            if (row) row.prioritario = prioridadeAnterior;
            alert('Não foi possível salvar o status prioritário: ' + error.message);
            if (typeof updateReuniao === 'function') updateReuniao();
        } else {
            // Registrar atividade: Admin marcou/desmarcou prioridade
            try {
                const acao = isPriority ? 'marcou como prioritário' : 'desmarcou como prioritário';
                await registrarAtividade('PROCESSO', `${acao} o processo Nº ${processo}`, processo, (row && row.descricao) || '', (row && row.fiscal) || '');
            } catch (regErr) {
                console.error('Erro ao registrar atividade de prioridade:', regErr);
            }

            // Atualiza o resumo de atividades na Home, se disponível
            if (typeof carregarAtividadesResumoHome === 'function') {
                try { carregarAtividadesResumoHome({ fresco: true }); } catch (e) { /* noop */ }
            }
        }
    } catch (e) {
        console.error("Erro interno no setPrioritario:", e);
    }
}

function safeCompare(valA, valB, dir) {
    const isEmptyA = valA === undefined || valA === null || valA === "";
    const isEmptyB = valB === undefined || valB === null || valB === "";

    if (isEmptyA && isEmptyB) return 0;
    if (isEmptyA) return dir === 'asc' ? 1 : -1; // Envia vazios para o final
    if (isEmptyB) return dir === 'asc' ? -1 : 1;

    if (typeof valA === 'string' && typeof valB === 'string') {
        const cmp = valA.localeCompare(valB, 'pt-BR');
        return dir === 'asc' ? cmp : -cmp;
    }

    if (valA < valB) return dir === 'asc' ? -1 : 1;
    if (valA > valB) return dir === 'asc' ? 1 : -1;
    return 0;
}

let currentSort = []; // Array of { col, dir }
window.currentSort = currentSort;

function changeSort(columnKey) {
    const index = currentSort.findIndex(s => s.col === columnKey);
    if (index !== -1) {
        if (currentSort[index].dir === 'asc') {
            currentSort[index].dir = 'desc';
        } else {
            currentSort.splice(index, 1);
        }
    } else {
        currentSort.push({ col: columnKey, dir: 'asc' });
    }
    updateReuniao();
}
window.changeSort = changeSort;

// Classifica as linhas por uma chave (fiscal, distrito, ...) e devolve os pares
// [rótulo, quantidade] em ordem decrescente. Valor vazio cai em `rotuloVazio`.
function _classificarBreakdown(linhas, chaveFn, rotuloVazio) {
    const contagem = new Map();
    linhas.forEach(d => {
        const k = String(chaveFn(d) || '').trim() || rotuloVazio;
        contagem.set(k, (contagem.get(k) || 0) + 1);
    });
    return Array.from(contagem.entries()).sort((a, b) => b[1] - a[1]);
}

// ---------------------------------------------------------------------------
// Painel "Distribuição por fiscal" (modal de drill-down da aba Processos).
// Leitura de monitoramento: faixa de indicadores no topo + tabela de distritos
// em que cada linha tem uma barra empilhada pela situação da meta (atrasada /
// no prazo / sem meta). A largura da barra usa a MESMA escala em distritos e
// fiscais (processos), então dá para comparar qualquer linha com qualquer outra.
// Cada distrito expande para os fiscais dele. Estilos em mesa.css (.pdist-*).
// ---------------------------------------------------------------------------

// Dias desde uma data (null se não houver data válida).
function _diasDesdeData(dt) {
    return (dt instanceof Date && !isNaN(dt)) ? Math.max(0, Math.floor((Date.now() - dt) / 86400000)) : null;
}

// Números de um conjunto de processos: situação da meta, onde está e o mais antigo.
function _resumoDistribuicao(linhas) {
    const r = { total: linhas.length, atrasado: 0, prazo: 0, cumprido: 0, sem: 0, gecope: 0, fiscalizacao: 0, maisAntigo: null };
    linhas.forEach(d => {
        const m = getMetaSt(d);
        if (m === 'Atrasado') r.atrasado++;
        else if (m === 'No prazo') r.prazo++;
        else if (m === 'Cumprido') r.cumprido++; // aprovados (o painel também abre na fila Aprovados)
        else r.sem++;
        // "Onde está" só vale para quem está em tramitação: GECOPE = prioridade 0–5,
        // Fiscalização = 6–7 (reanálise/análise fiscal). Aprovado e arquivado não entram.
        const prio = statusPriority(d.status);
        if (prio <= 5) r.gecope++;
        else if (prio <= 7) r.fiscalizacao++;
        const dias = _diasDesdeData(d.dataAbertura);
        if (dias !== null && (r.maisAntigo === null || dias > r.maisAntigo)) r.maisAntigo = dias;
    });
    r.pctAtraso = r.total ? Math.round((r.atrasado / r.total) * 100) : 0;
    return r;
}

// Faixa de cor da idade (mesmas faixas dos cartões da lista: f1..f4).
function _faixaDias(dias) {
    if (dias === null) return '';
    return FX_FAIXAS_DIAS[FX_FAIXAS_DIAS.findIndex(f => dias <= f.ate)].cls;
}

// Nível de alerta do percentual de metas atrasadas.
function _nivelAtraso(pct) {
    return pct >= 75 ? 'is-critico' : pct >= 50 ? 'is-alto' : pct >= 25 ? 'is-medio' : 'is-baixo';
}

// Barra empilhada (atrasado / no prazo / sem meta). `escala` = total do grupo ÷ maior total.
function _barraMetaHTML(r, escala) {
    const seg = (n, cls, rot) => n
        ? `<span class="pdist-seg ${cls}" style="flex:${n} 1 0" title="${rot}: ${n}"></span>`
        : '';
    const largura = Math.max(escala * 100, 3);
    return `<span class="pdist-trilho" role="img" aria-label="${r.atrasado} atrasadas, ${r.prazo} no prazo, ${r.cumprido ? r.cumprido + ' cumpridas, ' : ''}${r.sem} sem meta">
        <span class="pdist-barra" style="width:${largura}%">${seg(r.atrasado, 'is-atrasado', 'Meta atrasada')}${seg(r.prazo, 'is-prazo', 'No prazo')}${seg(r.cumprido, 'is-cumprido', 'Meta cumprida')}${seg(r.sem, 'is-sem', 'Sem meta')}</span>
    </span>`;
}

// Células numéricas comuns a distrito e fiscal.
function _celulasNumerosHTML(r, total) {
    const share = total ? Math.round((r.total / total) * 1000) / 10 : 0;
    return `
        <span class="pdist-num"><strong>${r.total}</strong><small>${String(share).replace('.', ',')}%</small></span>
        <span class="pdist-num pdist-atraso ${r.atrasado ? _nivelAtraso(r.pctAtraso) : 'is-zero'}"><strong>${r.atrasado}</strong><small>${r.pctAtraso}%</small></span>
        <span class="pdist-num pdist-onde" title="Com a GECOPE · Com a Fiscalização"><span class="pdist-onde-g">${r.gecope}</span><span class="pdist-onde-sep">·</span><span class="pdist-onde-f">${r.fiscalizacao}</span></span>
        <span class="pdist-num pdist-idade ${_faixaDias(r.maisAntigo)}">${r.maisAntigo === null ? '—' : `<strong>${r.maisAntigo}</strong><small>dias</small>`}</span>`;
}

const ORDENS_DISTRIBUICAO = [
    { chave: 'total', rotulo: 'Processos', valor: r => r.total },
    { chave: 'atrasado', rotulo: 'Metas atrasadas', valor: r => r.atrasado },
    { chave: 'pct', rotulo: '% de atraso', valor: r => r.pctAtraso },
    { chave: 'antigo', rotulo: 'Mais antigo', valor: r => r.maisAntigo ?? -1 }
];

// Faixa de indicadores do topo.
function _indicadoresDistribuicaoHTML(r, nDistritos, nFiscais, antigoOnde) {
    const pct = n => r.total ? Math.round((n / r.total) * 100) : 0;
    const pGecope = pct(r.gecope);
    return `<div class="pdist-kpis">
        <div class="pdist-kpi">
            <span class="pdist-kpi-rot">Processos</span>
            <span class="pdist-kpi-val">${r.total}</span>
            <span class="pdist-kpi-sub">${nDistritos} distrito${nDistritos === 1 ? '' : 's'} · ${nFiscais} fisca${nFiscais === 1 ? 'l' : 'is'}</span>
        </div>
        <div class="pdist-kpi${r.atrasado ? ' is-atrasado' : ''}">
            <span class="pdist-kpi-rot"><i class="bi bi-alarm" aria-hidden="true"></i>Metas atrasadas</span>
            <span class="pdist-kpi-val">${r.atrasado}<small>${pct(r.atrasado)}%</small></span>
            <span class="pdist-kpi-sub">dos processos do recorte</span>
        </div>
        <div class="pdist-kpi is-prazo">
            <span class="pdist-kpi-rot"><i class="bi bi-calendar-check" aria-hidden="true"></i>No prazo</span>
            <span class="pdist-kpi-val">${r.prazo}<small>${pct(r.prazo)}%</small></span>
            <span class="pdist-kpi-sub">${r.cumprido ? `${r.cumprido} cumprida${r.cumprido === 1 ? '' : 's'} · ` : ''}${r.sem} sem meta definida</span>
        </div>
        <div class="pdist-kpi pdist-kpi-onde-box">
            <span class="pdist-kpi-rot"><i class="bi bi-signpost-split" aria-hidden="true"></i>Onde estão</span>
            <span class="pdist-kpi-onde">
                <span><span class="pdist-kpi-val pdist-onde-g">${r.gecope}</span><span class="pdist-kpi-sub">GECOPE</span></span>
                <span><span class="pdist-kpi-val pdist-onde-f">${r.fiscalizacao}</span><span class="pdist-kpi-sub">Fiscalização</span></span>
            </span>
            <span class="pdist-kpi-split" aria-hidden="true"><span style="width:${pGecope}%"></span></span>
        </div>
        <div class="pdist-kpi pdist-idade ${_faixaDias(r.maisAntigo)}">
            <span class="pdist-kpi-rot"><i class="bi bi-hourglass-bottom" aria-hidden="true"></i>Mais antigo</span>
            <span class="pdist-kpi-val">${r.maisAntigo === null ? '—' : `${r.maisAntigo}<small>dias</small>`}</span>
            <span class="pdist-kpi-sub">${escapeHTML(antigoOnde ? antigoOnde.processo : '—')}</span>
            ${antigoOnde ? `<span class="pdist-kpi-sub">${escapeHTML(antigoOnde.distrito)}</span>` : ''}
        </div>
    </div>`;
}

// Tabela de distritos (cada um expande para os fiscais).
// `linhas` = processos já filtrados; `total` > 0 (o chamador trata o vazio antes).
function _secaoDistritoComFiscais(linhas, total, ordem, SEM_DISTRITO, SEM_FISCAL) {
    const chaveDistrito = d => String(d.distritoOperacional || '').trim() || SEM_DISTRITO;
    const chaveFiscal = d => String(d.fiscal || '').trim() || SEM_FISCAL;
    const ordemDef = ORDENS_DISTRIBUICAO.find(o => o.chave === ordem) || ORDENS_DISTRIBUICAO[0];
    const ordenar = lista => lista.sort((a, b) => (ordemDef.valor(b.r) - ordemDef.valor(a.r)) || (b.r.total - a.r.total) || a.nome.localeCompare(b.nome, 'pt-BR'));

    const distritos = ordenar(_classificarBreakdown(linhas, chaveDistrito, SEM_DISTRITO).map(([nome]) => {
        const doDistrito = linhas.filter(d => chaveDistrito(d) === nome);
        const fiscais = ordenar(_classificarBreakdown(doDistrito, chaveFiscal, SEM_FISCAL).map(([fn]) => ({
            nome: fn, r: _resumoDistribuicao(doDistrito.filter(d => chaveFiscal(d) === fn))
        })));
        return { nome, r: _resumoDistribuicao(doDistrito), fiscais };
    }));
    const maior = Math.max(...distritos.map(x => x.r.total), 1);

    const linhasHTML = distritos.map((dist, i) => {
        const nReais = dist.fiscais.filter(f => f.nome !== SEM_FISCAL).length;
        const temSem = dist.fiscais.some(f => f.nome === SEM_FISCAL);
        const rotFiscais = `${nReais} ${nReais === 1 ? 'fiscal' : 'fiscais'}${temSem ? ' + sem fiscal' : ''}`;
        const panelId = `kpiBreakdownDistrito-${i}`;
        const fiscaisHTML = dist.fiscais.map(f => `
            <div class="pdist-linha is-fiscal">
                <span></span>
                <div class="pdist-nome"><span class="pdist-nome-txt${f.nome === SEM_FISCAL ? ' is-vazio' : ''}">${escapeHTML(f.nome)}</span></div>
                ${_barraMetaHTML(f.r, f.r.total / maior)}
                ${_celulasNumerosHTML(f.r, total)}
            </div>`).join('');
        return `<div class="pdist-grupo">
            <button type="button" class="pdist-linha is-distrito" aria-expanded="false" aria-controls="${panelId}"
                onclick="_toggleDistritoBreakdown(this,'${panelId}')">
                <i class="bi bi-chevron-right pdist-chev" aria-hidden="true"></i>
                <span class="pdist-nome">
                    <span class="pdist-nome-txt">${escapeHTML(dist.nome)}</span>
                    <span class="pdist-nome-sub">${rotFiscais}</span>
                </span>
                ${_barraMetaHTML(dist.r, dist.r.total / maior)}
                ${_celulasNumerosHTML(dist.r, total)}
            </button>
            <div id="${panelId}" class="pdist-fiscais" hidden>${fiscaisHTML || '<div class="pdist-vazio">Sem fiscais informados.</div>'}</div>
        </div>`;
    }).join('');

    const botoesOrdem = ORDENS_DISTRIBUICAO.map(o =>
        `<button type="button" class="pdist-ord${o.chave === ordemDef.chave ? ' ativo' : ''}" aria-pressed="${o.chave === ordemDef.chave}" onclick="_ordenarDistribuicao('${o.chave}')">${o.rotulo}</button>`
    ).join('');

    return `<section class="pdist-tabela">
        <header class="pdist-tabela-cab">
            <div>
                <h6 class="pdist-titulo">Por Distrito Operacional</h6>
                <div class="pdist-legenda" aria-hidden="true">
                    <span><i class="is-atrasado"></i>Meta atrasada</span><span><i class="is-prazo"></i>No prazo</span>${linhas.some(d => getMetaSt(d) === 'Cumprido') ? '<span><i class="is-cumprido"></i>Meta cumprida</span>' : ''}<span><i class="is-sem"></i>Sem meta</span>
                </div>
            </div>
            <div class="pdist-ferramentas">
                <span class="pdist-ord-rot">Ordenar por</span>${botoesOrdem}
                <button type="button" class="pdist-expandir" onclick="_expandirTodosDistritos(this)">Expandir todos</button>
            </div>
        </header>
        <div class="pdist-linha is-cab" aria-hidden="true">
            <span></span><span>Distrito / fiscal</span><span>Situação da meta</span>
            <span class="pdist-num">Processos</span><span class="pdist-num">Atrasadas</span>
            <span class="pdist-num" title="Com a GECOPE · Com a Fiscalização">GECOPE · Fisc.</span><span class="pdist-num">Mais antigo</span>
        </div>
        ${linhasHTML}
        <p class="pdist-nota"><i class="bi bi-info-circle" aria-hidden="true"></i>Distrito e fiscal seguem quem respondeu pelo processo (troca de fiscal) e podem diferir do que aparece na linha do processo na lista. A largura das barras usa a mesma escala em todas as linhas.</p>
    </section>`;
}

// Expande/recolhe os fiscais de um distrito no modal de drill-down.
function _toggleDistritoBreakdown(btn, panelId, abrir) {
    const panel = document.getElementById(panelId);
    if (!panel) return;
    const vaiAbrir = abrir === undefined ? panel.hidden : abrir;
    panel.hidden = !vaiAbrir;
    btn.setAttribute('aria-expanded', String(vaiAbrir));
}
window._toggleDistritoBreakdown = _toggleDistritoBreakdown;

// "Expandir todos" / "Recolher todos".
function _expandirTodosDistritos(botao) {
    const conteudo = document.getElementById('kpiBreakdownConteudo');
    if (!conteudo) return;
    const toggles = [...conteudo.querySelectorAll('.pdist-linha.is-distrito')];
    const abrir = toggles.some(b => b.getAttribute('aria-expanded') !== 'true');
    toggles.forEach(b => _toggleDistritoBreakdown(b, b.getAttribute('aria-controls'), abrir));
    if (botao) botao.textContent = abrir ? 'Recolher todos' : 'Expandir todos';
}
window._expandirTodosDistritos = _expandirTodosDistritos;

// Troca a ordenação da tabela sem perder os distritos abertos.
function _ordenarDistribuicao(chave) {
    if (!_breakdownState) return;
    const conteudo = document.getElementById('kpiBreakdownConteudo');
    const abertos = new Set([...(conteudo ? conteudo.querySelectorAll('.pdist-linha.is-distrito[aria-expanded="true"] .pdist-nome-txt') : [])].map(el => el.textContent));
    _breakdownState.ordem = chave;
    _renderBreakdownConteudo();
    if (!conteudo) return;
    conteudo.querySelectorAll('.pdist-linha.is-distrito').forEach(b => {
        const nome = b.querySelector('.pdist-nome-txt');
        if (nome && abertos.has(nome.textContent)) _toggleDistritoBreakdown(b, b.getAttribute('aria-controls'), true);
    });
    const alvo = conteudo.querySelector('.pdist-ord.ativo');
    if (alvo) alvo.focus();
}
window._ordenarDistribuicao = _ordenarDistribuicao;

// Estado do modal de drill-down entre re-renders (troca do filtro de status de
// meta sem reabrir o modal): linhas já recortadas por status + faixas de meta
// selecionadas nos chips (Set vazio = "Todas").
let _breakdownState = null;

// Chips de filtro por status de meta no topo do modal. Contagens fixas sobre o
// conjunto recortado por status (linhasBase), para o usuário saber o que cada
// chip rende independentemente do que já está selecionado. Quando há algum
// recorte ativo, sinaliza à direita quantos processos "Sem meta" ficam de fora
// (não têm chip próprio), para o total menor da rosca não confundir.
function _chipsMetaBreakdown(metas, linhasBase) {
    const cont = { 'Atrasado': 0, 'No prazo': 0, 'Sem meta': 0 };
    linhasBase.forEach(d => { const m = getMetaSt(d); if (cont[m] !== undefined) cont[m]++; });

    const chip = (valor, rotulo, extraCls) => {
        const ativo = metas.has(valor);
        return `<button type="button" class="kpi-meta-chip${extraCls ? ' ' + extraCls : ''}${ativo ? ' ativo' : ''}"
            data-meta="${escapeHTML(valor)}" aria-pressed="${ativo}" onclick="_toggleBreakdownMetaFiltro('${valor}')">${escapeHTML(rotulo)}<span class="kpi-meta-chip-n">${cont[valor]}</span></button>`;
    };
    const todasAtivo = metas.size === 0;
    const notaOcultos = (!todasAtivo && cont['Sem meta'] > 0)
        ? `<span style="color:var(--text-muted);font-size:0.75rem;">${cont['Sem meta']} sem meta (fora deste filtro)</span>`
        : '';
    return `<div class="d-flex flex-wrap align-items-center gap-2 mb-3" style="font-size:0.8rem;"
        role="group" aria-label="Filtrar por status da meta">
        <span style="color:var(--text-muted);">Status da meta:</span>
        <button type="button" class="kpi-meta-chip${todasAtivo ? ' ativo' : ''}" data-meta="Todas" aria-pressed="${todasAtivo}" onclick="_toggleBreakdownMetaFiltro('')">Todas<span class="kpi-meta-chip-n">${linhasBase.length}</span></button>
        ${chip('Atrasado', 'Atrasado', 'chip-atrasado')}
        ${chip('No prazo', 'No prazo', 'chip-prazo')}
        ${notaOcultos}
    </div>`;
}

// (Re)monta o corpo do modal de drill-down a partir de `_breakdownState`,
// aplicando o filtro de status de meta atual. Chamada na abertura e a cada
// clique nos chips.
function _renderBreakdownConteudo() {
    if (!_breakdownState) return;
    const { linhasBase, metas } = _breakdownState;
    const conteudo = document.getElementById('kpiBreakdownConteudo');

    if (linhasBase.length === 0) {
        conteudo.innerHTML = `<div class="text-center text-muted py-4"><i class="bi bi-inbox fs-2 d-block mb-2"></i>Nenhum processo neste status.</div>`;
        return;
    }

    // Set vazio = "Todas" (nenhum recorte por meta).
    const linhas = metas.size === 0 ? linhasBase : linhasBase.filter(d => metas.has(getMetaSt(d)));
    const total = linhas.length;
    const chipsHTML = _chipsMetaBreakdown(metas, linhasBase);

    if (total === 0) {
        conteudo.innerHTML = chipsHTML
            + `<div class="text-center text-muted py-4"><i class="bi bi-inbox fs-2 d-block mb-2"></i>Nenhum processo com esse filtro de meta.</div>`;
        return;
    }

    const SEM_FISCAL = "Não informado";
    const SEM_DISTRITO = "Sem distrito operacional";
    const porDistrito = _classificarBreakdown(linhas, d => d.distritoOperacional, SEM_DISTRITO);
    const nDistritos = porDistrito.filter(([n]) => n !== SEM_DISTRITO).length;
    const nFiscais = new Set(linhas.map(d => String(d.fiscal || '').trim()).filter(f => f && f !== SEM_FISCAL)).size;
    const resumo = _resumoDistribuicao(linhas);
    // Onde está o processo mais antigo (distrito), para o indicador do topo.
    const maisAntigo = linhas.reduce((acc, d) => {
        const dias = _diasDesdeData(d.dataAbertura);
        return (dias !== null && (!acc || dias > acc.dias)) ? { dias, d } : acc;
    }, null);
    const antigoOnde = maisAntigo ? { processo: maisAntigo.d.processo || '—', distrito: String(maisAntigo.d.distritoOperacional || SEM_DISTRITO) } : null;

    // Fila sem nada em tramitação (ex.: Aprovados): esconde "Onde estão", que ali não diz nada.
    const semOnde = resumo.gecope + resumo.fiscalizacao === 0;
    conteudo.innerHTML = `<div class="pdist${semOnde ? ' sem-onde' : ''}">`
        + chipsHTML
        + _indicadoresDistribuicaoHTML(resumo, nDistritos, nFiscais, antigoOnde)
        + _secaoDistritoComFiscais(linhas, total, _breakdownState.ordem || 'total', SEM_DISTRITO, SEM_FISCAL)
        + `</div>`;
}

// Liga/desliga uma faixa de meta nos chips do modal. `valor` vazio = "Todas"
// (limpa o recorte). "Atrasado" e "No prazo" são independentes (dá pra ver as
// duas juntas, ou só uma). Sem nenhuma marcada, volta a "Todas".
function _toggleBreakdownMetaFiltro(valor) {
    if (!_breakdownState) return;
    const metas = _breakdownState.metas;
    if (valor === '') metas.clear();
    else if (metas.has(valor)) metas.delete(valor);
    else metas.add(valor);
    _renderBreakdownConteudo();
    // O innerHTML foi reconstruído, então o chip clicado foi recriado — devolve o
    // foco ao equivalente para não jogar o teclado pro topo do documento.
    const conteudo = document.getElementById('kpiBreakdownConteudo');
    const alvo = conteudo && conteudo.querySelector(`.kpi-meta-chip[data-meta="${valor === '' ? 'Todas' : valor}"]`);
    if (alvo) alvo.focus();
}
window._toggleBreakdownMetaFiltro = _toggleBreakdownMetaFiltro;

// Abre o modal de drill-down ao clicar num dos cards de KPI da aba Processos.
// Abre enxuto: só a quebra por Distrito Operacional (replanilhamentos), com
// TODOS os processos do status. Cada distrito expande, ao clique, para mostrar
// os fiscais daquele distrito. Os chips no topo permitem recortar por status de
// meta (Atrasado / No prazo) sem fechar o modal.
// `statusFiltro`: null = todas as linhas visíveis; string = um status; array =
// vários status (ex.: card "Processos Fiscalização" = ANÁLISE + REANÁLISE FISCAL).
//
// E7 (fonte única com o painel de desempenho dos fiscais, 2026-09-18): o CONJUNTO
// de linhas continua sendo o que a tela já filtrou (busca, aba, meta, prioritário —
// `window.currentVisibleRows`, "Filtrado na tela" no card) — isso não muda. O que
// muda é DE ONDE vem o distrito e o fiscal de cada linha: antes liam direto
// `processos.distrito_operacional`/`processos.fiscal` (o fiscal ATUAL, mesmo que já
// tenha passado o processo pra outra pessoa); agora vêm de
// `vw_painel_desempenho_fiscais` — mesma fonte do painel do mapa, mesma definição de
// "quem responde pelo processo" (troca de fiscal) e de distrito da obra (com fallback
// pra contratos_edificacao). Sem isso, as duas telas podiam contar pessoas diferentes
// pro mesmo processo. A view é restrita a admin/gerente (RLS fail-closed) — quem não
// tem acesso recebe zero linhas da consulta, tratado abaixo; o clique nem chega a
// disparar essa consulta pra quem já sabemos ser fiscal (ver `.fiscal-no-breakdown`
// em core/auth.js e index.html — a interface não oferece o que o banco vai negar).
// Id da chamada em voo — incrementado a cada clique. Um clique mais recente (no
// mesmo card ou noutro) invalida a resposta de qualquer chamada anterior que ainda
// não tenha voltado: sem isso, uma resposta mais lenta podia sobrescrever o
// conteúdo com os dados de OUTRO card depois que o título já tinha mudado pro card
// novo — título e corpo do modal dessincronizados (achado do rev-aderencia, E7).
let _breakdownReqId = 0;
async function abrirBreakdownFiscal(statusFiltro, titulo, iconClass) {
    const meuReqId = ++_breakdownReqId;
    const todasLinhas = window.currentVisibleRows || [];
    const alvos = statusFiltro == null ? null
        : (Array.isArray(statusFiltro) ? statusFiltro : [statusFiltro]).map(s => String(s).toUpperCase());
    const linhasFiltro = alvos
        ? todasLinhas.filter(d => alvos.includes((d.status || "").toUpperCase()))
        : todasLinhas;

    const titleEl = document.getElementById('kpiBreakdownTitulo');
    titleEl.innerHTML = `<i class="bi ${iconClass || 'bi-pie-chart'} me-2"></i>${escapeHTML(titulo)}`;

    const modalEl = document.getElementById('modalKpiBreakdown');
    // O HTML deste projeto tem divs não fechadas em vários trechos, o que faz
    // modais definidos mais abaixo no arquivo herdarem um ancestral errado
    // (às vezes um outro .modal com display:none, colapsando para 0x0). O
    // mesmo padrão de correção já é usado em outros modais do sistema.
    if (modalEl.parentElement !== document.body) document.body.appendChild(modalEl);
    const conteudo = document.getElementById('kpiBreakdownConteudo');
    // A consulta à view é de rede — o modal abre já mostrando que está carregando
    // em vez de ficar mudo até a resposta chegar.
    conteudo.innerHTML = `<div class="text-center text-muted py-4"><i class="bi bi-hourglass-split fs-2 d-block mb-2"></i>Carregando…</div>`;
    new bootstrap.Modal(modalEl).show();

    if (linhasFiltro.length === 0) {
        _breakdownState = { linhasBase: linhasFiltro, metas: new Set() };
        _renderBreakdownConteudo();
        return;
    }

    const ids = linhasFiltro.map(d => d.id).filter(id => id != null);

    // Sem o try/catch, uma falha de rede deixava o modal parado em "Carregando…" para
    // sempre. Agora a exceção vira a mesma mensagem de erro do caminho `{ error }`.
    // — 22/09/2026
    let data = null, error = null;
    try {
        const res = await sbClient
            .from('vw_painel_desempenho_fiscais')
            .select('id, obra_distrito_operacional, fiscal_nome')
            .in('id', ids);
        data = res.data;
        error = res.error;
    } catch (e) {
        error = { message: (e && e.message) ? e.message : String(e) };
    }

    if (meuReqId !== _breakdownReqId) return; // outro clique já assumiu a tela — descarta esta resposta

    if (error) {
        console.error('[abrirBreakdownFiscal] erro ao consultar vw_painel_desempenho_fiscais:', error.message);
        conteudo.innerHTML = `<div class="text-center text-muted py-4"><i class="bi bi-exclamation-triangle fs-2 d-block mb-2"></i>Não foi possível carregar o distrito/fiscal agora. Tente de novo em alguns instantes.</div>`;
        return;
    }

    if (data.length === 0) {
        // RLS fail-closed avalia o papel pra CONSULTA INTEIRA (meu_papel() no WHERE),
        // nunca linha a linha — então zero linhas quase sempre é "sem acesso". Mas há
        // uma segunda forma de bater zero, sem ser permissão: a tela filtra exclusão
        // só por texto de status, a view filtra por `excluido_por` (colunas
        // diferentes, cabeçalho do sql/create_vw_painel_desempenho_fiscais.sql admite
        // legado onde discordam) — um recorte de status que calhe de conter só
        // processos nesse legado bateria zero mesmo pra quem tem acesso pleno
        // (achado do rev-correcao). Uma sonda sem filtro de id decide: se a view
        // devolve QUALQUER linha pra este usuário, ele tem acesso — só estes ids
        // específicos não bateram, e o motivo é dado, não permissão.
        // Mesmo motivo do try/catch acima: exceção de rede deixaria o modal em "Carregando…".
        let sonda = null, erroSonda = null;
        try {
            const res = await sbClient
                .from('vw_painel_desempenho_fiscais')
                .select('id')
                .limit(1);
            sonda = res.data;
            erroSonda = res.error;
        } catch (e) {
            erroSonda = { message: (e && e.message) ? e.message : String(e) };
        }
        if (meuReqId !== _breakdownReqId) return;

        if (erroSonda) {
            // Falha de rede na sonda não é a mesma coisa que "sem acesso" — não
            // confunde as duas (observação do rev-correcao na revisão da E7).
            console.error('[abrirBreakdownFiscal] erro na sonda de acesso a vw_painel_desempenho_fiscais:', erroSonda.message);
            conteudo.innerHTML = `<div class="text-center text-muted py-4"><i class="bi bi-exclamation-triangle fs-2 d-block mb-2"></i>Não foi possível carregar o distrito/fiscal agora. Tente de novo em alguns instantes.</div>`;
            return;
        }
        if (sonda && sonda.length > 0) {
            // Tem acesso — marca como não confirmado em vez de fingir que são
            // "Não informado" (que soaria como dado real de que não há fiscal/
            // distrito) ou de reaparecer com o valor antigo da tabela em silêncio.
            _breakdownState = {
                linhasBase: linhasFiltro.map(d => ({ ...d, distritoOperacional: "Distrito não confirmado", fiscal: "Fiscal não confirmado" })),
                metas: new Set()
            };
            _renderBreakdownConteudo();
            return;
        }
        conteudo.innerHTML = `<div class="text-center text-muted py-4"><i class="bi bi-lock fs-2 d-block mb-2"></i>Você não tem acesso a esta visão por distrito/fiscal.</div>`;
        return;
    }

    const porId = new Map(data.map(r => [r.id, r]));
    const linhas = linhasFiltro.map(d => {
        const v = porId.get(d.id);
        if (!v) {
            // Mesmo descompasso de exclusão do bloco acima, agora só pra ALGUNS ids
            // do recorte, não todos. Marca como não confirmado em vez de manter o
            // valor antigo (processos.distrito_operacional/processos.fiscal) —
            // misturar fonte antiga e fonte nova na mesma lista, em silêncio, é
            // exatamente o problema que a E7 existe pra evitar (achado do
            // rev-correcao). Vira um grupo próprio, contável, na quebra.
            return { ...d, distritoOperacional: "Distrito não confirmado", fiscal: "Fiscal não confirmado" };
        }
        // A view usa '(sem fiscal)' como sentinela de "sem ninguém respondendo" —
        // diferente do sentinela local ("Não informado") que _classificarBreakdown
        // já usa pra agrupar a barra "sem fiscal" do resto da tela. Sem esta troca,
        // "(sem fiscal)" virava um nome de pessoa a mais na lista, em vez de cair
        // no mesmo grupo "Não informado" dos demais.
        const fiscalNome = (v.fiscal_nome && v.fiscal_nome !== '(sem fiscal)') ? v.fiscal_nome : "Não informado";
        return { ...d, distritoOperacional: v.obra_distrito_operacional || null, fiscal: fiscalNome };
    });

    _breakdownState = { linhasBase: linhas, metas: new Set() };
    _renderBreakdownConteudo();
}
window.abrirBreakdownFiscal = abrirBreakdownFiscal;

function updateReuniaoFilters(rows) { mtBase = rows; updateReuniao(); }

// Principais com a linha de apensos aberta (id). Sobrevive aos re-renders da lista.
const _apensosAbertos = new Set();
function alternarApensosLista(btn) {
    const id = btn && btn.dataset.principal;
    if (!id || !mt.body) return;
    const caixa = mt.body.querySelector(`.pcard-apensos[data-apensos-de="${CSS.escape(id)}"]`);
    if (!caixa) return;
    const abrir = caixa.hidden;
    caixa.hidden = !abrir;
    const principal = btn.closest('.tr-processo-row');
    if (principal) principal.classList.toggle('tem-apensos-abertos', abrir);
    btn.setAttribute('aria-expanded', String(abrir));
    if (abrir) _apensosAbertos.add(id); else _apensosAbertos.delete(id);
}

// Grupos de status da lista "Em tramitação" que começam recolhidos: só o cabeçalho aparece,
// e um clique na barra mostra/oculta os processos. Os rótulos são os de formatStatusDisplay().
const GRUPOS_STATUS_RECOLHIVEIS = new Set(['ANÁLISE FISCAL', 'REANÁLISE FISCAL']);
// Grupos recolhíveis que o usuário abriu. Sobrevive aos re-renders da lista (não ao recarregar a página).
const _gruposStatusAbertos = new Set();
// `el` é qualquer controle com data-grupo (barra do grupo ou botão do cartão do painel
// da Fiscalização). Todos os controles do mesmo grupo andam juntos — com ordenação
// personalizada o mesmo status pode até gerar mais de uma barra.
function alternarGrupoStatus(el) {
    const grupo = el && el.dataset.grupo;
    if (!grupo || !mt.body) return;
    const sel = CSS.escape(grupo);
    // Lê o estado da tela (e não só do Set): com busca ativa o grupo vem aberto sem estar no Set.
    const cont = el.closest('[data-grupo-toggle]');
    const abrir = cont ? cont.classList.contains('is-recolhido') : !_gruposStatusAbertos.has(grupo);
    mt.body.querySelectorAll(`[data-grupo-toggle="${sel}"]`).forEach(c => {
        c.classList.toggle('is-recolhido', !abrir);
        c.querySelectorAll('[data-grupo]').forEach(b => b.setAttribute('aria-expanded', String(abrir)));
        if (c.matches('[data-grupo]')) c.setAttribute('aria-expanded', String(abrir));
    });
    const linhas = mt.body.querySelectorAll(`[data-grupo-status="${sel}"]`);
    linhas.forEach(tr => tr.classList.toggle('grupo-status-oculto', !abrir));
    if (abrir) _gruposStatusAbertos.add(grupo); else _gruposStatusAbertos.delete(grupo);
    atualizarRodapeProcessos();
    // Ao abrir, traz o começo da lista para a tela se ela ficou abaixo da dobra.
    if (abrir && linhas[0]) linhas[0].scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}
window.alternarGrupoStatus = alternarGrupoStatus;

// Faixas de tempo (dias desde a abertura): cor da idade nos cartões, do verde ao vermelho.
const FX_FAIXAS_DIAS = [
    { ate: 30, rotulo: 'até 30 d', cls: 'f1' },
    { ate: 90, rotulo: '31–90 d', cls: 'f2' },
    { ate: 180, rotulo: '91–180 d', cls: 'f3' },
    { ate: Infinity, rotulo: '+180 d', cls: 'f4' },
];
// Rodapé da lista: deixa claro quantos processos estão dentro de grupos recolhidos, para o
// "Exibindo N" não sugerir que todos estão à vista. Conta pelo DOM (só processos principais).
function atualizarRodapeProcessos() {
    const nota = document.getElementById('meetingFooterNote');
    if (!nota || !mt.body) return;
    const total = mt.body.querySelectorAll('.tr-processo-row').length;
    const ocultos = mt.body.querySelectorAll('.tr-processo-row.grupo-status-oculto').length;
    const pl = n => `${n} processo${n === 1 ? '' : 's'}`;
    nota.textContent = ocultos > 0
        ? `Exibindo ${total - ocultos} de ${total} · ${ocultos} em grupos recolhidos`
        : `Exibindo ${pl(total)}`;
}

function updateReuniao() {
    if (window.isResettingFilters) return; // Evita loop de re-render ao resetar filtros
    if (!mt.body) return;
    _renderReuniaoEmAndamento = true;
    try {
        _updateReuniaoInterno();
    } finally {
        _renderReuniaoEmAndamento = false;
    }
}

function _updateReuniaoInterno() {
    const uRole = (sessionStorage.getItem('sop_role') || "").toLowerCase();

    // Prioriza sop_fiscal_name (derivado do email) sobre sop_user_name
    let uName = (sessionStorage.getItem('sop_fiscal_name') || sessionStorage.getItem('sop_user_name') || "").toUpperCase().trim();

    // `fs` só é usado dentro do if logo abaixo — construir e ordenar a lista de fiscais a
    // cada render, para descartá-la na maioria das vezes, era trabalho puro. — 22/09/2026
    if (mt.distrito && mt.distrito.options.length === 0 && mtBase.length) fillSelect(mt.distrito, entidadesDoFiltro('distritoOperacional', mtBase));
    // Com Distrito filtrado a lista de fiscais é um recorte de propósito (pode ter 1 só): não refazer.
    const distritoTodos = !mt.distrito || _selecaoMultiProcessos(mt.distrito).todas || mt.distrito.options.length === 0;
    if (distritoTodos && mt.fiscal.options.length <= 1) {
        const fs = Array.from(new Set(mtBase.map(d => d.fiscal).filter(Boolean))).sort((a, b) => a.localeCompare(b, 'pt-BR'));
        fillSelect(mt.fiscal, fs);
    }
    // Contratante e Contratada normalmente são preenchidas por fillCommonStatusFilters(); isto
    // só cobre o render que chegue antes dela.
    if (mt.contratante && mt.contratante.options.length === 0 && mtBase.length) fillSelect(mt.contratante, entidadesDoFiltro('contratante', mtBase));
    if (mt.contratada && mt.contratada.options.length === 0 && mtBase.length) fillSelect(mt.contratada, entidadesDoFiltro('contratada', mtBase));
    let rows = mtBase.slice();

    // Fase 5: Fiscal com a autorização especial "processos_ver_todos" concedida
    // pelo Admin pula o recorte por vínculo — vê todos os processos e o filtro
    // por fiscal aparece pra ele, igual admin/gerente/externo (cai no `else`).
    const fiscalRestrito = uRole === 'fiscal'
        && !(typeof temAutorizacao === 'function' && temAutorizacao('processos_ver_todos'));

    if (fiscalRestrito) {
        // Plano de permissões por papel (Fase 3): prioriza o vínculo por matrícula
        // (processos.fiscal_matricula <-> app_users.matricula), mais confiável que
        // comparar nome — mas só quando os DOIS lados têm matrícula preenchida.
        // Nem todo processo tem fiscal_matricula gravado ainda (achado do usuário
        // ao aprovar esta troca): quando falta de um dos lados, cai de volta pro
        // casamento por nome de sempre, pra não esconder processos de quem só
        // tem o vínculo antigo (por nome).
        // Revisão 22/09/2026 — a matrícula NORMALIZADA (`normalizarMatriculaFiscal`, que
        // descarta ponto/hífen/barra/espaço) é a única chave de decisão. Antes, este filtro
        // usava `.trim().toUpperCase()` cru, uma terceira normalização diferente da do resto
        // do arquivo, e um casamento por nome nos dois sentidos que sobrava: um fiscal
        // "ANA SOUSA LIMA" enxergava tudo que era de "ANA SOUSA". O sentido reverso saiu.
        //
        // IMPORTANTE: este filtro NÃO é a fronteira de segurança — quem decide é a política
        // `processos_select` no banco, que só entrega ao fiscal as linhas com a matrícula
        // dele ou sem matrícula nenhuma. Aqui é só apresentação. Por isso, quando o vínculo
        // é reconhecido por um caminho que não a matrícula, o processo APARECE com aviso, em
        // vez de sumir calado — sumir sem avisar foi o defeito que motivou esta correção.
        const uMatriculaRaw = (sessionStorage.getItem('sop_matricula') || '').trim();
        const uMatricula = normalizarMatriculaFiscal(uMatriculaRaw);
        const nameParts = uName.trim().split(/[\s\.\-]+/).filter(p => p.length > 0);
        const nomeBateCom = (nomeDoProcesso) => nomeDoProcesso
            && (nomeDoProcesso === uName || nameParts.every(part => nomeDoProcesso.includes(part)));

        rows = rows.filter(d => {
            const dFiscal = (d.fiscal || "").toUpperCase().trim();
            const dFiscalNormalizado = dFiscal.replace(/[\.\-]+/g, ' ').trim();
            const dMatricula = normalizarMatriculaFiscal(d.fiscalMatricula);

            // Limpa a marca da rodada anterior — este filtro roda a cada re-render.
            d.vinculoFiscalAviso = null;

            if (uMatricula && dMatricula) {
                if (dMatricula === uMatricula) return true;
                // Matrícula não confere. Se o nome confere, o cadastro está dessincronizado
                // e o processo é mesmo deste fiscal: mostra e explica, não esconde.
                if (nomeBateCom(dFiscalNormalizado)) {
                    d.vinculoFiscalAviso = `A matrícula gravada neste processo (${d.fiscalMatricula}) não confere com a sua (${uMatriculaRaw}). `
                        + `O vínculo foi reconhecido pelo seu nome. Peça ao administrador para acertar o cadastro.`;
                    return true;
                }
                return false;
            }

            // Processo sem matrícula de fiscal gravada (legado). O vínculo só pode ser pelo
            // nome; sinaliza para que o cadastro seja completado.
            if (nomeBateCom(dFiscalNormalizado)) {
                d.vinculoFiscalAviso = 'Este processo não tem a matrícula do fiscal gravada; o vínculo foi reconhecido pelo nome. '
                    + 'Peça ao administrador para gravar a matrícula.';
                return true;
            }
            return false;
        });

        const comAviso = rows.filter(d => d.vinculoFiscalAviso).length;
        if (comAviso > 0) {
            console.warn(`[permissões] ${comAviso} processo(s) vinculados a você pelo nome, não pela matrícula. `
                + `Veja o aviso ⚠ ao lado do nome do fiscal em cada linha.`);
        }
        if (mt.fiscal && mt.fiscal.closest('.proc-toolbar-field')) {
            mt.fiscal.closest('.proc-toolbar-field').hidden = true;
        }
    } else {
        if (mt.fiscal && mt.fiscal.closest('.proc-toolbar-field')) {
            mt.fiscal.closest('.proc-toolbar-field').hidden = false;
        }
    }

    // Apensamento (decisão de 05/11/2026): o apenso sai da lista e, por consequência, das abas,
    // da faixa de números, das metas, da exportação e da quebra por fiscal (que leem
    // currentVisibleRows) — aparece dentro do principal (linhas .tr-apenso-row). Só some
    // quando o principal está na mesma base; senão (fiscal sem acesso ao principal) o apenso
    // ficaria invisível sem aviso, e continua como linha própria.
    const idsNaBase = new Set(rows.map(d => d.id));
    const apensosPorPrincipal = new Map();
    rows.forEach(d => {
        if (!d.apensadoA || !idsNaBase.has(d.apensadoA)) return;
        if (!apensosPorPrincipal.has(d.apensadoA)) apensosPorPrincipal.set(d.apensadoA, []);
        apensosPorPrincipal.get(d.apensadoA).push(d);
    });
    if (apensosPorPrincipal.size) rows = rows.filter(d => !(d.apensadoA && idsNaBase.has(d.apensadoA)));

    // Contagem das abas (com o recorte de perfil, sem os demais filtros) e filtro da aba.
    contarAbasProcessos(rows);
    // [PAGINAÇÃO] Filtro por Aba (Ativos vs Aprovados vs Arquivados)
    if (!window.currentProcessesTab) window.currentProcessesTab = 'ativos';

    // Com busca textual ativa, ignora a paginação por aba e busca em todas as páginas
    const isGlobalSearch = mt.search.value.trim().length > 0;

    if (!isGlobalSearch) {
        rows = rows.filter(d => {
            const st = (d.status || "").toUpperCase().trim();
            const isAprovado = st.includes("APROVADO") || st === "SEDUC";
            const isArquivado = st.includes("ARQUIVADO");

            if (window.currentProcessesTab === 'ativos') return !isAprovado && !isArquivado;
            if (window.currentProcessesTab === 'aprovados') {
                if (window.filtroSomenteAlertaDiligencia) return isAprovado && !!d.alerta_pre_diligencia;
                return isAprovado;
            }
            if (window.currentProcessesTab === 'arquivados') return isArquivado;
            return true;
        });
    }

    const f = getSelectedValues(mt.fiscal);
    const s = getSelectedValues(mt.status);
    const m = getSelectedValues(mt.meta);
    const priorFilt = getSelectedValues(mt.prioritario);
    const ctte = getSelectedValues(mt.contratante);
    const ctda = getSelectedValues(mt.contratada);
    const dis = mt.distrito ? getSelectedValues(mt.distrito) : [];
    const qRaw = mt.search.value.trim();

    const totalF = mt.fiscal.options.length;
    const totalS = mt.status.options.length;
    const totalM = mt.meta.options.length;
    const totalP = mt.prioritario.options.length;
    const totalCte = mt.contratante.options.length;
    const totalCda = mt.contratada.options.length;

    // Detecção robusta de "Tudo Selecionado"
    const allF = mt.fiscal.querySelectorAll('option:checked').length === totalF;
    const allS = mt.status.querySelectorAll('option:checked').length === totalS;
    const allM = mt.meta.querySelectorAll('option:checked').length === totalM;
    const allP = mt.prioritario.querySelectorAll('option:checked').length === totalP;
    const allCte = mt.contratante.querySelectorAll('option:checked').length === totalCte;
    const allCda = mt.contratada.querySelectorAll('option:checked').length === totalCda;
    const allDis = !mt.distrito || mt.distrito.querySelectorAll('option:checked').length === mt.distrito.options.length;

    // Aplica os filtros do painel. `comStatus=false` ignora o filtro de status: a faixa de
    // números (Todos / Com o fiscal / ...) precisa contar sem ele, senão filtrar por uma
    // situação zeraria as outras.
    const aplicarFiltros = (base, comStatus) => {
        let rows = base;
        if (dis.length > 0 && !allDis) {
            rows = rows.filter(d => dis.includes(rotuloEntidade('distritoOperacional', d.distritoOperacional)));
        }
        if (f.length > 0 && !allF) {
            rows = rows.filter(d => f.includes(d.fiscal || "Não informado"));
        }
        if (comStatus && s.length > 0 && !allS) {
            rows = rows.filter(d => s.includes(d.status || "Não informado"));
        }
        // Atalho "Prazo vencido" da faixa (Tratativas com a Fiscalização, tratativas.js).
        if (comStatus && _trtSoVencidos && window.GecopeTratativas) {
            rows = rows.filter(d => GecopeTratativas.ehVencido(d.id));
        }
        if (m.length > 0 && !allM) {
            rows = rows.filter(d => m.includes(getMetaSt(d)));
        }
        if (priorFilt.length > 0 && !allP) {
            rows = rows.filter(d => priorFilt.includes(isPrioritario(d) ? "Sim" : "Não"));
        }
        if (ctte.length > 0 && !allCte) {
            rows = rows.filter(d => ctte.includes(rotuloEntidade('contratante', d.contratante)));
        }
        if (ctda.length > 0 && !allCda) {
            rows = rows.filter(d => ctda.includes(rotuloEntidade('contratada', d.contratada)));
        }

        if (qRaw) {
            const normalizeText = (text) => (text || "").normalize('NFD').replace(/[\u0300-\u036f]/g, "").toLowerCase();
            const qNormalized = normalizeText(qRaw);
            const terms = qNormalized.split(/\s+/).filter(t => t.length > 0);
            const escapeRE = (str) => str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

            // Otimização: Compila os Regex UMA vez fora do loop
            const compiledTerms = terms.map(term => ({
                term: term,
                regex: new RegExp(`\\b${escapeRE(term)}`, 'i')
            }));

            rows = rows.filter(d => {
                const proc = (d.processo || "").toLowerCase();
                // Buscar o NUP de um apenso encontra o principal (onde ele está guardado).
                const procApensos = (apensosPorPrincipal.get(d.id) || []).map(a => (a.processo || "").toLowerCase()).join(" ");
                const contrat = normalizeText(d.contratante);
                const desc = normalizeText(d.descricao);
                const analistaNome = normalizeText(d.nomeAnalista);
                const fiscal = normalizeText(d.fiscal);
                const status = normalizeText(d.status);
                const contratada = normalizeText(d.contratada);

                return compiledTerms.every(({ term, regex }) => {
                    return proc.includes(term) ||
                        procApensos.includes(term) ||
                        regex.test(contratada) ||
                        regex.test(contrat) ||
                        regex.test(desc) ||
                        regex.test(analistaNome) ||
                        regex.test(fiscal) ||
                        regex.test(status);
                });
            });
        }
        return rows;
    };
    const rowsAntesDosFiltros = rows;
    rows = aplicarFiltros(rowsAntesDosFiltros, true);
    const rowsParaContagem = aplicarFiltros(rowsAntesDosFiltros, false);
    // Faixa de números (clicável): conta sem o filtro de status, para os números não sumirem
    // ao filtrar por uma das situações.
    const STATUS_FISCAL = ["ANÁLISE FISCAL", "DEVOLVIDO P/ REANÁLISE FISCAL"];
    const stDe = d => (d.status || "").toUpperCase();
    document.getElementById("card_proc_total").textContent = rowsParaContagem.length;
    const elGecope = document.getElementById("card_proc_gecope");
    if (elGecope) elGecope.textContent = rowsParaContagem.filter(d => ehStatusGecope(d.status)).length;
    document.getElementById("card_proc_andamento").textContent = rowsParaContagem.filter(d => STATUS_FISCAL.includes(stDe(d))).length;
    document.getElementById("card_proc_aprovados").textContent = rowsParaContagem.filter(d => stDe(d) === "ANÁLISE FISCAL").length;
    document.getElementById("card_proc_dias").textContent = rowsParaContagem.filter(d => stDe(d) === "DEVOLVIDO P/ REANÁLISE FISCAL").length;
    const btnTrtVencido = document.getElementById("proc-strip-trt-vencido");
    if (btnTrtVencido) {
        const nVenc = window.GecopeTratativas && GecopeTratativas.disponivel
            ? rowsParaContagem.filter(d => GecopeTratativas.ehVencido(d.id)).length : 0;
        document.getElementById("card_proc_trt_vencido").textContent = nVenc;
        // Some quando não há nenhum (e o atalho não está ligado), para não poluir a faixa.
        btnTrtVencido.hidden = nVenc === 0 && !_trtSoVencidos;
    }
    atualizarEstadoFiltrosProcessos();

    const btnExport = document.getElementById("btn-reuniao-export");
    if (btnExport) {
        btnExport.disabled = rows.length === 0;
        btnExport.title = rows.length === 0 ? "Nada para exportar" : "Exportar tudo do resultado filtrado para Excel";
    }
    window.currentVisibleRows = rows; // Armazena globalmente para exportação
    atualizarPulsoMesa(rows);

    // Barra "Ordenar" (no lugar do cabeçalho de colunas da antiga tabela). Mesmas chaves e
    // mesma regra de changeSort(): 1º clique crescente, 2º decrescente, 3º tira; vários se somam.
    const ORDENACOES_PROC = [['prioritario', 'Prioridade'], ['meta', 'Meta'], ['status', 'Situação'], ['abertura', 'Abertura'], ['analista', 'Analista'], ['processo', 'Nº do processo'], ['contratada', 'Contratada']];
    const ordenarEl = document.getElementById('proc-ordenar');
    if (ordenarEl) {
        const botoes = ORDENACOES_PROC.map(([k, rot]) => {
            const idx = currentSort.findIndex(o => o.col === k);
            const o = currentSort[idx];
            const seta = o ? `<i class="bi ${o.dir === 'asc' ? 'bi-arrow-up' : 'bi-arrow-down'}" aria-hidden="true"></i>${currentSort.length > 1 ? `<small>${idx + 1}</small>` : ''}` : '';
            const dica = o ? (o.dir === 'asc' ? 'Crescente. Clique para decrescente.' : 'Decrescente. Clique para tirar.') : 'Clique para ordenar';
            return `<button type="button" class="pmesa-ord${o ? ' is-ativa' : ''}" onclick="changeSort('${k}')" aria-pressed="${!!o}" title="${dica}">${rot}${seta}</button>`;
        }).join('');
        const dicaCombinar = currentSort.length === 1
            ? `<span class="pmesa-ord-padrao">Clique em outro critério para combinar</span>` : '';
        const fim = currentSort.length
            ? `${dicaCombinar}<button type="button" class="pmesa-ord-limpar" onclick="limparOrdenacaoProcessos()"><i class="bi bi-arrow-counterclockwise" aria-hidden="true"></i> Ordem padrão</button>`
            : `<span class="pmesa-ord-padrao">Padrão: por situação e data de abertura</span>`;
        const html = `<span class="pmesa-ord-rot"><i class="bi bi-sort-down" aria-hidden="true"></i> Ordenar</span>${botoes}${fim}`;
        // Só reescreve quando muda: updateReuniao() roda a cada filtro/busca/refresh.
        if (ordenarEl.innerHTML !== html) ordenarEl.innerHTML = html;
    }

    rows.sort((a, b) => {
        if (currentSort.length === 0) {
            // 1. Prioridade por Status GECOPE
            const pA = statusPriority(a.status), pB = statusPriority(b.status);
            if (pA !== pB) return pA - pB;

            // 2. Regra Especial para Arquivados (Página 3): Ordenar por tempo no SUITE do mais recente para o mais antigo (menor nº de dias primeiro)
            if (pA === 10) {
                const tA = a.suite_data_chegada ? new Date(a.suite_data_chegada).getTime() : (a.ultima_atualizacao ? new Date(a.ultima_atualizacao).getTime() : 0);
                const tB = b.suite_data_chegada ? new Date(b.suite_data_chegada).getTime() : (b.ultima_atualizacao ? new Date(b.ultima_atualizacao).getTime() : 0);
                return tB - tA;
            }

            // 3. Ordenação dentro do bloco: Tempo de Abertura (Maior tempo decorrido = mais antigo primeiro)
            const dA = a.dataAbertura instanceof Date ? a.dataAbertura.getTime() : (a.created_at ? new Date(a.created_at).getTime() : 0);
            const dB = b.dataAbertura instanceof Date ? b.dataAbertura.getTime() : (b.created_at ? new Date(b.created_at).getTime() : 0);
            if (dA !== dB) return dA - dB;

            // 4. Fallback: Tempo no status SUITE
            const timeA = a.suite_data_chegada ? new Date(a.suite_data_chegada).getTime() : (a.ultima_atualizacao ? new Date(a.ultima_atualizacao).getTime() : 0);
            const timeB = b.suite_data_chegada ? new Date(b.suite_data_chegada).getTime() : (b.ultima_atualizacao ? new Date(b.ultima_atualizacao).getTime() : 0);
            return timeA - timeB;
        }

        for (let sort of currentSort) {
            let valA, valB;
            switch (sort.col) {
                case 'prioritario': valA = isPrioritario(a) ? 1 : 0; valB = isPrioritario(b) ? 1 : 0; break;
                case 'processo': valA = a.processo || ""; valB = b.processo || ""; break;
                case 'meta': {
                    const mA = getMetaDate(a);
                    const mB = getMetaDate(b);
                    valA = mA ? mA.getTime() : 0;
                    valB = mB ? mB.getTime() : 0;
                    break;
                }
                case 'status': valA = statusPriority(a.status); valB = statusPriority(b.status); break;
                case 'analista': valA = a.analista || ""; valB = b.analista || ""; break;
                case 'abertura': valA = a.dataAbertura instanceof Date ? a.dataAbertura.getTime() : 0; valB = b.dataAbertura instanceof Date ? b.dataAbertura.getTime() : 0; break;
                case 'dias': valA = a.dataAbertura instanceof Date ? -(new Date() - a.dataAbertura) : 1; valB = b.dataAbertura instanceof Date ? -(new Date() - b.dataAbertura) : 1; break;
                case 'contratante': valA = a.contratante || ""; valB = b.contratante || ""; break;
                case 'contratada': valA = a.contratada || ""; valB = b.contratada || ""; break;
                case 'descricao': valA = a.descricao || ""; valB = b.descricao || ""; break;
                default: continue;
            }
            const cmp = safeCompare(valA, valB, sort.dir);
            if (cmp !== 0) return cmp;
        }

        // Empate no sort personalizado: aplica a Ordem Normal (Status GECOPE -> Tempo Abertura) como desempate final!
        const pA = statusPriority(a.status), pB = statusPriority(b.status);
        if (pA !== pB) return pA - pB;

        if (pA === 10) {
            const tA = a.suite_data_chegada ? new Date(a.suite_data_chegada).getTime() : (a.ultima_atualizacao ? new Date(a.ultima_atualizacao).getTime() : 0);
            const tB = b.suite_data_chegada ? new Date(b.suite_data_chegada).getTime() : (b.ultima_atualizacao ? new Date(b.ultima_atualizacao).getTime() : 0);
            return tB - tA;
        }

        const dA = a.dataAbertura instanceof Date ? a.dataAbertura.getTime() : (a.created_at ? new Date(a.created_at).getTime() : 0);
        const dB = b.dataAbertura instanceof Date ? b.dataAbertura.getTime() : (b.created_at ? new Date(b.created_at).getTime() : 0);
        if (dA !== dB) return dA - dB;

        const timeA = a.suite_data_chegada ? new Date(a.suite_data_chegada).getTime() : (a.ultima_atualizacao ? new Date(a.ultima_atualizacao).getTime() : 0);
        const timeB = b.suite_data_chegada ? new Date(b.suite_data_chegada).getTime() : (b.ultima_atualizacao ? new Date(b.ultima_atualizacao).getTime() : 0);
        return timeA - timeB;
    });

    // Contagem de processos por grupo de status, para exibir no cabeçalho de cada bloco
    const statusGroupCounts = {};
    // Resumo dos grupos recolhíveis, mostrado discretamente na barra do grupo (decidir se vale abrir)
    const resumoGrupo = {};
    const hojeMs = Date.now();
    rows.forEach(d => {
        const label = formatStatusDisplay(d.status) || "SEM STATUS";
        statusGroupCounts[label] = (statusGroupCounts[label] || 0) + 1;
        if (!GRUPOS_STATUS_RECOLHIVEIS.has(label)) return;
        const r = resumoGrupo[label] || (resumoGrupo[label] = { atrasadas: 0, prioritarios: 0, maisAntigo: 0 });
        if (getMetaSt(d) === 'Atrasado') r.atrasadas++;
        if (isPrioritario(d)) r.prioritarios++;
        if (d.dataAbertura instanceof Date) r.maisAntigo = Math.max(r.maisAntigo, Math.floor((hojeMs - d.dataAbertura.getTime()) / 86400000));
    });
    const resumoGrupoHTML = label => {
        const r = resumoGrupo[label];
        if (!r) return '';
        const p = [];
        if (r.atrasadas) p.push(`<span class="is-alerta"><i class="bi bi-alarm" aria-hidden="true"></i>${r.atrasadas} ${r.atrasadas === 1 ? 'meta atrasada' : 'metas atrasadas'}</span>`);
        if (r.prioritarios) p.push(`<span class="is-prior"><i class="bi bi-star-fill" aria-hidden="true"></i>${r.prioritarios} ${r.prioritarios === 1 ? 'prioritário' : 'prioritários'}</span>`);
        if (r.maisAntigo) p.push(`<span>mais antigo: ${r.maisAntigo} dias</span>`);
        return p.length ? `<span class="pgrupo-resumo">${p.join('')}</span>` : '';
    };
    // Recolher só faz sentido quando há outros grupos à vista: se a lista inteira é fiscal
    // (sub-aba Fiscalização / Análise Fiscal / filtro de status), os grupos já vêm abertos.
    // Com ordenação escolhida pelo usuário, a lista vem toda aberta: nada recolhido e, se o 1º
    // critério não for Situação, sem barras de grupo (os status se misturam e as barras se repetiam).
    const ordemPersonalizada = currentSort.length > 0;
    const agruparPorStatus = !ordemPersonalizada || currentSort[0].col === 'status';
    const haGrupoNaoRecolhivel = !ordemPersonalizada && rows.some(d => !GRUPOS_STATUS_RECOLHIVEIS.has(formatStatusDisplay(d.status) || "SEM STATUS"));
    // Divisória "Com a Fiscalização": só na ordem padrão, em que os grupos fiscais vêm juntos
    // depois dos da GECOPE (com ordenação personalizada os status se misturam).
    const totalFiscal = Object.keys(resumoGrupo).reduce((s, g) => s + statusGroupCounts[g], 0);
    const usarSecaoFiscal = haGrupoNaoRecolhivel && currentSort.length === 0 && totalFiscal > 0;
    // Divisória gêmea "Com a GECOPE", no topo: só quando as duas seções aparecem juntas.
    const totalGecope = rows.filter(d => ehStatusGecope(d.status)).length;
    const usarSecaoGecope = usarSecaoFiscal && totalGecope > 0;
    let secaoInserida = false;
    let secaoGecopeInserida = false;
    let lastStatusGroup = null;
    const groupedHTML = [];

    // Cor de destaque do cabeçalho de grupo e do filete do cartão (COR_DESTAQUE_STATUS)
    const groupAccentColor = COR_DESTAQUE_STATUS;
    // Fora do laço de propósito: a permissão não muda de linha para linha, e temAutorizacao()
    // faz um JSON.parse por chamada — dentro do forEach isso era um parse por processo.
    const podeVerDetalhes = canSeeProcessActions();
    // Termos da busca, para abrir sozinha a linha de apensos quando a busca bate num apenso.
    const termosBuscaApenso = qRaw.toLowerCase().split(/\s+/).filter(Boolean);
    // Com busca ativa, os grupos recolhíveis ficam abertos para o resultado aparecer direto.
    const buscaAtiva = termosBuscaApenso.length > 0;
    let grupoAtualOculto = false;
    let grupoAtualAttr = '';

    rows.forEach(d => {
        const apensosDaLinha = apensosPorPrincipal.get(d.id) || null;
        const apensosAbertos = !!apensosDaLinha && (_apensosAbertos.has(d.id)
            || (termosBuscaApenso.length > 0 && apensosDaLinha.some(a =>
                termosBuscaApenso.some(t => (a.processo || '').toLowerCase().includes(t)))));
        const chipApensosHTML = apensosDaLinha
            ? (() => {
                const n = apensosDaLinha.length;
                const rotulo = `${n} processo${n === 1 ? '' : 's'} apensado${n === 1 ? '' : 's'}: mostrar/ocultar`;
                return `<button type="button" class="proc-apensos-chip" data-principal="${escapeHTML(d.id)}" aria-expanded="${apensosAbertos}" onclick="alternarApensosLista(this)" title="${rotulo}" aria-label="${rotulo}"><i class="bi bi-paperclip"></i></button>`;
            })()
            : '';
        const mIso = getMetaDate(d)?.toISOString().substring(0, 10) || "";
        const mSt = getMetaSt(d);
        let mCls = "badge-meta-sem";
        if (mSt === "Cumprido") mCls = "badge-meta-cumprido";
        else if (mSt === "No prazo") mCls = "badge-meta-prazo";
        else if (mSt === "Atrasado") mCls = "badge-meta-atrasado";

        // Revisão 22/09/2026 — aqui existia uma cópia byte-a-byte da cascata de
        // `classeBadgeStatus()`, com um detalhe divergente: o padrão era "text-bg-light" nesta
        // cópia e "" na função. Duas implementações da mesma regra que precisavam ser editadas
        // juntas; agora a função é a fonte única, e o padrão fica explícito aqui.
        const stTxt = (d.status || "").toString().toUpperCase().trim();
        const stCls = classeBadgeStatus(stTxt) || "text-bg-light";

        // Cabeçalho de grupo: insere uma linha divisória sempre que o status muda,
        // mantendo a ordenação já aplicada (mesma regra de data de abertura dentro do grupo)
        const statusGroupLabel = formatStatusDisplay(d.status) || "SEM STATUS";
        const recolhivel = haGrupoNaoRecolhivel && GRUPOS_STATUS_RECOLHIVEIS.has(statusGroupLabel);
        if (usarSecaoGecope && !secaoGecopeInserida && !recolhivel && ehStatusGecope(d.status)) {
            groupedHTML.push(`
        <div class="pmesa-secao is-gecope">
            <i class="bi bi-person-workspace" aria-hidden="true"></i>
            <span class="pmesa-secao-tit">Com a GECOPE</span>
            <span class="pmesa-secao-n">${totalGecope}</span>
            <span class="pmesa-secao-sub">Processos que estão no setor GECOPE</span>
        </div>`);
            secaoGecopeInserida = true;
        }
        if (usarSecaoFiscal && recolhivel && !secaoInserida) {
            groupedHTML.push(`
        <div class="pmesa-secao">
            <i class="bi bi-clipboard-check" aria-hidden="true"></i>
            <span class="pmesa-secao-tit">Com a Fiscalização</span>
            <span class="pmesa-secao-n">${totalFiscal}</span>
            <span class="pmesa-secao-sub">Processo que estão com a Fiscalização</span>
        </div>`);
            secaoInserida = true;
        }
        if (agruparPorStatus && statusGroupLabel !== lastStatusGroup) {
            const accentColor = groupAccentColor[stCls] || "#94a3b8";
            grupoAtualOculto = recolhivel && !buscaAtiva && !_gruposStatusAbertos.has(statusGroupLabel);
            const grupoEsc = escapeHTML(statusGroupLabel);
            grupoAtualAttr = recolhivel ? ` data-grupo-status="${grupoEsc}"` : '';
            // A barra do grupo recolhível fica sempre visível: é ela que abre e fecha a lista.
            const headerAttrs = recolhivel
                ? ` data-grupo="${grupoEsc}" data-grupo-toggle="${grupoEsc}" role="button" tabindex="0" aria-expanded="${!grupoAtualOculto}" title="Clique para mostrar/ocultar os processos" onclick="alternarGrupoStatus(this)" onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();alternarGrupoStatus(this);}"`
                : '';
            const nGrupo = statusGroupCounts[statusGroupLabel];
            groupedHTML.push(`
        <div class="pgrupo tr-status-group-header${recolhivel ? ' is-recolhivel' : ''}${grupoAtualOculto ? ' is-recolhido' : ''}" style="--grupo-cor: ${accentColor};"${headerAttrs}>
            ${recolhivel ? '<i class="bi bi-chevron-down grupo-status-chevron" aria-hidden="true"></i>' : ''}
            <span class="pgrupo-dot" aria-hidden="true"></span>
            <span class="pgrupo-nome">${grupoEsc}</span>
            <span class="pgrupo-n">${nGrupo} ${nGrupo === 1 ? 'processo' : 'processos'}</span>
            ${recolhivel ? resumoGrupoHTML(statusGroupLabel) : ''}
            <span class="pgrupo-linha" aria-hidden="true"></span>
            ${recolhivel ? '<span class="grupo-status-acao"><span class="acao-mostrar">Mostrar</span><span class="acao-ocultar">Recolher</span></span>' : ''}
        </div>`);
            lastStatusGroup = statusGroupLabel;
        }

        const abert = dateParaInput(d.dataAbertura);
        const dias = (d.dataAbertura instanceof Date) ? Math.floor((new Date() - d.dataAbertura) / (1000 * 60 * 60 * 24)) : "";
        // Dias na situação atual: `ultima_atualizacao` só é reiniciada quando o status muda (edição manual,
        // sincronizar-suite e triggers de apensamento), então serve de "desde quando está nesta situação".
        const desdeSituacao = (d.ultima_atualizacao instanceof Date && !isNaN(d.ultima_atualizacao)) ? d.ultima_atualizacao : null;
        const diasSituacao = desdeSituacao ? Math.max(0, Math.floor((new Date() - desdeSituacao) / 86400000)) : null;
        const diasSituacaoTxt = diasSituacao === null ? '' : (diasSituacao === 0 ? 'Hoje' : `${diasSituacao} dia${diasSituacao > 1 ? 's' : ''}`);
        const fiscalNome = (d.fiscal || "").toUpperCase();

        // Aviso de vínculo reconhecido por nome em vez de matrícula (ver o filtro do papel
        // 'fiscal', acima). Só aparece para quem caiu nesse caso, e só para quem enxerga a
        // lista restrita — ou seja, o papel 'fiscal', inclusive quando ele tem a autorização
        // `processos_gravar`. Admin e gerente nunca veem.
        const avisoVinculoHTML = d.vinculoFiscalAviso
            ? `<i class="bi bi-exclamation-triangle-fill ms-1" style="color: var(--sop-orange);" title="${escapeHTML(d.vinculoFiscalAviso)}"></i>`
            : '';

        // Preparar botões de ação para evitar aninhamento de template strings.
        // Era uma terceira cópia literal da regra de quem vê as ações (as outras duas estavam em
        // canSeeProcessActions e nas funções novas de permissão). Passou a ler da fonte única em
        // core/auth.js — três cópias da mesma regra de acesso só podem divergir com o tempo, e
        // foi divergência assim que gerou os achados desta revisão. — 22/09/2026
        //
        // `canSeeProcessActions()` e não `podeEditarProcesso()` por intenção, não por efeito:
        // as duas coincidem hoje, mas quem abre o modal e quem grava são perguntas distintas —
        // ver os comentários das duas em core/auth.js.
        const canEdit = podeVerDetalhes;
        const btnDetalhes = canEdit ? `<button type="button" class="proc-acao-btn" onclick="abrirDetalhes('${escapeHTML(d.processo)}')" title="Ver detalhes" aria-label="Ver detalhes"><i class="bi bi-eye-fill" style="color: var(--sop-blue);"></i></button>` : '';

        // Link para o SUITE (NUP apenas números para evitar 404).
        // A ordem importa: `escapeHTML` primeiro transformava ' em &#39;, e o 39 SOBREVIVIA ao
        // replace(/\D/g,''), entrando no meio do NUP e gerando uma URL corrompida. Tirar os
        // não-dígitos já deixa a string segura para interpolar. — 22/09/2026
        const nupLimpo = String(d.processo || '').replace(/\D/g, '');
        const btnSuite = `<a href="https://suite.ce.gov.br/consultar-processo/${nupLimpo}" target="_blank" rel="noopener noreferrer" class="proc-acao-btn" title="Abrir no SUITE" aria-label="Abrir no SUITE"><i class="bi bi-box-arrow-up-right" style="color: var(--sop-green);"></i></a>`;

        // Meta: clicar no bloco abre o modal (quem não é admin só consulta, ver abrirModalMeta)
        const metaOnclick = `window.abrirModalMeta('${escapeHTML(d.processo)}', '${mIso}')`;

        // Analista: a coluna guarda a sigla; o nome vem do cadastro (shared/analistas.js), se já carregado.
        const analistaNome = d.analista ? String((window.GecopeAnalistas && GecopeAnalistas.nome(d.analista)) || d.analista) : '';
        const analistaIniciais = analistaNome.trim().split(/\s+/).filter(Boolean).slice(0, 2).map(p => p[0].toUpperCase()).join('') || "-";

        // Alerta de pré-diligência: aprovado, mas já sinalizado (varredura anterior) tramitando
        // em setor de risco (DIFOR/GEFOE/DIRED/GEDOP) — ver isSetorRiscoDiligencia()
        const temAlertaDiligencia = !!(d.alerta_pre_diligencia || d.alerta_retorno_resolvido);
        const alertaIconeHTML = temAlertaDiligencia ? montarAlertaIconeHTML(d) : '';
        const prior = isPrioritario(d);
        // Idade do processo na mesma escala de cor do painel da Fiscalização (verde → vermelho)
        const faixaIdade = dias === "" ? '' : FX_FAIXAS_DIAS[FX_FAIXAS_DIAS.findIndex(f => dias <= f.ate)].cls;

        // Apensos: ficam DENTRO do cartão do principal (recolhidos por padrão), sem `data-numero`
        // de propósito: as varreduras do SUITE/diligência procuram [data-numero] e não devem
        // tratá-los como processo da lista. Meta não se aplica (o acompanhamento é do principal).
        let apensosHTML = '';
        if (apensosDaLinha) {
            const itens = apensosDaLinha.slice()
                .sort((a, b) => String(a.processo).localeCompare(String(b.processo)))
                .map(a => {
                    const nupA = String(a.processo || '').replace(/\D/g, '');
                    const siglaA = a.suite ? String(a.suite).toUpperCase().trim() : '';
                    const verA = podeVerDetalhes ? `<button type="button" class="proc-acao-btn" onclick="abrirDetalhes('${escapeHTML(a.processo)}')" title="Ver detalhes do apenso" aria-label="Ver detalhes do apenso"><i class="bi bi-eye-fill" style="color: var(--sop-blue);"></i></button>` : '';
                    const suiteA = `<a href="https://suite.ce.gov.br/consultar-processo/${nupA}" target="_blank" rel="noopener noreferrer" class="proc-acao-btn" title="Abrir no SUITE" aria-label="Abrir no SUITE"><i class="bi bi-box-arrow-up-right" style="color: var(--sop-green);"></i></a>`;
                    const quando = a.apensadoEm ? `apensado em ${dateParaInput(a.apensadoEm)}` : 'apensado';
                    return `
                <div class="pcard-apenso tr-apenso-row">
                    <i class="bi bi-arrow-return-right pcard-apenso-seta" aria-hidden="true"></i>
                    <div class="pcard-apenso-info">
                        <span class="proc-apenso-nup"><i class="bi bi-paperclip"></i><span>${escapeHTML(a.processo)}</span></span>
                        <span class="pcard-apenso-desc" title="${escapeHTML(a.descricao)}">${escapeHTML(a.descricao || a.contratada || '')}</span>
                    </div>
                    <span class="proc-apenso-meta" title="${escapeHTML(origemApensoTexto(a))}">${escapeHTML(quando)}${a.apensadoPor === 'SUITE' ? ' · SUITE' : ''}</span>
                    ${siglaA ? `<span class="badge rounded-pill bg-light text-dark border badge-custom-size">${escapeHTML(siglaA)}</span>` : ''}
                    <div class="proc-acoes">${verA}${suiteA}</div>
                </div>`;
                }).join('');
            apensosHTML = `<div class="pcard-apensos" data-apensos-de="${escapeHTML(d.id)}"${apensosAbertos ? '' : ' hidden'}>${itens}</div>`;
        }

        const podeMarcar = uRole === 'admin';
        groupedHTML.push(`
        <article class="pcard tr-processo-row${prior ? ' is-prioritario' : ''}${d.alerta_pre_diligencia ? ' tr-alerta-pre-diligencia' : ''}${apensosAbertos ? ' tem-apensos-abertos' : ''}${grupoAtualOculto ? ' grupo-status-oculto' : ''}" style="--st-cor: ${groupAccentColor[stCls] || '#94a3b8'};" data-numero="${escapeHTML(d.processo)}"${canEdit ? ' data-detalhes="1"' : ''}${grupoAtualAttr}>
            <div class="pcard-prior">
                <i class="bi ${prior ? 'bi-star-fill' : 'bi-star'} proc-star-prioritario" data-proc="${escapeHTML(d.processo)}" role="button" style="cursor: ${podeMarcar ? 'pointer' : 'not-allowed'};" title="${podeMarcar ? (prior ? 'Remover prioridade' : 'Marcar como prioritário') : (prior ? 'Prioritário' : 'Você não tem permissão')}"></i>
            </div>
            <div class="pcard-corpo">
                <div class="pcard-l1">
                    <div class="proc-nup-linha"><span class="proc-nup-num">${escapeHTML(d.processo)}</span>${botaoCopiarProcessoHTML(d)}${botaoFichaObraHTML(d)}${chipApensosHTML}</div>
                </div>
                <p class="pcard-desc" lang="pt-BR" title="${escapeHTML(d.descricao)}">${escapeHTML(d.descricao) || '<span class="pcard-vazio">Sem descrição</span>'}</p>
                <div class="pcard-pessoas">
                    <span class="pcard-pessoa" title="Contratada"><i class="bi bi-building" aria-hidden="true"></i>${escapeHTML(d.contratada) || '<span class="pcard-vazio">Contratada não informada</span>'}</span>
                    <span class="pcard-pessoa" title="Fiscal"><i class="bi bi-person-badge" aria-hidden="true"></i>${escapeHTML(fiscalNome) || '<span class="pcard-vazio">Sem fiscal</span>'}${avisoVinculoHTML}</span>
                    <span class="pcard-pessoa" title="Analista da GECOPE"><span class="proc-avatar proc-avatar-sm" aria-hidden="true">${escapeHTML(analistaIniciais)}</span>${analistaNome ? escapeHTML(analistaNome) : '<span class="pcard-vazio">Sem analista</span>'}</span>
                </div>
            </div>
            <div class="pcard-dados">
                <div class="pcard-dado pcard-situacao">
                    <span class="pcard-dado-rot">Situação</span>
                    <span class="pcard-status"><span class="badge rounded-pill ${stCls} badge-custom-size">${escapeHTML(formatStatusDisplay(d.status))}</span><span class="alerta-icone" style="${temAlertaDiligencia ? '' : 'display:none;'}">${alertaIconeHTML}</span></span>
                    ${desdeSituacao ? `<span class="pcard-dado-sub" title="Nesta situação desde ${desdeSituacao.toLocaleDateString('pt-BR')}"><i class="bi bi-hourglass-split" aria-hidden="true"></i>${diasSituacaoTxt}</span>` : ''}
                </div>
                <div class="pcard-dado pcard-meta" role="button" tabindex="0" onclick="${metaOnclick}" onkeydown="if(event.key==='Enter'){${metaOnclick}}" title="${podeMarcar ? 'Alterar meta' : 'Ver meta'}">
                    <span class="pcard-dado-rot">Meta</span>
                    <span class="badge rounded-pill ${mCls} badge-meta-size">${mSt}</span>
                    <span class="pcard-dado-sub"><i class="bi bi-calendar-event" aria-hidden="true"></i>${mIso ? mIso.split('-').reverse().join('/') : "Definir"}</span>
                </div>
                <div class="pcard-dado suite-cell">
                    <span class="pcard-dado-rot">Está em</span>
                    <div class="suite-badge-container"><span class="badge rounded-pill bg-light text-dark border badge-custom-size"><i class="spinner-border spinner-border-sm me-1" style="width: 0.7rem; height: 0.7rem;"></i>Consultando</span></div>
                    <div class="pcard-dado-sub suite-time-container" style="display: none;"><i class="bi bi-clock-history" aria-hidden="true"></i><span class="suite-time-text"></span></div>
                </div>
                <div class="pcard-dado pcard-idade ${faixaIdade}" title="Aberto em ${abert || '—'}">
                    <span class="pcard-dado-rot">Aberto há</span>
                    <span class="pcard-dias">${dias === "" ? '—' : dias}<small>${dias === 1 ? 'dia' : 'dias'}</small></span>
                    <span class="pcard-dado-sub">${abert || '—'}</span>
                </div>
            </div>
            <div class="pcard-acoes proc-acoes">${btnDetalhes}${btnSuite}${window.GecopeTratativas ? GecopeTratativas.botaoHTML(d) : ''}</div>
            ${apensosHTML}
        </article>`);
    });
    if (!rows.length) {
        groupedHTML.push(`
        <div class="pmesa-vazio">
            <i class="bi bi-inbox" aria-hidden="true"></i>
            <b>Nenhum processo nesta fila</b>
            <span>Confira os filtros e a busca acima, ou escolha outra fila no menu.</span>
        </div>`);
    }
    mt.body.innerHTML = groupedHTML.join("");
    atualizarRodapeProcessos();
    try { if (rows.some(r => r.codigoObra)) agendarPrecargaFichaObra(); } catch (e) { /* pré-carga é só um adiantamento */ }

    // SweetAlert para definir Meta
    window.abrirModalMeta = async function (processo, dataAtual) {
        const isAdmin = canMarkDateAsMeta();

        let historicoHTML = '';
        let resumoHist = { dias: 0, n: 0 };
        try {
            // Revisão 22/09/2026 — aqui havia uma ida à rede só para descobrir o `id` do
            // processo, que já está carregado em window.allData (e era buscado localmente duas
            // linhas abaixo, no `pRow`). Uma viagem de rede por abertura do modal de meta, à
            // toa. Agora o id sai do próprio objeto em memória.
            const pRow = (window.allData || []).find(r => r.processo === processo);
            const processoId = pRow ? pRow.id : null;
            if (processoId) {
                const { data: rawHistorico } = await sbClient
                    .from('historico_metas')
                    .select('*')
                    .eq('processo_id', processoId)
                    .order('registros', { ascending: false });

                const historico = [];
                if (rawHistorico) {
                    const chavesVistas = new Set();
                    const conteudosVistos = new Set();
                    for (const h of rawHistorico) {
                        let estDate = h.registros;
                        if (h.autor === 'Sistema' && pRow && !h.registros) {
                            const st = (pRow.status || "").toString().toUpperCase();
                            const isReanalise = st.includes("REANÁLISE") || st.includes("REANALISE") || st.includes("DEVOLVIDO");
                            if (isReanalise && pRow.dataDevolucaoCorrecoes) {
                                estDate = pRow.dataDevolucaoCorrecoes;
                            } else if (pRow.created_at) {
                                estDate = pRow.created_at;
                            }
                        }

                        // Filtra logs obsoletos ou duplicados do Sistema para a mesma data base de estabelecimento.
                        // Mantém apenas o primeiro encontrado (o mais recente/atualizado, ordenado por registros DESC).
                        const diaEst = estDate ? new Date(estDate).toISOString().substring(0, 10) : '';
                        const chave = h.autor === 'Sistema' ? `sistema_${diaEst}` : `manual_${h.meta}_${h.dias_estipulados}`;

                        // Mesmo registro + dias + meta gravado por autores diferentes é UM registro só
                        // (o banco passa a barrar isso; aqui cobre o que já estava gravado).
                        const conteudo = `${diaEst}|${h.dias_estipulados ?? ''}|${h.meta ?? ''}`;
                        if (!chavesVistas.has(chave) && !conteudosVistos.has(conteudo)) {
                            historico.push(h);
                            chavesVistas.add(chave);
                            conteudosVistos.add(conteudo);
                        }
                    }
                }

                if (historico && historico.length > 0) {
                    const totalDiasAcumulado = historico.reduce((sum, h) => sum + (h.dias_estipulados || 0), 0);
                    resumoHist = { dias: totalDiasAcumulado, n: historico.length };
                    // PERFORMANCE: pRow não depende de `h` — é o mesmo processo para toda
                    // linha do histórico, então é calculado 1x aqui em vez de refazer o
                    // find() em window.allData a cada iteração do .map() abaixo.
                    const pRowHistorico = (window.allData || []).find(r => r.processo === processo);
                    historicoHTML = `
                        <section class="meta-hist" aria-label="Histórico de metas">
                            <div class="meta-hist-head">
                                <span><i class="bi bi-clock-history" aria-hidden="true"></i> Histórico de metas</span>
                            </div>
                            <div class="meta-hist-wrap">
                                <table class="meta-hist-table">
                                    <colgroup>
                                        <col style="width: 108px;"><col style="width: 64px;"><col style="width: 124px;"><col>${isAdmin ? '<col style="width: 56px;">' : ''}
                                    </colgroup>
                                    <thead>
                                        <tr>
                                            <th scope="col">Registro</th>
                                            <th scope="col" class="text-center">Dias</th>
                                            <th scope="col">Meta</th>
                                            <th scope="col">Autor</th>
                                            ${isAdmin ? '<th scope="col" class="text-center"><span class="visually-hidden">Excluir</span></th>' : ''}
                                        </tr>
                                    </thead>
                                    <tbody>
                                        ${historico.map(h => {
                        const pRow = pRowHistorico;
                        let estDate = h.registros;
                        if (h.autor === 'Sistema' && pRow && !h.registros) {
                            const st = (pRow.status || "").toString().toUpperCase();
                            const isReanalise = st.includes("REANÁLISE") || st.includes("REANALISE") || st.includes("DEVOLVIDO");
                            if (isReanalise && pRow.dataDevolucaoCorrecoes) {
                                estDate = pRow.dataDevolucaoCorrecoes;
                            } else if (pRow.created_at) {
                                estDate = pRow.created_at;
                            }
                        }
                        const dtEst = _fmtDiaHistoricoMeta(estDate);
                        // Calcula meta exibida: usa h.meta se existir, senão tenta calcular a partir de registros + dias_estipulados
                        let metaVal = h.meta || null;
                        if (!metaVal) {
                            try {
                                const diasVal = (h.dias_estipulados === null || h.dias_estipulados === undefined) ? null : Number(h.dias_estipulados);
                                const baseIso = estDate ? (new Date(estDate)).toISOString().substring(0, 10) : null;
                                const baseDateObj = baseIso ? isoParaDate(baseIso) : null;
                                if (baseDateObj && diasVal !== null && !isNaN(diasVal)) {
                                    const computed = calcularDataMeta(baseDateObj, diasVal);
                                    if (computed) metaVal = computed.toISOString().substring(0, 10);
                                }
                            } catch (e) {
                                console.error('Erro ao calcular meta a partir de registros:', e);
                            }
                        }
                        const dtLim = metaVal ? metaVal.split('-').reverse().join('/') : 'Zerada';
                        const dias = h.dias_estipulados !== null && h.dias_estipulados !== undefined ? h.dias_estipulados : '-';
                        const autor = h.autor || 'Sistema';
                        return `
                                                <tr data-hid="${escapeHTML(String(h.id))}" data-dias="${Number(h.dias_estipulados) || 0}">
                                                    <td class="meta-col-reg">${dtEst}</td>
                                                    <td class="meta-col-dias">${dias}</td>
                                                    <td>${h.meta
                                ? `<span class="meta-pill meta-pill-ok">${dtLim}</span>`
                                : `<span class="meta-pill meta-pill-zero">Zerada</span>`}</td>
                                                    <td class="meta-col-autor" title="${escapeHTML(autor)}">${escapeHTML(autor)}</td>
                                                    ${isAdmin ? `<td class="text-center"><button type="button" class="swal-hist-del" data-hid="${escapeHTML(String(h.id))}" title="Excluir este registro do histórico" aria-label="Excluir o registro de ${escapeHTML(dtEst)} (${escapeHTML(String(dias))} dias) do histórico"><i class="bi bi-trash"></i></button></td>` : ''}
                                                </tr>
                                            `;
                    }).join('')}
                                    </tbody>
                                </table>
                            </div>
                            <div id="swal-hist-msg" class="meta-hist-msg" role="alert" aria-live="polite"></div>
                        </section>
                    `;
                } else {
                    historicoHTML = `
                        <section class="meta-hist" aria-label="Histórico de metas">
                            <div class="meta-hist-head"><span><i class="bi bi-clock-history" aria-hidden="true"></i> Histórico de metas</span></div>
                            <div class="meta-hist-vazio"><i class="bi bi-info-circle me-1" aria-hidden="true"></i> Nenhum histórico de meta registrado para este processo.</div>
                        </section>
                    `;
                }
            }
        } catch (errHist) {
            console.error('Erro ao buscar histórico de metas:', errHist);
            historicoHTML = `
                <section class="meta-hist" aria-label="Histórico de metas">
                    <div class="meta-hist-head"><span><i class="bi bi-clock-history" aria-hidden="true"></i> Histórico de metas</span></div>
                    <div class="meta-hist-vazio is-erro" role="alert"><i class="bi bi-exclamation-triangle me-1" aria-hidden="true"></i> Não foi possível carregar o histórico de metas.</div>
                </section>
            `;
        }

        const inputDisabled = isAdmin ? '' : 'disabled';

        // Situação da meta ATUAL (a salva no processo), em linguagem de prazo.
        const hintMeta = (() => {
            const partes = String(dataAtual || '').split('-').map(Number);
            if (partes.length !== 3 || !partes[0]) return { cls: 'is-vazia', ico: 'bi-dash-circle', txt: 'Nenhuma meta definida' };
            const hoje = new Date(); hoje.setHours(0, 0, 0, 0);
            const dif = Math.round((new Date(partes[0], partes[1] - 1, partes[2]) - hoje) / 86400000);
            const dd = n => `${n} dia${n === 1 ? '' : 's'}`;
            if (dif < 0) return { cls: 'is-atraso', ico: 'bi-exclamation-circle-fill', txt: `Meta atual atrasada há ${dd(-dif)}` };
            if (dif === 0) return { cls: 'is-alerta', ico: 'bi-hourglass-split', txt: 'Meta atual vence hoje' };
            return { cls: 'is-ok', ico: 'bi-check-circle-fill', txt: `Meta atual vence em ${dd(dif)}` };
        })();

        const htmlContent = `
                        <div class="meta-top">
                            <div class="meta-field">
                                <label for="swal-input-date" class="meta-label">${isAdmin ? 'Data máxima esperada' : 'Data máxima definida'}</label>
                                <input id="swal-input-date" type="date" class="meta-date" value="${dataAtual}" ${inputDisabled}>
                                <div class="meta-hint ${hintMeta.cls}"><i class="bi ${hintMeta.ico}" aria-hidden="true"></i> ${hintMeta.txt}</div>
                            </div>
                            <div class="meta-stats">
                                <div class="meta-stat"><span class="meta-stat-label">Acumulado</span><b><span id="swal-hist-total">${resumoHist.dias}</span> <small>dias</small></b></div>
                                <div class="meta-stat"><span class="meta-stat-label">Registros</span><b id="swal-hist-count">${resumoHist.n}</b></div>
                            </div>
                        </div>
                        ${historicoHTML}
                    `;

        const { value: formValues, isConfirmed, isDenied } = await Swal.fire({
            title: `<div class="meta-head"><span class="meta-head-icon" aria-hidden="true"><i class="bi bi-calendar-check"></i></span><div><div class="meta-head-title">${isAdmin ? 'Definir meta' : 'Visualizar meta'}</div><div class="meta-head-sub">Processo <span class="meta-head-proc">${escapeHTML(processo)}</span></div></div></div>`,
            html: htmlContent,
            width: '44rem',
            showCancelButton: true,
            showConfirmButton: isAdmin,
            showDenyButton: isAdmin && !!dataAtual, // Apenas mostra o botão Remover se já existir uma meta e for admin
            confirmButtonColor: '#008F3D',
            denyButtonColor: '#feebec',
            cancelButtonColor: '#f4f4f4',
            confirmButtonText: '<i class="bi bi-check2-circle me-1"></i>Salvar',
            cancelButtonText: isAdmin ? 'Cancelar' : 'Fechar',
            // "Zerar meta" limpa a meta ATUAL do processo; excluir um registro do histórico é a
            // lixeira de cada linha da tabela acima (não confundir os dois).
            denyButtonText: '<i class="bi bi-x-circle me-1"></i>Zerar meta',
            customClass: {
                popup: 'meta-modal',
                title: 'meta-title',
                htmlContainer: 'meta-html',
                actions: 'meta-actions',
                confirmButton: 'meta-btn meta-btn-primary',
                cancelButton: 'meta-btn meta-btn-ghost',
                denyButton: 'meta-btn meta-btn-danger'
            },
            buttonsStyling: false,
            focusConfirm: false,
            didOpen: (popup) => {
                // Lixeira por linha do histórico (só admin). Dois cliques: o primeiro arma
                // ("Excluir?"), o segundo exclui — sem abrir outro modal por cima deste.
                const msg = popup.querySelector('#swal-hist-msg');
                let armado = null, timer = null;
                const desarmar = () => {
                    clearTimeout(timer);
                    if (armado) { armado.innerHTML = '<i class="bi bi-trash"></i>'; armado.classList.remove('is-armado'); }
                    armado = null;
                };
                popup.addEventListener('click', async (ev) => {
                    const btn = ev.target.closest('.swal-hist-del');
                    if (!btn) { desarmar(); return; }
                    if (msg) msg.textContent = '';
                    if (armado !== btn) {
                        desarmar();
                        armado = btn;
                        btn.innerHTML = 'Excluir?';
                        btn.classList.add('is-armado');
                        timer = setTimeout(desarmar, 4000);
                        return;
                    }
                    clearTimeout(timer);
                    btn.disabled = true;
                    const tr = btn.closest('tr');
                    const pRowDel = (window.allData || []).find(r => r.processo === processo);
                    try {
                        const { data: apagados, error } = await sbClient.from('historico_metas')
                            .delete()
                            .eq('id', btn.dataset.hid)
                            .eq('processo_id', pRowDel ? pRowDel.id : '')
                            .select('id');
                        if (error) throw error;
                        if (!apagados || apagados.length === 0) throw new Error('o banco não removeu nenhuma linha (falta a permissão de exclusão?)');
                        const resumo = tr ? Array.from(tr.children).slice(0, 3).map(td => td.textContent.trim().replace(/\s+/g, ' ')).join(' · ') : '';
                        try { registrarAtividade('PROCESSO', `Usuário excluiu um registro do histórico de metas (${resumo}) do processo Nº ${processo}`, processo, (pRowDel && pRowDel.descricao) || '', (pRowDel && pRowDel.fiscal) || ''); } catch (e) { /* o log é acessório */ }
                        armado = null;
                        if (tr) tr.remove();
                        const restantes = Array.from(popup.querySelectorAll('tr[data-hid]'));
                        const total = popup.querySelector('#swal-hist-total');
                        if (total) total.textContent = String(restantes.reduce((s, r) => s + (Number(r.dataset.dias) || 0), 0));
                        const qtd = popup.querySelector('#swal-hist-count');
                        if (qtd) qtd.textContent = String(restantes.length);
                        if (restantes.length === 0 && msg) { msg.className = 'meta-hist-msg is-neutra'; msg.textContent = 'Nenhum registro restante no histórico.'; }
                    } catch (e) {
                        btn.disabled = false;
                        armado = null;
                        btn.innerHTML = '<i class="bi bi-trash"></i>';
                        btn.classList.remove('is-armado');
                        if (msg) msg.textContent = 'Não foi possível excluir o registro: ' + (e && e.message ? e.message : e);
                    }
                });
            },
            preConfirm: () => {
                return document.getElementById('swal-input-date').value;
            }
        });

        if (isConfirmed) {
            const novoDate = formValues ? isoParaDate(formValues) : null;
            const linha = (window.allData || []).find(d => d.processo === processo);
            if (linha) {
                getMetaDate(linha, novoDate);
                updateReuniao();
            }
        } else if (isDenied) {
            const linha = (window.allData || []).find(d => d.processo === processo);
            if (linha) {
                getMetaDate(linha, null);
                updateReuniao();
            }
        }
    };

    // Event listener para o ícone de estrela (prioritário) — somente admin pode alterar
    if (uRole === 'admin') {
        mt.body.querySelectorAll('.proc-star-prioritario').forEach(star => star.addEventListener('click', (e) => {
            const target = e.currentTarget;
            const processo = target.dataset.proc;
            const novoValor = !target.classList.contains('bi-star-fill');
            setPrioritario(processo, novoValor);
            updateReuniao();
        }));
    }

    // Buscar status do SUITE e atualizar UI
    atualizarTabelaSuite(rows);
}

// Zero chamadas à Edge Function: renderiza a partir dos dados já vindos da tabela `processos`.
function atualizarTabelaSuite(rows) {
    if (!rows || rows.length === 0) return;

    const trPorNumero = new Map();
    document.querySelectorAll('#meetingTableBody [data-numero]').forEach(tr => {
        trPorNumero.set(tr.getAttribute('data-numero'), tr);
    });

    rows.forEach(d => {
        // Mesmo caso do querySelector lá em cima: o Map é indexado pelo valor DECODIFICADO
        // que o navegador devolve em getAttribute, então re-escapar aqui só fazia a busca
        // devolver undefined em silêncio para NUPs com caractere especial. — 22/09/2026
        const tr = trPorNumero.get(d.processo);
        if (!tr) return;

        const suiteCell = tr.querySelector('.suite-badge-container');
        const suiteTime = tr.querySelector('.suite-time-container');
        const suiteTimeText = tr.querySelector('.suite-time-text');
        const alertaIcone = tr.querySelector('.alerta-icone');
        const stTxt = (d.status || "").toUpperCase();
        const sigla = d.suite ? String(d.suite).toUpperCase().trim() : null;

        if (!sigla) {
            suiteCell.innerHTML = `<span class="badge rounded-pill bg-light text-muted border badge-custom-size">—</span>`;
            return;
        }

        suiteCell.innerHTML = `<span class="badge rounded-pill bg-light text-dark border badge-custom-size" style="background-color:#f8f9fa !important;color:#212529 !important;">${escapeHTML(sigla)}</span>`;

        if (d.suite_data_chegada) {
            const diffDays = Math.floor((Date.now() - new Date(d.suite_data_chegada).getTime()) / 86400000);
            suiteTimeText.textContent = diffDays > 0 ? `${diffDays} dia${diffDays > 1 ? 's' : ''}` : "Hoje";
            suiteTime.style.display = ''; // volta ao inline-flex do CSS, que dá o espaço entre ícone e número

            const ehFiscal = stTxt.includes('ANÁLISE FISCAL') || stTxt.includes('REANÁLISE FISCAL');
            if (['GECOPE', 'GECOP'].includes(sigla) && ehFiscal) {
                tr.classList.add('tr-alerta-fiscal');
                suiteTime.innerHTML += ` <span class="badge-tramitado-pulse">Tramitado</span>`;
            }
        }
        // Independente de haver data de chegada registrada: o alerta de pré-diligência
        // (usado também por varrerRiscoDiligenciaSegundoPlano, que chama isso sem essa
        // guarda) depende só de status/sigla, nunca de suite_data_chegada. Mantê-lo preso
        // ao "if" acima fazia o ícone/contagem da aba Aprovados sumir sempre que a tabela
        // `processos` ainda não tinha a data de chegada preenchida para aquele processo.
        // adiarBadge = true: o contador é atualizado uma vez só, depois do laço — antes ele
        // varria window.allData a cada linha, e ainda podia disparar um novo render no meio
        // deste (ver `_renderReuniaoEmAndamento`).
        aplicarAlertaPreDiligencia(d, tr, alertaIcone, sigla, stTxt, true);
    });

    atualizarBadgeAbaAprovados();
}

// Contratante e Contratada vêm de texto livre: "SEDUC", "SEDUC " e "Seduc" são a mesma entidade, mas o
// fillSelect só junta textos idênticos e a lista mostrava o nome repetido. A chave ignora espaços
// sobrando, acento e caixa; o rótulo mostrado é a grafia mais usada nos processos. Só afeta o filtro —
// a tabela, a exportação e os formulários continuam com o texto gravado.
function _chaveEntidade(v) {
    return String(v ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim().toUpperCase();
}
const _entidadesCache = { ref: null, n: -1, contratante: null, contratada: null, distritoOperacional: null };
function _rotulosEntidade(campo, base, refazer) {
    if (refazer || _entidadesCache.ref !== base || _entidadesCache.n !== base.length) {
        _entidadesCache.ref = base; _entidadesCache.n = base.length;
        _entidadesCache.contratante = null; _entidadesCache.contratada = null; _entidadesCache.distritoOperacional = null;
    }
    if (!_entidadesCache[campo]) {
        const grafias = new Map();   // chave -> Map(grafia -> quantidade)
        base.forEach(d => {
            const grafia = String(d[campo] ?? '').replace(/\s+/g, ' ').trim();
            if (!grafia) return;
            const k = _chaveEntidade(grafia);
            if (!grafias.has(k)) grafias.set(k, new Map());
            const g = grafias.get(k);
            g.set(grafia, (g.get(grafia) || 0) + 1);
        });
        const rotulos = new Map();
        grafias.forEach((g, k) => {
            rotulos.set(k, [...g.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'pt-BR'))[0][0]);
        });
        _entidadesCache[campo] = rotulos;
    }
    return _entidadesCache[campo];
}
function rotuloEntidade(campo, valor) {
    const grafia = String(valor ?? '').replace(/\s+/g, ' ').trim();
    if (!grafia) return 'Não informado';
    return _rotulosEntidade(campo, window.allData || []).get(_chaveEntidade(grafia)) || grafia;
}
function entidadesDoFiltro(campo, base) {
    const rotulos = _rotulosEntidade(campo, base, true);
    return base.map(d => {
        const grafia = String(d[campo] ?? '').replace(/\s+/g, ' ').trim();
        return grafia ? (rotulos.get(_chaveEntidade(grafia)) || grafia) : 'Não informado';
    });
}

function fillCommonStatusFilters() {
    try {
        const statuses = Array.from(new Set((window.allData || []).map(d => d.status))).filter(v => v);
        if (typeof fillSelect === 'function') {
            if (mt && mt.status) fillSelect(mt.status, statuses);
            if (mt && mt.contratante) fillSelect(mt.contratante, entidadesDoFiltro('contratante', window.allData || []));
            if (mt && mt.contratada) fillSelect(mt.contratada, entidadesDoFiltro('contratada', window.allData || []));
            if (mt && mt.distrito) fillSelect(mt.distrito, entidadesDoFiltro('distritoOperacional', window.allData || []));
            // Distrito voltou a "Todos": a lista de fiscais precisa voltar a ter todo mundo.
            if (mt && mt.distrito && mt.fiscal) sincronizarFiscaisComDistrito();
        }
    } catch (e) { console.warn('fillCommonStatusFilters error', e); }
}

// `renderizarReuniao: false` quando o chamador roda updateDashboard() logo em seguida (que já
// chama updateReuniao()): sem isso a tabela de Processos era reconstruída duas vezes a cada
// carga/edição. — 01/10/2026
function populateAllTabFilters({ renderizarReuniao = true } = {}) {
    populateFinanceiroFilters();
    fillCommonStatusFilters();

    // Força os filtros estáticos da aba Reunião a iniciarem como "Todos"
    // (são <select> simples, não multiple — marcar todas as options como selected
    // faz o navegador manter apenas a última, ex: "Sem meta"/"Não Prioritário")
    [mt.meta, mt.prioritario].forEach(el => {
        if (!el) return;
        if (el.multiple) {
            Array.from(el.options).forEach(o => o.selected = true);
            renderMultiSelectUI(el);
        } else {
            el.value = "";
        }
    });

    if (renderizarReuniao) updateReuniaoFilters(window.allData);
    else mtBase = window.allData;

    // Verifica notificações de atraso (apenas admins ou autorizados)
    if (getCurrentUserRole() === 'admin') {
        verificarNotificacoesAtraso();
    }
}

// Administração movida para admin.js — chamando inicializador se presente
if (typeof verificarAdminSalvo === 'function') verificarAdminSalvo();

// Ao carregar, aplica role salvo (se houver)
(function () {
    const savedRole = sessionStorage.getItem('sop_role') || 'guest';

    const savedEmail = sessionStorage.getItem('sop_user');
    const savedUserName = sessionStorage.getItem('sop_user_name');

    // Se não tem nome ou se o nome salvo é apenas números (matrícula), tenta buscar o nome real
    if (savedEmail && (!savedUserName || /^\d+$/.test(savedUserName))) {
        sbClient.from('app_users').select('full_name, nome, sobrenome').eq('email', savedEmail).single().then(res => {
            if (res.data) {
                let realName = '';
                if (res.data.full_name && !/^\d+$/.test(res.data.full_name)) {
                    realName = res.data.full_name;
                } else if (res.data.nome) {
                    realName = (res.data.nome + (res.data.sobrenome ? ' ' + res.data.sobrenome : '')).toUpperCase();
                }

                if (realName) {
                    sessionStorage.setItem('sop_user_name', realName);
                }
            }
        });
    }

    if (savedRole !== 'guest') {
        toggleLanding(false);
    }
    applyRoleToUI(savedRole);

    // Aba recarregada JÁ logada: começa a buscar os processos agora, em vez de esperar o
    // DOMContentLoaded (ver _interfacePronta). Aba nova (guest) continua carregando só depois do
    // login (core/auth.js) — mesma regra de egress de antes (docs/auditoria-egress-2026-09.md,
    // item 2). O guarda _carregarDadosPromise impede varredura dupla.
    if (savedRole !== 'guest') carregarDadosSupabase();
})();

// Expose helper to global (for onclick from HTML)
try { window.hideAdminPendings = hideAdminPendings; } catch (e) { /* ignore */ }

// --- FIM DA LGICA ADMINISTRATIVA ---


// ---- Cabeçalho da aba Processos: contagem das abas, faixa de números, chips de filtro ----
// (revisão de design de 07/10/2026; ver docs/revisao-design-tema-claro)

// Contagem das três abas, com o recorte de perfil mas sem os demais filtros — o número
// de cada aba não muda quando se filtra, só quando os dados mudam. Mesma regra de
// aprovado/arquivado do filtro da aba em updateReuniao().
function contarAbasProcessos(rows) {
    let ativos = 0, aprovados = 0, arquivados = 0;
    (rows || []).forEach(d => {
        const st = (d.status || "").toUpperCase().trim();
        const aprovado = st.includes("APROVADO") || st === "SEDUC";
        const arquivado = st.includes("ARQUIVADO");
        if (aprovado) aprovados++;
        if (arquivado) arquivados++;
        if (!aprovado && !arquivado) ativos++;
    });
    [['n-tab-ativos', ativos], ['n-tab-aprovados', aprovados], ['n-tab-arquivados', arquivados]].forEach(([id, n]) => {
        const el = document.getElementById(id);
        if (el) el.textContent = n;
    });
}

// Atalhos da faixa de números: cada um é um recorte por situação (status exato do banco).
const PROC_ATALHOS_STATUS = {
    todos: null,
    fiscal: ["ANÁLISE FISCAL", "DEVOLVIDO P/ REANÁLISE FISCAL"],
    analise: ["ANÁLISE FISCAL"],
    reanalise: ["DEVOLVIDO P/ REANÁLISE FISCAL"]
};
// "Com a GECOPE": os status da escala de statusPriority() de 0 a 5 (diligência, em análise/
// reanálise, aguardando análise/reanálise/aprovação). É calculado a partir dos status
// existentes, porque a lista de status vem do banco.
const ehStatusGecope = st => statusPriority(st) <= 5;
function listaStatusDoAtalho(chave) {
    if (chave !== 'gecope') return PROC_ATALHOS_STATUS[chave] || null;
    const vistos = new Set();
    (window.allData || []).forEach(d => { const st = (d.status || '').toString().toUpperCase().trim(); if (st && ehStatusGecope(st)) vistos.add(st); });
    return Array.from(vistos);
}
const PROC_ATALHOS_TITULO = {
    todos: ['Processos', 'bi-pin-angle-fill'],
    gecope: ['Processos com a GECOPE', 'bi-person-workspace'],
    fiscal: ['Processos com o fiscal (análise fiscal + reanálise fiscal)', 'bi-clipboard-check'],
    analise: ['Análise fiscal', 'bi-check2-circle'],
    reanalise: ['Reanálise fiscal', 'bi-calendar-event']
};

// Atalho "Prazo vencido" da faixa de números: independe do status (liga/desliga sozinho).
// Ver modules/processos/tratativas.js.
let _trtSoVencidos = false;
function limparFiltroTratativasVencidas() { _trtSoVencidos = false; }

function filtrarProcessosPorStatus(chave) {
    if (chave === 'todos') _trtSoVencidos = false;
    const alvo = listaStatusDoAtalho(chave);
    const sel = document.getElementById('meetingStatusSelect');
    if (!sel) return;
    Array.from(sel.options).forEach(o => {
        if (!o.value) return;
        o.selected = !alvo || alvo.includes(o.value.toUpperCase().trim());
    });
    if (typeof renderMultiSelectUI === 'function') renderMultiSelectUI(sel);
    updateReuniao();
}

// "Por fiscal": distribuição do recorte ativo na faixa (só admin e gerente; ver core/auth.js).
function abrirDistribuicaoFiscalAtual() {
    const chave = document.querySelector('.proc-strip-item.active')?.dataset.atalho || 'todos';
    const [titulo, icone] = PROC_ATALHOS_TITULO[chave] || PROC_ATALHOS_TITULO.todos;
    abrirBreakdownFiscal(listaStatusDoAtalho(chave), titulo, icone);
}

// Menu de filas (mesa de trabalho): cada fila de "Em tramitação" é um recorte exclusivo.
// Vindo de Aprovados/Arquivados/Atas, volta primeiro para Em tramitação.
function abrirFilaProcessos(chave) {
    const painelTrt = window.GecopeTratativasPainel && GecopeTratativasPainel.visivel;
    if (window.currentProcessesTab !== 'ativos' || painelTrt) switchProcessTab('ativos');
    if (chave === 'trt-vencido') {
        const ligar = !_trtSoVencidos;
        filtrarProcessosPorStatus('todos');   // limpa o status (e o próprio atalho)
        if (ligar) { _trtSoVencidos = true; updateReuniao(); }
        return;
    }
    _trtSoVencidos = false;
    filtrarProcessosPorStatus(chave);
}
window.abrirFilaProcessos = abrirFilaProcessos;

// Menu de filas recolhível: vira uma coluna estreita só com ícones, dando mais espaço à lista.
// Regra (07/12/2026): ao entrar na aba Processos o menu está SEMPRE recolhido; só abre quando o
// usuário pede (botão do topo do menu). Por isso a escolha não é lembrada entre visitas —
// core/shell.js chama recolherMenuFilas() a cada entrada na aba.
function aplicarMenuFilas(recolhido) {
    const mesa = document.getElementById('proc-mesa');
    const btn = document.getElementById('btn-recolher-filas');
    if (!mesa) return;
    mesa.classList.toggle('is-menu-recolhido', recolhido);
    if (btn) {
        btn.setAttribute('aria-expanded', String(!recolhido));
        btn.title = recolhido ? 'Expandir o menu' : 'Recolher o menu';
    }
}
function alternarMenuFilas() {
    const recolhido = !document.getElementById('proc-mesa')?.classList.contains('is-menu-recolhido');
    aplicarMenuFilas(recolhido);
}
window.alternarMenuFilas = alternarMenuFilas;

// Clicar em qualquer ponto "livre" do cartão abre "Ver detalhes" (mesmo efeito do botão do olho,
// que continua lá para teclado e leitor de tela). Só nos cartões de quem pode ver detalhes
// (data-detalhes). Não dispara ao clicar em controles do cartão (estrela, copiar, ficha, meta,
// apensos, ações), dentro da lista de apensos, nem quando o usuário acabou de selecionar texto.
if (mt.body) mt.body.addEventListener('click', ev => {
    const card = ev.target.closest('.pcard[data-detalhes]');
    if (!card) return;
    if (ev.target.closest('button, a, input, select, textarea, label, [role="button"], [onclick], .pcard-apensos')) return;
    if (String(window.getSelection ? window.getSelection() : '').trim()) return;
    abrirDetalhes(card.getAttribute('data-numero'));
});
function recolherMenuFilas() { aplicarMenuFilas(true); aplicarRecortesFila(false); }

// Recortes de Em tramitação (Todos / Com a GECOPE / Com a Fiscalização / ...): recolhidos por
// padrão, abrem pela seta ao lado de "Em tramitação" (ou sozinhos quando um recorte está ativo).
function aplicarRecortesFila(abrir) {
    const mesa = document.getElementById('proc-mesa');
    const btn = document.getElementById('btn-expandir-recortes');
    if (!mesa) return;
    mesa.classList.toggle('is-recortes-abertos', abrir);
    if (btn) {
        btn.setAttribute('aria-expanded', String(abrir));
        btn.title = abrir ? 'Recolher os recortes' : 'Mostrar os recortes (Com a GECOPE, Com a Fiscalização...)';
    }
}
function alternarRecortesFila() {
    aplicarRecortesFila(!document.getElementById('proc-mesa')?.classList.contains('is-recortes-abertos'));
}
window.alternarRecortesFila = alternarRecortesFila;
window.recolherMenuFilas = recolherMenuFilas;
// Limpa a preferência que versões anteriores gravavam (o menu não é mais lembrado).
try { localStorage.removeItem('gecope.processos.menuRecolhido'); } catch (e) { /* sem localStorage */ }
recolherMenuFilas();

function limparOrdenacaoProcessos() {
    currentSort.splice(0);   // mesmo array de window.currentSort
    updateReuniao();
}
window.limparOrdenacaoProcessos = limparOrdenacaoProcessos;

// Cabeçalho da área principal: diz em que fila o usuário está e o que ela significa.
const PROC_CABECALHO_FILA = {
    todos: ['Todos os processos', 'Tudo o que ainda não foi aprovado nem arquivado.'],
    gecope: ['Com a GECOPE', 'Dependem da equipe agora: em análise, em reanálise, aguardando e diligência.'],
    fiscal: ['Com a Fiscalização', 'Aguardando análise ou correção do fiscal antes de voltar à GECOPE.'],
    reanalise: ['Reanálise fiscal', 'Devolvidos ao fiscal para correção.'],
    analise: ['Análise fiscal', 'Ainda em análise pelo fiscal, antes de chegar à GECOPE.'],
    'trt-vencido': ['Prazo do fiscal vencido', 'A Fiscalização não cumpriu o prazo combinado nas tratativas com a GECOPE.'],
    personalizado: ['Recorte personalizado', 'Situações escolhidas no filtro de status.'],
};
// Resumo ao lado do título: o que está na lista agora (já com busca e filtros aplicados).
// Metas atrasadas só faz sentido em Em tramitação (aprovado conta como "Cumprido").
function atualizarPulsoMesa(rows) {
    const el = document.getElementById('pmesa-pulso');
    if (!el) return;
    const lista = rows || [];
    const emTramitacao = (window.currentProcessesTab || 'ativos') === 'ativos';
    let atrasadas = 0, prioritarios = 0, maisAntigo = null;
    lista.forEach(d => {
        if (emTramitacao && getMetaSt(d) === 'Atrasado') atrasadas++;
        if (d.prioritario) prioritarios++;
        if (d.dataAbertura instanceof Date && !isNaN(d.dataAbertura)) {
            const dias = Math.floor((Date.now() - d.dataAbertura) / 86400000);
            if (maisAntigo === null || dias > maisAntigo) maisAntigo = dias;
        }
    });
    const item = (valor, rotulo, cls, icone) => `<div class="pmesa-pulso-item${cls ? ' ' + cls : ''}">
        <span class="pmesa-pulso-val">${icone ? `<i class="bi ${icone}" aria-hidden="true"></i>` : ''}${valor}</span>
        <span class="pmesa-pulso-rot">${rotulo}</span></div>`;
    el.innerHTML = item(lista.length, lista.length === 1 ? 'processo' : 'processos', 'is-total')
        + (emTramitacao ? item(atrasadas, atrasadas === 1 ? 'meta atrasada' : 'metas atrasadas', atrasadas ? 'is-alerta' : 'is-zero', 'bi-alarm') : '')
        + item(prioritarios, prioritarios === 1 ? 'prioritário' : 'prioritários', prioritarios ? 'is-prior' : 'is-zero', 'bi-star-fill')
        + (maisAntigo === null ? '' : item(`${maisAntigo}<small>dias</small>`, 'mais antigo', 'is-idade ' + FX_FAIXAS_DIAS[FX_FAIXAS_DIAS.findIndex(f => maisAntigo <= f.ate)].cls, 'bi-hourglass-split'));
}

function atualizarCabecalhoMesa(atalhoAtivo) {
    const el = id => document.getElementById(id);
    if (!el('pmesa-titulo')) return;
    const aba = window.currentProcessesTab;
    let sobre = 'Em tramitação', titulo, desc;
    if (aba === 'aprovados') {
        sobre = 'Concluídos';
        titulo = 'Aprovados';
        desc = 'Aprovados pela GECOPE. O alerta indica processo tramitando em setor de risco de retorno para diligência.';
    } else if (aba === 'arquivados') {
        sobre = 'Encerrados';
        titulo = 'Arquivados';
        desc = 'Processos arquivados, para consulta.';
    } else {
        const chave = _trtSoVencidos ? 'trt-vencido' : (atalhoAtivo || 'personalizado');
        [titulo, desc] = PROC_CABECALHO_FILA[chave] || PROC_CABECALHO_FILA.personalizado;
    }
    el('pmesa-sobre').textContent = sobre;
    el('pmesa-titulo').textContent = titulo;
    el('pmesa-desc').textContent = desc;
}

function _selecaoMultiProcessos(sel) {
    const opcoes = Array.from(sel?.options || []).filter(o => o.value);
    const marcadas = opcoes.filter(o => o.selected);
    return { opcoes, marcadas, todas: opcoes.length > 0 && marcadas.length === opcoes.length };
}

function _rotuloMulti(marcadas) {
    const nomes = marcadas.map(o => o.text);
    if (nomes.length === 0) return 'nenhum';
    return nomes.length <= 2 ? nomes.join(', ') : `${nomes.length} selecionados`;
}

// Cascata Distrito -> Fiscal: com distritos filtrados, a lista de fiscais passa a ter só quem
// tem processo neles. Quem já estava marcado e continua na lista continua marcado; se o fiscal
// estava em "Todos", segue em "Todos" (inclusive ao voltar o distrito para "Todos"). Se nenhum
// dos marcados sobrar, volta a todos — nunca deixa o usuário com a lista vazia sem explicação.
function sincronizarFiscaisComDistrito() {
    if (!mt.distrito || !mt.fiscal || typeof fillSelect !== 'function') return;
    const base = Array.isArray(window.allData) && window.allData.length ? window.allData : (mtBase || []);
    const dist = _selecaoMultiProcessos(mt.distrito);
    const recorte = dist.todas || dist.opcoes.length === 0
        ? base
        : base.filter(d => dist.marcadas.some(o => o.value === rotuloEntidade('distritoOperacional', d.distritoOperacional)));

    const antes = _selecaoMultiProcessos(mt.fiscal);
    const marcadosAntes = new Set(antes.marcadas.map(o => o.value));
    const eraTodos = antes.todas || antes.opcoes.length === 0;

    fillSelect(mt.fiscal, recorte.map(d => d.fiscal));  // volta tudo marcado
    if (eraTodos) return;
    const agora = Array.from(mt.fiscal.options).filter(o => o.value);
    if (!agora.some(o => marcadosAntes.has(o.value))) return;
    agora.forEach(o => { o.selected = marcadosAntes.has(o.value); });
    if (typeof renderMultiSelectUI === 'function') renderMultiSelectUI(mt.fiscal);
}
window.sincronizarFiscaisComDistrito = sincronizarFiscaisComDistrito;

// Chips dos filtros ativos, estado da faixa de números e do botão "Mais filtros".
function atualizarEstadoFiltrosProcessos() {
    const el = id => document.getElementById(id);
    const status = _selecaoMultiProcessos(el('meetingStatusSelect'));
    const distrito = _selecaoMultiProcessos(el('meetingDistritoSelect'));
    const fiscal = _selecaoMultiProcessos(el('meetingFiscalSelect'));
    const contratante = _selecaoMultiProcessos(el('meetingContratanteSelect'));
    const contratada = _selecaoMultiProcessos(el('meetingContratadaSelect'));
    const meta = el('meetingMetaSelect');
    const prior = el('meetingPrioritarioSelect');
    const busca = (el('meetingSearch')?.value || '').trim();
    const fiscalVisivel = !el('meetingFiscalSelect')?.closest('.proc-toolbar-field')?.hidden;

    // 1) Faixa de números: destaca o atalho que corresponde ao status selecionado.
    let ativo = null;
    if (status.todas || status.opcoes.length === 0) ativo = 'todos';
    else {
        const marcados = status.marcadas.map(o => o.value.toUpperCase().trim()).sort().join('|');
        Object.keys(PROC_ATALHOS_STATUS).concat('gecope').forEach(k => {
            const v = listaStatusDoAtalho(k);
            if (v && v.length && [...v].sort().join('|') === marcados) ativo = k;
        });
    }
    atualizarCabecalhoMesa(ativo);
    // Recorte diferente de "Todos" ativo: mostra os recortes, para o usuário ver onde está.
    if ((ativo && ativo !== 'todos') || _trtSoVencidos) aplicarRecortesFila(true);
    document.querySelectorAll('.proc-strip-item').forEach(b => {
        const on = b.dataset.atalho === 'trt-vencido' ? _trtSoVencidos : (!_trtSoVencidos && b.dataset.atalho === ativo);
        b.classList.toggle('active', on);
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });

    // 2) Chips.
    const chips = [];
    if (!status.todas && status.opcoes.length) chips.push(['status', `Status: ${_rotuloMulti(status.marcadas)}`]);
    if (!distrito.todas && distrito.opcoes.length) chips.push(['distrito', `Distrito: ${_rotuloMulti(distrito.marcadas)}`]);
    if (fiscalVisivel && !fiscal.todas && fiscal.opcoes.length) chips.push(['fiscal', `Fiscal: ${_rotuloMulti(fiscal.marcadas)}`]);
    if (meta && meta.value) chips.push(['meta', `Meta: ${meta.options[meta.selectedIndex]?.text || meta.value}`]);
    if (prior && prior.value) chips.push(['prior', `Prioritário: ${prior.options[prior.selectedIndex]?.text || prior.value}`]);
    if (!contratante.todas && contratante.opcoes.length) chips.push(['contratante', `Contratante: ${_rotuloMulti(contratante.marcadas)}`]);
    if (!contratada.todas && contratada.opcoes.length) chips.push(['contratada', `Contratada: ${_rotuloMulti(contratada.marcadas)}`]);
    if (_trtSoVencidos) chips.push(['trt-vencido', 'Prazo da Fiscalização vencido']);
    if (busca) chips.push(['busca', `Busca: “${busca.length > 28 ? busca.slice(0, 28) + '…' : busca}”`]);
    const caixa = el('proc-chips');
    if (caixa) {
        caixa.hidden = chips.length === 0;
        const esc = window.escapeHTML || (t => String(t));
        caixa.innerHTML = chips.map(([k, t]) =>
            `<span class="proc-chip">${esc(t)}<button type="button" class="proc-chip-x" aria-label="Remover filtro: ${esc(t)}" onclick="removerFiltroProcessos('${k}')"><i class="bi bi-x-lg"></i></button></span>`
        ).join('') + (chips.length ? '<button type="button" class="proc-chips-limpar" onclick="document.getElementById(\'btn-reuniao-clear\').click()">Limpar filtros</button>' : '');
    }

    // 3) "Mais filtros" mostra quantos dos filtros guardados nele estão ativos.
    const nMais = (meta && meta.value ? 1 : 0) + (prior && prior.value ? 1 : 0)
        + (!contratante.todas && contratante.opcoes.length ? 1 : 0) + (!contratada.todas && contratada.opcoes.length ? 1 : 0);
    const badge = el('mais-filtros-contagem');
    if (badge) { badge.textContent = nMais; badge.hidden = nMais === 0; }

    ajustarAlturaBarraProcessos();
}

function removerFiltroProcessos(chave) {
    const sel = id => document.getElementById(id);
    const marcarTodas = s => {
        if (!s) return;
        Array.from(s.options).forEach(o => { if (o.value) o.selected = true; });
        if (typeof renderMultiSelectUI === 'function') renderMultiSelectUI(s);
    };
    if (chave === 'status') marcarTodas(sel('meetingStatusSelect'));
    else if (chave === 'distrito') { marcarTodas(sel('meetingDistritoSelect')); sincronizarFiscaisComDistrito(); }
    else if (chave === 'fiscal') marcarTodas(sel('meetingFiscalSelect'));
    else if (chave === 'contratante') marcarTodas(sel('meetingContratanteSelect'));
    else if (chave === 'contratada') marcarTodas(sel('meetingContratadaSelect'));
    else if (chave === 'meta') sel('meetingMetaSelect').value = '';
    else if (chave === 'prior') sel('meetingPrioritarioSelect').value = '';
    else if (chave === 'busca') sel('meetingSearch').value = '';
    else if (chave === 'trt-vencido') _trtSoVencidos = false;
    updateReuniao();
}

// A barra de filtros fica fixa ao rolar; o cabeçalho da tabela (também fixo) precisa
// saber a altura dela para não ficar escondido por baixo.
function ajustarAlturaBarraProcessos() {
    const barra = document.querySelector('#pane-reuniao .proc-toolbar');
    const pane = document.getElementById('pane-reuniao');
    if (barra && pane && barra.offsetHeight) pane.style.setProperty('--proc-toolbar-h', barra.offsetHeight + 'px');
}
window.addEventListener('resize', () => ajustarAlturaBarraProcessos());

// ---- Ficha da obra por cima da lista de Processos ----
// A ficha mora no módulo Mapa de Obras (gecope_mapa_obras.html), que é uma página própria. Para
// abri-la sem tirar o usuário da lista, uma segunda cópia dessa página (?embed=1&ficha=1) fica
// num iframe em tela cheia, invisível, criado só no primeiro clique. Nesse modo a página esconde o
// mapa e só mostra a ficha (assets/css/mapa-obras.css, html.ficha-so). A conversa é por
// postMessage, só entre mesma origem:
//   aqui -> iframe : gecope-abrir-ficha {codigo_obra, municipio} | gecope-ficha-fechar
//   iframe -> aqui : gecope-ficha-pronta | gecope-ficha-resultado {ok, motivo} | gecope-ficha-fechada
// O iframe é mantido: do segundo clique em diante a ficha abre sem recarregar a página.
const FICHA_OBRA_AVISOS = {
    'sem-vinculo': 'Este processo não tem obra vinculada.',
    'sem-obra': 'Esta obra não está na base de contratos: já foi encerrada ou está fora da sua carteira.',
    'tempo': 'A ficha demorou demais para carregar. Feche e tente de novo.',
    'erro': 'Não foi possível carregar os dados da obra. Verifique a conexão e tente de novo.'
};
const _fichaObra = { overlay: null, frame: null, pronta: false, pedido: null };

// Botão de copiar o número do processo, ao lado do NUP na lista.
function botaoCopiarProcessoHTML(d) {
    const nup = String(d.processo || '');
    if (!nup) return '';
    return `<button type="button" class="proc-copiar-btn" data-copiar-proc="${escapeHTML(nup)}" title="Copiar número do processo" aria-label="${escapeHTML(`Copiar o número do processo ${nup}`)}"><i class="bi bi-copy" aria-hidden="true"></i></button>`;
}

async function _copiarTexto(texto) {
    if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(texto);
        return;
    }
    // http sem contexto seguro: cai no execCommand
    const ta = document.createElement('textarea');
    ta.value = texto;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    if (!ok) throw new Error('execCommand falhou');
}

async function copiarNumeroProcesso(btn) {
    const nup = btn.dataset.copiarProc || '';
    const icone = btn.querySelector('i');
    let ok = true;
    try { await _copiarTexto(nup); } catch (e) { ok = false; }
    clearTimeout(btn._copiarTimer);
    btn.classList.toggle('is-copiado', ok);
    btn.classList.toggle('is-erro', !ok);
    if (icone) icone.className = ok ? 'bi bi-check2' : 'bi bi-x-lg';
    btn.title = ok ? 'Copiado!' : 'Não foi possível copiar';
    btn.setAttribute('aria-label', ok ? `Número ${nup} copiado` : 'Não foi possível copiar o número');
    btn._copiarTimer = setTimeout(() => {
        btn.classList.remove('is-copiado', 'is-erro');
        if (icone) icone.className = 'bi bi-copy';
        btn.title = 'Copiar número do processo';
        btn.setAttribute('aria-label', `Copiar o número do processo ${nup}`);
    }, 1800);
}

function botaoFichaObraHTML(d) {
    const temObra = !!d.codigoObra;
    const rotulo = temObra ? 'Abrir a ficha da obra' : 'Processo sem obra vinculada';
    const acessivel = temObra ? `Abrir a ficha da obra do processo ${d.processo}` : rotulo;
    return `<button type="button" class="proc-ficha-btn" data-ficha-proc="${escapeHTML(String(d.id))}" title="${escapeHTML(rotulo)}" aria-label="${escapeHTML(acessivel)}"${temObra ? '' : ' aria-disabled="true"'}><i class="bi bi-file-earmark-text" aria-hidden="true"></i></button>`;
}

function _fichaObraCriarOverlay() {
    if (_fichaObra.overlay) return _fichaObra.overlay;
    const overlay = document.createElement('div');
    overlay.id = 'ficha-obra-overlay';
    overlay.className = 'ficha-obra-overlay';
    overlay.innerHTML = `
        <div class="ficha-obra-estado" role="status" aria-live="polite">
            <span class="ficha-obra-spinner" aria-hidden="true"></span>
            <span class="ficha-obra-msg">Abrindo a ficha da obra…</span>
            <button type="button" class="ficha-obra-fechar">Fechar</button>
        </div>
        <iframe class="ficha-obra-frame" title="Ficha da obra" allow="geolocation"></iframe>`;
    document.body.appendChild(overlay);
    overlay.querySelector('.ficha-obra-fechar').addEventListener('click', fecharFichaObraProcesso);
    // clicar no fundo enquanto carrega ou mostra um aviso também fecha
    overlay.addEventListener('click', (e) => {
        if (e.target === overlay && overlay.dataset.estado !== 'aberta') fecharFichaObraProcesso();
    });
    _fichaObra.overlay = overlay;
    _fichaObra.frame = overlay.querySelector('iframe');
    return overlay;
}

function _fichaObraEstado(estado, mensagem) {
    const overlay = _fichaObra.overlay;
    if (!overlay) return;
    overlay.dataset.estado = estado;   // vazio | carregando | aviso | aberta
    const msg = overlay.querySelector('.ficha-obra-msg');
    if (mensagem && msg) msg.textContent = mensagem;
}

function _fichaObraEnviarPedido() {
    const p = _fichaObra.pedido;
    if (!p || !_fichaObra.pronta || !_fichaObra.frame?.contentWindow) return;
    const janela = _fichaObra.frame.contentWindow;
    // o iframe só lê o tema ao carregar; se o usuário trocou de tema depois, acompanha agora
    janela.postMessage({ tipo: 'gecope-tema', dark: document.body.classList.contains('theme-dark') }, window.location.origin);
    janela.postMessage({ tipo: 'gecope-abrir-ficha', codigo_obra: p.codigo_obra, municipio: p.municipio }, window.location.origin);
}

// Pré-carga: a espera do primeiro clique é a página do mapa carregar e buscar as obras. Então o iframe é
// criado antes — quando o ponteiro/foco chega a um botão de ficha, ou, na falta disso, alguns segundos
// depois de a lista aparecer (com a aba ociosa). Depois de pronto, o pedido abre a ficha direto.
function precarregarFichaObra() {
    _fichaObraCriarOverlay();
    if (!_fichaObra.frame.getAttribute('src')) {
        _fichaObra.frame.setAttribute('src', 'gecope_mapa_obras.html?embed=1&ficha=1');
    }
}

function agendarPrecargaFichaObra() {
    if (_fichaObra.precargaAgendada || _fichaObra.frame) return;
    _fichaObra.precargaAgendada = true;
    setTimeout(() => {
        const aba = document.getElementById('pane-reuniao');
        const aguardar = window.requestIdleCallback || (fn => setTimeout(fn, 500));
        if (!aba || !aba.classList.contains('active')) { _fichaObra.precargaAgendada = false; return; }  // tenta de novo no próximo render da lista
        aguardar(() => precarregarFichaObra());
    }, 2500);
}

function abrirFichaObraProcesso(btn) {
    if (!btn) return;
    const id = btn.dataset.fichaProc;
    const d = (window.allData || []).find(r => String(r.id) === String(id));
    if (!d || !d.codigoObra) {
        // Aviso no próprio botão apagado: o title já explica, mas toque/teclado não o mostram.
        _fichaObraCriarOverlay();
        _fichaObraEstado('aviso', FICHA_OBRA_AVISOS['sem-vinculo']);
        return;
    }
    const overlay = _fichaObraCriarOverlay();
    _fichaObra.pedido = { codigo_obra: d.codigoObra, municipio: d.municipio || '' };
    _fichaObra.origem = btn;
    _fichaObraEstado('carregando', 'Abrindo a ficha da obra…');
    if (!_fichaObra.frame.getAttribute('src')) {
        _fichaObra.frame.setAttribute('src', 'gecope_mapa_obras.html?embed=1&ficha=1');   // envia o pedido em gecope-ficha-pronta
    } else {
        _fichaObraEnviarPedido();
    }
    overlay.querySelector('.ficha-obra-fechar').focus({ preventScroll: true });
}

function fecharFichaObraProcesso() {
    if (!_fichaObra.overlay) return;
    _fichaObra.pedido = null;
    _fichaObraEstado('', '');
    try { _fichaObra.frame?.contentWindow?.postMessage({ tipo: 'gecope-ficha-fechar' }, window.location.origin); } catch (e) { /* iframe ainda não pronto */ }
    // devolve o foco ao botão de onde a ficha saiu (a lista pode ter sido redesenhada)
    const id = _fichaObra.origem?.dataset?.fichaProc;
    _fichaObra.origem = null;
    const alvo = id && document.querySelector(`#meetingTableBody .proc-ficha-btn[data-ficha-proc="${CSS.escape(String(id))}"]`);
    if (alvo) alvo.focus({ preventScroll: true });
}

window.addEventListener('message', (e) => {
    const frame = _fichaObra.frame;
    if (!frame || e.origin !== window.location.origin || e.source !== frame.contentWindow) return;
    const d = e.data;
    if (!d) return;
    if (d.tipo === 'gecope-ficha-pronta') {
        _fichaObra.pronta = true;
        _fichaObraEnviarPedido();
    } else if (d.tipo === 'gecope-ficha-resultado') {
        if (!_fichaObra.pedido) return;   // fechada enquanto carregava
        if (d.ok) {
            _fichaObraEstado('aberta', '');
            try { frame.contentWindow.focus(); } catch (err) { /* noop */ }
        } else {
            _fichaObraEstado('aviso', FICHA_OBRA_AVISOS[d.motivo] || FICHA_OBRA_AVISOS.erro);
            if (d.motivo === 'erro' || d.motivo === 'tempo') {
                // a carga do mapa falhou: recarrega o iframe em segundo plano para o próximo clique tentar de novo
                _fichaObra.pronta = false;
                _fichaObra.pedido = null;
                frame.setAttribute('src', 'gecope_mapa_obras.html?embed=1&ficha=1&t=' + Date.now());
            }
        }
    } else if (d.tipo === 'gecope-ficha-fechada') {
        if (_fichaObra.overlay?.dataset.estado === 'aberta') fecharFichaObraProcesso();
    }
});

document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && _fichaObra.overlay?.dataset.estado && !e.defaultPrevented) fecharFichaObraProcesso();
});

if (mt.body) {
    ['pointerover', 'focusin'].forEach(tipo => mt.body.addEventListener(tipo, (e) => {
        if (!_fichaObra.frame && e.target.closest?.('.proc-ficha-btn:not([aria-disabled="true"])')) precarregarFichaObra();
    }));
    mt.body.addEventListener('click', (e) => {
        const btnCopiar = e.target.closest('.proc-copiar-btn');
        if (btnCopiar) {
            e.stopPropagation();
            copiarNumeroProcesso(btnCopiar);
            return;
        }
        const btn = e.target.closest('.proc-ficha-btn');
        if (!btn) return;
        e.stopPropagation();
        if (btn.getAttribute('aria-disabled') === 'true') {
            _fichaObraCriarOverlay();
            _fichaObraEstado('aviso', FICHA_OBRA_AVISOS['sem-vinculo']);
            return;
        }
        abrirFichaObraProcesso(btn);
    });
}
