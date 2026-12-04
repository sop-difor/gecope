(async function(){
try{
// lê os tokens de cor direto do :root (assets/css/mapa-obras.css) — regra da Fase 2:
// nenhuma cor pode ser hardcoded aqui e também no CSS; o JS só tem a leitura, o CSS
// é a única fonte da verdade da paleta.
// getComputedStyle(document.documentElement) é um objeto VIVO: depois que a classe
// 'theme-dark' entra/sai da raiz, reler _tok() já devolve os valores do outro tema.
// readTokens() reaproveita isso na troca ao vivo de tema (Bloco 6) — ver repaintTheme().
const _cs=getComputedStyle(document.documentElement);
const _tok=k=>_cs.getPropertyValue(k).trim();
function readTokens(){ return {
  ng:_tok('--ng'), ngRgb:_tok('--ng-rgb'), amber:_tok('--amber'),
  statusExec:_tok('--status-exec'), statusOk:_tok('--status-ok'), statusWait:_tok('--status-wait'), statusStop:_tok('--status-stop'),
  mapBase:_tok('--map-base'), mapOpenFill:_tok('--map-open-fill'), mapOpenBorder:_tok('--map-open-border'),
  mapGroupBorder:_tok('--map-group-border'), mapStateFill:_tok('--map-state-fill'), mapStateHover:_tok('--map-state-hover'),
  textBrightest:_tok('--text-brightest'),
  // Bloco 4: cor das linhas de hover/seleção do mapa e a fórmula da coroplética
  // (opacidade = floor + span·t). Vêm do CSS por tema; fallback = valores de sempre.
  mapLine:_tok('--map-line')||_tok('--text-brightest'),
  choroFloor:parseFloat(_tok('--choro-floor'))||0.10, choroSpan:parseFloat(_tok('--choro-span'))||0.62,
  // Etapa C — cinza de "sem correspondência" (filtro ativo, 0 contratos na área).
  // Tokens --nomatch-* definidos nos dois temas; CSS é a única fonte da cor.
  nomatchFill:_tok('--nomatch-fill'), nomatchBorder:_tok('--nomatch-border'),
  // Modo Replanilhamentos — área com amostra pequena demais para entrar na escala.
  amostraFill:_tok('--amostra-fill'), amostraOpacity:parseFloat(_tok('--amostra-opacity'))||0.40,
  // Cores por engenheiro eletricista (distritos operacionais) — ver ENGENHEIRO_DISTRITOS.
  engLarissa:_tok('--eng-larissa'), engErasmo:_tok('--eng-erasmo'), engFilipe:_tok('--eng-filipe'), engBreno:_tok('--eng-breno'),
}; }
// TOKENS continua const (referência estável usada em todo o arquivo); na troca de
// tema o conteúdo é reescrito no lugar com Object.assign, não trocado o objeto.
const TOKENS=readTokens();
document.body.classList.add('boot-loading'); // pulso nos KPIs/gráficos até a 1ª carga de dados terminar (sucesso ou erro)

let GEO, ESTADO, GRP, MUN, DISTRITOS, NAMEIDX;
// Estado da barra de status — declarado AQUI, antes de qualquer chamada possível a
// setStatus()/showDataError() (que grava nestas duas variáveis). Quando ficavam junto de
// setStatus (mais abaixo), uma falha no GeoJSON chamava setStatus dentro da zona morta
// temporal do `let` e lançava ReferenceError: o overlay de erro nunca aparecia.
let _lastStatus=null; // últimos args — replay na troca de tema (o dot lê TOKENS.ng/amber inline)
let _statusObras=null; // último status do modo Obras, para a volta de Replanilhamentos (ver setStatus)
// O botão "Tentar novamente" precisa funcionar já na falha do GeoJSON, que acontece antes
// de o resto do arquivo ser avaliado.
{ const _retry=document.getElementById('dataErrorRetry'); if(_retry) _retry.onclick=()=>location.reload(); }
// ARRANQUE EM PARALELO. Antes: GeoJSON → (montar camadas) → token da sessão → contratos →
// demais tabelas, tudo em série. O GeoJSON (~450KB) e a cadeia token → dados não dependem
// um do outro: os dois downloads começam agora, no mesmo instante, e o `await` do geo só
// acontece adiante (logo antes de DB precisar de MUN/DISTRITOS). O prefetch dos dados é
// disparado junto (ver _prefetchDados) e loadData() apenas o consome.
const _fetchJson=u=>fetch(u).then(r=>{ if(!r.ok) throw new Error('HTTP '+r.status+' em '+u); return r.json(); });
const _geoP=Promise.all([
  _fetchJson('assets/geo/ce-municipios.json'),
  _fetchJson('assets/geo/ce-estado.json'),
  _fetchJson('assets/geo/ce-blocos.json'),
  _fetchJson('assets/geo/ce-referencia.json'),
]);
_geoP.catch(()=>{}); // o erro real é tratado no await, mais adiante — evita só o "unhandled rejection" no intervalo
const _tokenP=obterTokenSessao();
// Declarada no começo: o botão "Voltar" a chama por onmouseenter inline, e este arquivo é módulo
// (tem `await` no topo) — o `window.` só existe depois de executado, então antes do GeoJSON chegar
// o hover dava ReferenceError.
// prefetch leve da página de destino ao passar o mouse no botão "Voltar"
function prefetchPagina(url){
  if(document.querySelector(`link[rel="prefetch"][href="${url}"]`)) return;
  const link=document.createElement('link'); link.rel='prefetch'; link.href=url; document.head.appendChild(link);
}
window.prefetchPagina=prefetchPagina;
/* ============================================================
   CONEXÃO COM O SUPABASE
   URL/chave vêm de config.js (window.SUPABASE_URL/KEY), a mesma
   fonte usada pelo resto do GECOPE — carregue config.js e database.js
   antes deste script. Plano de permissões por papel (Fase 2): esta
   página deixou de ser pública — exige sessão do GECOPE. As tabelas
   abaixo têm RLS de leitura só para usuários autenticados com papel
   válido (admin/gerente/fiscal/externo); a antiga policy pública
   (role anon) foi removida (ver sql/fechar_acesso_publico_contratos.sql).
   Se o Supabase estiver inacessível, ou não houver sessão, o painel
   mostra um erro explícito (showDataError) — não há dataset de demonstração.
   ============================================================ */
const SB_URL=window.SUPABASE_URL;
// Token da sessão logada do GECOPE — usado como Authorization em vez da chave
// anônima fixa, para que o RLS saiba QUEM está pedindo os dados (antes, todo
// pedido ia como role anon, então não dava pra restringir por papel no banco).
// window.sbClient vem de database.js (mesmo cliente do resto do GECOPE, com
// storage guard e refresh automático). null se não houver sessão ativa.
let SESSION_TOKEN=null;
let SESSION_UID=null; // id do usuário da sessão — chave do cache de sessionStorage (não vazar dados entre contas)
async function obterTokenSessao(){
  try{
    for(let i=0;i<20 && !window.sbClient;i++){ await new Promise(r=>setTimeout(r,100)); }
    if(!window.sbClient) return null;
    const {data}=await window.sbClient.auth.getSession();
    SESSION_UID=data?.session?.user?.id ?? SESSION_UID;
    return data?.session?.access_token ?? null;
  }catch{ return null; }
}
// Token VIGENTE para cada rodada de requisições. SESSION_TOKEN é só o retrato do arranque:
// o JWT do Supabase vence em ~1h e o supabase-js o renova por baixo (autoRefreshToken), então
// quem já está com o painel aberto há um tempo (apresentação, aba esquecida) e troca de modo
// ou reabre o Cronograma mandaria um Bearer vencido e tomaria 401. getSession() lê da memória
// e só vai à rede se o token estiver perto de vencer — barato de chamar a cada fetchTable.
async function tokenVigente(){
  try{
    if(window.sbClient){
      const {data}=await window.sbClient.auth.getSession();
      const t=data?.session?.access_token;
      if(t){ SESSION_TOKEN=t; return t; }
    }
  }catch{ /* cai no último token conhecido */ }
  return SESSION_TOKEN;
}
// Papel do usuário logado (E1) — decide se o modo Replanilhamentos é OFERECIDO. Não é
// controle de acesso: o gate real é a view no banco, que devolve 0 linhas para quem não
// for admin/gerente. Aqui só evitamos mostrar um botão que levaria a uma tela vazia.
// app_users libera SELECT a qualquer autenticado (policy "Usuários autenticados podem
// ver perfis"), então esta consulta não depende de papel nenhum para funcionar.
let USER_PAPEL=null;
async function obterPapelUsuario(){
  try{
    if(!window.sbClient) return null;
    const {data}=await window.sbClient.auth.getSession();
    const email=data?.session?.user?.email; if(!email) return null;
    // ilike, não eq: public.meu_papel() casa por lower(email)=lower(jwt.email), e uma
    // comparação exata aqui deixaria um admin com e-mail gravado em caixa diferente
    // invisível para o front-end embora a view lhe devolva tudo.
    const {data:rows,error}=await window.sbClient
      .from('app_users').select('role').ilike('email',email).limit(1);
    if(error) throw error;
    return rows&&rows[0] ? rows[0].role : null;
  }catch(e){ console.warn('Não foi possível ler o papel do usuário:',e.message||e); return null; }
}
function podeVerReplanilhamentos(){ return PAPEIS_REPLAN.includes(USER_PAPEL); }
// Papel que não pôde ser lido (rede oscilando, usuário fora de app_users) é diferente
// de papel negado. Esconder o modo nesse caso faria um admin legítimo não achar o
// painel e não ter como descobrir por quê. Como o portão de verdade é a view no banco
// — que devolve 0 linhas e cai na mensagem de acesso restrito — errar para o lado de
// OFERECER é barato aqui, e errar para o lado de esconder é caro.
// Exige sessão: sem ela o papel não é "indeterminado", é inexistente — e a página
// inteira já está atrás do aviso de login.
function papelIndefinido(){ return USER_PAPEL===null && !!SESSION_TOKEN; }

const SB_KEY=window.SUPABASE_KEY;
const SB_TABLE='contratos_edificacao';
const SB_COMISSAO='comissao_fiscalizacao';
const SB_ADITIVOS='aditivos_contrato';
const SB_FICHA='ficha_contrato';
const SB_MEDICOES='medicoes'; // Etapa B: curva de evolução da medição na aba Resumo
const SB_ELETRICA='eletrica_vistorias'; // Fase 1 da aba "Elétrica" — relatórios de vistoria elétrica por obra
// só as colunas realmente usadas em mapRow()/openModal() — evita select=* (a tabela
// tem ~38 colunas, várias nunca lidas pelo app) e o payload extra que vem junto.
const CONTRATOS_COLS=['id_obra','nr_contrato_sop','codigo_obra','descricao_obra','descricao_tipo_contrato',
  'contratada','contratante','municipio','status_contrato','status_obra','data_assinatura','data_inicio_real',
  'valor_atual_contrato','valor_atual','valor_original','total_aditivo','total_reajuste','total_realinhado',
  'dias_paralisado','data_fim_previsto','distrito_operacional','nr_contrato_ext','nr_contrato_sic','nr_os',
  'prazo_execucao','prazo_vigencia_contrato',
  'data_fim_vigencia_contrato','cnpj_contratada','cnpj_contratante','atualizado_em',
  // bloco Valores/Dados da obra da Ficha (revisão de 05/11/2026): a base tem fonte e valor PI em 100% das obras
  'fonte_recurso','valor_pi'].join(',');
// prazo_execucao/prazo_vigencia_contrato: prazo ORIGINAL contratado em dias (aba
// Aditivos de prazo). nr_os: nº da ordem de serviço (bloco Detalhes do Resumo).
const COMISSAO_COLS='id_obra,nome_completo,nome_referencia,tipo,matricula,atualizado_em';
// aditivos_contrato/ficha_contrato não têm id_obra — a chave de junção com
// contratos_edificacao é nr_contrato_sop (texto, já denormalizado nas duas tabelas,
// evita depender de ficha_contrato.id_contrato pra cruzar com aditivos_contrato).
// data_publicacao é a data que a coluna "Publicação" das tabelas de aditivos mostra
// (antes ela exibia data_assinatura por engano — 92% dos aditivos têm as duas datas
// diferentes). observacao é a descrição textual do aditivo, exibida como linha de
// apoio nas tabelas. data_protocolo existe na tabela mas ainda não é exibida.
const ADITIVOS_COLS='nr_contrato_sop,nr_aditivo,tipo_aditivo,observacao,valor_aprovado,valor_supressao,valor_repercussao,execucao_aprovado,prazo_aprovado,nr_protocolo,data_assinatura,data_publicacao';
// ficha_contrato é NÍVEL CONTRATO (1 linha por nr_contrato_sop, agrega todas as obras).
// valor_original/valor_atual entram para o "contexto do contrato" nos contratos multi-obra.
const FICHA_COLS='nr_contrato_sop,total_medido,percentual_total_medido,valor_original,valor_atual';
// medicoes: junção por id_obra (como comissao_fiscalizacao). Alimenta a tabela mensal
// da aba Medições e a curva "Evolução da medição" do Resumo.
// Colunas de valor (todas POR PERÍODO, não acumuladas): `valor_medido` = bruto medido;
// `valor_ref_glosa` = glosa do período; `total` = LÍQUIDO (bruto − glosa − retenções).
// O "total medido" e a curva usam `total` (líquido); a tabela mostra os 3.
// A situação da medição é sigla_status_medicao (a coluna "status" não existe — o SELECT
// com ela fazia o PostgREST devolver 400 e a aba Medições/curva ficavam sempre vazias).
const MEDICOES_COLS='id_obra,id_medicao,periodo,nr_medicao,valor_medido,valor_ref_glosa,valor_atual,nr_protocolo,total,sigla_status_medicao';
// eletrica_vistorias: metadados dos relatórios de vistoria elétrica (o arquivo em si
// fica no Google Drive — ver supabase/functions/eletrica-drive-token). excluido_em
// filtrado aqui (não é policy: soft delete, ver sql/create_eletrica_vistorias.sql).
// Sem drive_file_id nem link do Drive: o Drive é privado (403 pra quem não é dono), então
// o download passa pela Edge Function eletrica-drive-download, que recebe só o `id`.
const ELETRICA_COLS='id,id_obra,data_vistoria,responsavel_nome,nup_processo,observacao,arquivo_nome_original,criado_em';
const SB_ELETRICA_AGENDA='eletrica_vistorias_agendadas'; // agendamento de vistoria (obra+data+responsável), pedido do usuário 24/09/2026
// realizada_em (sql/add_realizada_eletrica_vistorias_agendadas.sql, 29/09/2026): confirmação do
// engenheiro de que a vistoria aconteceu, independente de relatório — ver statusAgendamentoEletrica().
const ELETRICA_AGENDA_COLS='id,id_obra,data_planejada,responsavel_nome,realizada_em,criado_em';
// referência estática dos códigos de situação da medição (STM) exibida na aba
// Medições — só rótulos, não vem do banco (o modelo do usuário traz esta lista).
const STM_LEGENDA=[
  ['ABE','Aberta'],['ACR','Aguardando correção'],['AVA','Aguardando validação'],['APT','Aguardando protocolo'],
  ['AAS','Aguardando assinatura'],['AFI','Aguardando financeiro'],['ECD','Em conferência de docs.'],['FEC','Fechada'],
];
// carteira ativa = tudo que não é "concluído/encerrado" (ver statusBucket) — é o recorte
// que a SOP-CE de fato gerencia; os outros ~90% do histórico só aparecem sob demanda
// (toggle "Histórico completo"), porque não mudam mais e só diluiriam os KPIs/gráficos.
const ACTIVE_STATUSES=['Em Execução','Aguardando OS','Paralisada'];

// aba "Elétrica" (Fase 1) — só eletrica/admin veem o formulário de novo relatório
// (a trava real é a RLS de eletrica_vistorias, ver sql/create_eletrica_vistorias.sql;
// isso aqui só evita OFERECER o formulário a quem não pode gravar — mesmo espírito
// de PAPEIS_REPLAN, algumas linhas abaixo).
const PAPEIS_ELETRICA_ESCRITA=['eletrica','admin'];
// marcos visuais de medição (ticks) na aba "Elétrica" do modal da obra — só
// informativo, sempre 50/70/90 (Q4 do grill de 25/09/2026: desacoplado do limiar do
// painel abaixo, que mudou de marcos múltiplos para um único corte).
const MARCOS_ELETRICA=[50,70,90];
// limiar único (Q4 do grill de 25/09/2026, substitui os marcos 50/70/90 que o painel
// lateral usava antes): decide quem entra nos cards "A Vistoriar"/"Agendadas" do
// painel — painel "limpo", só obras já perto da entrega. Não afeta os ticks acima.
const LIMIAR_ELETRICA=75;

// ---- modo Replanilhamentos (E1) ----
// Fonte única: a view já resolve fila/despacho/data de despacho/fiscal/obra, para que
// este módulo e a quebra por distrito de modules/processos/processos.js nunca calculem
// a mesma coisa de dois jeitos (ver sql/create_vw_painel_desempenho_fiscais.sql).
// A view é restrita a admin/gerente NO BANCO: quem não tem papel recebe 0 linhas, não
// erro. A porta no front (PAPEIS_REPLAN) existe para não OFERECER o que o banco negaria.
const SB_PROCESSOS='vw_painel_desempenho_fiscais';
const PAPEIS_REPLAN=['admin','gerente'];
const PROCESSOS_COLS=['id','processo','status','status_exibicao','tipo','prioritario',
  'na_fila','situacao','despachado','data_despacho','tempo_fiscal_dias','aberto_ja_pronto',
  'dias_na_unidade','conferencia',
  'data_compromisso_fiscal','meta_estourada',
  'fiscal_matricula','fiscal_nome','fiscal_gedop','fiscal_gerencia','fiscal_cadastrado',
  'codigo_obra','descricao','obra_descricao','obra_municipio','obra_valor','obra_status',
  'contratada','contratante','analista','data_recebimento','reperc_fiscal','reperc_gecope',
  'ultima_atualizacao'].join(',');
// ---- mapa do modo Replanilhamentos (E2) ----
const RP_METRICA={
  tempo:{label:'Tempo médio de resposta'},
  desp:{label:'Despachos'},
  fila:{label:'Processos'},
};
// Só três períodos (pedido do usuário, 2026-10-01): "Hoje"/todo o histórico saiu. O corte
// de corteDespacho() continua aceitando meses null, mas nenhum período o usa.
const RP_PERIODO={'6m':{meses:6,txt:'últimos 6 meses'},'12m':{meses:12,txt:'últimos 12 meses'},
                  '24m':{meses:24,txt:'últimos 2 anos'}};
// Rótulos curtos do seletor de período (janelas de distrito e de fiscal).
const RP_PERIODO_ROT={'6m':'6 meses','12m':'1 ano','24m':'2 anos'};
// Régua única da média (pedido do usuário, 2026-10-01): a média sai de TODOS os despachos
// com tempo medido que a pessoa/área tem no período — 6, 2 ou 1. Com 1 despacho a média é
// o tempo daquele processo. Era 2 (e, antes, 5), com marcação de "amostra fina" abaixo de 5;
// a marcação saiu: as janelas dizem sempre sobre quantos despachos a média foi tirada.
const AMOSTRA_MIN=1;
// janelinha do botão "i" dos KPIs (mostraRpTip). Declarada aqui, e não junto das funções,
// porque renderPanelReplan pode rodar antes de o script chegar lá.
let _rpTip=null, _rpTipAlvo=null;
// janelinha de identificação da bolinha do eixoDias() (mostraEdTip), mesma razão acima.
let _edTip=null, _edTipAlvo=null;

// monta o objeto que o app consome (obras entram depois, no loadData).
// O módulo opera exclusivamente por Distrito Operacional — os dados de "Região"
// (ce-referencia.json:REGIOES, ce-blocos.json:reg) continuam no disco, mas não
// são mais lidos pelo app.
// ---- PREFETCH DOS DADOS + espera do GeoJSON ----
// Constantes usadas pelo caminho de rede ficam AQUI, antes do `await`: o prefetch roda em
// paralelo e pode retomar enquanto o corpo principal ainda está suspenso no await abaixo —
// qualquer `const` declarado depois desta linha estaria na zona morta temporal para ele.
// Timeout por requisição: sem ele, um fetch pendurado (rede móvel, gateway) deixava o painel
// em "Carregando…" para sempre — nem o erro nem o "Tentar novamente" apareciam.
const FETCH_TIMEOUT_MS=25000;
// fila de requisições (ver fetchComTimeout): declarada aqui porque o prefetch do arranque já a usa, antes do await do GeoJSON
const MAX_FETCH_SIMULTANEOS=6; let _fetchEmVoo=0; const _fetchFila=[];
function _adquirirFetch(){ return new Promise(res=>{ if(_fetchEmVoo<MAX_FETCH_SIMULTANEOS){ _fetchEmVoo++; res(); } else _fetchFila.push(res); }); }
function _liberarFetch(){ const prox=_fetchFila.shift(); if(prox) prox(); else _fetchEmVoo--; }
// cache (sessionStorage) para não refazer o fetch inteiro a cada F5. As bases de origem
// mudam no máximo 1x por dia (carga manual/mensal — ver docs/auditoria-egress-2026-09.md,
// item 9), então 5min era bem mais curto do que precisava. 1h ainda mostra "Base atualizada
// em" no cabeçalho (a defasagem fica visível); mutações locais (agendar/cancelar vistoria,
// relatórios) limpam a entrada via invalidateSessionCache().
const CACHE_TTL_MS=60*60*1000;
// {scope,promise} da 1ª carga, iniciada assim que o token chega — ou null. Consumida (e zerada)
// por loadData(). Sem token, resolve null e o gate de loadData() mostra o aviso de login.
let _prefetchDados=null;
{ const escopo='ativa'; // = st.dataScope inicial (o alternador de escopo não está mais na tela)
  const promise=(async()=>{
    const tk=await _tokenP; if(!tk) return null;
    SESSION_TOKEN=tk;
    return fetchDadosBrutos(escopo);
  })();
  promise.catch(()=>{}); // o erro é tratado no await de loadData()
  _prefetchDados={scope:escopo,promise}; }
try{
  const [_muni,_estado,_blocos,_ref]=await _geoP;
  GEO=_muni; ESTADO=_estado; GRP=_blocos;
  MUN=_ref.MUN; DISTRITOS=_ref.DISTRITOS; NAMEIDX=_ref.NAMEIDX;
}catch(e){
  console.error('Falha ao carregar dados geográficos:',e);
  showDataError('Não foi possível carregar os dados geográficos do mapa. Verifique a conexão e recarregue a página.');
  throw e;
}
const DB={distritos:DISTRITOS, municipios:{}};
for(const cod in MUN){ DB.municipios[cod]={nome:MUN[cod].nome, do:MUN[cod].do, obras:[], processos:[]}; }

// Escapa texto vindo do banco (contratos_edificacao/comissao_fiscalizacao) antes de
// injetar via innerHTML \u2014 p\u00e1gina p\u00fablica, sem login, ent\u00e3o qualquer HTML gravado
// nesses campos (objeto, contratada, contratante, fiscal, status etc.) executaria
// no navegador de qualquer visitante do Mapa de Obras.
function escHtml(s){ return String(s??'').replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c])); }
function normTxt(s){return (s||'').normalize('NFKD').replace(/[\u0300-\u036f]/g,'').toUpperCase().replace(/[^A-Z ]/g,' ').replace(/\s+/g,' ').trim();}
// normaliza mantendo digitos (necessario p/ diferenciar 1o/2o/3o membro)
function normTxtNum(s){return (s||'').normalize('NFKD').replace(/[\u0300-\u036f]/g,'').toUpperCase().replace(/[^A-Z0-9 ]/g,' ').replace(/\s+/g,' ').trim();}
// classifica o "tipo" de um integrante da comissao num rotulo padronizado + rank.
// `rank` = ordem de EXIBI\u00c7\u00c3O na lista da comiss\u00e3o (protocolo: Fiscal, Presidente,
// 1\u00ba..4\u00ba Membro, Membro, Suplente). N\u00c3O define sozinho quem \u00e9 o fiscal respons\u00e1vel \u2014
// isso \u00e9 pickFiscal() (Fiscal, sen\u00e3o 1\u00ba Membro).
function classifyComissao(tipoRaw){
  const t=normTxtNum(tipoRaw);
  // SUPLENTE primeiro: "1\u00ba Suplente" cont\u00e9m "1" (viraria 1\u00ba Membro) e "Fiscal
  // Suplente" cont\u00e9m "FISCAL" (viraria titular).
  if(t.includes('SUPLENTE')) return {label:'SUPLENTE', rank:0};
  if(t.includes('FISCAL')) return {label:'FISCAL', rank:7};
  if(t.includes('PRESIDENTE')) return {label:'PRESIDENTE', rank:6};
  if(t.includes('1') || t.includes('PRIMEIRO')) return {label:'1\u00ba MEMBRO', rank:5};
  if(t.includes('2') || t.includes('SEGUNDO')) return {label:'2\u00ba MEMBRO', rank:4};
  if(t.includes('3') || t.includes('TERCEIRO')) return {label:'3\u00ba MEMBRO', rank:3};
  if(t.includes('4') || t.includes('QUARTO')) return {label:'4\u00ba MEMBRO', rank:2};
  if(t.includes('MEMBRO')) return {label:'MEMBRO', rank:1};
  return {label: tipoRaw ? String(tipoRaw).toUpperCase() : 'MEMBRO', rank:-1};
}
// fiscal RESPONS\u00c1VEL: quem tem tipo "Fiscal"; sen\u00e3o o "1\u00ba Membro" (conselhos sem
// fiscal nomeado); sen\u00e3o o primeiro da lista (maior rank). Os demais s\u00e3o auxiliares \u2014
// continuam na lista completa da comiss\u00e3o.
function pickFiscal(com){
  if(!com || !com.length) return null;
  return com.find(m=>m.tipo==='FISCAL') || com.find(m=>m.tipo==='1\u00ba MEMBRO') || com[0];
}
// classificação da situação da obra em 4 estados fixos, cada um com cor reservada
// (nunca a mesma paleta usada nos distritos/regiões do mapa, para não confundir os dois canais de cor)
const STATUS_STATES=[
  {key:'exec', label:'Em execução',  color:TOKENS.statusExec},
  {key:'ok',   label:'Concluída/encerrada', color:TOKENS.statusOk},
  {key:'wait', label:'Aguardando OS', color:TOKENS.statusWait},
  {key:'stop', label:'Paralisada',   color:TOKENS.statusStop},
];
// .color é copiado de TOKENS no load; renderStatusChart() emite style="background:.."
// a partir daqui. Na troca de tema ao vivo, repaintTheme() chama isto pra re-derivar.
function syncStatusColors(){
  const m={exec:TOKENS.statusExec, ok:TOKENS.statusOk, wait:TOKENS.statusWait, stop:TOKENS.statusStop};
  STATUS_STATES.forEach(s=>{ s.color=m[s.key]; });
}
function statusBucket(rawStatus){
  const s=normTxt(rawStatus);
  if(s.includes('PARALIS')) return 'stop';
  if(s.includes('AGUARDANDO')) return 'wait';
  if(s.includes('ENCERRADO')||s.includes('CONCLU')) return 'ok';
  return 'exec';
}
function num(x){const n=parseFloat(x);return isFinite(n)?n:0;}
// Etapa C — buckets de filtro pré-computados por obra (uma vez, aqui e no loadData),
// para que passF() não recalcule nada por chamada (roda dezenas de milhares de vezes
// por frame de mapa). Faixas: limite inferior inclusivo, superior exclusivo (a faixa
// 75–100% inclui 100%; ">100%" é estritamente acima). Prazo: reusa prazoCalc.
function faixaValorBucket(v){ return v<1e6?'ate1m':v<5e6?'1a5m':v<20e6?'5a20m':'acima20m'; }
function prazoDateBucket(iniStr,fimStr){
  const c=prazoCalc(iniStr,fimStr);
  if(!c) return 'semdata';
  return c.overdue?'vencido':(c.remainingDays<=30?'avencer':'ok');
}
function medicaoBucket(pct){
  if(pct==null) return 'semficha';
  const x=num(pct);
  return x<25?'0a25':x<50?'25a50':x<75?'50a75':x<=100?'75a100':'acima100';
}
function mapRow(r){
  const ano=r.data_assinatura?+String(r.data_assinatura).slice(0,4):(r.data_inicio_real?+String(r.data_inicio_real).slice(0,4):null);
  // 1 contrato : N obras. contratos_edificacao tem 1 linha por OBRA. `valor` é o valor
  // DESTA obra (valor_atual → valor_original → só como último recurso o do contrato);
  // `valorContrato` (= valor_atual_contrato, igual em todas as obras do contrato) e
  // `nObras` são preenchidos no loadData. Métrica do mapa soma `valor` → sem contar o
  // contrato N vezes.
  // valor_atual 0 é dado real (obra suprimida inteira por aditivo, ou obra sem valor próprio num
  // contrato de várias obras) — antes caía no valor_original ou no do CONTRATO e a ficha mostrava,
  // como "valor atual da obra", o contrato inteiro (ex.: 01652018SPS05). O fallback só vale sem dado.
  const valor=r.valor_atual!=null?num(r.valor_atual):(num(r.valor_original)||num(r.valor_atual_contrato));
  return {id_obra:r.id_obra, contrato:r.nr_contrato_sop||r.codigo_obra||('#'+r.id_obra), codigo_obra:r.codigo_obra||'',
    objeto:r.descricao_obra||'—', tipo:r.descricao_tipo_contrato||'', contratada:r.contratada||'—', contratante:r.contratante||'—',
    municipioTxt:r.municipio||'', status:r.status_contrato||r.status_obra||'—', statusObra:r.status_obra||'—', ano, valor,
    valorContrato:num(r.valor_atual_contrato)||valor, nObras:1, valorOriginalContrato:num(r.valor_original),
    valor_original:num(r.valor_original), aditivo:num(r.total_aditivo), reajuste:num(r.total_reajuste),
    realinhado:num(r.total_realinhado), paralisado:num(r.dias_paralisado),
    assinatura:r.data_assinatura||'', fim_prev:r.data_fim_previsto||'', fiscal:'—', raw:r,
    // buckets de filtro (Etapa C) — distrito e medição são preenchidos no loadData,
    // onde o código do município e o.ficha já são conhecidos.
    distrito:null, medicaoBucket:'semficha',
    // statusBucket() faz normalize + 3 regex; aggIds()/statusBreakdown() rodam por obra a cada
    // hover/zoom, então o balde é calculado UMA vez aqui, não a cada agregação.
    stBucket:statusBucket(r.status_obra||'—'),
    faixaValorBucket:faixaValorBucket(valor),
    prazoExecBucket:prazoDateBucket(r.data_inicio_real,r.data_fim_previsto),
    vigenciaBucket:prazoDateBucket(r.data_inicio_real,r.data_fim_vigencia_contrato),
    // paralisada = situação atual da obra; dias_paralisado é acumulado e sobra em obra que já voltou a executar
    paralisadaBucket:statusBucket(r.status_obra||'—')==='stop'?'sim':'nao'};
}
// Busca uma tabela paginada. A 1ª página pede a contagem total via
// `Prefer: count=exact` (o servidor devolve em Content-Range: "0-999/N") — a partir
// daí as páginas restantes são conhecidas de antemão e disparadas todas em paralelo
// (Promise.all), em vez de um `while` sequencial esperando página a página.
// Timeout por requisição: sem ele, um fetch pendurado (rede móvel, gateway) deixava o painel
// em "Carregando…" para sempre — nem o erro nem o "Tentar novamente" apareciam.
// (FETCH_TIMEOUT_MS é declarada junto do prefetch, antes do await do GeoJSON)
// O relógio só começa quando a requisição ENTRA em execução (fila de MAX_FETCH_SIMULTANEOS) e só
// para depois de o corpo ser lido: antes, com o histórico completo (dezenas de páginas disparadas
// juntas) as últimas estouravam os 25s ainda na fila, e um corpo que travava no meio pendurava
// o painel em "Carregando…" para sempre (o timer morria assim que os headers chegavam).
// Devolve {resp,data}; `data` é o JSON já lido (null se !resp.ok).
async function fetchComTimeout(url,opts,rotulo){
  await _adquirirFetch();
  const ctl=new AbortController(); const t=setTimeout(()=>ctl.abort(),FETCH_TIMEOUT_MS);
  try{
    const resp=await fetch(url,{...opts,signal:ctl.signal});
    const data=resp.ok ? await resp.json() : null;
    return {resp,data};
  }catch(e){ throw e&&e.name==='AbortError' ? new Error('tempo esgotado ao consultar '+rotulo) : e; }
  finally{ clearTimeout(t); _liberarFetch(); }
}
// `order`: PAGINAÇÃO SEM ORDER BY não é estável — o Postgres pode devolver as linhas em ordens
// diferentes entre as páginas (mais ainda com páginas em paralelo e uma carga do SIGSOP
// gravando no meio), duplicando uma linha e perdendo outra em silêncio. Toda chamada deve
// informar `order` com a chave primária (índice, barato). O fallback de ordenar por TODAS as
// colunas do select foi removido: obrigava o servidor a ordenar a tabela inteira em cada página
// paralela e falhava em colunas `json`. — 01/10/2026
async function fetchTable(tbl,{select='*',filter='',order=null}={},_tentativa=0){
  const ord=order || '';
  const qs=`select=${encodeURIComponent(select)}${filter?'&'+filter:''}${ord?'&order='+ord:''}`;
  // apikey continua sendo a chave anônima (exigida pelo PostgREST em toda chamada,
  // mesmo autenticada) — quem identifica o usuário pro RLS é o Authorization,
  // que é o token VIGENTE da sessão logada (ver tokenVigente), não mais a chave anônima.
  const headers={apikey:SB_KEY, Authorization:'Bearer '+((await tokenVigente())||SB_KEY)};
  const PAGE=1000;
  const {resp:first,data:firstChunk}=await fetchComTimeout(`${SB_URL}/rest/v1/${tbl}?${qs}`,{headers:{...headers, Range:`0-${PAGE-1}`, Prefer:'count=exact'}},tbl);
  if(!first.ok) throw new Error('HTTP '+first.status+' em '+tbl+' — verifique URL/chave/RLS');
  const range=first.headers.get('content-range'); // "0-999/3577"
  const total=range && range.includes('/') ? parseInt(range.split('/')[1],10) : NaN;
  if(!isFinite(total)){ console.warn('Content-Range ausente/inválido em '+tbl+' — assumindo que a 1ª página já é a tabela inteira ('+firstChunk.length+' linhas). Se a tabela tiver mais que isso, os dados vêm truncados.'); return firstChunk; }
  if(firstChunk.length>=total) return firstChunk;
  // O passo é o tamanho da 1ª página REAL, não PAGE: se o servidor tiver `max-rows` menor que
  // 1000, a 1ª página volta curta e saltar de 1000 em 1000 pularia as linhas do meio.
  const step=firstChunk.length;
  if(!step) return firstChunk;
  const pageReqs=[];
  for(let from=step; from<total; from+=step){
    const to=Math.min(from+step-1,total-1);
    pageReqs.push(fetchComTimeout(`${SB_URL}/rest/v1/${tbl}?${qs}`,{headers:{...headers, Range:`${from}-${to}`}},tbl)
      .then(({resp,data})=>{ if(!resp.ok) throw new Error('HTTP '+resp.status+' em '+tbl); return data; }));
  }
  const rest=await Promise.all(pageReqs);
  const out=firstChunk.concat(...rest);
  // A tabela pode mudar entre as páginas (carga do SIGSOP gravando no meio): com offset, isso
  // duplica uma linha e perde outra sem erro. O total da 1ª página denuncia — refaz 1 vez.
  if(out.length!==total && _tentativa<1){
    console.warn(`${tbl}: ${out.length} linhas lidas de ${total} esperadas — refazendo a consulta.`);
    return fetchTable(tbl,{select,filter,order},_tentativa+1);
  }
  return out;
}
// monta o filtro `col=in.(...)` de uma query PostgREST. Valores de coluna texto
// (quote=true) vão entre aspas duplas, com qualquer aspa embutida escapada — sem
// isso, qualquer valor com vírgula/parêntese/aspa quebra a lista inteira (fetchTable
// lança, e o .catch em loadData desliga a aba pra TODOS os contratos do escopo, não
// só o de valor problemático). id_obra é numérico, não precisa — mesmo padrão já
// usado no filtro de status_obra em loadData().
function inListFilter(col,values,quote){
  if(!values||!values.length) return '';
  // cada item é codificado (&, #, +, % num nr_contrato_sop quebravam a query inteira) e a barra
  // invertida também é escapada, além da aspa.
  const list=(quote ? values.map(v=>`"${String(v).replace(/\\/g,'\\\\').replace(/"/g,'\\"')}"`) : values.map(String)).map(encodeURIComponent).join(',');
  return `${col}=in.(${list})`;
}
// fetchTable com escopo `col in (values)` FATIADO. O supabase/PostgREST manda o `in.(...)` na
// URL (GET): com centenas de valores a URL passa do limite do gateway (414/400) e a aba inteira
// falhava de uma vez. Fatias pequenas correm em paralelo e são concatenadas. `values`
// undefined = sem escopo (tabela inteira, histórico completo); lista vazia = nada a buscar.
async function fetchTableIn(tbl,opts,col,values,quote){
  if(!values) return fetchTable(tbl,opts);
  if(!values.length) return [];
  const CH=quote?100:200, fatias=[];
  for(let i=0;i<values.length;i+=CH) fatias.push(values.slice(i,i+CH));
  const partes=await Promise.all(fatias.map(f=>fetchTable(tbl,
    {...opts, filter:[inListFilter(col,f,quote),opts.filter].filter(Boolean).join('&')})));
  return partes.flat();
}
// id_obra -> comissão de fiscalização completa, ordenada pelo rank de EXIBIÇÃO de
// classifyComissao (Fiscal > Presidente > 1º..4º Membro > Membro > Suplente). Quem é
// o fiscal RESPONSÁVEL é decidido à parte por pickFiscal().
// idFilter restringe às obras já carregadas (só faz sentido na carteira ativa, onde a
// lista de ids cabe numa query — no histórico completo os ~350 ids estourariam a URL,
// então busca a tabela de comissão inteira, só com as colunas usadas).
async function fetchFiscais(idFilter){
  const rows=await fetchTableIn(SB_COMISSAO,{select:COMISSAO_COLS,order:'id.asc'},'id_obra',idFilter,false); const m={};
  const datasPorObra={};
  for(const r of rows){
    const data=String(r.atualizado_em||'').slice(0,10);
    if(data && (!datasPorObra[r.id_obra] || data>datasPorObra[r.id_obra])) datasPorObra[r.id_obra]=data;
  }
  for(const r of rows){
    const k=r.id_obra; if(k==null) continue;
    const data=String(r.atualizado_em||'').slice(0,10);
    if(datasPorObra[k] && data!==datasPorObra[k]) continue;
    const nome=r.nome_completo||r.nome_referencia; if(!nome) continue;
    const c=classifyComissao(r.tipo);
    (m[k]=m[k]||[]).push({nome, tipo:c.label, rank:c.rank, matricula:r.matricula||''});
  }
  for(const k in m) m[k].sort((a,b)=>b.rank-a.rank);
  return m;
}
// data em destaque na tabela de aditivos = publicação (fallback assinatura, hoje nunca
// necessário — nenhum aditivo tem data_publicacao nula). Um helper só pra não repetir
// a coalescência nos 3 pontos de render + no sort abaixo.
function adPubDate(a){ return a.data_publicacao||a.data_assinatura||''; }
// descrição textual do aditivo (observacao), com quebras/espaços colapsados — linha
// de apoio nas tabelas de aditivo. Vazio => a linha não é renderizada.
function adObs(a){ return String(a.observacao||'').replace(/\s+/g,' ').trim(); }
// "Reajuste de Preço" (realinhamento) e "Reajuste de Medição" também chegam em aditivos_contrato com valor, mas NÃO são
// aditivo de valor: não são acréscimo, não contam no limite de 25% do art. 125 e o SIGSOP os lança em total_realinhado /
// total_reajuste da obra (usuário, 2026-12-04, obra 06132025SEDUC01). Mesma separação do módulo Processos
// (buscarAditivosDoContrato filtra tipo_aditivo "Valor%").
function ehAditivoReajuste(a){ return /^reajuste/i.test(String(a&&a.tipo_aditivo||'').trim()); }
// a linha .{pfx}-obs opcional embaixo de cada linha das tabelas de aditivo (valor e
// prazo compartilham a marcação, só muda o prefixo da classe). escHtml: texto do banco.
function adObsRow(a,pfx){ const o=adObs(a); return o?`<div class="${pfx}-obs">${escHtml(o)}</div>`:''; }
// aviso de escopo obra × contrato (só aparece em contrato multi-obra). `msg` é o texto.
function advScopeNote(o,msg){ return (o.nObras||1)>1 ? `<div class="adv-scope-note">${msg}</div>` : ''; }
// nr_contrato_sop -> aditivos do contrato (ordenados pela data de PUBLICAÇÃO, mais
// recente primeiro — data_assinatura da base tem ruído, há registros com data futura;
// desempate por data_assinatura só pra deixar a ordem determinística).
// Mesma lógica de escopo que fetchFiscais: na carteira ativa filtra pelos contratos já
// carregados (cabe numa URL); no histórico completo busca a tabela inteira (~580 linhas).
async function fetchAditivos(nrFilter){
  const rows=await fetchTableIn(SB_ADITIVOS,{select:ADITIVOS_COLS,order:'id.asc'},'nr_contrato_sop',nrFilter,true); const m={};
  for(const r of rows){ const k=r.nr_contrato_sop; if(!k) continue; (m[k]=m[k]||[]).push(r); }
  for(const k in m) m[k].sort((a,b)=>
    adPubDate(b).localeCompare(adPubDate(a))
    || (b.data_assinatura||'').localeCompare(a.data_assinatura||''));
  return m;
}
// nr_contrato_sop -> ficha do contrato (só os 2 totais de medição já calculados
// upstream pelo SIGSOP — total_medido/percentual_total_medido, ver aba Medições do modal).
async function fetchFichas(nrFilter){
  const rows=await fetchTableIn(SB_FICHA,{select:FICHA_COLS,order:'id_contrato.asc'},'nr_contrato_sop',nrFilter,true); const m={};
  for(const r of rows){ if(r.nr_contrato_sop) m[r.nr_contrato_sop]=r; }
  return m;
}
// nr_contrato_sop -> nº de obras do contrato NA BASE INTEIRA (1 contrato : N obras, até 14).
// Só na carteira ativa: lá `rows` traz apenas as obras ativas, e contar `rows` dava nObras=1
// para a obra ativa de um contrato com outras encerradas — o que liga os fallbacks "obra única"
// (ficha do contrato inteira como % da obra; Σ dos aditivos do contrato como aditivo da obra) e
// apaga os avisos de escopo. No histórico, `rows` já é a base toda e a contagem local basta.
async function fetchObrasPorContrato(nrFilter){
  const rows=await fetchTableIn(SB_TABLE,{select:'id_obra,nr_contrato_sop',order:'id_obra.asc'},'nr_contrato_sop',nrFilter,true); const m={};
  for(const r of rows){ const k=r.nr_contrato_sop; if(k) m[k]=(m[k]||0)+1; }
  return m;
}
// id_obra -> lista de medições (para a curva "Evolução da medição" do Resumo).
// Ordena por nr_medicao (as medições são sequenciais); periodo é só rótulo do eixo.
async function fetchMedicoes(idFilter){
  const rows=await fetchTableIn(SB_MEDICOES,{select:MEDICOES_COLS,order:'id_medicao.asc'},'id_obra',idFilter,false); const m={};
  // medição reemitida (mesmo nr_medicao, ex.: ABE e depois FEC) conta uma vez: fica a de maior id_medicao
  const ult={};
  for(const r of rows){ const k=r.id_obra; if(k==null) continue; const c=k+'#'+r.nr_medicao; if(r.nr_medicao==null||!ult[c]||num(r.id_medicao)>num(ult[c].id_medicao)) ult[c]=r; }
  for(const r of rows){ const k=r.id_obra; if(k==null) continue; if(r.nr_medicao!=null && ult[k+'#'+r.nr_medicao]!==r) continue; (m[k]=m[k]||[]).push(r); }
  // desempate pelo período: "MM/AAAA" como texto ordena errado (01/2025 antes de 12/2024); vira AAAAMM
  const chavePer=v=>{ const t=/^(\d{1,2})\/(\d{4})$/.exec(String(v||'').trim()); return t?t[2]+t[1].padStart(2,'0'):String(v||''); };
  for(const k in m) m[k].sort((a,b)=>(num(a.nr_medicao)-num(b.nr_medicao)) || chavePer(a.periodo).localeCompare(chavePer(b.periodo)));
  return m;
}
// id_obra -> relatórios de vistoria elétrica (mais recente primeiro). Mesmo padrão de
// escopo de fetchFiscais/fetchMedicoes (idFilter só na carteira ativa).
async function fetchEletricaVistorias(idFilter){
  const rows=await fetchTableIn(SB_ELETRICA,{select:ELETRICA_COLS,filter:'excluido_em=is.null',order:'id.asc'},'id_obra',idFilter,false); const m={};
  for(const r of rows){ const k=r.id_obra; if(k==null) continue; (m[k]=m[k]||[]).push(r); }
  for(const k in m) m[k].sort((a,b)=>String(b.data_vistoria||'').localeCompare(String(a.data_vistoria||'')));
  return m;
}
// agendamento de vistoria (id_obra -> agendamento, ou undefined). Uma obra pode ter vários ao
// longo do tempo, mas só UM aberto por vez (realizada_em nulo; índice único parcial em
// sql/add_unique_aberto_eletrica_vistorias_agendadas.sql). Devolve o aberto, se houver;
// senão o mais recente já realizado (que alimenta "Realizada"/histórico).
async function fetchEletricaAgendamentos(idFilter){
  const rows=await fetchTableIn(SB_ELETRICA_AGENDA,{select:ELETRICA_AGENDA_COLS,filter:'excluido_em=is.null',order:'id.asc'},'id_obra',idFilter,false); const m={};
  const melhor=(a,b)=>{ // a é melhor que b?
    if(!b) return true;
    const ab=!a.realizada_em, bb=!b.realizada_em;
    if(ab!==bb) return ab;
    return String(a.criado_em||'')>String(b.criado_em||'');
  };
  for(const r of rows){ const k=r.id_obra; if(k==null) continue; if(melhor(r,m[k])) m[k]=r; }
  return m;
}
// roster oficial da "Elétrica" (Q6 do grill de 25/09/2026): app_users com
// role='eletrica' — o mesmo papel que já controla quem pode LANÇAR vistoria
// (PAPEIS_ELETRICA_ESCRITA), agora também a fonte do painel "Engenheiros
// Eletricistas". app_users libera SELECT a qualquer autenticado (mesma policy usada
// por obterPapelUsuario), então não depende do papel de QUEM está olhando o mapa.
// nomeNorm: normTxt() do nome — casamento com responsavel_nome (texto livre, digitado
// à mão) é feito por essa chave normalizada, nunca pelo texto bruto.
async function fetchEletricaEngenheiros(){
  const rows=await fetchTable('app_users',{select:'nome,sobrenome,full_name,email',filter:'role=eq.eletrica',order:'nome.asc,email.asc'});
  return rows.map(u=>{
    const nome=(`${u.nome||''} ${u.sobrenome||''}`.trim())||u.full_name||u.email||'—';
    return {nome, email:u.email||'', nomeNorm:normTxt(nome)};
  }).filter(e=>e.nomeNorm);
}
// Independente de dataScope/cache de contratos_edificacao (não é obra, raramente
// muda) — carregado 1x por sessão de página, à parte do resto de loadData(). null =
// ainda não chegou (painel mostra "carregando"); [] = veio vazio ou falhou (painel
// mostra "nenhum engenheiro cadastrado" — mesmo espírito de errar pro lado de
// esconder pouco, ver papelIndefinido()).
let ENGENHEIROS_ELETRICA=null;
async function garantirRosterEletrica(){
  try{ ENGENHEIROS_ELETRICA=await fetchEletricaEngenheiros(); }
  catch(e){ console.warn('app_users (role eletrica) indisponível:',e.message); ENGENHEIROS_ELETRICA=[]; }
  renderEleEngenheiros(true);
}
// `lastSync` é o maior `atualizado_em` dos contratos carregados (ver chamada em loadData),
// não o horário em que o navegador buscou os dados — "Base atualizada em" precisa refletir
// quando a BASE mudou de fato, não quando a página foi recarregada (antes usava
// `new Date()`, então mostrava "agora" mesmo em bases paradas há dias).
// _lastStatus e _statusObras são declarados no topo do arquivo (setStatus já é chamada na falha
// de carga do GeoJSON, antes desta linha ser avaliada — ver o comentário lá).
// _statusObras = último status do modo Obras, para a volta de Replanilhamentos. Capturado a
// cada chamada, e não uma única vez na entrada do modo: uma loadData() (ou uma carga já em
// andamento) pode terminar com o modo aberto, então um retrato congelado faria a volta para
// Obras exibir a contagem de contratos do escopo anterior.
// `replan` marca que o texto veio do modo Replanilhamentos.
// tabelas auxiliares que falharam na última carga (vazio = tudo certo). Alimenta o selo do cabeçalho
// (visível mesmo com o painel recolhido) e esconde as contagens da Elétrica quando faltam vist/agend.
let _falhasAux=[];
function setSeloParcial(falhas){
  _falhasAux=falhas||[];
  const el=document.getElementById('syncWarn'); if(!el) return;
  el.hidden=!_falhasAux.length;
  el.title=_falhasAux.length?'Não carregaram: '+_falhasAux.join(', ')+'. Contagens de fiscal, medição e vistoria podem estar incompletas. Recarregue a página para tentar de novo.':'';
}
function eletricaSemDados(){ return _falhasAux.some(n=>n.startsWith('eletrica_')); }
function setStatus(txt,ok,lastSync,replan){
  _lastStatus={txt,ok,lastSync,replan:!!replan};
  if(!replan) _statusObras={txt,ok,lastSync,replan:false};
  const el=document.getElementById('connStatus');
  if(el){el.textContent=txt; const d=el.parentElement.querySelector('.d'); const dot=ok?TOKENS.ng:TOKENS.amber; d.style.background=dot; d.style.boxShadow='0 0 10px '+dot;}
  const syncEl=document.getElementById('syncTime');
  if(syncEl) syncEl.textContent = ok ? (lastSync ? fmtDateTimeBR(lastSync) : '—') : '— (falha na conexão)';
}
function showDataError(msg,titulo){
  document.body.classList.remove('boot-loading');
  setStatus('Erro ao carregar dados', false);
  const el=document.getElementById('dataError');
  if(el){
    const t=document.getElementById('dataErrorTitle'); if(t) t.textContent=titulo||'Não foi possível carregar os dados';
    const m=document.getElementById('dataErrorMsg'); if(m) m.textContent=msg;
    // sempre volta ao estado padrão (retry visível, link de login escondido) —
    // showLoginRequired() é quem inverte isso; sem este reset, um showDataError()
    // chamado depois de um showLoginRequired() herdaria o botão errado na tela.
    // Achado do rev-correcao (recheck): busca o botão na hora (document.getElementById),
    // igual aos outros elementos desta função — showDataError() já é chamado em L43
    // (falha ao carregar o GeoJSON), antes da constante de módulo _dataErrorRetryBtn
    // (declarada mais abaixo) existir; ler essa constante aqui lançava
    // ReferenceError (temporal dead zone) e mascarava o erro real de rede/geo.
    const retry=document.getElementById('dataErrorRetry'); if(retry) retry.style.display='';
    const link=document.getElementById('dataErrorLink'); if(link) link.style.display='none';
    el.hidden=false;
  }
}
// (o onclick do "Tentar novamente" é ligado no topo do arquivo, para valer já na falha do GeoJSON)

// Achado do rev-produto (Fase 2): "Não foi possível carregar os dados" +
// "Tentar novamente" é enganoso pra quem simplesmente não está logado —
// soa como falha técnica, e recarregar não resolve nada sem sessão. Título
// e botão próprios: some o "Tentar novamente" (não ajuda aqui) e mostra o
// link de verdade pro Painel Principal.
function showLoginRequired(msg){
  showDataError(msg,'Entre no GECOPE para continuar');
  const retry=document.getElementById('dataErrorRetry'); if(retry) retry.style.display='none';
  const link=document.getElementById('dataErrorLink'); if(link) link.style.display='inline-block';
}

// cache (sessionStorage) para não refazer o fetch inteiro a cada F5. As bases de
// origem mudam no máximo 1x por dia (carga manual/mensal — ver docs/auditoria-egress-
// 2026-09.md, item 9), então 5min era bem mais curto do que precisava: toda sessão que
// passasse desse tempo — inclusive só de alguém deixando a aba aberta numa
// apresentação — refazia as 5 consultas inteiras. 1h ainda mostra "Base atualizada em"
// no cabeçalho (então a defasagem fica visível) e o botão "Atualizar dados" ao lado do
// alternador de escopo força uma recarga a qualquer momento, ignorando o cache.
// (CACHE_TTL_MS é declarada junto do prefetch, antes do await do GeoJSON)
// Etapa B: o formato do cache ganhou `medic` (v3 — curva de medição do Resumo) e,
// depois, mais colunas em cada linha de `medic` (v4 — nr_protocolo/total/status pra
// a tabela mensal da aba Medições). v5: cada linha de `adit` ganhou data_publicacao.
// v6: `medic` voltou a ser preenchido de verdade (o SELECT pedia a coluna inexistente
// `status`; agora é `sigla_status_medicao`) — caches v5 guardaram `medic:{}`.
// v7: `rows` ganhou nr_os/prazo_execucao/prazo_vigencia_contrato e `fisc` ganhou
// matricula por integrante. v8: cada linha de `adit` ganhou observacao. v9: cada linha
// de `ficha` ganhou valor_original/valor_atual (contexto do contrato, multi-obra).
// v10: cada linha de `medic` ganhou valor_ref_glosa (glosa por período).
// v11: novo campo `vist` (relatórios de vistoria elétrica, aba "Elétrica" — Fase 1).
// v12: novo campo `agend` (agendamento de vistoria por obra, continuação da Fase 1).
// O bump de versão garante que um objeto de formato antigo nunca seja reidratado como
// se fosse completo.
// v13: chave por USUÁRIO (antes era só por escopo: quem entrava com outra conta na mesma aba
// reaproveitava, por até 1h, os dados da conta anterior) e o cache deixa de guardar respostas
// parciais (ver fetchDadosBrutos).
// v15: vist/agend passam a vir sem filtro de ids (escopo = base inteira). v14: novo campo `nobras` (obras por contrato na base inteira, p/ a carteira ativa).
// v16: `rows` ganhou fonte_recurso/valor_pi (Ficha Obra, 05/11/2026).
function cacheKey(scope){ return 'gecope_mapa_cache_v16_'+(SESSION_UID||'anon')+'_'+scope; }
function readCache(scope){
  try{
    const raw=sessionStorage.getItem(cacheKey(scope)); if(!raw) return null;
    const obj=JSON.parse(raw);
    if(!obj || (Date.now()-obj.ts)>CACHE_TTL_MS) return null;
    return obj;
  }catch{ return null; }
}
function writeCache(scope,d){
  try{ sessionStorage.setItem(cacheKey(scope), JSON.stringify({ts:Date.now(),rows:d.rows,fisc:d.fisc,adit:d.adit,ficha:d.ficha,medic:d.medic,vist:d.vist,agend:d.agend,nobras:d.nobras})); }
  catch(e){ /* quota/privacidade — cache é só um bônus de velocidade, ignora e segue sem ele */ }
}

// Camada de REDE de loadData(), sem tocar em DOM nem em DB — por isso pode ser disparada antes
// de o GeoJSON chegar (ver _prefetchDados). Devolve {rows,fisc,adit,ficha,medic,vist,agend,parcial}.
// `parcial`: alguma tabela AUXILIAR falhou e entrou vazia. O painel abre mesmo assim (as obras
// vêm de contratos_edificacao), mas esse resultado NÃO vai para o sessionStorage: antes o `{}`
// da falha transitória era gravado com TTL de 1h, e todo F5 seguinte mostrava obras sem
// medição/fiscal/vistoria, sem erro visível.
async function fetchDadosBrutos(scope){
  const cached=readCache(scope);
  if(cached) return {rows:cached.rows, fisc:cached.fisc, adit:cached.adit||{}, ficha:cached.ficha||{}, medic:cached.medic||{}, vist:cached.vist||{}, agend:cached.agend||{}, nobras:cached.nobras||null, parcial:false};
  let parcial=false; const falhas=[]; // falhas: nomes das tabelas auxiliares que não vieram (aparecem no status)
  const tol=(nome,p)=>p.catch(e=>{ parcial=true; falhas.push(nome); console.warn(nome+' indisponível:',e.message); return {}; });
  let rows, ids, nrs; // ids/nrs undefined = sem escopo (histórico: tabelas inteiras)
  let rowsP;
  if(scope==='ativa'){
    // carteira ativa: filtra no servidor (só ~348 linhas) e busca comissão/aditivos/ficha/
    // medições/vistorias/agendamentos só desses contratos — evita baixar as tabelas inteiras
    // quando 90% delas são de obras já encerradas, fora da carteira ativa.
    const filter=`status_obra=in.(${ACTIVE_STATUSES.map(s=>`"${s}"`).join(',')})`;
    rows=await fetchTable(SB_TABLE,{select:CONTRATOS_COLS,filter,order:'id_obra.asc'});
    ids=[...new Set(rows.map(r=>r.id_obra).filter(v=>v!=null))];
    nrs=[...new Set(rows.map(r=>r.nr_contrato_sop).filter(Boolean))];
  } else {
    // histórico completo: os ids/números não cabem numa query in.(...), então busca as
    // tabelas inteiras (só com as colunas usadas), contratos junto, em paralelo.
    rowsP=fetchTable(SB_TABLE,{select:CONTRATOS_COLS,order:'id_obra.asc'});
    rowsP.catch(()=>{}); // o erro é relançado no await abaixo; aqui só evita o aviso de rejeição não tratada
  }
  const [fisc,adit,ficha,medic,vist,agend,nobras]=await Promise.all([
    tol('comissao_fiscalizacao',fetchFiscais(ids)),
    tol('aditivos_contrato',fetchAditivos(nrs)),
    tol('ficha_contrato',fetchFichas(nrs)),
    tol('medicoes',fetchMedicoes(ids)),
    tol('eletrica_vistorias',fetchEletricaVistorias()), // sem filtro de ids: tabelas pequenas, e assim painel/roster batem com o Cronograma
    tol('eletrica_vistorias_agendadas',fetchEletricaAgendamentos()),
    // sem `tol`: ele devolve {} na falha, e {} é truthy — loadData() não cairia na contagem local
    // e todo contrato ficaria com nObras=1. Aqui a falha tem de virar null.
    nrs ? fetchObrasPorContrato(nrs).catch(e=>{ parcial=true; falhas.push('contratos_edificacao (obras por contrato)'); console.warn('contratos_edificacao (obras por contrato) indisponível:',e.message); return null; }) : Promise.resolve(null),
  ]);
  if(rowsP) rows=await rowsP;
  const dados={rows,fisc,adit,ficha,medic,vist,agend,nobras,parcial,falhas};
  if(!parcial) writeCache(scope,dados);
  return dados;
}

// Sequência de cargas: só a ÚLTIMA loadData() iniciada pode preencher DB. Sem isto, uma carga lenta
// (ex.: a inicial, ainda em andamento) e outra disparada logo depois (troca de escopo/recarga)
// zeravam as obras no início e depois ambas faziam push → obras duplicadas, KPIs inflados, e a
// resposta mais lenta ainda sobrescrevia o status/escopo exibidos.
let _loadSeq=0;
async function loadData(){
  // Achado do rev-seguranca (Fase 2): esta é a única checagem que vale — o gate no
  // fim do arquivo é só o caminho "normal" de entrada, mas #btnScope (Carteira
  // ativa/Histórico completo) chama loadData() direto, síncrono, sem esperar o
  // gate resolver. Sem este `return` aqui, uma pessoa sem sessão clicando bem
  // cedo (ou um script automatizado) rodaria loadData() com SESSION_TOKEN ainda
  // null, caindo no fallback da chave anônima em fetchTable() — reabrindo
  // exatamente o buraco que esta fase existe para fechar.
  if(!SESSION_TOKEN){
    // sem window.sbClient o problema não é login: o supabase-js/database.js não carregou (rede, CDN fora do ar).
    // Pedir login aqui não resolve; "Tentar novamente" (recarregar) sim.
    if(!window.sbClient){ showDataError('Não consegui carregar o componente de acesso ao banco. Verifique a conexão e tente novamente.'); return; }
    showLoginRequired('Faça login no GECOPE para consultar o módulo de Contratos.'); return; }
  const seq=++_loadSeq;
  // localização das obras: tabela pequena, buscada à parte do cache (um ponto cadastrado por outra pessoa aparece na próxima carga)
  const locP=fetchLocalizacoes().then(m=>{ LOC_ERRO=false; return m; }).catch(e=>{ LOC_ERRO=true; console.warn(SB_LOCAL+' indisponível:',e.message); return new Map(); });
  for(const c in DB.municipios) DB.municipios[c].obras=[];
  invalidateAggCache(); // sem isso, um hover no mapa durante o fetch devolveria contagens da era de filtro anterior
  try{
    const scope=st.dataScope;
    // A 1ª carga consome o prefetch que o arranque já disparou (em paralelo ao GeoJSON);
    // qualquer outra (mudança de escopo, recarga) busca na hora.
    let dados=null;
    if(_prefetchDados && _prefetchDados.scope===scope){ const p=_prefetchDados.promise; _prefetchDados=null; dados=await p; }
    _prefetchDados=null;
    if(!dados) dados=await fetchDadosBrutos(scope);
    if(seq!==_loadSeq) return; // outra carga começou depois desta — ela é quem preenche DB
    LOCS=await locP;
    const {fisc,adit,ficha,medic,vist,agend,parcial}=dados, falhas=dados.falhas||[];
    // a paginação por offset pode, numa gravação do SIGSOP no meio da carga, trazer a mesma obra
    // duas vezes — sem isto ela entraria duplicada em DB.municipios[].obras (valor e contagem em dobro)
    const _vistas=new Set();
    const rows=dados.rows.filter(r=>r.id_obra==null || (!_vistas.has(r.id_obra) && _vistas.add(r.id_obra)));
    // 1 contrato : N obras — nº de obras de cada contrato NA BASE (`dados.nobras`, só vem na
    // carteira ativa, onde `rows` é um recorte). No histórico `rows` já é a base inteira. Só usado
    // como sinal "tem mais de uma obra" / "obra única" (multiObra, nObras===1), não como número exibido; se a
    // consulta auxiliar falhou, cai na contagem das obras carregadas (comportamento antigo).
    const obraCountBySop={...(dados.nobras||{})};
    if(!dados.nobras) for(const r of rows){ const k=r.nr_contrato_sop; if(k) obraCountBySop[k]=(obraCountBySop[k]||0)+1; }
    let sem=0;
    for(const r of rows){ const cod=NAMEIDX[normTxt(r.municipio)]; if(!cod){sem++;continue;} const o=mapRow(r); o.munId=cod; o.loc=LOCS.get(o.id_obra)||null; const com=fisc[o.id_obra]||[]; o.comissao=com; const _fi=pickFiscal(com); o.fiscal=_fi?_fi.nome:'—'; o.fiscalTipo=_fi?_fi.tipo:'FISCAL';
      const nrKey=r.nr_contrato_sop; o.aditivos=(nrKey&&adit[nrKey])||[]; o.ficha=(nrKey&&ficha[nrKey])||null;
      o.medicoes=medic[o.id_obra]||[];
      o.relatoriosEletrica=vist[o.id_obra]||[];
      o.agendamentoEletrica=agend[o.id_obra]||null;
      o.nObras=(nrKey&&obraCountBySop[nrKey])||1;
      // valor original DO CONTRATO: a ficha tem o valor real (1 linha por contrato,
      // agrega todas as obras). Sem ficha: obra única → o próprio valor_original;
      // multi-obra → valor_atual_contrato como piso (subestima o % do art. 125, o que é
      // conservador — não gera alarme falso). Nunca uma soma parcial das obras da carteira.
      o.valorOriginalContrato=num(o.ficha&&o.ficha.valor_original) || (o.nObras===1?o.valor_original:num(o.valorContrato)) || o.valor_original;
      // `o.aditivo` = total_aditivo DA OBRA (contratos_edificacao.total_aditivo é por obra —
      // obras diferentes do mesmo contrato têm valores diferentes). Só cai na Σ dos
      // aditivos do contrato quando é obra ÚNICA e o campo veio 0 mas o contrato tem
      // aditivo de valor (defasagem do SIGSOP) — os aditivos_contrato não separam por obra.
      if(o.nObras===1 && !num(r.total_aditivo) && o.aditivos.length)
        o.aditivo=o.aditivos.filter(a=>!ehAditivoReajuste(a)).reduce((s,a)=>s+num(a.valor_repercussao),0);
      // buckets de filtro que dependem de dado só conhecido aqui (Etapa C)
      const _g=grpById(gidOf(cod)); o.distrito=_g?_g.nome:null;
      // filtro "Medição (% executado)" — NÍVEL OBRA (Σ das medições da obra ÷ valor da
      // obra), como o resto do modal; fallback na ficha só em contrato de obra única.
      o.medStats=medObraStats(o); // os dados da obra não mudam depois daqui: cache p/ os caminhos quentes
      o.medicaoBucket=medicaoBucket(o.medStats.pct);
      DB.municipios[cod].obras.push(o); }
    invalidateAggCache();
    setSeloParcial(parcial?falhas:[]);
    const scopeTxt=scope==='ativa'?'carteira ativa':'histórico completo';
    // Comparação por string funciona porque `atualizado_em` vem do Postgres em ISO
    // (YYYY-MM-DD...), que ordena lexicograficamente igual a cronologicamente.
    let lastSync=null;
    for(const r of rows){ if(r.atualizado_em && (!lastSync || r.atualizado_em>lastSync)) lastSync=r.atualizado_em; }
    setStatus(`Base de dados · ${rows.length} obra${rows.length===1?'':'s'}${sem?` (${sem} sem município no CE)`:''} · ${scopeTxt}${parcial?` · ⚠ dados auxiliares indisponíveis${falhas.length?` (${falhas.join(', ')})`:''} — contagens de fiscal/medição/vistoria podem estar incompletas; recarregue para tentar de novo`:''}`, true, lastSync);
    // #btnScope fica escondido no modo Replanilhamentos (body.modo-rp, CSS), mas uma
    // carga em andamento pode terminar já dentro do modo: o setStatus acima já atualizou
    // o retrato de Obras (_statusObras) para a volta, e aqui a linha de status volta a
    // falar do conjunto que está em foco.
    if(modoReplan()) atualizarStatusModo();
  }catch(e){
    console.error(e);
    if(seq!==_loadSeq) return; // erro de uma carga já superada — a vigente decide o que mostrar
    showDataError('Não foi possível carregar os contratos: '+e.message);
    return;
  }
  _cargaOk=true;
  _esperaCarga.splice(0).forEach(f=>f());
  document.body.classList.remove('boot-loading');
  // no modo "só a ficha" o mapa está invisível: desenhá-lo só atrasaria a abertura da ficha
  if(!FICHA_SO){ fillFilters(); render(); refit(true); }
}

/* ============================================================
   MODO REPLANILHAMENTOS — carga (E1)
   Os processos entram no MESMO índice geográfico das obras
   (DB.municipios[cod].processos), pelo município da obra — que a view garante
   em 100% dos casos, porque cai em processos.municipio quando a obra já encerrou
   e saiu de contratos_edificacao. Assim o modo novo herda de graça a navegação,
   os rótulos e o enquadramento que já existem.
   ============================================================ */
let PROCESSOS=[], _procCarregado=false, _procDiag=null;
// true depois que a 1ª carga das obras terminou com sucesso — o modo "só a ficha" (abrirFichaPedida) espera por isso
let _cargaOk=false;
const _esperaCarga=[];   // funções que aguardam essa 1ª carga (modo "só a ficha")
// Processos por distrito, indexados nas duas chaves possíveis (String(gid) -> processos).
// Montados uma vez na carga. `_procPorObra` é a fonte do mapa e das janelas de detalhe
// (sempre pelo local da obra); `_procPorEquipe` (lotação do fiscal, gedop) sobrevive só
// para a coorte de fiscais da janela individual (coorteFiscais()), que nunca foi pelo
// local da obra — não é mais alternativa de régua do painel (removida em 2026-09-23).
let _procPorEquipe=new Map(), _procPorObra=new Map();
function modoReplan(){ return st.modo==='replanilhamentos'; }

// gedop (app_users) -> id do distrito no GeoJSON. Os 11 valores casam 1:1 com
// ce-referencia.json depois de normalizar acento e caixa; 'FORTALEZA' é a única
// exceção real (o mapa chama de 'RM Fortaleza'). De-para explícito em vez de
// heurística de prefixo: são 11 valores estáveis, e um casamento silenciosamente
// errado jogaria os fiscais de um distrito inteiro no balde errado.
const GEDOP_ALIAS={'FORTALEZA':'RM FORTALEZA'};
let _gedop2gid=null;
function gidDeGedop(gedop){
  if(!_gedop2gid){ _gedop2gid={}; groupsList().forEach(g=>{ _gedop2gid[normTxt(g.nome)]=g.id; }); }
  const k=normTxt(gedop||''); if(!k) return null;
  const alvo=GEDOP_ALIAS[k]||k;
  return _gedop2gid[alvo]!==undefined?_gedop2gid[alvo]:null;
}
function mapProcesso(r){
  const cod=r.obra_municipio?NAMEIDX[normTxt(r.obra_municipio)]:null;
  return {
    id:r.id, processo:r.processo||'—', status:r.status||'—',
    statusTxt:r.status_exibicao||r.status||'—',
    tipo:r.tipo||'', prioritario:!!r.prioritario,
    naFila:r.na_fila===true, despachado:r.despachado===true,
    // Arquivado no meio do trâmite (ARQUIVADO sem data de aprovação) não é despacho, nem
    // fila, nem GECOPE: fica fora das métricas. APROVADO sem data (erro de cadastro) e
    // processo sem linha na view de tempo (situacao nula) idem — contados na conferência.
    foraDoCiclo:r.situacao!=='em_tramitacao'&&r.situacao!=='despachado',
    situacao:r.situacao||'',
    dataDespacho:r.data_despacho||null,
    // Dias na unidade do fiscal no SUITE até a ida à GECOPE que resultou na aprovação, só
    // do fiscal que despachou (ver sql/create_vw_painel_desempenho_fiscais.sql). null é
    // dado ausente, não zero: aberto já pronto ou motivo em `conferencia`.
    tempoFiscal:r.tempo_fiscal_dias==null?null:num(r.tempo_fiscal_dias),
    abertoJaPronto:r.aberto_ja_pronto===true,
    conferencia:r.conferencia||'',
    // Processo na fila: dias desde a última entrada na unidade do fiscal no SUITE. null =
    // o status diz fila, mas o processo ainda tramita até a unidade do fiscal.
    diasNaUnidade:r.dias_na_unidade==null?null:num(r.dias_na_unidade),
    // Tri-estado preservado de propósito: a view devolve NULL quando o processo não tem
    // data_compromisso_fiscal, e NULL ("sem meta") é diferente de false ("dentro da
    // meta"). Colapsar os dois faria o denominador de "N além da meta" virar a fila
    // inteira e subestimar o atraso.
    metaEstourada:r.meta_estourada==null?null:r.meta_estourada===true,
    // data de compromisso do fiscal = a data meta do processo (null = sem meta cadastrada)
    dataMeta:r.data_compromisso_fiscal||null,
    fiscalMat:r.fiscal_matricula||'', fiscalNome:r.fiscal_nome||'(sem fiscal)',
    fiscalCadastrado:r.fiscal_cadastrado===true,
    gedop:r.fiscal_gedop||'', gerencia:r.fiscal_gerencia||'', gid:gidDeGedop(r.fiscal_gedop),
    // Descrição da OBRA primeiro (padroniza pelo contrato); processo sem obra vigente em
    // contratos_edificacao (obra encerrada, saiu do sync — ver nota da view) cai para a
    // descrição do PRÓPRIO processo, cadastrada pelo fiscal — melhor que um cartão sem
    // nenhum texto. '—' só quando nenhuma das duas existe.
    codigo_obra:r.codigo_obra||'', objeto:r.obra_descricao||r.descricao||'—',
    municipioTxt:r.obra_municipio||'', municipioCod:cod||null,
    // obra já encerrada sai de contratos_edificacao, então 41% dos despachados não têm
    // valor. null (não 0) para que nenhuma média o conte como "obra de valor zero".
    valorObra:r.obra_valor==null?null:num(r.obra_valor),
    contratada:r.contratada||'—', contratante:r.contratante||'—',
    analista:r.analista||'', ultimaAtualizacao:r.ultima_atualizacao||null, raw:r
  };
}
// Maior `ultima_atualizacao` entre os processos carregados — mesmo papel que `lastSync`
// tem no modo Obras (linhas 572-574): "Base atualizada em" precisa refletir quando os
// DADOS mudaram de fato, não quando a página foi recarregada. `ultima_atualizacao` só é
// gravada em transição de status (ver vw_painel_desempenho_fiscais). NÃO usar
// `arquivado_check_em` pra isso — é o heartbeat de todo run do job `sincronizar-suite`
// (docs/painel-fiscais/etapa-1-revisao.md), sobrescrito com `now()` mesmo sem mudança
// real; mostraria sempre "agora", igual ao bug antigo do modo Obras (comentário acima,
// linha 407-408, antes de trocar pra `atualizado_em`).
let _procLastSync=null;
// Carrega uma vez por sessão de página. Não entra no cache de sessionStorage das obras:
// aquele é chaveado por escopo de carteira, que não existe aqui, e o volume é pequeno
// (algumas centenas de linhas) — não vale o risco de servir número velho num painel de
// desempenho.
async function loadProcessos(){
  if(_procCarregado) return {ok:true};
  if(!SESSION_TOKEN) return {ok:false,erro:'sem sessão'};
  const rows=await fetchTable(SB_PROCESSOS,{select:PROCESSOS_COLS,order:'id.asc'});
  PROCESSOS=rows.map(mapProcesso);
  for(const p of PROCESSOS){ if(p.ultimaAtualizacao && (!_procLastSync || p.ultimaAtualizacao>_procLastSync)) _procLastSync=p.ultimaAtualizacao; }
  for(const c in DB.municipios) DB.municipios[c].processos=[];
  _procPorEquipe=new Map(); _procPorObra=new Map();
  const indexa=(m,gid,p)=>{ const k=String(gid); let a=m.get(k); if(!a){ a=[]; m.set(k,a); } a.push(p); };
  let semMunicipio=0, semGedop=0, gedopSemDistrito=0, comAmbos=0, divergencia=0, despSemData=0;
  let despSemTempo=0, abertosProntos=0, aprovSemData=0, semSituacao=0;
  // Além da contagem, os próprios processos de cada anomalia: a "Conferência da carga" os lista na
  // janelinha do "i" (pedido do usuário, 2026-10-13) — saber que são 4 não diz quais conferir.
  // "Aberto já pronto" e "Distrito da obra ≠ do fiscal" ficam sem lista: são muitos para a janelinha.
  const L={semMunicipio:[], semGedop:[], gedopSemDistrito:[], despSemData:[],
           despSemTempo:[], aprovSemData:[], semSituacao:[]};
  for(const p of PROCESSOS){
    // Os dois ficam fora de todas as métricas (foraDoCiclo); contados para não sumirem calados.
    if(p.situacao==='aprovado_sem_data'){ aprovSemData++; L.aprovSemData.push(p); }
    if(!p.situacao){ semSituacao++; L.semSituacao.push(p); }
    // Sem data de despacho, o processo fica fora de qualquer período (6 meses a 2 anos). Contado para que a
    // ausência apareça na conferência em vez de encolher os recortes em silêncio.
    if(p.despachado && !p.dataDespacho){ despSemData++; L.despSemData.push(p); }
    // Despacho sem tempo conta nos despachos e fica fora da média: os dois motivos são
    // contados à parte, porque "aberto já pronto" é regra e o outro é caso a conferir.
    if(p.despachado && p.tempoFiscal==null){
    if(p.abertoJaPronto) abertosProntos++; else { despSemTempo++; L.despSemTempo.push(p); }
  }
    if(p.municipioCod) DB.municipios[p.municipioCod].processos.push(p); else { semMunicipio++; L.semMunicipio.push(p); }
    // Dois motivos diferentes para não ter distrito do fiscal, contados à parte: fiscal
    // sem lotação preenchida, ou gedop grafado de um jeito que não casa com nenhum dos
    // 11 distritos. O segundo derruba um distrito inteiro e precisa ser distinguível.
    if(!p.gedop){ semGedop++; L.semGedop.push(p); } else if(p.gid==null){ gedopSemDistrito++; L.gedopSemDistrito.push(p); }
    // Um processo tem DOIS distritos possíveis: o da obra (geografia, que o mapa usa) e
    // o do fiscal (gedop, que a leitura de desempenho pede). Medido aqui para que a
    // divergência seja um número conhecido e não uma surpresa no meio de uma reunião.
    p.gidObra = p.municipioCod ? gidOf(p.municipioCod) : null;
    if(p.gid!=null) indexa(_procPorEquipe,p.gid,p);
    if(p.gidObra!=null) indexa(_procPorObra,p.gidObra,p);
    if(p.gid!=null && p.gidObra!=null){
      comAmbos++;                                  // contado, não derivado por subtração:
      if(String(p.gid)!==String(p.gidObra)) divergencia++;  // as ausências se sobrepõem
    }
  }
  _procCarregado=true;
  _procDiag={total:PROCESSOS.length, semMunicipio, semGedop, gedopSemDistrito, comAmbos, divergencia, despSemData,
             despSemTempo, abertosProntos, aprovSemData, semSituacao, listas:L};
  return {ok:true, ..._procDiag};
}

const BRL=new Intl.NumberFormat('pt-BR',{style:'currency',currency:'BRL',maximumFractionDigits:0});
// só pras abas Aditivos/Medições do modal (valores por contrato individual, onde
// centavos importam pra bater com o extrato oficial) — os KPIs do painel principal e
// os cards de obra continuam em BRL (sem casas decimais) de propósito: são somas de
// carteira/lista, ninguém confere centavo a centavo ali, e o número já é grande o
// bastante sem precisar de mais 3 caracteres de ruído.
const BRL2=new Intl.NumberFormat('pt-BR',{style:'currency',currency:'BRL',minimumFractionDigits:2,maximumFractionDigits:2});
const NUM=new Intl.NumberFormat('pt-BR');
// os percentuais já existentes no app usam toFixed(0) (sem casa decimal, então sem
// separador nenhum) — as abas Aditivos/Medições do modal são o 1º lugar a mostrar
// 1 casa decimal de verdade, então precisam da vírgula pt-BR (Intl.NumberFormat
// seria mais robusto, mas pra 1 valor isolado o replace já resolve sem 3ª instância).
function fmtPct1(v){ return v.toFixed(1).replace('.',','); }
// valor em reais com sinal explícito só no negativo ("−R$ …"); positivo e zero sem
// prefixo. Usado onde o número pode ser negativo (repercussão de aditivo, total_aditivo
// líquido). O "−" é U+2212, como no resto do modal.
function signedBRL(n){ return (n<0?'−':'')+BRL2.format(Math.abs(n)); }

// Etapa D: nível inicial = 1 (11 Distritos Operacionais). O nível 0 ("Ceará
// inteiro" como bloco único) deixou de ser um destino navegável — o app nasce
// já dividido nos distritos e a animação de entrada termina neles.
const st={metric:'obras',level:1,group:null,city:null,hoverGroup:null,dataScope:'ativa',
  // E1 — 'obras' (comportamento de sempre) ou 'replanilhamentos'. Tudo que é específico
  // do modo novo fica atrás de modoReplan(); o modo Obras não enxerga nada disso.
  modo:'obras',
  // E2 — lente do mapa no modo Replanilhamentos. Todo processo conta para o distrito
  // onde fica a obra (município do processo) — nunca pela lotação do fiscal
  // (app_users.gedop): o seletor "Fiscal × Obra" que existia aqui foi removido em
  // 2026-09-23 a pedido do usuário, para a leitura do painel deixar de mudar de
  // significado conforme o controle. `_procPorEquipe` continua indexado (ver
  // loadProcessos) só para a coorte de fiscais da janela individual (coorteFiscais()),
  // que sempre foi pela lotação, nunca por esta lente.
  // E4 — `fiscal` é a matrícula escolhida no quadrante despachos × tempo (null = nenhuma).
  // Vive aqui, junto do resto da lente do modo novo, para que nenhum estado dele exista
  // fora de st. Sobrevive à volta a Obras (inerte: só o painel do modo novo a lê).
  // E6 — filtros do modo Replanilhamentos, sobre PROCESSOS: estado próprio (nunca `f`
  // abaixo, que é de contratos e fica intacto na troca de modo). Ver FILTER_DEFS_RP.
  rp:{metrica:'tempo', periodo:'6m', fiscaisAberto:false, filtro:{q:'', situacao:new Set(), prazo:new Set()}},
  sel:null, // Ctrl+clique em vários distritos/municípios: {kind:'group'|'city', ids:Set}
  ruas:false, // modo "Ruas e rotas" (pinos nos níveis distrito e município; ver o bloco LOCALIZAÇÃO DAS OBRAS)
  // Etapa C: chaves novas declaradas já como Set (as defs em FILTER_DEFS e a UI
  // entram no Bloco 2 — até lá ficam vazias e inertes).
  f:{ano:new Set(),status:new Set(),contratada:new Set(),contratante:new Set(),fiscal:new Set(),
     distrito:new Set(),municipio:new Set(),tipo:new Set(),faixaValor:new Set(),
     prazoExec:new Set(),vigencia:new Set(),paralisada:new Set(),medicao:new Set(),vistoria:new Set(),
     vistoriaMes:new Set(),q:''}};

const METRIC={obras:{label:'Nº de obras',fmt:v=>NUM.format(v)},
              valor:{label:'Valor total',fmt:v=>BRL.format(v)},
              aditivo:{label:'Aditivos (R$)',fmt:v=>BRL.format(v)},
              eletrica:{label:'Obras em atenção elétrica',fmt:v=>NUM.format(v)}};
let BASE=TOKENS.mapBase; // re-derivado na troca de tema (repaintTheme)
const allIds=Object.keys(DB.municipios);
function groupsList(){return DB.distritos;}
function gidOf(id){return DB.municipios[id].do;}
function idsOfGroup(g){return allIds.filter(id=>String(gidOf(id))===String(g));}
function grpById(g){return groupsList().find(x=>String(x.id)===String(g));}

// Etapa C — passF orientado a dados: um laço sobre FILTER_DEFS em vez de um `if`
// cravado por campo. Cada def expõe `get(o)` → o valor de filtro daquela obra (string
// ou null); campos "de valores" (Contratada, Ano…) e "de categoria fixa" (Faixa de
// valor, Prazo…) usam o mesmo caminho — a diferença está só em como fillFilters()
// monta a lista de opções. A busca livre `q` continua um caso à parte.
function passF(o){const f=st.f;
  // cards do resumo "Elétrica" (eleFiltroCategoria, ver mais abaixo) — clicar recorta
  // também o que o mapa pinta/soma, não só o número do card. Só entra em jogo na
  // métrica Elétrica. 'obras'/'avistoriar' usam categoriaEletricaObra e continuam
  // restritos à carteira ativa (Q5 do grill de 25/09/2026). 'agendadas'/'pendentes'/
  // 'vistoriadas' usam a MESMA regra sem restrição de contarEletricaAgendadasVistoriadas()
  // (statusAgendamentoEletrica, pedido do usuário, 29/09/2026) — sem isso o clique no
  // card mostraria menos obras do que o número exibido.
  if(st.metric==='eletrica' && eleFiltroCategoria){
    if(eleFiltroCategoria==='agendadas'||eleFiltroCategoria==='pendentes'||eleFiltroCategoria==='vistoriadas'){
      const sx=statusEletricaObra(o);
      if(sx!==(eleFiltroCategoria==='vistoriadas'?'vistoriada':eleFiltroCategoria==='agendadas'?'agendada':'pendente')) return false;
    } else {
      const c=categoriaEletricaObra(o);
      if(!c.ativo) return false; // 'obras'/'avistoriar' só existem na carteira ativa da elétrica
      if(eleFiltroCategoria==='avistoriar' && c.categoria!=='avistoriar') return false;
    }
  }
  for(let i=0;i<FILTER_DEFS.length;i++){
    const d=FILTER_DEFS[i], set=f[d.key];
    if(!set || !set.size) continue;
    // `multi`: get() devolve uma LISTA de valores (ex.: vistoriaMes — obra pode ter
    // vistoria em vários meses); passa se QUALQUER um estiver selecionado. Os demais
    // filtros continuam com valor único, comparado direto contra o Set.
    if(d.multi){ if(!d.get(o).some(v=>set.has(v))) return false; }
    else { const v=d.get(o); if(v==null || !set.has(v)) return false; }
  }
  if(f.q){
    // busca livre em TODOS os campos textuais da obra; ";" separa termos com lógica OU
    // (ex.: "ROBERTO BRINGEL; VIRNA" traz as obras de qualquer um dos dois fiscais).
    // sem acento nem caixa (como os dropdowns, normSearch); texto das obras calculado 1 vez em o._busca
    const terms=f.q.split(';').map(t=>normSearch(t.trim())).filter(Boolean);
    if(terms.length){
      if(o._busca==null) o._busca=normSearch([o.objeto,o.municipioTxt,o.fiscal,o.contratada,o.contratante,
        o.ano!=null?String(o.ano):'',o.statusObra,o.contrato,o.codigo_obra].map(c=>c||'').join(' | '));
      if(!terms.some(t=>o._busca.includes(t))) return false;
    }
  }
  return true;
}
// PERFORMANCE: obrasOf() é chamada dezenas de milhares de vezes por frame de pan/zoom
// do mapa (declutter de rótulos ordena por prioridade chamando-a pra cada item, várias
// vezes por sort) — sem memoização, cada chamada refiltra o array de obras do zero.
// O cache vale por uma "época" de filtro: qualquer mudança em st.f (busca, checkbox)
// ou recarga de dados (loadData) chama invalidateAggCache(), que só zera o Map — o
// próximo obrasOf(id) recalcula e guarda de novo. Município tem no máximo algumas
// dezenas de obras, então o custo de popular o cache inteiro é desprezível.
let _obrasOfCache=new Map();
// _atencaoEletricaDirty acompanha o mesmo evento que zera _obrasOfCache (dado de obra
// mudou) — reaproveitado por renderAtencaoEletrica() pra não recalcular a cada hover
// de distrito no mapa (setKPIs()/renderPanel() rodam nisso, e o resultado da Fase 1
// não depende do hover: é a carteira inteira, ver obrasComAtencaoEletrica()).
let _atencaoEletricaDirty=true;
// mesma ideia, painel "Engenheiros Eletricistas" (rodada de 25/09/2026) — flag PRÓPRIA
// porque renderAtencaoEletrica() já zera _atencaoEletricaDirty ao rodar, e setKPIs()
// chama as duas em sequência: se dividissem a mesma flag, a segunda sempre acharia
// "limpo" e nunca recalcularia depois de uma mudança de dado real.
let _rosterEletricaDirty=true;
function invalidateAggCache(){ _obrasOfCache=new Map(); _atencaoEletricaDirty=true; _rosterEletricaDirty=true; }
// como invalidateAggCache(), mas também descarta o cache de sessionStorage (ver
// CACHE_TTL_MS/cacheKey) — necessário sempre que uma mutação grava no banco por fora
// do fluxo normal de loadData() (agendar/cancelar vistoria, excluir/enviar relatório).
// Sem isto, um F5 dentro da 1h de TTL reidrata o dado velho (ex.: agendamento já
// cancelado reaparece com o checkbox habilitado de novo) e reabre a duplicidade que a
// UI deveria evitar.
function invalidateSessionCache(){
  invalidateAggCache();
  // as DUAS chaves: a mutação vale para os dois escopos, e deixar a do outro viva reidratava
  // (por até 1h) o agendamento já cancelado ao alternar entre carteira ativa e histórico.
  try{ ['ativa','historico'].forEach(sc=>sessionStorage.removeItem(cacheKey(sc))); }catch(e){ /* privacidade/quota — segue sem cache mesmo */ }
}
function obrasOf(id){
  let hit=_obrasOfCache.get(id);
  if(hit===undefined){ hit=DB.municipios[id].obras.filter(passF); _obrasOfCache.set(id,hit); }
  return hit;
}
// obra "em atenção elétrica": passou do LIMIAR_ELETRICA (75%) de medição — usada só
// para a métrica do MAPA (mval() abaixo, pinta o coroplético por município). É mais
// simples de propósito que o funil do painel lateral (obrasComAtencaoEletrica(), que
// também olha status/relatório/agendamento): o mapa nunca teve granularidade pra
// distinguir "a vistoriar" de "agendada" por município, então continua sendo só o
// corte de %, igual era antes da rodada de 25/09/2026 (só o valor do limiar mudou).
function obraEmAtencaoEletrica(o){const pct=medObraStats(o).pct;return pct!=null&&pct>=LIMIAR_ELETRICA;}
function aggIds(ids){let obras=0,valor=0,valorOriginal=0,par=0,adit=0,eletrica=0;ids.forEach(id=>obrasOf(id).forEach(o=>{obras++;valor+=o.valor;valorOriginal+=o.valor_original;adit+=o.aditivo;if(o.stBucket==='stop')par++;if(st.metric==='eletrica'&&obraEmAtencaoEletrica(o))eletrica++;}));return{obras,valor,valorOriginal,par,adit,eletrica};}
function mval(a){return st.metric==='valor'?a.valor:st.metric==='aditivo'?a.adit:st.metric==='eletrica'?a.eletrica:a.obras;}
// ---- recorte e período do modo Replanilhamentos (E2) ----
// Mesma aritmética de `current_date - interval 'N months'` do Postgres, que o diagnóstico
// SQL usa: o dia é limitado ao último dia do mês de destino (31/08 − 6 meses = 28/02). O
// Date.setMonth transbordaria para março, e o corte daqui divergiria do SQL justamente
// nos dias em que alguém confere os dois lado a lado.
function corteDespacho(meses){
  if(meses==null) return null;
  // "hoje" em Fortaleza, como a view (data_despacho): o navegador pode estar em outro fuso
  const [hy,hm,hd]=hojeISOLocal().split('-').map(Number); let y=hy, m=hm-1-meses;
  y+=Math.floor(m/12); m=((m%12)+12)%12;
  const d=Math.min(hd, new Date(y,m+1,0).getDate());
  return `${y}-${String(m+1).padStart(2,'0')}-${String(d).padStart(2,'0')}`;
}
// O distrito vale para a entidade DISTRITO (local da obra), em qualquer nível: a lista de
// irmãos da trilha ("Outros distritos") abre no nível 2 e continua listando distritos — se
// ela consultasse o nível, mostraria Crateús com 10 despachos logo depois de o mapa ter
// mostrado 12.
// E6: filtraRp() aqui dentro é o único lugar que precisa filtrar por distrito — quem lê
// por município (procsDeMuns) ganha o filtro do próprio ponto de leitura. As versões "Raw"
// (sem filtro) nasceram só para resultsSuffixRp() dizer "quantos de quantos" — desde
// 2026-09-22 também alimentam as janelas de detalhe (coorteDistritos(), refEstadoPeriodo(),
// abreModalDistrito()), que mostram o panorama completo do recorte escolhido, sem o filtro
// do painel lateral (mesmo princípio que já valia para procsEquipeDistrito nessas janelas,
// herdado da E5).
function procsDoDistritoRaw(gid){ return _procPorObra.get(String(gid))||[]; }
function procsDoDistrito(gid){ return filtraRp(procsDoDistritoRaw(gid)); }
function procsDeMunsRaw(ids){ const out=[]; ids.forEach(id=>{ for(const p of DB.municipios[id].processos) out.push(p); }); return out; }
function procsDeMuns(ids){ return filtraRp(procsDeMunsRaw(ids)); }
// Espelha scopeIds(), mas devolve PROCESSOS: o recorte de um distrito (pelo local da obra)
// não é um conjunto de municípios. No nível 1 sem destaque, o total é a soma dos 11
// distritos — assim o estado bate com a soma do que o mapa pinta, e o que fica de fora
// aparece na "Conferência da carga".
function procsDoRecorte(){
  if(st.sel && st.sel.ids.size){
    return st.sel.kind==='group' ? [...st.sel.ids].flatMap(procsDoDistrito) : procsDeMuns([...st.sel.ids]);
  }
  if(st.level===1 && st.hoverGroup!=null) return procsDoDistrito(st.hoverGroup);
  if(st.level<=1) return groupsList().flatMap(g=>procsDoDistrito(g.id));
  if(st.level===2) return procsDeMuns(idsOfGroup(st.group));
  return procsDeMuns([st.city]);
}
// Espelho exato de procsDoRecorte(), mas sem passar por filtraRp — só serve de
// denominador pra resultsSuffixRp() dizer "N de M processos com o filtro" (E6, achado do
// rev-produto: sem isso, nenhuma superfície do modo Replanilhamentos avisava que estava
// mostrando um subconjunto). Nunca use pra agregar KPI/mapa — só pra essa contagem.
function procsDoRecorteRaw(){
  if(st.sel && st.sel.ids.size){
    return st.sel.kind==='group' ? [...st.sel.ids].flatMap(procsDoDistritoRaw) : procsDeMunsRaw([...st.sel.ids]);
  }
  if(st.level===1 && st.hoverGroup!=null) return procsDoDistritoRaw(st.hoverGroup);
  if(st.level<=1) return groupsList().flatMap(g=>procsDoDistritoRaw(g.id));
  if(st.level===2) return procsDeMunsRaw(idsOfGroup(st.group));
  return procsDeMunsRaw([st.city]);
}
// Agregado de uma lista de processos. `tempoMedio` sai só dos despachados NO PERÍODO e
// COM tempo medido, e `nTempo` viaja junto de propósito: média de desempenho sem o tamanho
// da amostra ao lado convida à conclusão errada sobre uma pessoa.
// Fila, atraso e GECOPE são a posição de HOJE; despachos, tempo e fiscais obedecem ao
// período (ver corteDespacho).
// `procs` é o card PROCESSOS (usuário, 2026-09-21): SEMPRE a fila de hoje, fixo, qualquer
// que seja o período — não soma mais os despachados do período.
// `fiscais` (usuário, 2026-09-21) é só quem DESPACHOU dentro do período — não soma mais
// quem está na fila agora: misturar os dois escopos (posição de hoje + histórico do
// período) tornava o card confuso, já que ele deveria seguir a mesma régua de Despachos e
// Tempo médio, não a de Processos. `semMatricula` conta, dentro desse mesmo recorte, quem
// não entra por falta de matrícula.
function aggProc(procs){
  let total=0,fila=0,despTotal=0,desp=0,somaTempo=0,nTempo=0,metaEst=0,comMeta=0,semMatricula=0,naGecope=0;
  // Despachos do período SEM tempo medido, separados por motivo: "aberto já pronto" é
  // regra (menos de 1 dia com o fiscal) e o outro é caso a conferir. Contados aqui para
  // que a janela possa DIZER por que alguém com 4 despachos não tem média — sem isso o
  // painel só mostra o buraco (achado do usuário em 2026-09-17, olhando Fortaleza).
  let prontos=0,semTempo=0;
  const fiscais=new Set(), gecope=new Map(), filaPorStatus=new Map();
  const contaFiscal=p=>{ if(p.fiscalMat) fiscais.add(p.fiscalMat); else semMatricula++; };
  // data_despacho chega como 'AAAA-MM-DD' (coluna date): comparar texto é comparar data.
  // corte null (nenhum período atual o usa) = histórico inteiro.
  const corte=corteDespacho(RP_PERIODO[st.rp.periodo].meses);
  for(const p of procs){
    total++;
    if(p.naFila){ fila++;
      // meta_estourada é NULL quando não há data_compromisso_fiscal, e o cadastro zera
      // essa data ao sair de um status com meta. "N atrasados" só significa algo contra
      // o total que TEM prazo, não contra a fila inteira.
      if(p.metaEstourada!=null) comMeta++;
      if(p.metaEstourada) metaEst++;
      // Quebrado por status (statusTxt já traz "REANÁLISE FISCAL" no lugar do rótulo
      // longo do banco — mesma fonte da seção "GECOPE × Fiscalização", usuário 2026-09-17).
      const kf=String(p.statusTxt||'').trim().toUpperCase()||'—';
      filaPorStatus.set(kf,(filaPorStatus.get(kf)||0)+1);
    } else if(p.despachado){ despTotal++;
      if(corte==null || (!!p.dataDespacho && p.dataDespacho>=corte)){
        desp++;
        contaFiscal(p);
        if(p.tempoFiscal!=null){ somaTempo+=p.tempoFiscal; nTempo++; }
        else if(p.abertoJaPronto) prontos++;
        else semTempo++;
      }
    } else if(!p.foraDoCiclo){ naGecope++;
      // Nem com o fiscal nem despachado: está na GECOPE (Diligência, Em Análise, Aguar.
      // Aprovação…). Quebrado por status para a seção "Processos na GECOPE".
      const k=String(p.status||'').trim().toUpperCase()||'—';
      gecope.set(k,(gecope.get(k)||0)+1);
    }
  }
  return {total,fila,desp,despTotal,naGecope,gecope,filaPorStatus,
          // PROCESSOS é sempre a posição de HOJE (fila: Análise Fiscal + Devolvido p/
          // Reanálise Fiscal), qualquer que seja o período em Controles — pedido do
          // usuário (2026-09-21): antes, fora de "Hoje", somava os despachados do
          // período (fila+desp) e o card inflava conforme o período crescia. Tempo
          // médio, Despachos e Fiscais continuam seguindo o período normalmente.
          procs:fila, fiscais:fiscais.size, semMatricula,
          metaEst,comMeta,prontos,semTempo,
          tempoMedio:nTempo?somaTempo/nTempo:null, nTempo};
}
// Valor que o mapa pinta para um agregado. `v` null = sem número comparável (só acontece
// no tempo médio, com amostra abaixo de AMOSTRA_MIN) — pinta em cinza, fora da escala.
function rpValor(a){
  const m=st.rp.metrica;
  if(m==='fila') return {v:a.procs, n:a.procs};   // o mesmo número do card PROCESSOS
  if(m==='desp') return {v:a.desp, n:a.desp};
  return {v:a.nTempo>=AMOSTRA_MIN?a.tempoMedio:null, n:a.nTempo};
}
function rpFmt(v){
  if(v==null) return '—';
  return st.rp.metrica==='tempo' ? fmtDiasMedia(v) : NUM.format(v);
}
// rótulo curto do mapa: cabe sob o nome do distrito sem empurrar o declutter.
// Abaixo de AMOSTRA_MIN, "sem dado" (pedido do usuário, 2026-09-16): a contagem de
// despachos no lugar dos dias parecia outra medida ao lado dos vizinhos. O número de
// despachos continua no hover e no ranking.
function rpFmtCurto(r){
  if(st.rp.metrica!=='tempo') return NUM.format(r.v);
  if(r.v==null) return 'sem dado';
  return `${Math.round(r.v)} d`;
}

// ---- mapa ----
// zoomSnap/zoomDelta fracionários (pedido do usuário, 24/09/2026 — "aumentar um
// pouco mais o zoom, mas sem deixar faltar parte na tela"): por padrão o Leaflet só
// pula entre zooms INTEIROS, então fitBounds() é obrigado a "arredondar pra baixo"
// sempre que o próximo nível inteiro estourasse o contêiner — sobrando uma margem
// enorme mesmo com padding pequeno. Com passos de 0,25 o mapa preenche o espaço
// disponível de verdade, continuando 100% dentro da área visível (fitBounds nunca
// corta nada, só escolhe o zoom — a garantia de "sempre inteiro" não muda).
const map=L.map('map',{zoomControl:false,attributionControl:false,minZoom:6,maxZoom:11,zoomSnap:0.25,zoomDelta:0.25});
L.control.zoom({position:'bottomright'}).addTo(map);
let layer,stateShape,fullBounds=null;
// camada atualmente com o destaque de hover (município). bringToFront(), logo abaixo,
// reordena o nó SVG por baixo do cursor — em bordas compartilhadas entre municípios
// vizinhos isso pode disparar o mouseover do vizinho antes do mouseout do anterior
// (bug conhecido do Leaflet com mouseover/mouseout + reordenação de DOM), deixando os
// dois com o destaque ligado ao mesmo tempo — visualmente parecendo seleção múltipla
// sem Ctrl. Guardar aqui e apagar o anterior à força no próximo mouseover fecha essa
// janela: nunca mais de uma camada com o destaque, mesmo se o mouseout não chegar.
let _hoverCityLayer=null;
const HID={weight:0,opacity:0,fillOpacity:0};
function zt(){const z=(map&&map.getZoom)?map.getZoom():NaN; return isFinite(z)?Math.max(0,Math.min(1,(z-6)/4)):0;}  // 0 no estado inteiro, 1 aproximado
function gw(){return 1.0+0.9*zt();}                                 // espessura da divisa de bloco

function visible(id){
  if(st.level<=1) return false;
  if(st.level===2) return String(gidOf(id))===String(st.group);
  return id===st.city;
}
// intensidade coroplética do nível 2 (municípios dentro do distrito/região aberto):
// recalculado 1x por render() em vez de 1x por município, já que styleFeature() é
// chamado 184x por layer.setStyle() — ver render() logo abaixo. A mesma choroT()
// alimenta o nível 1 (ver groupStyle) — uma curva só, calibrada num lugar só.
let _levelMax=1;
// razão value/max, sempre em [0,1] — clamp nos dois lados (não só no topo) porque o
// valor de entrada vem de dado ao vivo (Supabase); um agregado negativo (ex.: métrica
// "aditivo" com reduções líquidas) não pode gerar fillOpacity fora do intervalo válido.
function choroT(value,max){ return Math.max(0,Math.min(1,value/max)); }
// Etapa C — "sem correspondência": só existe com filtro ativo. Município: 0 contratos
// que passam. Distrito: consulta _groupCountByGid (contagem já calculada 1x por
// render(), como _groupValByGid). Fora de filtro, sempre false — mapa idêntico ao de hoje.
let _groupCountByGid=new Map();
// Os filtros são de contratos: no modo Replanilhamentos não acinzentam nem travam área
// (seguem guardados em st.f para a volta a Obras).
function noMatchCity(id){ return !modoReplan() && hasActiveFilter() && aggIds([id]).obras===0; }
function noMatchGroup(gid){ return !modoReplan() && hasActiveFilter() && (_groupCountByGid.get(String(gid))||0)===0; }
const NOMATCH_STYLE=()=>({fillColor:TOKENS.nomatchFill,color:TOKENS.nomatchBorder,weight:0.5+0.4*zt(),fillOpacity:.16,opacity:.5});

// ---- pintura do modo Replanilhamentos (E2) ----
// Calculado 1x por render(), como _groupValByGid: groupStyle/styleFeature/declutter só
// consultam (declutter chama a prioridade dentro de um sort). Nível 1 = os 11 distritos
// pelo local da obra; níveis 2 e 3 = as cidades do distrito aberto, mesma régua.
// Cada entrada: {v, n, tot} — valor pintado (null = amostra insuficiente), amostra, e
// total de processos (prioridade de rótulo, estável entre métricas).
let _rpGrp=new Map(), _rpMun=new Map(), _rpMaxGrp=1, _rpMaxMun=1, _rpTemEscala=true;
function rpPreparaMapa(){
  _rpGrp=new Map(); _rpMun=new Map();
  // tot sem os fora do ciclo: cidade só com arquivados no trâmite não entra no ranking
  const entrada=procs=>{ const a=aggProc(procs); return {...rpValor(a), tot:a.fila+a.despTotal+a.naGecope}; };
  if(st.level<=1) groupsList().forEach(g=>_rpGrp.set(String(g.id), entrada(procsDoDistrito(g.id))));
  else idsOfGroup(st.level===2?st.group:gidOf(st.city)).forEach(id=>_rpMun.set(id, entrada(filtraRp(DB.municipios[id].processos))));
  const maxDe=m=>{ let x=0; m.forEach(r=>{ if(r.v!=null && r.v>x) x=r.v; }); return x>0?x:1; };
  _rpMaxGrp=maxDe(_rpGrp); _rpMaxMun=maxDe(_rpMun);
  // Existe escala quando ao menos uma área tem número comparável. Se NENHUMA tem, marcar
  // cada uma como exceção não informa nada — a legenda diz a frase inteira, e o mapa fica
  // uniforme em vez de todo tracejado.
  _rpTemEscala=[...(st.level<=1?_rpGrp:_rpMun).values()].some(r=>r.v!=null);
}
// Mesma cor e a mesma escala de opacidade do modo Obras (BASE + choroT com floor/span por
// tema), em toda métrica — o mapa não tem paleta própria (E11, 2026-09-21: usuário pediu
// pra tirar a rampa âmbar que a métrica Tempo tinha; ver --map-warm removido do CSS).
// Amostra insuficiente sai da escala (cinza, TOKENS.amostraFill).
function rpPreenche(r,max){
  if(!r || r.v==null) return {fillColor:TOKENS.amostraFill, fillOpacity:TOKENS.amostraOpacity};
  return {fillColor:BASE, fillOpacity:TOKENS.choroFloor+TOKENS.choroSpan*choroT(r.v,max)};
}
// Métrica com juízo de valor (mais lento = pior): ainda marca o ranking em âmbar (.rrow.warm/
// .rbar.amber) — só o MAPA parou de usar cor própria para isto (ver rpPreenche acima).
function rpTempo(){ return modoReplan() && st.rp.metrica==='tempo'; }
function rpTip(nome,r,onde){
  const m=st.rp.metrica, per=RP_PERIODO[st.rp.periodo].txt, n=r?r.n:0;
  const desp=`${NUM.format(n)} despacho${n===1?'':'s'}`;
  let sub;
  if(m==='fila') sub=rpQuandoProc();
  else if(m==='desp') sub=per;
  else if(r && r.v!=null) sub=`em ${desp} · ${per}`;
  else sub=`sem despacho com tempo medido · ${per}`;
  return `<b>${escHtml(nome)}</b><br>${RP_METRICA[m].label}: ${rpFmt(r?r.v:null)}`
    +`<span class="tip-sub">${escHtml(sub)}</span><span class="tip-sub">${escHtml(onde)}</span>`;
}
// Recorte de tempo da contagem de PROCESSOS: sempre "hoje", nunca o período de
// Controles — ver o comentário de `procs` em aggProc(). Despachos e Tempo médio usam
// RP_PERIODO[st.rp.periodo].txt diretamente, não esta função.
function rpQuandoProc(){ return 'hoje'; }
function rpOndeGrupo(){ return 'Contado pelas obras localizadas no distrito'; }
// "o que está sendo contado, e como" — uma frase só, usada pela legenda do mapa e pela
// lista de irmãos da trilha, para as duas nunca discordarem.
function rpRecorteTxt(porDistrito){
  const quando = st.rp.metrica==='fila' ? rpQuandoProc() : RP_PERIODO[st.rp.periodo].txt;
  const alvo = `${porDistrito?'distritos':'cidades'} pelo local da obra`;
  return `${quando} · ${alvo}`;
}
function styleFeature(f){
  const id=f.properties.id;
  if(!visible(id)) return HID;                    // níveis 0 e 1: municípios escondidos
  if(st.level===2){
    // município na seleção combinada (Ctrl+clique): destaque cheio, sobrepõe a
    // intensidade coroplética normal — precisa ser visualmente inconfundível com
    // "só tem muita obra" (que usa a mesma cor base, só mais opaca)
    if(st.sel&&st.sel.kind==='city'&&st.sel.ids.has(String(id))) return {fillColor:TOKENS.ng,color:TOKENS.mapLine,weight:1.6+0.8*zt(),fillOpacity:.78,opacity:1};
    if(modoReplan()) return {...rpPreenche(_rpMun.get(id),_rpMaxMun),color:TOKENS.mapOpenBorder,weight:0.5+0.7*zt(),opacity:.85};
    if(ruasAtivo()) return ruasEstilo(choroT(mval(aggIds([id])),_levelMax)); // mapa de ruas por baixo: contorno + preenchimento leve
    if(noMatchCity(id)) return NOMATCH_STYLE();   // Etapa C: filtro ativo, 0 contratos
    // preenchimento varia com a métrica atual (obra/valor/aditivo), não é mais
    // uma cor uniforme — um município com 0 obras e um com o máximo do distrito
    // não podem ser visualmente idênticos (achado da revisão final de design)
    const t=choroT(mval(aggIds([id])),_levelMax);
    return {fillColor:BASE,color:TOKENS.mapOpenBorder,weight:0.5+0.7*zt(),fillOpacity:TOKENS.choroFloor+TOKENS.choroSpan*t,opacity:.85};
  }
  if(ruasAtivo()) return {fillColor:TOKENS.ng,color:TOKENS.ng,weight:2.2,fillOpacity:.04,opacity:.9}; // mapa de ruas: o município vira só contorno
  if(noMatchCity(id)) return NOMATCH_STYLE();     // Etapa C: nível 3, cidade aberta sem resultado
  return {fillColor:TOKENS.mapOpenFill,color:TOKENS.mapLine,weight:1.0+1.0*zt(),fillOpacity:.85,opacity:1};  // cidade aberta (nível 3)
}
function applyInteractivity(){
  // Etapa C: polígono "sem correspondência" também fica inerte (não navegável).
  layer.eachLayer(l=>{ if(l._path){ const id=l.feature.properties.id; l._path.style.pointerEvents = (visible(id) && !noMatchCity(id) && !(ruasAtivo()&&st.level===3))?'':'none';
    // E2: o tracejado de "sem amostra" é classe, não opção de estilo — `setStyle` do
    // Leaflet MESCLA opções, então um dashArray aplicado aqui ficaria preso no polígono
    // ao voltar para o modo Obras. A classe sai sozinha na próxima passada.
    l._path.classList.toggle('sem-amostra', semAmostraMun(id)); } });
}
// Cinza fora da escala: só existe no nível 2, onde as cidades são pintadas pela escala
// (no nível 3 a cidade aberta tem preenchimento cheio, como no modo Obras).
function semAmostraMun(id){
  if(!modoReplan() || st.level!==2 || !_rpTemEscala) return false;
  const r=_rpMun.get(id); return !!r && r.v==null;
}
function semAmostraGrp(gid){
  if(!modoReplan() || !_rpTemEscala) return false;
  const r=_rpGrp.get(String(gid)); return !!r && r.v==null;
}
const tip=L.tooltip({sticky:true,direction:'top'});
function tipHtml(id){
  // Etapa D: nível 0 removido — o app nunca fica no "Ceará inteiro".
  if(modoReplan()) return rpTip(DB.municipios[id].nome,_rpMun.get(id),'Contado pelas obras localizadas na cidade');
  if(st.level===1){const g=gidOf(id),gg=grpById(g);const v=mval(aggIds(idsOfGroup(g)));return `<b>${gg.nome}</b><br>${METRIC[st.metric].label}: ${METRIC[st.metric].fmt(v)}`;}
  const v=mval(aggIds([id]));return `<b>${DB.municipios[id].nome}</b><br>${METRIC[st.metric].label}: ${METRIC[st.metric].fmt(v)}`;
}
function onEach(f,l){
  l.on('mouseover',()=>{ const id=f.properties.id; if(!visible(id)||noMatchCity(id))return;
    if(_hoverCityLayer && _hoverCityLayer!==l) layer.resetStyle(_hoverCityLayer);
    _hoverCityLayer=l;
    l.setStyle({weight:1.8,color:TOKENS.mapLine}); l.bringToFront();
    tip.setLatLng(l.getBounds().getCenter()).setContent(tipHtml(id)).addTo(map); });
  l.on('mouseout',()=>{ layer.resetStyle(l); if(_hoverCityLayer!==l) return; _hoverCityLayer=null; tip.remove(); });
  l.on('click',e=>onClick(f.properties.id,e));
}
function onClick(id,e){
  if(!visible(id) || noMatchCity(id)) return;
  // Ctrl/Cmd+clique num município (nível 2, dentro de um distrito/região aberto)
  // soma à seleção combinada em vez de abrir aquele município sozinho
  if(st.level===2 && e && e.originalEvent && (e.originalEvent.ctrlKey||e.originalEvent.metaKey)){ toggleSelection('city',id); return; }
  if(st.level===1) goGroup(gidOf(id));       // Etapa D: nível 0 removido
  else if(st.level===2) goCity(id);
}

// ---- camada de blocos (Distritos Operacionais dissolvidos) ----
let groupLayer=null;
// intensidade coroplética do nível 1 quando há busca/filtro ativo — mesmo raciocínio
// de _levelMax (nível 2, ver styleFeature): recalculado 1x por render(), não 1x por
// grupo, já que groupStyle() roda uma vez por distrito a cada setStyle().
// _groupValByGid guarda o valor de cada grupo desse mesmo cálculo (Map gid->valor),
// pra groupStyle() só consultar em vez de rechamar idsOfGroup()+aggIds() por feature
// (achado da revisão: sem isso, cada grupo era agregado 2x por render() — aqui e
// dentro de groupStyle). Começa como Map vazio, nunca null: buildGroupLayer() também
// invoca groupStyle() por feature (no init), antes do próximo render() repopular o
// Map — .get() num Map vazio devolve undefined (cai no "||0" abaixo) em vez de
// estourar. Mesma folga existe no debounce de 150ms da busca/filtros (fSearch e
// os checkboxes, mais abaixo): entre a mudança e o render() que recalcula este Map,
// um hover/zoomend nesse intervalo lê o valor de ANTES da mudança — vazio, se nenhum
// filtro estava ativo ainda, ou a combinação anterior, se já havia um — nunca a nova.
// Aceito de propósito (efeito cosmético de até 150ms, autocorrige sozinho) em vez de
// complicar o cache pra fechar uma janela tão estreita.
let _levelMaxGroup=1, _groupValByGid=new Map();
// mesma defesa de _hoverCityLayer (acima), agora pro nível de distrito/região.
let _hoverGroupLayer=null;
function groupStyle(f){
  // distrito/região na seleção combinada (Ctrl+clique): mesmo destaque cheio usado
  // pra município selecionado no nível 2 — consistência visual entre os dois níveis
  if(f&&st.sel&&st.sel.kind==='group'&&st.sel.ids.has(String(f.properties.gid))) return {fillColor:TOKENS.ng,color:TOKENS.mapLine,weight:gw()+1.2,fillOpacity:.68,opacity:1};
  if(f&&modoReplan()) return {...rpPreenche(_rpGrp.get(String(f.properties.gid)),_rpMaxGrp),color:TOKENS.mapGroupBorder,weight:gw(),opacity:.9};
  if(f&&ruasAtivo()){ const k=String(f.properties.gid); return ruasEstilo(_groupValByGid.has(k)?choroT(_groupValByGid.get(k)||0,_levelMaxGroup):0); } // mapa de ruas por baixo
  if(f&&noMatchGroup(f.properties.gid)) return NOMATCH_STYLE(); // Etapa C: filtro ativo, distrito sem contratos
  // Elétrica com um card do resumo ativo (eleFiltroCategoria): pinta cada distrito com
  // a cor do engenheiro responsável em vez do verde único/coroplético — só a partir do
  // clique no card (pedido do usuário, 29/09/2026); entrando na métrica sem filtro, o
  // mapa continua mostrando a carteira inteira em verde, como sempre foi. Distrito sem
  // nenhuma obra na categoria já caiu no noMatchGroup() acima (cinza), então aqui
  // engenheiroPorDistritoId() sempre tem par pros 11 distritos cadastrados.
  if(f && st.metric==='eletrica' && eleFiltroCategoria){
    const eng=engenheiroPorDistritoId(f.properties.gid);
    if(eng) return {fillColor:TOKENS[ENG_COR_TOKEN[eng.cor]], color:TOKENS.mapGroupBorder, weight:gw(), fillOpacity:.62, opacity:.95};
  }
  // A opacidade escala com o valor da métrica de cada distrito — mesma fórmula de
  // styleFeature no nível 2 (floor + span·t, por tema) —, com ou sem filtro ativo, pra
  // responder visualmente "onde está a carteira" sem precisar descer de nível. O .5 fixo
  // só vale antes do 1º render() (o Map ainda está vazio).
  const gidKey=String(f.properties.gid);
  const fillOpacity=_groupValByGid.has(gidKey) ? TOKENS.choroFloor+TOKENS.choroSpan*choroT(_groupValByGid.get(gidKey)||0,_levelMaxGroup) : .5;
  return {fillColor:BASE,color:TOKENS.mapGroupBorder,weight:gw(),fillOpacity,opacity:.9};
}
function groupHover(){return {fillColor:TOKENS.mapOpenFill,color:TOKENS.mapLine,weight:gw()+0.8,fillOpacity:.72};}
// Hover de distrito refaz o painel inteiro (KPIs + lista/ranking, centenas de nós com filtro ativo,
// aggProc/aggFiscais em Replanilhamentos). Passar de um distrito a outro dispara mouseout+mouseover
// no mesmo quadro: coalescer num rAF faz 1 render com o estado final em vez de 2.
let _hoverPanelRaf=0;
function renderPanelHover(){
  if(_hoverPanelRaf) return;
  _hoverPanelRaf=requestAnimationFrame(()=>{ _hoverPanelRaf=0; if(!panelVisible()) return;
    // renderPanel reescreve body.innerHTML: sem isto o painel voltava ao topo a cada hover
    const rolam=[_asideEl,document.getElementById('body')].filter(Boolean), tops=rolam.map(el=>el.scrollTop);
    renderPanel();
    rolam.forEach((el,i)=>{ el.scrollTop=tops[i]; }); });
}
function onGroup(f,l){
  const gid=f.properties.gid;
  // Etapa C: distrito "sem correspondência" (filtro ativo, 0 contratos) não reage.
  const inert=()=>noMatchGroup(gid);
  // renderPanel() refaz KPIs + os 3 gráficos (inclui reconstruir o SVG do gráfico por
  // ano) — à toa se o painel lateral estiver recolhido e ninguém puder ver o resultado.
  // panelVisible() é compartilhada (perto de _mainEl/openAside, mais abaixo) em vez de
  // recriada a cada feature — buildGroupLayer() chama onGroup() ~11-14x por build.
  l.on('mouseover',()=>{ if(inert()) return;
    if(_hoverGroupLayer && _hoverGroupLayer!==l) groupLayer.resetStyle(_hoverGroupLayer);
    _hoverGroupLayer=l;
    l.setStyle(groupHover()); l.bringToFront(); st.hoverGroup=gid; renderPanelHover();
    // com filtro ativo, _groupValByGid já tem esse valor (calculado em render() logo
    // antes do groupLayer.setStyle() que acabou de rodar) — não recalcula à toa aqui.
    if(modoReplan()){
      tip.setLatLng(l.getBounds().getCenter()).setContent(rpTip(f.properties.nome,_rpGrp.get(String(gid)),rpOndeGrupo())).addTo(map);
      return;
    }
    const v=hasActiveFilter()?(_groupValByGid.get(String(gid))||0):mval(aggIds(idsOfGroup(gid)));
    // Elétrica com card ativo: o distrito está pintado pela cor do engenheiro (ver
    // groupStyle) — o tooltip identifica quem é, e a RM Fortaleza ganha uma nota
    // porque o polígono é 1 só mas a capital conta pra outro engenheiro (Erasmo).
    if(st.metric==='eletrica' && eleFiltroCategoria){
      const eng=engenheiroPorDistritoId(gid);
      const nota=String(gid)==='0'?'<span class="tip-sub">Fortaleza (capital) conta para Erasmo Pacheco</span>':'';
      tip.setLatLng(l.getBounds().getCenter()).setContent(`<b>${f.properties.nome}</b><br>${eng?escHtml(eng.curto):'Sem engenheiro atribuído'} · ${METRIC[st.metric].label}: ${METRIC[st.metric].fmt(v)}${nota}`).addTo(map);
      return;
    }
    tip.setLatLng(l.getBounds().getCenter()).setContent(`<b>${f.properties.nome}</b><br>${METRIC[st.metric].label}: ${METRIC[st.metric].fmt(v)}`).addTo(map); });
  // Se o mouseover do vizinho B chegou ANTES deste mouseout (ver comentário em _hoverGroupLayer),
  // B é a camada vigente: só o estilo de A é desfeito — limpar hoverGroup/tooltip aqui apagaria os de B.
  l.on('mouseout',()=>{ groupLayer.resetStyle(l); if(_hoverGroupLayer!==l) return;
    _hoverGroupLayer=null; st.hoverGroup=null; renderPanelHover(); tip.remove(); });
  // Ctrl/Cmd+clique num distrito/região soma à seleção combinada em vez de entrar nele
  l.on('click',e=>{ if(inert()) return;
    if(e.originalEvent&&(e.originalEvent.ctrlKey||e.originalEvent.metaKey)){ toggleSelection('group',gid); return; }
    // No modo Replanilhamentos o clique abre o PAINEL do distrito, não a lista de
    // municípios (usuário, 2026-09-17): descer para cidades é a pergunta da aba
    // Contratos — aqui a pergunta é como aquela equipe está indo. O caminho para as
    // cidades continua no ranking do painel lateral, que não mudou.
    if(modoReplan()){ abreModalDistrito(gid); return; }
    goGroup(gid); });
}
function buildGroupLayer(){ if(groupLayer) groupLayer.remove(); groupLayer=L.geoJSON(GRP.do,{style:groupStyle,onEachFeature:onGroup}); }

function boundsOfIds(ids){
  let b=null; const set=new Set(ids);
  layer.eachLayer(l=>{ if(set.has(l.feature.properties.id)){const lb=l.getBounds(); b=b?b.extend(lb):L.latLngBounds(lb.getSouthWest(),lb.getNorthEast());} });
  return b;
}
// Pedido do usuário (24/09/2026): o mapa deve entrar já carregado, sem a entrada
// animada de câmera que existia antes (flyToBounds afastado → aproximando, mais o
// fade/scale de #mapWrap em CSS). fitFull/fitGroup/fitCity usam fitBounds direto;
// `instant` (true nas chamadas de arranque/resize) some com o pequeno pan/zoom
// embutido do próprio Leaflet, que senão apareceria como "salto" nesses casos.
//
// largura extra à esquerda quando o painel Controles está aberto: ele fica por cima
// do mapa (position:absolute, não entra no grid de `main`), então sem compensar isso
// aqui o Leaflet centraliza a área TODA do #map — inclusive a faixa coberta pelo
// painel — e o mapa parece puxado pra direita (achado do usuário, Print 1). O Painel
// lateral (aside) não precisa do mesmo tratamento: é uma coluna própria do grid, então
// #map já nasce menor e fitBounds centraliza certo sozinho.
function ctrlOverlayWidth(){
  return (_ctrl && _ctrl.classList.contains('show')) ? _ctrl.getBoundingClientRect().width+28 : 0;
}
function fitPad(base){ return {paddingTopLeft:[base+ctrlOverlayWidth(),base], paddingBottomRight:[base,base]}; }
function fitFull(instant){
  if(!fullBounds) return;
  const o=fitPad(16); if(instant) o.animate=false;
  map.fitBounds(fullBounds,o);
  updateLabels();
}
function fitGroup(instant){ const b=boundsOfIds(idsOfGroup(st.group)); if(!b) return;
  const o={...fitPad(40),maxZoom:10}; if(instant) o.animate=false; map.fitBounds(b,o); }
function fitCity(instant){ if(ruasAtivo()){ fitRuas(instant); return; } const b=boundsOfIds([st.city]); if(!b) return;
  const o={...fitPad(60),maxZoom:11}; if(instant) o.animate=false; map.fitBounds(b,o); }

// navegação
// Etapa D: o nível 0 saiu; "voltar ao topo" (troca de escopo, breadcrumb raiz,
// reset da busca) leva ao nível 1. goState fica como alias de goSub para os
// pontos que ainda o chamam.
function goSub(){st.sel=null;st.level=1;st.group=null;st.city=null;st.hoverGroup=null;render();fitFull();}
function goState(){goSub();}
function goGroup(g){st.sel=null;st.group=g;st.level=2;st.city=null;st.hoverGroup=null;render();fitGroup();}
function goCity(id){st.sel=null;st.city=id;st.level=3;st.hoverGroup=null;render();fitCity();}

// ---- rótulos ----
// centroide "de área" (não a média dos vértices) — evita rótulo deslocado em
// polígonos irregulares/côncavos, onde a densidade de vértices não é uniforme.
function ringCentroid(ring){
  let a=0,cx=0,cy=0;
  for(let i=0;i<ring.length-1;i++){
    const x1=ring[i][0],y1=ring[i][1],x2=ring[i+1][0],y2=ring[i+1][1];
    const cross=x1*y2-x2*y1; a+=cross; cx+=(x1+x2)*cross; cy+=(y1+y2)*cross;
  }
  a/=2;
  if(Math.abs(a)<1e-12){let sx=0,sy=0,n=0;ring.forEach(p=>{sx+=p[0];sy+=p[1];n++;});return{area:0,cx:sx/n,cy:sy/n};}
  return{area:Math.abs(a),cx:cx/(6*a),cy:cy/(6*a)};
}
// em formas côncavas/finas (ex.: município em forma de "C" ou faixa estreita) o
// centroide de área pode cair fora do polígono, dentro do vizinho — por isso
// validamos com um teste ponto-em-polígono e caímos para alternativas mais seguras.
function pointInRing(pt,ring){
  let inside=false;
  for(let i=0,j=ring.length-2;i<ring.length-1;j=i++){
    const xi=ring[i][0],yi=ring[i][1],xj=ring[j][0],yj=ring[j][1];
    const hit=((yi>pt[1])!==(yj>pt[1])) && (pt[0] < (xj-xi)*(pt[1]-yi)/(yj-yi)+xi);
    if(hit) inside=!inside;
  }
  return inside;
}
function bboxCenterOfRing(ring){
  let minx=Infinity,maxx=-Infinity,miny=Infinity,maxy=-Infinity;
  ring.forEach(p=>{if(p[0]<minx)minx=p[0];if(p[0]>maxx)maxx=p[0];if(p[1]<miny)miny=p[1];if(p[1]>maxy)maxy=p[1];});
  return[(minx+maxx)/2,(miny+maxy)/2];
}
function vertexAvgOfRing(ring){
  let sx=0,sy=0,n=0; ring.forEach(p=>{sx+=p[0];sy+=p[1];n++;}); return[sx/n,sy/n];
}
// distância de um ponto a um segmento — usado para achar o ponto mais "afundado"
// dentro do polígono (pólo de inacessibilidade), última linha de defesa para
// formas em "C"/"U" onde nem o centroide, nem o bbox, nem a média de vértices caem dentro.
function pointToSegDist(p,a,b){
  const dx=b[0]-a[0],dy=b[1]-a[1],len2=dx*dx+dy*dy;
  let t=len2>0?((p[0]-a[0])*dx+(p[1]-a[1])*dy)/len2:0; t=Math.max(0,Math.min(1,t));
  return Math.hypot(p[0]-(a[0]+t*dx),p[1]-(a[1]+t*dy));
}
function poleOfInaccessibility(ring,gridN){
  let minx=Infinity,maxx=-Infinity,miny=Infinity,maxy=-Infinity;
  ring.forEach(p=>{if(p[0]<minx)minx=p[0];if(p[0]>maxx)maxx=p[0];if(p[1]<miny)miny=p[1];if(p[1]>maxy)maxy=p[1];});
  let best=null,bestD=-1; const stepx=(maxx-minx)/gridN, stepy=(maxy-miny)/gridN;
  for(let gx=0;gx<=gridN;gx++)for(let gy=0;gy<=gridN;gy++){
    const pt=[minx+gx*stepx,miny+gy*stepy]; if(!pointInRing(pt,ring))continue;
    let d=Infinity; for(let k=0;k<ring.length-1;k++){const dd=pointToSegDist(pt,ring[k],ring[k+1]); if(dd<d)d=dd;}
    if(d>bestD){bestD=d;best=pt;}
  }
  return best;
}
function pickLabelPoint(ring,areaC){
  const candidates=[[areaC.cx,areaC.cy], bboxCenterOfRing(ring), vertexAvgOfRing(ring)];
  for(const c of candidates){ if(pointInRing(c,ring)) return c; }
  return poleOfInaccessibility(ring,40) || candidates[0];
}
function centroidOf(geom){
  const polys=geom.type==='Polygon'?[geom.coordinates]:geom.coordinates;
  let best=null,bestRing=null;
  polys.forEach(poly=>{ const outer=poly[0]; if(!outer||outer.length<4)return;
    const c=ringCentroid(outer); if(!best||c.area>best.area){best=c;bestRing=outer;} });
  if(!best){let sx=0,sy=0,n=0;
    (geom.type==='Polygon'?geom.coordinates:geom.coordinates.flat()).forEach(r=>r.forEach(p=>{sx+=p[0];sy+=p[1];n++;}));
    return[sy/n,sx/n];}
  const[cx,cy]=pickLabelPoint(bestRing,best);
  return[cy,cx];
}
const munC={}; GEO.features.forEach(f=>munC[f.properties.id]=centroidOf(f.geometry));

// Etapa D: o rótulo "CEARÁ" (stateLbl) saiu junto com o nível 0.
let cityItems=[], groupItems=[];
let cityLbl,groupLbl;
function buildCityState(){
  cityItems=allIds.map(id=>({id,ll:L.latLng(munC[id]),nome:DB.municipios[id].nome,
    mk:L.marker(munC[id],{interactive:false,keyboard:false,icon:L.divIcon({className:'mun-label',iconSize:[0,0],
      html:`<div class="lbl"><div class="lbl-name">${DB.municipios[id].nome}</div><div class="lbl-count"></div></div>`})})}));
  cityLbl=L.layerGroup(cityItems.map(i=>i.mk));
}
// ajustes manuais pontuais de posição de rótulo [Δlat,Δlon], por nome já sem o
// prefixo "D.O." — ver comentário de uso mais abaixo.
const GRP_LABEL_NUDGE={'Aracoiaba':[0,0.10],'Sertão de Sobral':[0.10,0.10],'Maciço de Baturité':[-0.05,0.05],'Vale do Jaguaribe':[-0.05,0.05],'RM Fortaleza':[0.12,0]};
// nomes curtos o bastante pra caber numa linha só, mesmo com 2+ palavras — pedido
// pontual do usuário pra "Santa Quitéria" (a quebra em 2 linhas do shortGroupLabel()
// é pensada pra nomes longos tipo "Sertão de Sobral", não faz sentido aqui).
const GRP_LABEL_ONE_LINE=new Set(['Santa Quitéria']);
// nome completo (usado em breadcrumb/painel/tooltip) pode ser longo demais pra
// caber lado a lado no mapa — tira as preposições de ligação (de/da/do/dos/das)
// e quebra em até 2 linhas centralizadas. Ex.: "SERTÃO DE SOBRAL" -> "SERTÃO"/"SOBRAL".
function shortGroupLabel(nome){
  const compact=nome.replace(/\s+(de|da|do|dos|das)\s+/gi,' ').trim();
  const words=compact.split(/\s+/);
  if(words.length<=1 || GRP_LABEL_ONE_LINE.has(nome)) return {plain:compact, html:escHtml(compact)};
  const mid=Math.ceil(words.length/2);
  const l1=words.slice(0,mid).join(' '), l2=words.slice(mid).join(' ');
  return {plain:compact, html:`${escHtml(l1)}<br>${escHtml(l2)}`};
}
function rebuildGroupLabels(){
  if(groupLbl) groupLbl.remove();
  groupItems=[];
  // rótulo do distrito usa o mesmo centroidOf() (área + pólo de inacessibilidade
  // em formas côncavas) já usado pros municípios — aplicado à forma REAL dissolvida
  // do distrito (GRP), não a uma média simples dos centros dos municípios membros.
  // A média simples empurra o rótulo pro lado onde há mais municípios pequenos
  // agrupados, mesmo que a forma do distrito como um todo seja bem diferente disso
  // — daí rótulos nitidamente fora do centro visual em distritos irregulares.
  const feats=(GRP.do&&GRP.do.features)||[];
  groupsList().forEach(g=>{
    const ids=idsOfGroup(g.id); if(!ids.length)return;
    const feat=feats.find(f=>String(f.properties.gid)===String(g.id));
    let la,lo;
    if(feat){ [la,lo]=centroidOf(feat.geometry); }
    else{ const ms=ids.map(id=>munC[id]); la=ms.reduce((s,x)=>s+x[0],0)/ms.length; lo=ms.reduce((s,x)=>s+x[1],0)/ms.length; }
    const short=g.nome.replace(/^D\.O\.\s*/,'');
    // ajuste manual fino pontual (pedido do usuário) — centroidOf() acerta a
    // grande maioria, mas "certo matematicamente" e "parece bem posicionado pro
    // olho humano" nem sempre coincidem num polígono específico; em vez de
    // afinar o algoritmo geral só por causa de 1 caso, desloca só esse rótulo.
    if(GRP_LABEL_NUDGE[short]){ const [dLa,dLo]=GRP_LABEL_NUDGE[short]; la+=dLa; lo+=dLo; }
    // rótulo no mapa é só a versão curta/quebrada (sem preposição, em 2 linhas) —
    // breadcrumb, painel e tooltip continuam usando o nome oficial completo
    // (grpById/g.nome), essa abreviação existe só pra caber no mapa.
    const compact=shortGroupLabel(short);
    groupItems.push({id:g.id,ll:L.latLng([la,lo]),nome:compact.plain,
      mk:L.marker([la,lo],{interactive:false,keyboard:false,icon:L.divIcon({className:'grp-label',iconSize:[0,0],
        html:`<div class="lbl"><div class="lbl-name">${compact.html}</div><div class="lbl-count"></div></div>`})})});
  });
  groupLbl=L.layerGroup(groupItems.map(i=>i.mk));
}
function setLayer(l,on){ if(!l)return; if(on&&!map.hasLayer(l))l.addTo(map); else if(!on&&map.hasLayer(l))l.remove(); }
function declutter(items,fs,H,pad,filt,prioFn){
  const placed=[];
  const prio=prioFn||(it=>it.prio||0);
  // prioridade calculada UMA vez por item (antes rodava dentro do comparador do sort:
  // O(n log n) chamadas, cada uma agregando as obras do distrito/município).
  const pr=new Map(); for(const it of items) pr.set(it,prio(it));
  const sorted=[...items].sort((a,b)=>pr.get(b)-pr.get(a));
  // Três fases em vez de escrever-e-ler por rótulo. Intercalar `style.display=''` com
  // getBoundingClientRect() força um layout síncrono por rótulo (~184 no nível 2) a cada
  // zoomend/moveend. Agora: (1) escreve tudo, (2) mede tudo com um único layout, (3) decide
  // as colisões só com contas e escreve o resultado. O resultado visual é o mesmo.
  // Caixa de colisão vem do tamanho REAL do texto renderizado (getBoundingClientRect do
  // wrapper .lbl), não de "nº de caracteres × fator estimado": a estimativa por caractere é
  // sempre uma média e subestima rótulos longos (ex. "Serra da Ibiapaba"/"Sertão de Sobral"),
  // que colidiam de verdade sem o algoritmo perceber. Precisa estar visível pra medir.
  const vis=[];
  for(const it of sorted){
    const el=it.mk.getElement(); if(!el)continue;
    if(filt&&!filt(it)){el.style.display='none';continue;}
    el.style.display='';
    vis.push({it,el,inner:el.querySelector('.lbl')});
  }
  for(const v of vis){ v.rect=v.inner?v.inner.getBoundingClientRect():null; v.p=map.latLngToContainerPoint(v.it.ll); }
  for(const v of vis){
    let w=v.it.nome.length*fs+pad, h=H; // fallback, só usado se .lbl não for encontrado
    if(v.rect){ w=v.rect.width+pad; h=v.rect.height+2; }
    const bx={x1:v.p.x-w/2,y1:v.p.y-h/2,x2:v.p.x+w/2,y2:v.p.y+h/2};
    let hit=false; for(const q of placed){if(bx.x1<q.x2&&bx.x2>q.x1&&bx.y1<q.y2&&bx.y2>q.y1){hit=true;break;}}
    if(hit) v.el.style.display='none'; else placed.push(bx);
  }
}
// tamanhos base dos rótulos do mapa (nome do distrito/município + contador de
// obras) — aumentados a pedido: legibilidade em tela de projeção importa mais
// aqui do que caber mais texto por rótulo. declutter() deriva a caixa de colisão
// de cada rótulo destes mesmos valores (ver chamadas em updateLabels()), então
// aumentar aqui não desalinha a lógica de "esconder rótulo que colide" — ela
// escala junto.
// são 11 Distritos Operacionais; a quebra em 2 linhas (shortGroupLabel) resolve o
// aperto de nomes longos sem sacrificar o tamanho da fonte (pedido: legível em
// projeção).
function lblFS(){const t=zt();return {grp:12+3.5*t, mun:12+3*t, st:32};}
function applyLabelSizes(){const s=lblFS(),r=document.documentElement.style;
  r.setProperty('--grpfs',s.grp.toFixed(1)+'px');r.setProperty('--munfs',s.mun.toFixed(1)+'px');r.setProperty('--stfs',s.st+'px');return s;}
function refreshMapCounts(){
  if(modoReplan()){
    // Só os valores preparados em rpPreparaMapa(); rótulo fora do recorte fica vazio (ele
    // está oculto pelo declutter de qualquer jeito, e a volta a Obras reescreve todos).
    const escreve=(it,r)=>{ const el=it.mk.getElement(); if(!el) return;
      const c=el.querySelector('.lbl-count'); if(c) c.textContent=r?rpFmtCurto(r):'';
      el.classList.remove('nomatch');
      // O rótulo fora da escala ("sem dado") não pode sair no verde de acento dos que
      // têm valor: é outra unidade e outro significado. Só ele muda de cor — o nome do
      // distrito continua legível, ao contrário do .nomatch, que apaga o rótulo inteiro.
      el.classList.toggle('sem-amostra', _rpTemEscala && !!r && r.v==null); };
    groupItems.forEach(it=>escreve(it,_rpGrp.get(String(it.id))));
    cityItems.forEach(it=>escreve(it,_rpMun.get(it.id)));
    return;
  }
  const filt=hasActiveFilter();
  groupItems.forEach(it=>{
    const el=it.mk.getElement(); const c=el&&el.querySelector('.lbl-count');
    const n=aggIds(idsOfGroup(it.id)).obras;
    if(c) c.textContent=NUM.format(n);
    // Etapa C: rótulo esmaecido — só onde o rótulo aparece (nível 1 para distrito).
    if(el){ el.classList.toggle('nomatch', filt && n===0 && st.level===1);
            el.classList.remove('sem-amostra'); }   // resíduo do modo Replanilhamentos
  });
  cityItems.forEach(it=>{
    const el=it.mk.getElement(); const c=el&&el.querySelector('.lbl-count');
    const n=obrasOf(it.id).length;
    if(c) c.textContent=NUM.format(n);
    if(el){ el.classList.toggle('nomatch', filt && n===0 && visible(it.id)); // só o município visível no nível 2/3
            el.classList.remove('sem-amostra'); }
  });
}
function updateLabels(){
  const s=applyLabelSizes();
  setLayer(groupLbl,st.level===1);
  setLayer(cityLbl,st.level>=2);
  refreshMapCounts();
  // prioridade por nº de obras: em colisão de rótulos, o município/distrito
  // mais relevante (ex.: Sobral) vence e permanece visível, em vez do primeiro
  // da lista por ordem arbitrária de id.
  // fs/pad um pouco mais enxutos que o "esperado" pro tamanho real da fonte: o
  // aumento de fonte pedido pelo usuário deixou a caixa de colisão estimada
  // grande o bastante pra esconder Quixeramobim (cercado por outros 5 distritos)
  // em janelas não-maximizadas — a fonte renderizada não muda, só a folga usada
  // pra decidir o que colide com o quê.
  // no modo Replanilhamentos a prioridade é o nº de processos, lido do mapa preparado.
  const rp=modoReplan();
  const prioG=rp ? it=>(_rpGrp.get(String(it.id))||{tot:0}).tot : it=>aggIds(idsOfGroup(it.id)).obras;
  const prioC=rp ? it=>(_rpMun.get(it.id)||{tot:0}).tot : it=>obrasOf(it.id).length;
  if(st.level===1) declutter(groupItems, s.grp*0.48, s.grp*2.2, 2, null, prioG);
  else if(st.level===2) declutter(cityItems, s.mun*0.6, s.mun*2.6, 7, it=>String(gidOf(it.id))===String(st.group), prioC);
  else if(st.level===3) declutter(cityItems, s.mun*0.6, s.mun*2.6, 7, it=>it.id===st.city, prioC);
}

// ---- painel ----
// resolve a seleção (Ctrl+clique) pra ids de município, que é a unidade que
// obrasOf()/aggIds() entendem — kind='group' guarda ids de distrito/região, então
// precisa "abrir" cada um; kind='city' já são ids de município, direto.
function selectionMunIds(){
  if(!st.sel || !st.sel.ids.size) return null;
  return st.sel.kind==='group' ? [...st.sel.ids].flatMap(idsOfGroup) : [...st.sel.ids];
}
function scopeIds(){
  const sel=selectionMunIds(); if(sel) return sel;
  if(st.level===1 && st.hoverGroup!=null) return idsOfGroup(st.hoverGroup);
  if(st.level<=1) return allIds;
  if(st.level===2) return idsOfGroup(st.group);
  return [st.city];
}
// Ctrl+clique em distrito/região (nível 1, kind='group') ou município dentro de
// um distrito aberto (nível 2, kind='city') soma/remove da seleção combinada.
// Clique normal em qualquer lugar (goState/goSub/goGroup/goCity) limpa a seleção —
// ela só existe "pausada" no nível onde foi criada.
function toggleSelection(kind,id){
  // gid de distrito/região é numérico no GeoJSON, mas o dataset do chip removível
  // (data-selid) sempre serializa pra string — sem normalizar aqui, tirar um chip
  // clicando nele faz Set.has(id) falhar (3 !== "3") e ADICIONA em vez de remover.
  id=String(id);
  if(!st.sel || st.sel.kind!==kind) st.sel={kind,ids:new Set()};
  if(st.sel.ids.has(id)) st.sel.ids.delete(id); else st.sel.ids.add(id);
  if(!st.sel.ids.size) st.sel=null;
  render();
  // sem flyToBounds aqui de propósito: cada Ctrl+clique já reenquadraria o mapa,
  // e enquanto o usuário ainda está compondo a seleção (clicando em vários lugares
  // em sequência) isso mais atrapalha do que ajuda — pedido do usuário.
}
function clearSelection(){ if(st.sel){ st.sel=null; render(); } }
function statusBreakdown(ids){
  const c={exec:0,ok:0,wait:0,stop:0}; let total=0;
  ids.forEach(id=>obrasOf(id).forEach(o=>{ c[o.stBucket]++; total++; }));
  return {c,total};
}
function renderStatusChart(ids){
  const {c,total}=statusBreakdown(ids);
  const bar=document.getElementById('statBar'), leg=document.getElementById('statLeg');
  // A barra empilhada saiu (ajuste visual pedido: 3 mini-cards verticais); o
  // elemento #statBar continua no HTML só por compatibilidade, sempre vazio.
  if(bar) bar.innerHTML='';
  if(!leg) return;
  if(!total){ leg.innerHTML='<div class="empty" style="padding:2px 0">Sem obras neste recorte.</div>'; return; }
  leg.innerHTML=STATUS_STATES.filter(s=>c[s.key]>0).map(s=>{
    const pct=Math.round(c[s.key]/total*100);
    return `<div class="sit"><span class="dot" style="background:${s.color}"></span>`
      +`<span class="sit-l">${s.label}</span>`
      +`<span class="sit-v"><b>${NUM.format(c[s.key])}</b> <span class="sit-p">(${pct}%)</span></span></div>`;
  }).join('');
}
// barra de 2 segmentos (mesma linguagem visual da "Situação das obras" acima) comparando
// o valor original dos contratos com o total já incorporado em aditivos — pergunta que a
// cúpula faz na prática: "quanto do valor atual da carteira é aditivo, não orçamento original?"
function renderAditivoChart(ids){
  const wrap=document.getElementById('aditivoWrap');
  // sem sentido na métrica Elétrica (pedido do usuário, 24/09/2026): a comparação de
  // valor original vs. aditivos não tem relação com vistoria elétrica.
  if(wrap) wrap.hidden=st.metric==='eletrica';
  if(st.metric==='eletrica') return;
  const bar=document.getElementById('aditivoBar'), leg=document.getElementById('aditivoLeg');
  if(!bar||!leg) return;
  const a=aggIds(ids), total=a.valorOriginal+a.adit;
  if(!total){ bar.innerHTML=''; leg.innerHTML='<div class="empty" style="padding:2px 0">Sem valores neste recorte.</div>'; return; }
  const pctAditReal=a.adit/total*100, pctOrigReal=100-pctAditReal;
  // largura mínima visível pro segmento de aditivo quando ele existe mas é pequeno
  // (ex.: 2%) — mesmo tratamento que rankRows() já dá às barras de ranking
  // (Math.max(4,...)), senão o segmento fica fino a ponto de sumir visualmente e a
  // única informação real vira o texto da legenda, não o gráfico em si.
  const pctAdit=a.adit>0?Math.max(3,pctAditReal):0, pctOrig=100-pctAdit;
  bar.innerHTML=
    `<i style="width:${pctOrig}%;background:var(--ng-deep)" title="Valor original: ${BRL.format(a.valorOriginal)} (${pctOrigReal.toFixed(0)}%)"></i>`
    +(a.adit>0?`<i style="width:${pctAdit}%;background:var(--amber)" title="Aditivos: ${BRL.format(a.adit)} (${pctAditReal.toFixed(0)}%)"></i>`:'');
  leg.innerHTML=
    `<span class="sit"><span class="dot" style="background:var(--ng-deep)"></span>Original <b>${BRL.format(a.valorOriginal)}</b></span>`
    +(a.adit>0?`<span class="sit"><span class="dot" style="background:var(--amber)"></span>Aditivos <b>${BRL.format(a.adit)}</b> (${pctAditReal.toFixed(0)}%)</span>`:'');
}
const MESES_ABREV=['jan','fev','mar','abr','mai','jun','jul','ago','set','out','nov','dez'];
// nome por extenso — só para o rótulo do filtro "Mês da vistoria" (FILTER_DEFS),
// onde "julho/2026" lê melhor que a abreviação usada no gráfico.
const MESES_NOME=['Janeiro','Fevereiro','Março','Abril','Maio','Junho','Julho','Agosto','Setembro','Outubro','Novembro','Dezembro'];
// mini gráfico de barras (HTML/flex) — genérico: recebe pares [chave,label,contagem]
// já prontos e desenha, sem saber se é ano de contrato ou mês de vistoria. Barras em
// flex (não SVG com preserveAspectRatio="none", que esticava barras e rótulos): o
// painel tem largura fluida, então flex resolve a distribuição sozinho, o texto fica
// nítido em qualquer largura, e cada coluna ganha o valor acima da barra, um trilho
// de fundo e destaque quando é o pico. Altura mínima de 6% pra colunas baixas não
// sumirem.
function renderBarChart(host,cols,unidadeSingular,unidadePlural,ariaLabel,opts){
  if(!cols.length){ host.innerHTML=`<div class="empty" style="padding:2px 0">Sem ${unidadePlural} neste recorte.</div>`; return; }
  const max=Math.max(...cols.map(c=>c[2]));
  const html=cols.map(([,label,n])=>{
    const pct=Math.max(6, n/max*100);
    const peak=n===max ? ' peak' : '';
    return `<div class="ycol${peak}" title="${label}: ${NUM.format(n)} ${n===1?unidadeSingular:unidadePlural}">`
      +`<div class="yval">${NUM.format(n)}</div>`
      +`<div class="ytrack"><div class="ybar" style="height:${pct.toFixed(1)}%"></div></div>`
      +`<div class="ylab">${label}</div></div>`;
  }).join('');
  host.innerHTML=`<div class="ychart" role="img" aria-label="${ariaLabel}">${html}</div>`;
  if(opts&&opts.media&&cols.length>1) desenhaLinhaMedia(host.querySelector('.ychart'),cols,max,unidadePlural);
}
// linha de média (pedido do usuário, 29/09/2026): só nos gráficos "mês a mês" de
// vistorias (renderYearChart/modal do engenheiro) — deixa claro se um mês ficou acima
// ou abaixo do ritmo médio, o que nenhum dos KPIs isolados mostra. Cols já vem sem os
// meses zerados (só entram meses com pelo menos 1 vistoria), então a média é sobre os
// meses efetivamente mostrados, coerente com o que a barra de cada mês representa.
// Posicionamento em px via getBoundingClientRect(), não % em CSS: as alturas do
// .ychart são todas fixas (só a LARGURA das colunas é responsiva a resize), então medir
// 1x no render basta — sem precisar recalcular em resize.
function desenhaLinhaMedia(chartEl,cols,max,unidadePlural){
  const track=chartEl&&chartEl.querySelector('.ytrack'); if(!track||!max) return;
  const media=cols.reduce((s,c)=>s+c[2],0)/cols.length;
  const pct=Math.min(100,media/max*100);
  const chartRect=chartEl.getBoundingClientRect();
  const trackRect=track.getBoundingClientRect();
  const top=(trackRect.bottom-pct/100*trackRect.height)-chartRect.top;
  const linha=document.createElement('div');
  linha.className='ymedia';
  linha.style.top=`${top.toFixed(1)}px`;
  const mediaFmt=media.toLocaleString('pt-BR',{maximumFractionDigits:1});
  linha.title=`Média: ${mediaFmt} ${unidadePlural}/mês`;
  linha.innerHTML=`<span class="ymedia-lbl">méd. ${mediaFmt}</span>`;
  chartEl.appendChild(linha);
}
// contagem de contratos por ano de assinatura no recorte atual — dá noção de
// safra/tendência que nenhum KPI isolado mostra. Na métrica Elétrica vira "Vistorias
// realizadas (mês a mês)" (pedido do usuário, 24/09/2026): o ano de assinatura não diz
// nada sobre o ritmo de vistorias, que é o que a equipe de elétrica quer acompanhar.
function renderYearChart(ids){
  const host=document.getElementById('yearChart'); if(!host) return;
  const titulo=document.getElementById('yearChartTitulo');
  if(st.metric==='eletrica'){
    if(titulo) titulo.textContent='Vistorias realizadas (mês a mês)';
    const counts={};
    ids.forEach(id=>obrasOf(id).forEach(o=>(o.relatoriosEletrica||[]).forEach(r=>{
      const m=String(r.data_vistoria||'').slice(0,7); // 'YYYY-MM'
      if(m.length===7) counts[m]=(counts[m]||0)+1;
    })));
    const meses=Object.keys(counts).sort();
    const cols=meses.map(m=>[m, MESES_ABREV[+m.slice(5,7)-1]+'/'+m.slice(2,4), counts[m]]);
    renderBarChart(host,cols,'vistoria','vistorias','Vistorias realizadas por mês',{media:true});
    return;
  }
  if(titulo) titulo.textContent='Contratos por ano de assinatura';
  const counts={};
  ids.forEach(id=>obrasOf(id).forEach(o=>{ if(o.ano) counts[o.ano]=(counts[o.ano]||0)+1; }));
  const anos=Object.keys(counts).map(Number).sort((a,b)=>a-b);
  const cols=anos.map(a=>[a, '’'+String(a).slice(2), counts[a]]);
  renderBarChart(host,cols,'contrato','contratos','Contratos por ano de assinatura');
}
function setKPIs(){
  // Métrica Elétrica: os KPIs de Obras/Valor não fazem sentido nesse contexto — o
  // resumo "Atenção, Elétrica!" (renderAtencaoEletrica) vira o KPI principal do
  // painel (pedido do usuário, 24/09/2026, pra tirar a competição visual entre os
  // dois blocos).
  if(kpisWrap) kpisWrap.hidden = st.metric==='eletrica';
  const ids=scopeIds(); const a=aggIds(ids);
  kObras.textContent=NUM.format(a.obras); kValor.textContent=BRL.format(a.valor); kPar.textContent=NUM.format(a.par);
  kMedio.textContent=a.obras?BRL.format(a.valor/a.obras):'—';
  kMun.textContent=NUM.format(ids.filter(id=>obrasOf(id).length>0).length);
  kAdit.textContent=BRL.format(a.adit);
  renderStatusChart(ids);
  renderAditivoChart(ids);
  renderYearChart(ids);
  renderAtencaoEletrica();
  renderEleEngenheiros();
}
// data de hoje em ISO local (YYYY-MM-DD) — usada por toda comparação de data_planejada
// da Elétrica (funil, cards, cronograma). Movida pra cá (antes só existia dentro do
// bloco do Cronograma) porque agora statusAgendamentoEletrica()/categoriaEletricaObra()
// também precisam dela; function declaration, então a ordem no arquivo não importa.
// Fuso de Fortaleza (e não o do navegador), igual a data_despacho e meta_estourada no SQL.
const _fmtHojeFortaleza=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Fortaleza',year:'numeric',month:'2-digit',day:'2-digit'});
// cache curto: statusEletricaObra() roda por obra dentro de passF()
let _hojeCache={t:0,v:''};
function hojeISOLocal(){ const t=Date.now(); if(t-_hojeCache.t>30000) _hojeCache={t,v:_fmtHojeFortaleza.format(new Date(t))}; return _hojeCache.v; }
// status de UM agendamento ativo (sem relatório ainda) — fonte ÚNICA da regra "data
// passou sem confirmação = Pendente", usada por categoriaEletricaObra,
// contarEletricaAgendadasVistoriadas, computarRosterEletrica e o Cronograma
// (carregarVisitasCronograma), pra nunca haver 2 lugares comparando a mesma data de
// jeitos diferentes (pedido do usuário, 29/09/2026 — "quero que esses status fiquem
// alinhados"). 'vistoriada': o engenheiro confirmou (realizada_em preenchido),
// relatório ou não — quem chama decide se funde isso com rel.length>0 ou mostra à
// parte. 'pendente': data_planejada já passou e ninguém confirmou. 'agendada': data
// ainda não chegou.
function statusAgendamentoEletrica(ag,hoje){
  if(!ag) return null;
  if(ag.realizada_em) return 'vistoriada';
  return String(ag.data_planejada||'')<(hoje||hojeISOLocal()) ? 'pendente' : 'agendada';
}
// Ciclo de vida (regras do usuário, 02/10/2026):
//  - Agendada: o engenheiro marcou uma data (agendamento ABERTO, data ainda não passou).
//  - Pendente: agendamento aberto cuja data passou sem confirmação de que a vistoria ocorreu.
//  - Vistoriada: o engenheiro anexou o relatório (ou confirmou a realização no checkbox).
//  - Enviar o relatório FECHA o agendamento aberto (realizada_em). Uma obra pode ter vários
//    agendamentos ao longo do tempo, nunca dois abertos ao mesmo tempo.
// Aberto = sem realizada_em E sem relatório gravado depois dele. A 2ª condição torna a leitura
// correta mesmo se o UPDATE de fechamento falhar ou for bloqueado pela RLS, e para dados antigos.
function agAbertoCom(ag,rel){
  if(!ag || ag.realizada_em) return null;
  if((rel||[]).some(r=>String(r.criado_em||'')>=String(ag.criado_em||''))) return null;
  return ag;
}
function agendamentoAbertoDe(o){ return agAbertoCom(o.agendamentoEletrica,o.relatoriosEletrica); }
// Fonte ÚNICA da situação da obra na Elétrica: 'agendada' | 'pendente' | 'vistoriada' | null
// (null = nem agendamento nem vistoria; quem chama decide se é "a vistoriar"). Agendamento
// aberto vale mais que um relatório antigo: nova visita marcada = a obra volta a ser Agendada.
function statusEletricaObra(o,hoje){
  const ab=agendamentoAbertoDe(o);
  if(ab) return statusAgendamentoEletrica(ab,hoje);
  const ag=o.agendamentoEletrica;
  return ((o.relatoriosEletrica&&o.relatoriosEletrica.length) || (ag&&ag.realizada_em)) ? 'vistoriada' : null;
}
// universo-base + categoria do funil "Elétrica" de UMA obra (rodada de 25/09/2026,
// grill) — fonte única usada tanto pelo painel (obrasComAtencaoEletrica, abaixo)
// quanto pelo filtro dos cards (passF()), pra nunca haver 2 critérios calculando a
// mesma coisa de dois jeitos (mesmo espírito de medObraStats, comentário lá em cima).
// `ativo`: STATUS, não % — toda obra Em Execução ou Paralisada (statusBucket
// 'exec'/'stop') — é o universo do card "Obras" e o N do título; fora dele não há
// categoria nenhuma (Q1 do grill: os cards falam só da carteira ativa). Dentro do
// universo, cada obra cai em NO MÁXIMO 1 categoria de um funil mutuamente exclusivo
// (Q2): já tem relatório enviado → 'vistoriada' (por HISTÓRICO — Q3, não exige
// LIMIAR_ELETRICA% atual, senão uma obra vistoriada "sumiria" do card se a medição
// mudasse depois); senão, medição ≥LIMIAR_ELETRICA% → conforme o agendamento
// (statusAgendamentoEletrica: 'agendada'/'pendente'/'vistoriada' já confirmada sem
// relatório) ou 'avistoriar' (sem agendamento); abaixo do limiar (ou sem ficha de
// medição) → null — só conta para "Obras", não aparece nos outros cards (grill de
// 29/09/2026, situações 1-4: Agendada/Pendente/Vistoriada, esta última com ou sem
// relatório — ver buildEletricaPane pro rótulo "Realizada" que distingue as duas na
// aba da obra).
function categoriaEletricaObra(o){
  const sb=o.stBucket;
  const ativo=sb==='exec'||sb==='stop';
  if(!ativo) return {ativo:false, categoria:null, pct:null, rel:[], agendamento:null};
  const pct=medObraStats(o).pct;
  const rel=o.relatoriosEletrica||[];
  const agendamento=agendamentoAbertoDe(o);
  // situação única (statusEletricaObra): agendamento aberto, ou vistoriada por histórico;
  // sem nenhum dos dois, só vira "a vistoriar" a partir de LIMIAR_ELETRICA% de medição.
  let categoria=statusEletricaObra(o);
  if(!categoria && pct!=null && pct>=LIMIAR_ELETRICA) categoria='avistoriar';
  return {ativo, categoria, pct, rel, agendamento};
}
// Painel "Elétrica": olha TODA a carteira carregada, não o recorte de filtro do
// painel — é um alerta do módulo inteiro pra equipe se planejar, não do que está em
// foco no mapa agora.
function obrasComAtencaoEletrica(){
  const arr=[];
  for(const cod in DB.municipios){
    for(const o of DB.municipios[cod].obras){
      const c=categoriaEletricaObra(o);
      if(!c.ativo) continue;
      const ultimo=c.rel[0]; // já ordenado mais-recente-primeiro (fetchEletricaVistorias)
      arr.push({o, pct:c.pct, categoria:c.categoria, totalRelatorios:c.rel.length, ultimaData:ultimo?ultimo.data_vistoria:null, agendamento:c.agendamento});
    }
  }
  // sem relatório primeiro (quem mais precisa de atenção), depois por % desc (sem
  // ficha/pct nulo vai pro fim de cada bloco, não pro topo)
  arr.sort((a,b)=>(a.totalRelatorios>0)-(b.totalRelatorios>0) || (b.pct??-1)-(a.pct??-1));
  return arr;
}
// Cards "Agendadas"/"Pendentes"/"Vistoriadas" do resumo: SEM restrição de carteira
// ativa nem de limiar de medição (pedido do usuário, 29/09/2026 — antes usavam
// categoriaEletricaObra, que só conta dentro da carteira ativa e, pra 'agendada', só
// acima de LIMIAR_ELETRICA%; isso fazia o card divergir da soma do painel
// "Engenheiros Eletricistas", que já contava sem essas restrições, ver
// computarRosterEletrica()). Mesma regra statusAgendamentoEletrica() usada em ambos os
// lugares agora — qualquer obra da base, dentro ou fora da carteira ativa. 'obras' e
// 'a vistoriar' continuam restritos à carteira ativa (categoriaEletricaObra, sem
// mudança). 'vistoriadas' funde as situações 3 e 4 do grill de 29/09/2026 (confirmada
// sem relatório + relatório enviado) — o mesmo card cobre as duas, o detalhe de qual
// das duas fica na aba Elétrica da obra (buildEletricaPane) e no Cronograma/janela do
// engenheiro, que distinguem "Realizada" de "Vistoriada" linha a linha.
function contarEletricaAgendadasVistoriadas(){
  let agendadas=0, pendentes=0, vistoriadas=0;
  const hoje=hojeISOLocal();
  for(const cod in DB.municipios){
    for(const o of DB.municipios[cod].obras){
      const st=statusEletricaObra(o,hoje);
      if(st==='vistoriada') vistoriadas++;
      else if(st==='pendente') pendentes++;
      else if(st==='agendada') agendadas++;
    }
  }
  return {agendadas, pendentes, vistoriadas};
}
// filtro por card do resumo (null | 'obras' | 'vistoriadas' | 'avistoriar' |
// 'agendadas' | 'pendentes') — clicar de novo no card já ativo limpa o filtro.
// 'obras' é o universo inteiro (mesmo efeito de null), mas precisa de valor próprio
// pra o card saber que está "ativo" quando clicado. Chamava-se 'atencao' antes da
// rodada de 25/09/2026, quando o card também se chamava "Em Atenção".
let eleFiltroCategoria=null;
// Ícones dos cards do resumo "Elétrica" (mesma linguagem visual dos ícones de .kpi —
// stroke 1.8, viewBox 24×24). Só o miolo do <svg>, a moldura fica no template. 'obras'
// reaproveita o mesmo desenho de RS_ICO.obj (prédio) — é o mesmo conceito ("obra"), só
// em cartão menor. 'pendentes' (grill de 29/09/2026): relógio com "!", pra não repetir
// nem o círculo de "vistoriadas" nem o olho de "avistoriar".
const ICONS_ELE_RESUMO={
  obras:'<path d="M3 21h18M6 21V7l6-4 6 4v14M10 21v-4h4v4"/><path d="M9 10h.01M15 10h.01M9 13.5h.01M15 13.5h.01"/>',
  vistoriadas:'<circle cx="12" cy="12" r="9"/><path d="M8.3 12.4l2.4 2.4L16 9.3"/>',
  avistoriar:'<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="3"/>',
  agendadas:'<rect x="3.5" y="5" width="17" height="15" rx="2.2"/><path d="M8 3.2v4M16 3.2v4M3.5 10h17"/>',
  pendentes:'<circle cx="12" cy="12" r="9"/><path d="M12 7.5V12l3 2"/>',
};
// Bloco "Atenção elétrica": só faz sentido enquanto a métrica do mapa é Elétrica — o
// resto do tempo fica fora do painel (pedido do usuário, 24/09/2026: antes ficava
// sempre visível, competindo por espaço com os KPIs de Obras/Valor). Guarda a
// visibilidade anterior pra forçar 1 reflow ao reaparecer (o cache de "sujo" abaixo
// só acompanha mudança de DADO, não a troca de métrica — sem isso o corpo ficaria
// vazio na primeira vez que o usuário troca pra Elétrica sem nenhum dado ter mudado).
let _eleAtencaoVisivelAntes=false;
// forceReflow: ignora o cache "sujo"/"limpo" e redesenha mesmo sem invalidateAggCache()
// ter rodado — usado só pelo toggle "ver todas/ver menos" (dado não mudou, só a
// quantidade exibida). Toda outra chamada (setKPIs a cada render) é barata: se nada
// mudou desde o último cálculo (_atencaoEletricaDirty===false), não recalcula nem
// reescreve o innerHTML — evita custo e perda de foco de teclado a cada hover no mapa.
function renderAtencaoEletrica(forceReflow){
  const wrap=document.getElementById('eleAtencaoWrap');
  const corpo=document.getElementById('eleAtencaoBody'); if(!corpo) return;
  const visivel=st.metric==='eletrica';
  if(wrap) wrap.hidden=!visivel;
  if(!visivel){ _eleAtencaoVisivelAntes=false; return; }
  const tornouVisivelAgora=!_eleAtencaoVisivelAntes;
  _eleAtencaoVisivelAntes=true;
  if(!forceReflow && !tornouVisivelAgora && !_atencaoEletricaDirty) return;
  _atencaoEletricaDirty=false;
  const titulo=document.getElementById('eleAtencaoTitulo');
  const itens=obrasComAtencaoEletrica();
  if(titulo) titulo.textContent=itens.length?`Elétrica (${itens.length})`:'Elétrica';
  const avistoriar=itens.length?itens.filter(it=>it.categoria==='avistoriar').length:0;
  const {agendadas, pendentes, vistoriadas}=contarEletricaAgendadasVistoriadas();
  // cada card filtra o mapa/"Resultados da busca" pra só aquela categoria (via
  // eleFiltroCategoria em passF()/hasActiveFilter()) — clicar no card já ativo limpa
  // o filtro (mesmo padrão de toggle de outros chips no app). A lista de obras em si
  // NÃO é mais desenhada neste painel (pedido do usuário, 25/09/2026 — virava uma
  // parede de ~280 itens); quem quer ver as obras filtradas já tem "Resultados da
  // busca" (ver renderPanel(), hasActiveFilter()), o mesmo mecanismo genérico que
  // qualquer outro filtro do app já usa. `tip`: texto do botão "i" (mostraRpTip/
  // kpi-info, mesmo mecanismo do modo Replanilhamentos).
  const cardDef=[
    {k:'obras',v:itens.length,l:'obras',cls:'',ic:ICONS_ELE_RESUMO.obras,
      tip:'Quantidade de obras com status Em Execução e Paralisadas.'},
    {k:'avistoriar',v:avistoriar,l:'a vistoriar',cls:'warn',ic:ICONS_ELE_RESUMO.avistoriar,
      tip:`Quantidade de obras com, no mínimo, ${LIMIAR_ELETRICA}% de medição realizada.`},
    {k:'agendadas',v:agendadas,l:'agendadas',cls:'info',ic:ICONS_ELE_RESUMO.agendadas,
      tip:'Quantidade de vistorias agendadas para uma data futura.'},
    {k:'pendentes',v:pendentes,l:'pendentes',cls:'danger',ic:ICONS_ELE_RESUMO.pendentes,
      tip:'Quantidade de vistorias cuja data agendada já passou, sem confirmação do engenheiro.'},
    {k:'vistoriadas',v:vistoriadas,l:'vistoriadas',cls:'ok',ic:ICONS_ELE_RESUMO.vistoriadas,
      tip:'Quantidade de obras com vistoria confirmada pelo engenheiro (com ou sem relatório enviado).'},
  ];
  // "Cronograma" mora na MESMA grade dos cards, nas mesmas dimensões (pedido do
  // usuário, 29/09/2026: 5 cards de status deixavam um buraco numa grade de 2
  // colunas — o botão vira o 6º ladrilho, 2 colunas × 3 linhas, sem sobra). Não é
  // filtro (sem data-filtro, sem estado "on") — só navega pro modal do Cronograma,
  // por isso fica fora do cardDef/wireEleResumoFiltro.
  const cronoTile=`<button type="button" class="ele-resumo-i crono" id="btnCronogramaEle" title="Ver as visitas agendadas e realizadas pelos engenheiros, mês a mês">
    <div class="eri-txt"><span class="l">Cronograma</span></div>
    <span class="ic" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="5" width="17" height="15" rx="2.2"/><path d="M8 3.2v4M16 3.2v4M3.5 10h17"/></svg></span>
  </button>`;
  const cards=cardDef.map(c=>
    `<div class="ele-resumo-i${c.cls?' '+c.cls:''}${eleFiltroCategoria===c.k?' on':''}" role="button" tabindex="0" data-filtro="${c.k}">`
    +`<div class="eri-txt"><span class="l">${c.l}<button type="button" class="kpi-info" data-tip="${escHtml(c.tip)}" aria-label="O que é ${escHtml(c.l)}?">${RS_ICO.info}</button></span><span class="v">${NUM.format(c.v)}</span></div>`
    +`<span class="ic" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${c.ic}</svg></span>`
    +`</div>`).join('');
  corpo.innerHTML=`<div class="ele-resumo">${cards}${cronoTile}</div>`
    +(itens.length?'':'<div class="empty">Nenhuma obra em execução ou paralisada no momento.</div>');
  wireEleResumoFiltro();
}
// liga o clique/teclado dos cards do resumo (filtro de categoria) + o ladrilho
// "Cronograma" (navegação simples, sem filtro) — chamada de novo a cada reflow
// (innerHTML reconstruído, listeners velhos morrem junto).
function wireEleResumoFiltro(){
  const corpo=document.getElementById('eleAtencaoBody'); if(!corpo) return;
  corpo.querySelectorAll('.ele-resumo-i[data-filtro]').forEach(card=>{
    card.addEventListener('click',e=>{
      // o botão "i" (kpi-info) tem seu próprio comportamento (mostraRpTip, por hover/
      // foco) — sem este corte, o clique nele borbulharia pro card e alternaria o
      // filtro por engano junto de abrir a janelinha de explicação.
      if(e.target.closest('.kpi-info')) return;
      const k=card.dataset.filtro;
      eleFiltroCategoria=(eleFiltroCategoria===k)?null:k;
      // passF() agora também recorta por eleFiltroCategoria (ver comentário lá) — sem
      // invalidar o cache de obrasOf() por município, o mapa continuaria pintando com a
      // categoria anterior. render() já chama renderPanel()→setKPIs()→renderAtencaoEletrica(),
      // então isto substitui o renderAtencaoEletrica(true) antigo (pedido do usuário,
      // 24/09/2026: clicar no card também deve refletir no mapa, não só na listinha).
      invalidateAggCache();
      render();
    });
    card.addEventListener('keydown',e=>{ if((e.key==='Enter'||e.key===' ')&&!e.target.closest('.kpi-info')){ e.preventDefault(); card.click(); } });
  });
  const btnCrono=corpo.querySelector('#btnCronogramaEle');
  if(btnCrono) btnCrono.addEventListener('click',()=>abreCronogramaEletrica());
}
// ---- Painel "Engenheiros Eletricistas" (Q6/Q7 do grill de 25/09/2026) ----
// contagens do roster: olha TODA a obra carregada (não só a carteira ativa dos 4
// cards acima — é o "currículo" do engenheiro, histórico completo, Q10), casando por
// nome NORMALIZADO entre `responsavel_nome` (texto livre, digitado à mão) e o roster
// oficial (ENGENHEIROS_ELETRICA, app_users role='eletrica'). Quem não casa cai num
// balde "Não identificado" (Q6/Q12) em vez de sumir — sinal de dado pra limpar depois.
// Um relatório = 1 vistoria (evento, pode repetir por obra); 1 agendamento ATIVO = 1
// vistoria agendada — mesma régua "agendamento só conta enquanto não há relatório" do
// funil principal (ver categoriaEletricaObra) — e independe da % atual da obra (Q11).
// vistoriadas: relatório OU confirmação sem relatório (situações 3+4 do grill de
// 29/09/2026, "Realizadas" — item leva `r:null` quando não há relatório, ver
// linhasPorObra() pro rótulo condicional). agendadas: só data futura. pendentes: data
// já passou, sem confirmação — bloco próprio na janela (Q5 do grill).
function computarRosterEletrica(){
  const porNome=new Map(); // nomeNorm -> {chave,nome,email,vistoriadas:[],agendadas:[],pendentes:[],faltam:[]}
  for(const e of (ENGENHEIROS_ELETRICA||[])) porNome.set(e.nomeNorm,{chave:e.nomeNorm,nome:e.nome,email:e.email,vistoriadas:[],agendadas:[],pendentes:[],faltam:[]});
  const naoIdent={chave:'__naoidentificado__',nome:'Não identificado',email:'',vistoriadas:[],agendadas:[],pendentes:[],faltam:[]};
  const acha=nomeBruto=>{ const k=normTxt(nomeBruto); return (k&&porNome.has(k)) ? porNome.get(k) : naoIdent; };
  const hoje=hojeISOLocal();
  for(const cod in DB.municipios){
    for(const o of DB.municipios[cod].obras){
      for(const r of (o.relatoriosEletrica||[])) acha(r.responsavel_nome).vistoriadas.push({o,data:r.data_vistoria,r});
      const ag=o.agendamentoEletrica, aberto=agendamentoAbertoDe(o);
      if(aberto){
        const alvo=acha(aberto.responsavel_nome);
        if(statusAgendamentoEletrica(aberto,hoje)==='pendente') alvo.pendentes.push({o,data:aberto.data_planejada});
        else alvo.agendadas.push({o,data:aberto.data_planejada});
      } else if(ag && ag.realizada_em && !(o.relatoriosEletrica&&o.relatoriosEletrica.length)){
        acha(ag.responsavel_nome).vistoriadas.push({o,data:ag.data_planejada,r:null}); // confirmada, sem relatório
      }
      // "a vistoriar" (categoria='avistoriar', mesma regra do card do resumo): a obra
      // ainda não tem relatório nem agendamento, então não tem responsavel_nome pra
      // casar — o único jeito de atribuir a um engenheiro é pelo distrito operacional
      // do município (pedido do usuário, 29/09/2026), via engenheiroDaObra().
      if(categoriaEletricaObra(o).categoria==='avistoriar'){
        const eng=engenheiroDaObra(o);
        const alvo=eng&&porNome.get(eng.nomeNorm);
        if(alvo) alvo.faltam.push({o});
      }
    }
  }
  const lista=[...porNome.values()].sort((a,b)=>a.nome.localeCompare(b.nome,'pt-BR'));
  if(naoIdent.vistoriadas.length||naoIdent.agendadas.length||naoIdent.pendentes.length) lista.push(naoIdent);
  return lista;
}
// mesmo padrão de visibilidade/dirty-check de renderAtencaoEletrica() (painel
// vizinho), com sua própria flag (_rosterEletricaDirty, ver invalidateAggCache()) —
// dividir a mesma flag faria este painel nunca recalcular (setKPIs() chama os dois em
// sequência, e o primeiro já zeraria a flag antes deste rodar).
let ROSTER_ELETRICA_COMPUTADO=[];
function renderEleEngenheiros(forceReflow){
  const wrap=document.getElementById('eleEngWrap');
  const corpo=document.getElementById('eleEngBody'); if(!corpo) return;
  const visivel=st.metric==='eletrica';
  if(wrap) wrap.hidden=!visivel;
  // o ladrilho "Cronograma" agora mora dentro de #eleAtencaoBody (renderAtencaoEletrica),
  // não mais num #eleCronoWrap próprio — sem visibilidade separada pra controlar aqui.
  if(!visivel) return;
  if(!forceReflow && !_rosterEletricaDirty) return;
  _rosterEletricaDirty=false;
  if(ENGENHEIROS_ELETRICA===null){ corpo.innerHTML='<div class="empty">Carregando…</div>'; return; }
  if(eletricaSemDados()){ corpo.innerHTML='<div class="empty">Vistorias e agendamentos não carregaram — contagens ocultas para não mostrar zero falso. Recarregue a página.</div>'; return; }
  const lista=computarRosterEletrica();
  ROSTER_ELETRICA_COMPUTADO=lista;
  if(!lista.length){ corpo.innerHTML='<div class="empty">Nenhum engenheiro cadastrado com o papel Elétrica.</div>'; return; }
  // nome curto + cor do distrito (ENGENHEIRO_DISTRITOS, pedido do usuário 29/09/2026):
  // casado pela mesma chave normalizada do roster (e.chave===nomeNorm) — "Não
  // identificado" não tem atribuição, fica sem cor/nome curto (mostra o nome bruto).
  const linha=e=>{
    const atrib=ENGENHEIRO_DISTRITOS.find(a=>a.nomeNorm===e.chave);
    const corCls=atrib?` cor-${atrib.cor}`:'';
    const nomeExibido=atrib?atrib.curto:e.nome;
    return `<div class="eng-row${e.chave==='__naoidentificado__'?' unk':''}" role="button" tabindex="0" data-eng="${escHtml(e.chave)}">
      <span class="eng-ic${corCls}" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${RS_ICO.pessoa}</svg></span>
      <div class="eng-nome">${escHtml(nomeExibido)}</div>
      <div class="eng-stats">
        <span class="eng-stat"><b>${NUM.format(e.vistoriadas.length)}</b> vistoria${e.vistoriadas.length===1?'':'s'}</span>
        <span class="eng-stat"><b>${NUM.format(e.agendadas.length)}</b> agendada${e.agendadas.length===1?'':'s'}</span>
        <span class="eng-stat eng-stat-danger"><b>${NUM.format(e.pendentes.length)}</b> pendente${e.pendentes.length===1?'':'s'}</span>
        <span class="eng-stat eng-stat-warn"><b>${NUM.format(e.faltam.length)}</b> a vistoriar</span>
      </div>
    </div>`;
  };
  corpo.innerHTML=lista.map(linha).join('');
  wireEleEngenheiros();
}
function wireEleEngenheiros(){
  const corpo=document.getElementById('eleEngBody'); if(!corpo) return;
  corpo.querySelectorAll('.eng-row').forEach(row=>{
    row.addEventListener('click',()=>abreModalEngenheiroEletrica(row.dataset.eng));
    row.addEventListener('keydown',e=>{ if(e.key==='Enter'||e.key===' '){ e.preventDefault(); row.click(); } });
  });
}
// distrito operacional de UMA obra — município → distrito, nunca o texto bruto
// distrito_operacional da linha, pra usar o mesmo nome/ordem que o resto do app
// (evita divergência de grafia entre a tabela e o GeoJSON). Único uso hoje é o modal
// do engenheiro (Q7 do grill de 25/09/2026).
function distritoDaObra(o){
  const cod=NAMEIDX[normTxt(o.municipioTxt)];
  const gid=(cod!=null&&DB.municipios[cod])?DB.municipios[cod].do:null;
  const g=grpById(gid);
  return g?g.nome.replace(/^D\.O\.\s*/,''):'Sem distrito';
}
// Distritos operacionais atribuídos a cada engenheiro eletricista (pedido do usuário,
// 29/09/2026) — mapeamento fixo por nome normalizado, a mesma chave que casa
// responsavel_nome com o roster (fetchEletricaEngenheiros/ENGENHEIROS_ELETRICA). RM
// Fortaleza (distrito id 0) é a única exceção: o polígono é um só no GeoJSON, mas o
// município de Fortaleza (capital) conta pra Erasmo enquanto o resto da RM Fortaleza
// conta pra Larissa — só existe no nível de OBRA (engenheiroDaObra), o polígono inteiro
// no mapa usa a cor da Larissa (é o distrito nominal dela). `cor` é a chave do token CSS
// (--eng-<cor>, ver ENG_COR_TOKEN) e da classe do ícone no painel (.eng-ic.cor-<cor>).
const ENGENHEIRO_DISTRITOS=[
  {nomeNorm:normTxt('LARISSA SILVA BORGES'), curto:'Larissa Borges', cor:'larissa', distritos:[5,1,0]},
  {nomeNorm:normTxt('ERASMO DE SOUSA PACHECO JUNIOR'), curto:'Erasmo Pacheco', cor:'erasmo', distritos:[3,7], capitalRmFortaleza:true},
  {nomeNorm:normTxt('FILIPE RIBEIRO MACEDO'), curto:'Filipe Macedo', cor:'filipe', distritos:[9,10,8]},
  {nomeNorm:normTxt('FRANCISCO BRENO BARBOSA FREITAS'), curto:'Breno Barbosa', cor:'breno', distritos:[2,6,4]},
];
const ENG_COR_TOKEN={larissa:'engLarissa', erasmo:'engErasmo', filipe:'engFilipe', breno:'engBreno'};
// engenheiro responsável pelo DISTRITO (id de DISTRITOS/GeoJSON) — usado pra pintar o
// mapa por engenheiro (groupStyle) e pro tooltip do distrito (onGroup). RM Fortaleza
// (id 0) sempre devolve Larissa aqui — a exceção da capital só entra por OBRA, ver
// engenheiroDaObra().
function engenheiroPorDistritoId(gid){
  if(gid==null) return null;
  return ENGENHEIRO_DISTRITOS.find(e=>e.distritos.includes(Number(gid)))||null;
}
// engenheiro responsável por UMA obra — mesma resolução município→distrito de
// distritoDaObra(), mas devolvendo a atribuição em vez do nome. Único caso especial:
// dentro da RM Fortaleza, o município de Fortaleza (capital) é do Erasmo; os outros 12
// municípios da RM seguem a regra normal do distrito (Larissa).
function engenheiroDaObra(o){
  const cod=NAMEIDX[normTxt(o.municipioTxt)];
  const gid=(cod!=null&&DB.municipios[cod])?DB.municipios[cod].do:null;
  if(gid==null) return null;
  if(String(gid)==='0' && normTxt(o.municipioTxt)===normTxt('FORTALEZA')) return ENGENHEIRO_DISTRITOS.find(e=>e.capitalRmFortaleza)||null;
  return engenheiroPorDistritoId(gid);
}
// modal de detalhe de 1 engenheiro — mesmo #modalBg/#modal genérico e mesma casca de
// cabeçalho (mtop/mh) que abreModalFiscal usa; sem "voltar" (sempre aberto direto do
// painel lateral, nunca por cima de outra janela).
function abreModalEngenheiroEletrica(chave){
  const e=ROSTER_ELETRICA_COMPUTADO.find(x=>x.chave===chave); if(!e) return;
  const todasObras=new Set([...e.vistoriadas,...e.agendadas,...e.pendentes].map(x=>x.o));
  // por distrito — OBRAS distintas (vistoriadas ∪ agendadas), não eventos: uma obra
  // com 2 relatórios do mesmo engenheiro não pode contar 2x no mesmo distrito (Q7).
  const porDistrito=new Map();
  for(const o of todasObras){ const d=distritoDaObra(o); if(!porDistrito.has(d)) porDistrito.set(d,0); porDistrito.set(d,porDistrito.get(d)+1); }
  // topo no mesmo padrão herói+gráfico das janelas de fiscal/distrito (dsh-topo, ver
  // CSS): "vistorias realizadas" vira o número que a janela existe para dizer, a rosca
  // por distrito senta ao lado em vez de empilhada — antes os 3 ladrilhos competiam
  // em pé de igualdade com a rosca, sem nenhum ponto de entrada óbvio (rev-design,
  // 28/09/2026, pedido do usuário por algo "mais profissional"). Sem distrito (roster
  // sem nenhuma obra ainda) o herói fica sozinho, sem grade vazia ao lado.
  const hero=`<div class="dsh-hero"><div class="rs-lbl">${RS_ICO.chart} Vistorias realizadas</div>`
    +`<div class="dsh-big">${NUM.format(e.vistoriadas.length)}<span class="dsh-un">${e.vistoriadas.length===1?'vistoria':'vistorias'}</span></div>`
    +`<div class="dsh-sub">${escHtml(`${NUM.format(e.agendadas.length)} agendada${e.agendadas.length===1?'':'s'} · ${NUM.format(e.pendentes.length)} pendente${e.pendentes.length===1?'':'s'} · ${NUM.format(todasObras.size)} obra${todasObras.size===1?'':'s'} atendida${todasObras.size===1?'':'s'}`)}</div></div>`;
  // rosca com legenda (mesmo donutMulti/donutLeg de GECOPE × Fiscalização — ver ali) em
  // vez da barra por linha de antes: com só 2-6 distritos por engenheiro, a proporção de
  // cada um sobre o total salta mais aos olhos numa rosca só do que numa pilha de barras
  // (achado do usuário, 25/09/2026 — pediu "outro gráfico" aqui). Distrito não é um
  // estado com cor própria (como atraso/no prazo), então a cor vem de uma escala de tons
  // de 6 cores bem distintas (dist1..dist6, ver CSS) — tons do mesmo verde ficavam
  // parecidos demais na rosca (pedido do usuário, 29/09/2026).
  const distritoPlot=porDistrito.size
    ?`<div class="dsh-plot"><div class="rs-lbl">${RS_ICO.dist} Por distrito operacional</div>`
      +`<div class="eng-dist-donut">${(()=>{
          const segs=[...porDistrito.entries()].sort((a,b)=>b[1]-a[1])
            .map(([nome,n],i)=>({label:nome,n,cls:'dist'+(i%6+1)}));
          return donutMulti(segs,104)+donutLeg(segs);
        })()}</div></div>`
    :'';
  const topo=distritoPlot?`<div class="dsh-topo">${hero}${distritoPlot}</div>`:hero;
  // ladrilhos de apoio: "A vistoriar"/"Vistorias agendadas" miram direto na seção (mesmo
  // mecanismo de scrollTo dos ladrilhos do fiscal — a seção já fica sempre visível, só
  // rola até ela); "Obras atendidas" e "Distritos" somam vistoriadas+agendadas, sem seção
  // única correspondente, então ficam informativos. "A vistoriar" (e.faltam,
  // computarRosterEletrica) fica de fora dessa soma — são obras sem nenhuma vistoria
  // ainda, não "atendidas".
  const tiles=`<div class="dsh-tiles">`
    +tile(NUM.format(e.faltam.length),'A vistoriar','sem relatório nem agendamento',{tip:'Sem relatórios, nem agendamento e com medição maior ou igual a 75%.',scrollTo:'secEngFaltam'})
    +tile(NUM.format(e.agendadas.length),'Vistorias agendadas','data futura, ainda sem relatório',{tip:'Quantidade de vistorias agendadas.',scrollTo:'secEngAgendadas'})
    +tile(NUM.format(e.pendentes.length),'Pendentes','data passou, sem confirmação',{tip:'Quantidade de vistorias que foram agendadas, mas o engenheiro não confirmou a realização da vistoria.',scrollTo:'secEngPendentes'})
    +tile(NUM.format(todasObras.size),'Obras atendidas','distintas, vistoriadas + agendadas + pendentes',{tip:'Obras distintas + vistoriadas + agendadas.'})
    +tile(NUM.format(porDistrito.size),'Distritos','operacionais cobertos',{tip:'Quantidade de Distritos Operacionais atendidos.'})
    +`</div>`;
  // as 3 listas vêm agrupadas por distrito, cada grupo atrás de um toggle (mesmo
  // .gproc/.adToggle de grupoProcs — clicar no distrito abre a lista daquele distrito,
  // pedido do usuário, 25/09/2026). _engModalObrasRef é zerado aqui e realimentado por
  // grupoDistritoEng/grupoDistritoFaltam: as linhas levam só um índice nesse array (não o
  // objeto obra inteiro) pra não inflar o innerHTML, e abreObraNaAbaEletrica() usa esse
  // índice pra abrir a obra certa direto na aba Elétrica.
  _engModalObrasRef=[];
  // "a vistoriar" (e.faltam) não tem responsavel_nome pra casar (é atribuído por
  // distrito, ver engenheiroDaObra) e não tem relatório/data — por isso usa
  // grupoDistritoFaltam (linha simples por obra) em vez de grupoDistritoEng
  // (acordeão de versões de relatório, que não existe aqui).
  const secFaltam=`<div class="statwrap" id="secEngFaltam"><div class="sec-h"><span>A vistoriar</span><span>${NUM.format(e.faltam.length)}</span></div>${e.faltam.length?grupoDistritoFaltam(e.faltam):'<div class="empty">Nenhuma obra pendente de vistoria no momento.</div>'}</div>`;
  const secAgendadas=`<div class="statwrap" id="secEngAgendadas"><div class="sec-h"><span>Vistorias agendadas</span><span>${NUM.format(e.agendadas.length)}</span></div>${e.agendadas.length?grupoDistritoEng('engAg',e.agendadas,true):'<div class="empty">Nenhuma vistoria agendada no momento.</div>'}</div>`;
  // "Pendentes" (grill de 29/09/2026, situação 2): data planejada já passou, sem
  // confirmação do engenheiro — bloco próprio, separado de "Agendadas" (data futura).
  const secPendentes=`<div class="statwrap" id="secEngPendentes"><div class="sec-h"><span>Pendentes</span><span>${NUM.format(e.pendentes.length)}</span></div>${e.pendentes.length?grupoDistritoEng('engPe',e.pendentes,true):'<div class="empty">Nenhuma vistoria pendente de confirmação no momento.</div>'}</div>`;
  // "Vistorias realizadas": funde as situações 3 e 4 (confirmada sem relatório +
  // relatório enviado) — o mesmo bloco cobre as duas, linhasPorObra() diferencia o
  // rótulo de cada linha conforme tem ou não relatório (r:null nas confirmadas).
  const secVistoriadas=`<div class="statwrap" id="secEngVistoriadas"><div class="sec-h"><span>Vistorias realizadas</span><span>${NUM.format(e.vistoriadas.length)}</span></div>${e.vistoriadas.length?grupoDistritoEng('engVi',e.vistoriadas,false):'<div class="empty">Nenhuma vistoria registrada.</div>'}</div>`;
  // gráficos: mês a mês sempre reaproveita renderBarChart (Q7); ano a ano só aparece
  // com ≥2 anos distintos, pra não desenhar um gráfico de barra única. Sobem pra logo
  // depois dos ladrilhos (antes ficavam no fim, depois das duas listas longas) — junto
  // do resto do "de relance" da janela, com as listas de detalhe por último.
  const porMes={}, porAno={};
  for(const {data} of e.vistoriadas){
    const m=String(data||'').slice(0,7); if(m.length===7) porMes[m]=(porMes[m]||0)+1;
    const a=String(data||'').slice(0,4); if(a.length===4) porAno[a]=(porAno[a]||0)+1;
  }
  const anos=Object.keys(porAno);
  const mesesChart=`<div class="dsh-plot"><div class="rs-lbl">${RS_ICO.chart} Vistorias mês a mês</div><div id="engChartMes"></div></div>`;
  const anoChart=anos.length>=2?`<div class="dsh-plot"><div class="rs-lbl">${RS_ICO.chart} Vistorias ano a ano</div><div id="engChartAno"></div></div>`:'';
  const sub=e.email?`<div class="msub">${RS_ICO.pessoa}<span>${escHtml(e.email)}</span></div>`:'';
  _lastModalObra=null; // outra janela no #modal: repaintTheme() não pode reabrir a obra antiga por cima
  document.getElementById('modal').innerHTML=`<div class="mtop"><div class="mh">
      <div class="mh-titles"><div class="mt">${escHtml(e.nome)}</div>${sub}</div>
      <div class="mh-actions"><button class="mx" id="modalX" aria-label="Fechar">✕</button></div>
    </div></div>
    <div class="mbody dsh">${topo}${tiles}${mesesChart}${anoChart}${secFaltam}${secAgendadas}${secPendentes}${secVistoriadas}</div>`;
  mostraJanelaGenerica();
  wireEngObraRows(chave);
  const mesCols=Object.keys(porMes).sort().map(m=>[m, MESES_ABREV[+m.slice(5,7)-1]+'/'+m.slice(2,4), porMes[m]]);
  renderBarChart(document.getElementById('engChartMes'),mesCols,'vistoria','vistorias','Vistorias por mês',{media:true});
  if(anos.length>=2){
    const anoCols=anos.sort().map(a=>[a,'’'+a.slice(2),porAno[a]]);
    renderBarChart(document.getElementById('engChartAno'),anoCols,'vistoria','vistorias','Vistorias por ano');
  }
}
// obras referenciadas pelas linhas do modal do engenheiro (índice → obra), realimentado
// a cada abreModalEngenheiroEletrica(); as linhas levam só o índice no data-idx.
let _engModalObrasRef=[];
// Agrupa itens (agendadas OU vistoriadas) por distrito operacional; cada grupo vira UMA
// linha clicável (.eng-grp-h, um <button> só — nome + contagem + seta, sem um rótulo
// "Ver N vistorias" redundante ao lado, achado do rev-design em 25/09/2026) que abre a
// lista daquele distrito. Reaproveita a mecânica de wireAdToggles() (classe .adToggle +
// data-target + .adToggle-car) — só a casca visual é própria deste modal.
// ordGruposPorData ordena os GRUPOS pela
// vistoria mais recente de cada um — usado em "Vistorias agendadas"; sem ela, os grupos
// vêm por volume (mais obras primeiro, como o card "Por distrito operacional" acima),
// que é a leitura que "Vistorias realizadas" pediu, sem exigir recência entre distritos.
// Dentro de cada grupo, os itens vêm sempre da vistoria mais recente para a mais antiga.
function grupoDistritoEng(idPrefix,itens,ordGruposPorData){
  const porDist=new Map();
  for(const it of itens){
    const d=distritoDaObra(it.o);
    if(!porDist.has(d)) porDist.set(d,[]);
    porDist.get(d).push(it);
  }
  const grupos=[...porDist.entries()].map(([distrito,arr])=>({
    distrito, itens:arr.slice().sort((a,b)=>String(b.data||'').localeCompare(String(a.data||'')))
  }));
  grupos.sort(ordGruposPorData
    ?(a,b)=>String(b.itens[0]?.data||'').localeCompare(String(a.itens[0]?.data||''))
    :(a,b)=>b.itens.length-a.itens.length||a.distrito.localeCompare(b.distrito,'pt-BR'));
  return grupos.map((g,i)=>{
    const id=`${idPrefix}${i}`;
    const linhas=linhasPorObra(g.itens,id);
    return `<div class="eng-grp"><button type="button" class="adToggle eng-grp-h" data-target="${id}" aria-expanded="false" aria-controls="${id}">`
      +`<span class="eng-grp-nome">${escHtml(g.distrito)}</span>`
      +`<span class="eng-grp-meta"><b>${NUM.format(g.itens.length)}</b> vistoria${g.itens.length===1?'':'s'} <span class="adToggle-car">▾</span></span>`
      +`</button><div id="${id}" class="elelist" hidden>${linhas}</div></div>`;
  }).join('');
}
// versão de grupoDistritoEng() pra "a vistoriar" (e.faltam, computarRosterEletrica):
// obras sem nenhum relatório nem agendamento, então sem `data`/`r` pra ordenar ou pra
// gerar o acordeão de versões de linhasPorObra() — 1 linha por obra já basta, sem
// aninhar outro nível de toggle dentro do distrito.
function grupoDistritoFaltam(itens){
  const porDist=new Map();
  for(const it of itens){
    const d=distritoDaObra(it.o);
    if(!porDist.has(d)) porDist.set(d,[]);
    porDist.get(d).push(it);
  }
  const grupos=[...porDist.entries()].map(([distrito,arr])=>({distrito,itens:arr}));
  grupos.sort((a,b)=>b.itens.length-a.itens.length||a.distrito.localeCompare(b.distrito,'pt-BR'));
  return grupos.map((g,i)=>{
    const id=`engFa${i}`;
    return `<div class="eng-grp"><button type="button" class="adToggle eng-grp-h" data-target="${id}" aria-expanded="false" aria-controls="${id}">`
      +`<span class="eng-grp-nome">${escHtml(g.distrito)}</span>`
      +`<span class="eng-grp-meta"><b>${NUM.format(g.itens.length)}</b> obra${g.itens.length===1?'':'s'} <span class="adToggle-car">▾</span></span>`
      +`</button><div id="${id}" class="elelist" hidden>${linhasFaltamPorObra(g.itens)}</div></div>`;
  }).join('');
}
// linha de 1 obra "a vistoriar" — mesmo .eng-ver-row de linhasPorObra() (clicável, mesma
// wireEngObraRows() por delegação de data-idx), mas sem o rótulo "RELATÓRIO · data" (não
// existe relatório ainda): objeto + município, com quebra em até 2 linhas (mesmo
// -webkit-line-clamp de .eng-obra-nome — objeto de obra pública é longo, não cabe numa
// linha só com reticências no meio do texto).
function linhasFaltamPorObra(itens){
  return itens.map(it=>{
    const idx=_engModalObrasRef.length; _engModalObrasRef.push(it.o);
    const nome=escHtml(it.o.objeto||it.o.codigo_obra||it.o.contrato);
    const mun=it.o.municipioTxt?escHtml(it.o.municipioTxt):'';
    return `<div class="eng-ver-row eng-ver-row-obra" role="button" tabindex="0" data-idx="${idx}" aria-label="Ver dados do contrato, aba Elétrica">`
      +`<span class="eng-ver-label">${nome}</span>${mun?`<span class="eng-ver-sub">${mun}</span>`:''}</div>`;
  }).join('');
}
// botão de baixar (pedido do usuário, 25/09/2026) — baixa pelo GECOPE (Edge Function
// eletrica-drive-download), não por link do Drive (privado, dava 403). `data-rel-id` (não
// `href`) porque é um <button>: o clique é tratado à parte em wireBaixarRelatorio() pra
// não também abrir a obra (stopPropagation).
function botaoBaixarRelatorio(r){
  return r&&r.id?`<button type="button" class="eng-baixar" data-rel-id="${r.id}" title="Baixar relatório" aria-label="Baixar relatório de ${fmtDateBR(r.data_vistoria)}">${RS_ICO.baixar}</button>`:'';
}
// Linhas de UM grupo de distrito (agendadas OU vistoriadas), já ordenado por data desc:
// obras com mais de 1 vistoria (relatório) apareciam repetidas, uma linha idêntica por
// data — poluía a janela (achado do usuário, 25/09/2026, com um caso de 3 vistorias na
// mesma obra). Agrupa por OBRA preservando a ordem de primeira aparição — que, como a
// lista de entrada já vem por data desc, é a mesma posição que a vistoria mais recente da
// obra ocuparia sozinha. TODA obra vira o mesmo cabeçalho-acordeão (mesmo com 1 vistoria
// só — achado do usuário, 28/09/2026: a linha direta com data, sem essa casca, era um
// segundo estilo competindo com o cabeçalho das obras com 2+; agora as duas seguem o
// estilo único do cabeçalho: quantas vistorias + município na meta, objeto completo
// embaixo) atrás de um toggle (recolhido por padrão, mesmo mecanismo dos distritos —
// pedido do usuário, 25/09/2026); ao expandir, cada relatório com sua versão (mesmo
// V1/V2/… de buildEletricaPane — versaoPorIdRelatorio, que numera pelo HISTÓRICO DA OBRA
// inteiro, não só pelas vistorias deste engenheiro — por isso vale mostrar mesmo com só 1
// aqui), data e botão de baixar; clicar num relatório é que abre a obra, já que o
// cabeçalho virou o toggle.
// `idPrefix` (o id do próprio grupo de distrito) vira a base do id de cada acordeão de
// obra — precisa ser único no modal inteiro, não só dentro do distrito.
function linhasPorObra(itensOrdenados,idPrefix){
  const porObra=new Map(); const ordem=[];
  for(const it of itensOrdenados){
    let grp=porObra.get(it.o);
    if(!grp){ grp={o:it.o,itens:[]}; porObra.set(it.o,grp); ordem.push(grp); }
    grp.itens.push(it);
  }
  return ordem.map((grp,j)=>{
    const idx=_engModalObrasRef.length; _engModalObrasRef.push(grp.o);
    const nome=escHtml(grp.o.objeto||grp.o.codigo_obra||grp.o.contrato);
    const mun=grp.o.municipioTxt?escHtml(grp.o.municipioTxt):'';
    const n=grp.itens.length;
    const verId=`${idPrefix}-obra${j}`;
    const verMap=versaoPorIdRelatorio(grp.o.relatoriosEletrica||[]);
    const versoes=grp.itens.map(it=>{
      const ver=it.r?verMap[it.r.id]:null;
      const nup=it.r&&it.r.nup_processo;
      // it.r só existe pra vistoria com relatório de fato enviado — sem ele, o item é
      // agendamento (agendada/pendente) OU confirmação sem relatório (situação 3 do
      // grill de 29/09/2026, dentro de "Vistorias realizadas"); "RELATÓRIO" ficaria
      // enganoso nos três casos, então usa "VISTORIA" (sem versão/NUP/botão de baixar,
      // que só fazem sentido quando existe o arquivo).
      const rotulo=it.r
        ?`RELATÓRIO${ver?` · <span class="eng-ver-v">V${ver}</span>`:''} · ${it.data?fmtDateBR(it.data):'sem data'}${nup?` - NUP ${escHtml(nup)}`:''}`
        :`VISTORIA · ${it.data?fmtDateBR(it.data):'sem data'}`;
      return `<div class="eng-ver-row" role="button" tabindex="0" data-idx="${idx}" aria-label="Ver dados do contrato, aba Elétrica">`
        +`<span class="eng-ver-label">${rotulo}</span>${botaoBaixarRelatorio(it.r)}${botaoAbrirSuite(nup)}</div>`;
    }).join('');
    return `<div class="eng-obra-bloco"><button type="button" class="adToggle eng-obra-cab" data-target="${verId}" aria-expanded="false" aria-controls="${verId}">`
      +`<div class="eng-obra-meta"><span class="eng-obra-count">${NUM.format(n)} vistoria${n===1?'':'s'}${mun?` · ${mun}`:''}</span><span class="adToggle-car">▾</span></div>`
      +`<div class="eng-obra-nome">${nome}</div></button>`
      +`<div id="${verId}" class="eng-ver-lista" hidden>${versoes}</div></div>`;
  }).join('');
}
// clique/teclado numa linha de relatório dentro do acordeão de uma obra — reconstruído a
// cada abreModalEngenheiroEletrica() (innerHTML novo, listeners velhos morrem junto,
// mesmo padrão de wireEleEngenheiros). `chave` é repassada pra abreObraNaAbaEletrica()
// virar o voltarChave do openModal() — sem ela, quem clicasse numa vistoria ficava sem
// jeito de voltar pro modal do engenheiro (achado do usuário, 25/09/2026).
function wireEngObraRows(chave){
  document.querySelectorAll('.modal .eng-ver-row[data-idx]').forEach(row=>{
    row.addEventListener('click',()=>abreObraNaAbaEletrica(_engModalObrasRef[+row.dataset.idx],chave));
    row.addEventListener('keydown',ev=>{ if(ev.target!==row) return; if(ev.key==='Enter'||ev.key===' '){ ev.preventDefault(); row.click(); } });
  });
  // botão de baixar mora dentro da linha (role="button"); precisa de stopPropagation
  // senão o clique também "borbulha" e abre a obra por cima do download.
  wireBaixarRelatorio(document.querySelector('.modal')||document);
  wireAbrirSuite(document.querySelector('.modal')||document);
}
// abre a janela da obra a partir de uma linha do modal do engenheiro, já na aba Elétrica
// (pedido do usuário, 25/09/2026) — mesmo openModal() do card de obra, só troca de aba
// antes de mostrar: quem clicou veio de "vistorias agendadas"/"vistorias realizadas", onde a
// Elétrica é sempre o contexto relevante (mesma ideia do atalho de "Comissão completa").
// voltarChave (chave do engenheiro) vira o botão "← Voltar" do cabeçalho do modal de
// obra, em vez do "✕" de sempre — sem ele, não havia caminho de volta pro modal de
// origem (achado do usuário, 25/09/2026).
function abreObraNaAbaEletrica(o,voltarChave){
  if(!o) return;
  openModal(o,voltarChave);
  const t=document.querySelector('.modal .mtab[data-tab="eletrica"]'); if(t) t.click();
}
// ---- Cronograma de vistorias dos engenheiros eletricistas (grill de 28/09/2026) ----
// Modal (mesmo #modalBg/#modal do resto) com as visitas do MÊS, agrupadas por dia. Só
// leitura: agendar/cancelar/anexar relatório continuam na aba Elétrica da obra.
// Decisões do grill:
//  - Busca as DUAS tabelas de vistoria inteiras toda vez que abre (sem o cache de sessão,
//    pra refletir um agendamento recém-feito) e sem filtrar por obra ativa: um mês passado
//    precisa mostrar visitas de obras hoje concluídas. Obras que a carteira carregada não
//    tem vêm de contratos_edificacao só pelos ids das visitas (em lotes, a URL não cabe
//    tudo) — só nome/município/status, sem medição, então essas linhas NÃO abrem o modal da
//    obra (mostram o status real da obra no lugar).
//  - 4 status (grill de 29/09/2026, situações 1-4): 'agendada' (data futura); 'pendente'
//    (data já passou e o engenheiro ainda não confirmou a realização — não afirma que a
//    visita não houve, só que ninguém confirmou); 'realizada' (o engenheiro confirmou
//    que a visita aconteceu, ainda sem relatório); 'vistoriada' (relatório enviado). A
//    confirmação (realizada_em) é feita na aba Elétrica da obra — este modal continua só
//    leitura. Fonte única da regra: statusAgendamentoEletrica().
//  - Diferença CONSCIENTE dos cards do painel lateral: lá o agendamento some assim que a
//    obra tem qualquer relatório (categoriaEletricaObra); aqui uma reinspeção agendada
//    para DEPOIS do último relatório aparece. Os contadores do painel não mudam.
//  - Só o agendamento ativo mais recente por obra (fetchEletricaAgendamentos), como no
//    resto do mapa; cancelados/excluídos (excluido_em) nunca entram.
//  - Engenheiro = o texto digitado (responsavel_nome); o filtro casa por normTxt com o
//    roster, igual ao painel de engenheiros, e o resto vira "Não identificado".
const CRONO_CHAVE_VOLTAR='__cronograma__';
const CRONO_NAOIDENT='__naoidentificado__';
const CRONO_STATUS={
  agendada:{rot:'Agendada',rotPl:'Agendadas',cls:'info',ic:'<rect x="3.5" y="5" width="17" height="15" rx="2.2"/><path d="M8 3.2v4M16 3.2v4M3.5 10h17"/>'},
  pendente:{rot:'Pendente',rotPl:'Pendentes',cls:'danger',ic:'<circle cx="12" cy="12" r="9"/><path d="M12 7.5V12l3 2"/>'},
  realizada:{rot:'Realizada',rotPl:'Realizadas',cls:'teal',ic:'<circle cx="12" cy="12" r="9"/><path d="M8.3 12.4l2.4 2.4L16 9.3"/>'},
  vistoriada:{rot:'Vistoriada',rotPl:'Vistoriadas',cls:'ok',ic:'<circle cx="12" cy="12" r="9"/><path d="M8.3 12.4l2.4 2.4L16 9.3"/>'},
};
const CRONO_DOW=['dom','seg','ter','qua','qui','sex','sáb'];
// mes: 0-11. engs: null (todos marcados) | Set de nomeNorm/CRONO_NAOIDENT marcados (Set vazio =
// nenhum marcado, a agenda fica vazia). status: '' | chave de CRONO_STATUS.
let _cronoEstado={ano:null,mes:null,engs:null,status:''};
let _cronoEngLista=[];   // engenheiros oferecidos na lista de caixas: [{chave,nome}]
let _cronoItens=[];
let _cronoCarregado=false;
let _cronoObrasRef=[];   // índice → obra carregada (as linhas levam só o data-idx)
let _cronoSeq=0;         // descarta resposta de uma abertura já superada por outra
// hojeISOLocal() agora mora perto de categoriaEletricaObra (é usada por lá também).
function chaveEngCronograma(nomeBruto){
  const k=normTxt(nomeBruto);
  return (k&&(ENGENHEIROS_ELETRICA||[]).some(e=>e.nomeNorm===k))?k:CRONO_NAOIDENT;
}
// Lista plana de visitas {tipo,data,resp,r,id,o,clicavel}. `o` é a obra carregada, a obra
// "reduzida" (mapRow de contratos_edificacao, sem medição) ou null se o id não existe lá.
async function carregarVisitasCronograma(){
  const [vist,agend]=await Promise.all([fetchEletricaVistorias(),fetchEletricaAgendamentos()]);
  const noMapa=new Map();
  for(const cod in DB.municipios) for(const o of DB.municipios[cod].obras) noMapa.set(o.id_obra,o);
  const ids=[...new Set([...Object.keys(vist),...Object.keys(agend)].map(Number))];
  const faltam=ids.filter(id=>!noMapa.has(id));
  const lotes=[]; for(let i=0;i<faltam.length;i+=80) lotes.push(faltam.slice(i,i+80));
  let lotesFalhos=0;
  const linhas=await Promise.all(lotes.map(l=>
    fetchTable(SB_TABLE,{select:CONTRATOS_COLS,filter:inListFilter('id_obra',l,false),order:'id_obra.asc'})
      .catch(e=>{ lotesFalhos++; console.warn('cronograma: obras fora da carteira indisponíveis:',e.message); return []; })));
  const reduzidas=new Map();
  for(const r of linhas.flat()) reduzidas.set(r.id_obra,mapRow(r));
  const hoje=hojeISOLocal();
  const itens=[];
  for(const id of ids){
    const rel=vist[id]||[];   // mais recente primeiro
    const carregada=noMapa.get(id)||null;
    const base={id,o:carregada||reduzidas.get(id)||null,clicavel:!!carregada};
    for(const r of rel) itens.push({...base,tipo:'vistoriada',data:r.data_vistoria,resp:r.responsavel_nome,r});
    const ag=agend[id], aberto=agAbertoCom(ag,rel);
    // aberto: Agendada/Pendente. Fechado SEM relatório (confirmado no checkbox): "Realizada", sem
    // botão de baixar (r:null). Fechado COM relatório: a linha do relatório já o representa.
    if(aberto) itens.push({...base,tipo:statusAgendamentoEletrica(aberto,hoje),data:aberto.data_planejada,resp:aberto.responsavel_nome,r:null});
    else if(ag && ag.realizada_em && !rel.length) itens.push({...base,tipo:'realizada',data:ag.data_planejada,resp:ag.responsavel_nome,r:null});
  }
  itens.lotesFalhos=lotesFalhos; // as obras desse lote aparecem só como "Obra #id"
  return itens;
}
function abreCronogramaEletrica(opts){
  const seq=++_cronoSeq;
  if(!(opts&&opts.preservar)||_cronoEstado.ano==null){
    const h=new Date(); _cronoEstado={ano:h.getFullYear(),mes:h.getMonth(),engs:null,status:''};
  }
  _cronoItens=[]; _cronoCarregado=false;
  const seta=d=>`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>`;
  _lastModalObra=null; // outra janela no #modal: repaintTheme() não pode reabrir a obra antiga por cima
  document.getElementById('modal').innerHTML=`<div class="mtop"><div class="mh">
      <div class="mh-titles"><div class="mt">Cronograma de Vistorias</div></div>
      <div class="mh-actions"><button class="mx" id="modalX" aria-label="Fechar">✕</button></div>
    </div></div>
    <div class="mbody crono">
      <div class="crono-side">
        <div class="crono-nav">
          <div class="crono-titulo" id="cronoMes" aria-live="polite"></div>
          <button type="button" class="crono-hoje" id="cronoHoje">Hoje</button>
          <button type="button" class="crono-nav-btn" id="cronoPrev" aria-label="Mês anterior">${seta('M15 5l-7 7 7 7')}</button>
          <button type="button" class="crono-nav-btn" id="cronoNext" aria-label="Próximo mês">${seta('M9 5l7 7-7 7')}</button>
        </div>
        <div id="cronoCal"></div>
        <div class="crono-chips" id="cronoChips"></div>
        <div id="cronoFiltros"></div>
      </div>
      <div class="crono-agenda" id="cronoAgenda"><div class="empty">Carregando…</div></div>
    </div>`;
  mostraJanelaGenerica();
  document.getElementById('cronoPrev').onclick=()=>mudaMesCronograma(-1);
  document.getElementById('cronoNext').onclick=()=>mudaMesCronograma(1);
  document.getElementById('cronoHoje').onclick=()=>{
    const h=new Date(); _cronoEstado.ano=h.getFullYear(); _cronoEstado.mes=h.getMonth(); renderCorpoCronograma();
  };
  renderCorpoCronograma();
  (async()=>{
    try{
      if(ENGENHEIROS_ELETRICA===null) await garantirRosterEletrica();
      const itens=await carregarVisitasCronograma();
      if(seq!==_cronoSeq) return;
      _cronoItens=itens; _cronoCarregado=true;
      montaFiltrosCronograma();
      renderCorpoCronograma();
      if(itens.lotesFalhos) toastEletrica('Parte das obras do cronograma não carregou: algumas linhas aparecem só como "Obra #número". Feche e abra de novo.','erro');
    }catch(e){
      if(seq!==_cronoSeq) return;
      console.warn('cronograma:',e);
      const c=document.getElementById('cronoAgenda');
      if(c) c.innerHTML='<div class="crono-vazio">Não foi possível carregar o cronograma. Feche a janela e abra de novo.</div>';
    }
  })();
}
function mudaMesCronograma(delta){
  let m=_cronoEstado.mes+delta, a=_cronoEstado.ano;
  if(m<0){ m=11; a--; } else if(m>11){ m=0; a++; }
  _cronoEstado.mes=m; _cronoEstado.ano=a;
  renderCorpoCronograma();
}
// Lista de caixas de seleção (TODOS + um por engenheiro), no lugar do <select>. Montada uma vez
// por abertura; renderCorpoCronograma só atualiza marcações e contagens (sincronizaFiltroEngCronograma),
// pra não tirar o foco do teclado a cada clique. "Não identificado" só aparece se algum
// responsavel_nome do cronograma não casa com o cadastro.
function montaFiltrosCronograma(){
  const host=document.getElementById('cronoFiltros'); if(!host) return;
  const lista=(ENGENHEIROS_ELETRICA||[]).map(e=>({chave:e.nomeNorm,nome:e.nome}));
  if(_cronoItens.some(it=>chaveEngCronograma(it.resp)===CRONO_NAOIDENT)) lista.push({chave:CRONO_NAOIDENT,nome:'Não identificado'});
  _cronoEngLista=lista;
  if(!lista.length){ host.innerHTML=''; return; }
  const caixa=(k,nome,cls)=>`<label class="crono-eng${cls?' '+cls:''}"><input type="checkbox" data-eng="${escHtml(k)}">`
    +`<span class="crono-eng-box" aria-hidden="true"><svg class="ck" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"><path d="M5.5 12.5l4.2 4.2L18.5 7.8"/></svg>`
    +`<svg class="dash" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round"><path d="M6.5 12h11"/></svg></span>`
    +`<span class="crono-eng-nome">${escHtml(nome)}</span><span class="crono-eng-n"></span></label>`;
  host.innerHTML=`<div class="crono-engs" role="group" aria-label="Filtrar por engenheiro">`
    +caixa('__todos__','Todos','todos')
    +`<div class="crono-engs-lista">${lista.map(e=>caixa(e.chave,e.nome)).join('')}</div></div>`;
  host.querySelectorAll('input[data-eng]').forEach(inp=>inp.addEventListener('change',()=>{
    const k=inp.dataset.eng, todas=lista.map(e=>e.chave);
    if(k==='__todos__') _cronoEstado.engs=inp.checked?null:new Set();
    else{
      const atual=_cronoEstado.engs===null?new Set(todas):new Set(_cronoEstado.engs);
      if(inp.checked) atual.add(k); else atual.delete(k);
      _cronoEstado.engs=(atual.size===todas.length)?null:atual;
    }
    renderCorpoCronograma();
  }));
}
// marcações + contagem do mês por engenheiro (respeita o status escolhido) — `porEng`: chave → n.
function sincronizaFiltroEngCronograma(porEng,total){
  const host=document.getElementById('cronoFiltros'); if(!host) return;
  const engs=_cronoEstado.engs;
  host.querySelectorAll('input[data-eng]').forEach(inp=>{
    const k=inp.dataset.eng, lab=inp.closest('label'), n=lab.querySelector('.crono-eng-n');
    if(k==='__todos__'){
      inp.checked=engs===null||engs.size===_cronoEngLista.length;
      inp.indeterminate=engs!==null&&engs.size>0&&engs.size<_cronoEngLista.length;
      n.textContent=_cronoCarregado?NUM.format(total):'';
    }else{
      inp.checked=engs===null||engs.has(k);
      n.textContent=_cronoCarregado?NUM.format(porEng[k]||0):'';
    }
  });
}
function cronoGlifo(k){
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${CRONO_STATUS[k].ic}</svg>`;
}
function linhaVisitaCronograma(it){
  const cfg=CRONO_STATUS[it.tipo];
  const o=it.o;
  const nome=o?(o.objeto&&o.objeto!=='—'?o.objeto:(o.codigo_obra||o.contrato)):`Obra #${it.id}`;
  const distrito=o?distritoDaObra(o):'Sem distrito';
  const resp=it.resp?escHtml(it.resp):'Sem responsável';
  // obra que a carteira carregada não tem: mostra o status REAL dela (Concluída,
  // Encerrada…) e não abre o modal — ver o comentário do bloco acima.
  const chipObra=(o&&!it.clicavel)?`<span class="crono-obra-st" title="Obra fora da carteira carregada — troque para Histórico completo para abrir">${escHtml(o.statusObra)}</span>`:'';
  const conteudo=`<span class="crono-gl ${cfg.cls}">${cronoGlifo(it.tipo)}</span>`
    +`<span class="crono-info"><span class="crono-obra" title="${escHtml(nome)}">${escHtml(nome)}</span><span class="crono-resp">${resp}</span></span>`
    +`<span class="crono-dir"><span class="crono-st ${cfg.cls}">${cfg.rot}</span><span class="crono-dist">${escHtml(distrito)}</span>${chipObra}</span>`
    // slot de largura fixa (mesmo vazio): sem ele, a coluna de status andava conforme a
    // linha tivesse ou não o botão de baixar.
    +`<span class="crono-fim">${botaoBaixarRelatorio(it.r)}</span>`;
  if(!it.clicavel) return `<div class="crono-row nc">${conteudo}</div>`;
  const idx=_cronoObrasRef.length; _cronoObrasRef.push(o);
  return `<div class="crono-row" role="button" tabindex="0" data-idx="${idx}" aria-label="Ver dados do contrato, aba Elétrica">${conteudo}</div>`;
}
// Tudo o que depende do mês/filtros é redesenhado aqui, menos o <select> de engenheiro
// (montaFiltrosCronograma) — refazê-lo a cada troca tiraria o foco do teclado.
// Os botões de status contam o mês SÓ com o filtro de engenheiro (senão, com um status
// escolhido, os outros dois mostrariam 0); o calendário e a agenda seguem os dois filtros.
function renderCorpoCronograma(){
  const titulo=document.getElementById('cronoMes');
  const cal=document.getElementById('cronoCal');
  const chips=document.getElementById('cronoChips');
  const agenda=document.getElementById('cronoAgenda');
  if(!titulo||!cal||!chips||!agenda) return;
  const {ano,mes,engs,status}=_cronoEstado;
  titulo.innerHTML=`<span class="crono-mes">${MESES_NOME[mes]}</span><span class="crono-ano">${ano}</span>`;
  const prefixo=`${ano}-${String(mes+1).padStart(2,'0')}`;
  const engOk=it=>engs===null||engs.has(chaveEngCronograma(it.resp));
  const doMes=_cronoCarregado?_cronoItens.filter(it=>String(it.data||'').slice(0,7)===prefixo):[];
  const doMesEng=doMes.filter(engOk);
  const visiveis=doMesEng.filter(it=>!status||it.tipo===status)
    .sort((a,b)=>String(a.data).localeCompare(String(b.data))
      || normTxt(a.resp).localeCompare(normTxt(b.resp)) || String(a.o?.objeto||a.id).localeCompare(String(b.o?.objeto||b.id),'pt-BR'));
  const porEng={}, doMesStatus=doMes.filter(it=>!status||it.tipo===status);
  for(const it of doMesStatus){ const k=chaveEngCronograma(it.resp); porEng[k]=(porEng[k]||0)+1; }
  sincronizaFiltroEngCronograma(porEng,doMesStatus.length);
  const filtrado=engs!==null||!!status;
  const hoje=hojeISOLocal();
  // calendário do mês (domingo primeiro): pontos por visita (até 3), dia clicável só se tem visita
  const porDia={};
  for(const it of visiveis){ const d=+String(it.data).slice(8,10); (porDia[d]=porDia[d]||[]).push(it); }
  const vazios=new Date(ano,mes,1).getDay(), nDias=new Date(ano,mes+1,0).getDate();
  let celulas='<span class="crono-d vazio"></span>'.repeat(vazios);
  for(let d=1;d<=nDias;d++){
    const iso=`${prefixo}-${String(d).padStart(2,'0')}`, its=porDia[d]||[];
    const cls=`crono-d${iso===hoje?' hoje':''}${its.length?' tem':''}`;
    const interno=`<span class="n">${d}</span><span class="pts">${its.slice(0,3).map(it=>`<i class="${CRONO_STATUS[it.tipo].cls}"></i>`).join('')}</span>`;
    celulas+=its.length
      ?`<button type="button" class="${cls}" data-dia="${iso}" aria-label="${d} de ${MESES_NOME[mes]}: ${its.length} visita${its.length===1?'':'s'}">${interno}</button>`
      :`<span class="${cls}">${interno}</span>`;
  }
  cal.innerHTML=`<div class="crono-dow">${CRONO_DOW.map(x=>`<span>${x}</span>`).join('')}</div><div class="crono-grid">${celulas}</div>`;
  chips.innerHTML=Object.entries(CRONO_STATUS).map(([k,s])=>
    `<button type="button" class="crono-chip ${s.cls}" data-status="${k}" aria-pressed="${status===k}"><span class="crono-chip-ic">${cronoGlifo(k)}</span>`
    +`<span class="crono-chip-rot">${s.rotPl}</span><span class="crono-chip-n">${_cronoCarregado?NUM.format(doMesEng.filter(it=>it.tipo===k).length):'–'}</span></button>`).join('');
  // agenda: um bloco por dia com visita (dia grande à esquerda, visitas à direita)
  _cronoObrasRef=[];
  agenda.scrollTop=0;
  if(!_cronoCarregado){ agenda.innerHTML='<div class="empty">Carregando…</div>'; }
  else if(!visiveis.length){
    agenda.innerHTML=`<div class="crono-vazio">Nenhuma visita em ${MESES_NOME[mes].toLowerCase()} de ${ano}${filtrado?' com os filtros escolhidos':''}.`
      +`${filtrado?'<button type="button" class="crono-limpar" id="cronoLimpar">Limpar filtros</button>':''}</div>`;
  }else{
    const dias=new Map();
    for(const it of visiveis){ if(!dias.has(it.data)) dias.set(it.data,[]); dias.get(it.data).push(it); }
    agenda.innerHTML=[...dias.entries()].map(([data,arr])=>{
      const dia=+data.slice(8,10);
      const sem=CRONO_DOW[new Date(ano,mes,dia).getDay()];
      return `<section class="crono-dia" id="cronoDia-${data}"><div class="crono-dia-data"><span class="num">${dia}</span><span class="sem">${sem}</span>`
        +`${data===hoje?'<span class="crono-hoje-tag">hoje</span>':''}</div>`
        +`<div class="crono-dia-itens">${arr.map(linhaVisitaCronograma).join('')}</div></section>`;
    }).join('');
  }
  wireCorpoCronograma();
}
// Liga cliques do que renderCorpoCronograma acabou de redesenhar. Linha de visita → obra na
// aba Elétrica, com "← Voltar" pro cronograma (mês e filtros ficam em _cronoEstado). O
// botão de baixar mora dentro da linha, então precisa de stopPropagation (mesmo padrão de
// wireEngObraRows).
function wireCorpoCronograma(){
  const modal=document.getElementById('modal');
  modal.querySelectorAll('#cronoChips .crono-chip').forEach(b=>b.addEventListener('click',()=>{
    _cronoEstado.status=(_cronoEstado.status===b.dataset.status)?'':b.dataset.status;
    renderCorpoCronograma();
  }));
  modal.querySelectorAll('#cronoCal .crono-d[data-dia]').forEach(b=>b.addEventListener('click',()=>{
    const agenda=document.getElementById('cronoAgenda'), alvo=document.getElementById('cronoDia-'+b.dataset.dia);
    if(!agenda||!alvo) return;
    agenda.scrollTo({top:alvo.offsetTop-4,behavior:'smooth'});
    alvo.classList.remove('flash'); void alvo.offsetWidth; alvo.classList.add('flash');
  }));
  const limpar=document.getElementById('cronoLimpar');
  if(limpar) limpar.onclick=()=>{
    _cronoEstado.engs=null; _cronoEstado.status='';
    renderCorpoCronograma();
  };
  modal.querySelectorAll('#cronoAgenda .crono-row[data-idx]').forEach(row=>{
    row.addEventListener('click',()=>abreObraNaAbaEletrica(_cronoObrasRef[+row.dataset.idx],CRONO_CHAVE_VOLTAR));
    row.addEventListener('keydown',ev=>{ if(ev.target===row&&(ev.key==='Enter'||ev.key===' ')){ ev.preventDefault(); row.click(); } });
  });
  wireBaixarRelatorio(modal.querySelector('#cronoAgenda')||modal);
}
// btnCronogramaEle é religado a cada renderAtencaoEletrica() (wireEleResumoFiltro) —
// virou um ladrilho da própria grade de cards, não mais um botão estático no HTML.
// entries pra ranking/popover de irmãos — mesma forma que rankRows() consome
// ({k,nome,sub,v}). Compartilhadas entre renderPanel() e o popover de navegação
// lateral da trilha (Fase 8): uma lista, uma ordenação, um lugar só calculando.
// Modo Replanilhamentos: o mesmo valor que o mapa pinta (rpValor), para que a lista de
// irmãos da trilha não mostre contagem de obras ao lado de um mapa de processos. No tempo
// médio o tamanho da amostra vai no subtítulo da linha: esta é uma lista feita para
// comparar áreas lado a lado, e 5 despachos não podem pesar como 97.
function rpEntrada(procs){
  const r=rpValor(aggProc(procs));
  return {v:r.v, sub:st.rp.metrica==='tempo'?`${NUM.format(r.n)} desp.`:''};
}
function groupEntries(){
  // ordem fixa dos Distritos Operacionais, pela numeração (1º, 2º, …).
  return groupsList().map(g=>{
    const e=modoReplan()?rpEntrada(procsDoDistrito(g.id)):null;
    return {k:g.id,nome:g.nome.replace(/^D\.O\.\s*/,''),sub:e?e.sub:g.sede,
            v:e?e.v:mval(aggIds(idsOfGroup(g.id)))};
  }).sort((a,b)=>a.k-b.k);
}
// includeZero=true pro popover de irmãos (Fase 8): lá qualquer município do grupo
// precisa ser navegável, mesmo sem contrato — diferente do ranking do painel do
// nível 2, que só lista quem tem obra (filtro original, mantido por padrão)
function cityEntries(ids,includeZero){
  return ids.map(id=>{
    const e=modoReplan()?rpEntrada(filtraRp(DB.municipios[id].processos)):null;
    return {k:id,nome:DB.municipios[id].nome,sub:e?e.sub:'',v:e?e.v:mval(aggIds([id]))};
  }).filter(e=>includeZero||e.v>0).sort((a,b)=>b.v-a.v);   // v null (amostra insuficiente) conta como 0: vai para o fim
}
function rankRows(entries,onClick){
  const max=Math.max(1,...entries.map(e=>e.v||0));
  const fmt=modoReplan()?rpFmt:METRIC[st.metric].fmt;
  const amber=(!modoReplan()&&st.metric==='aditivo')||rpTempo()?' amber':'';
  return entries.map((e,i)=>`<div class="rrow${rpTempo()?' warm':''}" role="button" tabindex="0" data-k="${e.k}" data-kind="${onClick}">
     <div class="t"><span class="nm">${escHtml(e.nome)} ${e.sub?`<span class="sub2">· ${escHtml(e.sub)}</span>`:''}</span><span class="vv">${fmt(e.v)}</span></div>
     <div class="rbar${amber}"><i style="width:${Math.max(4,(e.v||0)/max*100)}%"></i></div></div>`).join('');
}
// ativação de .rrow (painel de ranking e popover de irmãos usam o mesmo HTML/dataset)
function goRrow(rr){ if(rr.dataset.kind==='group')goGroup(rr.dataset.k); else goCity(rr.dataset.k); }
// Enter/Espaço → clique, pros cards que são <div role="button"> em vez de <button> nativo
function activateOnKey(e,selector){
  if(e.key!=='Enter' && e.key!==' ') return;
  const target=e.target.closest(selector); if(!target) return;
  e.preventDefault(); target.click();
}
let CUROBRAS=[];
const PIN_SVG='<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s7-7.58 7-12A7 7 0 0 0 5 10c0 4.42 7 12 7 12z"/><circle cx="12" cy="10" r="2.3"/></svg>';
function obraCard(o,i){
  const cod=NAMEIDX[normTxt(o.municipioTxt)];
  const munTxt=escHtml(o.municipioTxt);
  const munChip=o.municipioTxt
    ? (cod ? `<span class="chip mun locate" role="button" tabindex="0" data-cod="${cod}" title="Ver ${munTxt} no mapa">${PIN_SVG}${munTxt}</span>`
           : `<span class="chip mun">${munTxt}</span>`)
    : '';
  return `<div class="obra" role="button" tabindex="0" aria-label="Ver todos os dados do contrato ${escHtml(o.contrato)}" data-oid="${i}">
    <div class="r1"><span class="ct">${escHtml(o.contrato)}</span><span class="vl">${BRL.format(o.valor)}</span></div>
    <div class="ob just">${escHtml(o.objeto)}</div>
    <div class="chips"><span class="chip">${escHtml(o.status)}</span>${o.tipo?`<span class="chip">${escHtml(o.tipo)}</span>`:''}${munChip}</div>
    <div class="info">
      <div><div class="l">Contratada</div><div class="d">${escHtml(o.contratada)}</div></div>
      <div><div class="l">Valor atual</div><div class="d">${BRL.format(o.valor)}</div></div>
      <div class="fis"><div class="l">${escHtml(o.fiscalTipo||'FISCAL')}</div><div class="d">${escHtml(o.fiscal||'—')}</div></div>
    </div>
    <div class="more">Ver todos os dados ↗</div>
  </div>`;
}
function obrasCards(ids){
  const arr=[]; ids.forEach(id=>obrasOf(id).forEach(o=>arr.push(o)));
  arr.sort((a,b)=>b.valor-a.valor);
  CUROBRAS=arr;
  if(!arr.length) return `<div class="empty">${hasActiveFilter()?'Nenhum contrato encontrado com estes filtros.':'Nenhum contrato neste recorte.'}</div>`;
  return arr.slice(0,120).map((o,i)=>obraCard(o,i)).join('') + (arr.length>120?`<div class="empty">+ ${arr.length-120} contratos… refine a busca/filtros</div>`:'');
}

/* ============================================================
   LOCALIZAÇÃO DAS OBRAS — mapa de ruas e cadastro do ponto (09/10/2026)
   Tabela própria `obra_localizacao` (sql/create_obra_localizacao.sql): contratos_edificacao é
   espelho do SIGSOP e não traz coordenada. 1 linha por id_obra; a carga inicial veio da planilha
   obras_georeferencia.ods e o resto é cadastrado aqui, pelo cartão "Localização da obra" da Ficha.
   Decisões:
   - Sem biblioteca nova: o mapa já é Leaflet. O botão "Ruas e rotas" vale nos três níveis (estado,
     distrito e município) e só carrega tiles do OpenStreetMap depois do clique; os pinos das obras
     aparecem com um distrito (agrupados por proximidade na tela, ver ruasAglomera) ou um município
     aberto; no estado só os contornos com as contagens. O mapa mostra rodovias e ruas, mas NÃO calcula trajeto:
     o botão "Rota" da Ficha abre o Google Maps com o destino.
   - Marcadores saem de obrasOf() dos municípios do recorte (ruasIds): os filtros e a busca valem sozinhos. Sem cluster — o
     município com mais obras tem 662 no histórico completo, e o Leaflet desenha isso sem esforço.
   - Obras na mesma coordenada (arredondada a ~1 m) viram UM marcador com a lista delas.
   - Coordenada que não confere (fora do Ceará ou a mais de 2 km do município da obra) NÃO é
     plotada; fica contada no painel para alguém corrigir. Nunca é "consertada" sozinha.
   - A trava de verdade de quem grava é a RLS da tabela; PAPEIS_* só evita oferecer o que o banco nega.
   ============================================================ */
const SB_LOCAL='obra_localizacao';
const LOC_COLS='id_obra,latitude,longitude,fonte,atualizado_em,atualizado_por';
// admin e gerente cadastram pelo papel; os demais (fiscal, externo, eletrica) só com a autorização especial
// 'localizacao_cadastrar', que o Admin concede em Administração > Autorizações Especiais
// (sql/add_autorizacao_localizacao_cadastrar.sql). A trava de verdade é a RLS; isto só evita oferecer o botão.
const PAPEIS_LOCALIZAR=['admin','gerente'];
let LOC_AUTORIZADO=null; // true/false = tem ou não a autorização especial; null = ainda não sabido ou a consulta falhou
const PAPEIS_LOC_REMOVER=['admin','gerente'];
const LOC_CE={latMin:-7.95,latMax:-2.70,lngMin:-41.50,lngMax:-37.20}; // caixa do Ceará com folga (igual ao CHECK da tabela)
const LOC_TOL_DIVISA_M=2000; // obra na divisa: aceita até 2 km fora do polígono (o contorno do GeoJSON é simplificado)
const LOC_FONTE_ROT={planilha:'planilha de georreferência',mapa:'marcada no mapa',digitada:'coordenadas digitadas',gps:'posição do aparelho'};
const OSM_URL='https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const OSM_ATTR='© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>';
let LOCS=new Map();  // id_obra -> {lat,lng,fonte,por,em}
let LOC_ERRO=false;  // a tabela não veio (ainda não criada, rede): o mapa segue, só sem pontos

async function fetchLocalizacoes(){
  const rows=await fetchTable(SB_LOCAL,{select:LOC_COLS,order:'id_obra.asc'});
  const m=new Map();
  for(const r of rows){
    const lat=Number(r.latitude), lng=Number(r.longitude);
    if(r.id_obra==null||!isFinite(lat)||!isFinite(lng)) continue;
    m.set(r.id_obra,{lat,lng,fonte:r.fonte||'',por:r.atualizado_por||'',em:r.atualizado_em||''});
  }
  return m;
}
function podeLocalizar(){
  if(PAPEIS_LOCALIZAR.includes(USER_PAPEL)||LOC_AUTORIZADO===true) return true;
  return LOC_AUTORIZADO!==false; // sem resposta da consulta: oferece, e o banco decide (mesmo critério de papelIndefinido)
}
async function obterAutorizacaoLocalizacao(){
  try{
    if(!window.sbClient) return null;
    const {data:sess}=await window.sbClient.auth.getSession();
    const email=sess&&sess.session&&sess.session.user&&sess.session.user.email; if(!email) return null;
    const {data,error}=await window.sbClient.from('autorizacoes_especiais').select('permissao')
      .ilike('usuario_email',email).eq('permissao','localizacao_cadastrar').is('revogado_em',null).limit(1);
    if(error) throw error;
    return !!(data&&data.length);
  }catch(e){ console.warn('Não foi possível ler a autorização de localização:',e.message||e); return null; }
}

// ---- validação geográfica ----
function locNoCE(lat,lng){
  return isFinite(lat)&&isFinite(lng)&&!(lat===0&&lng===0)
    &&lat>=LOC_CE.latMin&&lat<=LOC_CE.latMax&&lng>=LOC_CE.lngMin&&lng<=LOC_CE.lngMax;
}
let _munPolys=null;
function polysDoMunicipio(id){
  if(!_munPolys){
    _munPolys=new Map();
    for(const f of GEO.features){ const g=f.geometry; _munPolys.set(String(f.properties.id),g.type==='Polygon'?[g.coordinates]:g.coordinates); }
  }
  return _munPolys.get(String(id))||null;
}
function ptNoAnel(x,y,ring){
  let c=false;
  for(let i=0,j=ring.length-1;i<ring.length;j=i++){
    const xi=ring[i][0],yi=ring[i][1],xj=ring[j][0],yj=ring[j][1];
    if((yi>y)!==(yj>y) && x<(xj-xi)*(y-yi)/(yj-yi)+xi) c=!c;
  }
  return c;
}
function distAnelM(lat,lng,ring){ // distância mínima (m) do ponto ao contorno; equiretangular basta nessa escala
  const k=111320, kx=k*Math.cos(lat*Math.PI/180); let best=Infinity;
  for(let i=0;i<ring.length-1;i++){
    const ax=(ring[i][0]-lng)*kx, ay=(ring[i][1]-lat)*k, bx=(ring[i+1][0]-lng)*kx, by=(ring[i+1][1]-lat)*k;
    const dx=bx-ax, dy=by-ay, d2=dx*dx+dy*dy;
    const t=d2===0?0:Math.max(0,Math.min(1,-(ax*dx+ay*dy)/d2));
    const d=Math.hypot(ax+t*dx,ay+t*dy); if(d<best) best=d;
  }
  return best;
}
// 0 = dentro do município; >0 = metros além do contorno; null = município sem polígono (não dá para checar)
function distAoMunicipioM(id,lat,lng){
  const P=polysDoMunicipio(id); if(!P) return null;
  if(P.some(p=>ptNoAnel(lng,lat,p[0]))) return 0;
  let best=Infinity; for(const p of P){ const d=distAnelM(lat,lng,p[0]); if(d<best) best=d; }
  return best;
}
const fmtKm=m=>(m/1000).toFixed(1).replace('.',',')+' km';
// {ok,msg} para um ponto candidato desta obra — usado no cadastro; locStatus() reaproveita a regra
function locValidaPonto(o,lat,lng){
  if(!isFinite(lat)||!isFinite(lng)) return {ok:false,msg:'Informe latitude e longitude válidas.'};
  if(!locNoCE(lat,lng)) return {ok:false,msg:locNoCE(lng,lat)?'Latitude e longitude parecem estar trocadas.':'O ponto está fora do Ceará. Confira os valores e os sinais (no Ceará a latitude e a longitude são negativas).'};
  const nome=(DB.municipios[o.munId]||{}).nome||o.municipioTxt||'município da obra';
  const d=distAoMunicipioM(o.munId,lat,lng);
  if(d!=null&&d>LOC_TOL_DIVISA_M) return {ok:false,msg:`O ponto fica a ${fmtKm(d)} fora de ${nome}. Leve o marcador para dentro do município.`};
  return {ok:true,msg:`Ponto dentro de ${nome}${d>0?' (na divisa)':''}.`};
}
// estado da localização JÁ cadastrada: null (sem), {ok:true} ou {ok:false,motivo}. Guardado na obra.
function locStatus(o){
  if(!o.loc) return null;
  const k=o.loc.lat+','+o.loc.lng;
  if(o._locSt&&o._locSt.k===k) return o._locSt;
  const v=locValidaPonto(o,o.loc.lat,o.loc.lng);
  const r={k,ok:v.ok,motivo:v.ok?'':v.msg};
  o._locSt=r; return r;
}

// ---- leitura de coordenadas digitadas: "-3.7319, -38.5267" ou graus/minutos/segundos ----
function parseCoordTexto(txt){
  const t=String(txt||'').trim(); if(!t) return null;
  const dms=[...t.matchAll(/(\d{1,3})\s*[°º]\s*(?:(\d{1,2})\s*['′’]\s*)?(?:(\d{1,2}(?:[.,]\d+)?)\s*(?:"|″|”|'')\s*)?([NSLOWE])/gi)];
  if(dms.length===2){
    const v=dms.map(m=>{
      const g=+m[1]+(m[2]?+m[2]/60:0)+(m[3]?+m[3].replace(',','.')/3600:0);
      return /[SWO]/i.test(m[4])?-g:g;
    });
    const hLat=/[NS]/i.test(dms[0][4]); // N/S primeiro = latitude primeiro
    return hLat?{lat:v[0],lng:v[1]}:{lat:v[1],lng:v[0]};
  }
  let partes;
  if(t.includes(';')) partes=t.split(';');
  else if(t.includes('.')) partes=t.split(/\s*,\s*|\s+/);          // ponto decimal: vírgula/espaço separa
  else if((t.match(/,/g)||[]).length===1&&!/\s/.test(t)) partes=t.split(','); // "-3,7,-38,5" não existe; 1 vírgula sem espaço
  else partes=t.split(/\s+/);                                      // vírgula decimal: o espaço separa
  partes=partes.map(p=>p.trim()).filter(Boolean);
  if(partes.length!==2) return null;
  const lat=Number(partes[0].replace(',','.')), lng=Number(partes[1].replace(',','.'));
  return isFinite(lat)&&isFinite(lng)?{lat,lng}:null;
}
const fmtCoord=v=>v.toFixed(6);

// ---- mapa de ruas (nível município) ----
let ruasBtn=null, ruasTiles=null, ruasLayer=null, _ruasOn=false, _ruasSig='', _ruasResumo=null;
function ruasAtivo(){ return !!st.ruas && !modoReplan(); }
// contorno com preenchimento leve (t = 0..1 pela métrica do nível) para o mapa de ruas aparecer por baixo
function ruasEstilo(t){ return {fillColor:BASE,color:TOKENS.ng,weight:1.4,fillOpacity:.03+.2*t,opacity:.9}; }
function novoTileOSM(){ return L.tileLayer(OSM_URL,{maxZoom:19,attribution:OSM_ATTR}); }
map.createPane('pinosObras').style.zIndex=620; // acima dos rótulos de cidade (markerPane = 600), abaixo de tooltip/popup
// a atribuição do OSM é obrigatória; o controle existe sempre e o CSS só o mostra com body.modo-ruas
L.control.attribution({prefix:false,position:'bottomleft'}).addTo(map);
{
  const Ctl=L.Control.extend({options:{position:'bottomright'},onAdd(){
    const b=L.DomUtil.create('button','ruas-btn'); b.type='button'; b.hidden=true;
    b.innerHTML='<svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11z"/><circle cx="12" cy="10" r="2.4"/></svg><span></span>';
    L.DomEvent.disableClickPropagation(b);
    b.addEventListener('click',()=>{ st.ruas=!st.ruas; render(); });
    ruasBtn=b; return b;
  }});
  new Ctl().addTo(map);
}
// Municípios cujas obras vão para o mapa: o aberto (nível 3) ou todos os do distrito aberto (nível 2).
function ruasIds(){ return st.level===2?idsOfGroup(st.group):[st.city]; }
// Agrupa as obras dos municípios por ponto e separa as que não vão para o mapa.
function ruasClassifica(ids){
  const grupos=new Map(), semLoc=[], invalidas=[];
  for(const id of ids) for(const o of obrasOf(id)){
    if(!o.loc){ semLoc.push(o); continue; }
    const s=locStatus(o);
    if(!s.ok){ invalidas.push(o); continue; }
    const k=o.loc.lat.toFixed(5)+','+o.loc.lng.toFixed(5);
    let g=grupos.get(k); if(!g){ g={lat:o.loc.lat,lng:o.loc.lng,obras:[]}; grupos.set(k,g); }
    g.obras.push(o);
  }
  return {grupos:[...grupos.values()],semLoc,invalidas};
}
const RUAS_PRIO={stop:0,wait:1,exec:2,ok:3};
function ruasClasseGrupo(g){ // cor do pino: a situação mais urgente entre as obras ATIVAS do ponto; só encerradas = esmaecido
  const ativas=g.obras.filter(o=>ACTIVE_STATUSES.includes(o.statusObra));
  if(!ativas.length) return 'hist';
  return 's-'+ativas.map(o=>o.stBucket).sort((a,b)=>(RUAS_PRIO[a]??9)-(RUAS_PRIO[b]??9))[0];
}
function ruasPopupGrupo(g,fechar){ // DOM, não innerHTML: o texto vem do banco
  fechar=fechar||(()=>map.closePopup()); // o mapa em MapLibre passa o próprio fechar
  const box=document.createElement('div'); box.className='ruas-pop';
  const h=document.createElement('div'); h.className='ruas-pop-h'; h.textContent=`${g.obras.length} obras neste ponto`; box.appendChild(h);
  for(const o of g.obras){
    const b=document.createElement('button'); b.type='button'; b.className='ruas-pop-i';
    const c=document.createElement('b'); c.textContent=o.codigo_obra||('#'+o.id_obra);
    const t=document.createElement('span'); t.textContent=o.objeto;
    b.append(c,t); b.addEventListener('click',()=>{ fechar(); openModal(o); });
    box.appendChild(b);
  }
  return box;
}
// Nível distrito: um ponto por obra espalharia dezenas de pinos num zoom em que nem se distinguem
// (só Fortaleza concentra muitos). Pontos a menos de RUAS_CELULA_PX na tela viram um pino com a
// contagem; ele se desfaz sozinho ao aproximar (redesenhado a cada zoomend). No município não agrupa.
const RUAS_CELULA_PX=38;
// Pino fino em gota (SVG): cabeça pequena e haste estreita; a PONTA fica exatamente sobre a coordenada da obra.
// A cor é a da situação (CSS por classe) e a cabeça traz a contagem quando o pino reúne várias obras.
// O viewBox tem o tamanho real em px (a fonte da contagem fica em 12px). iconAnchor na ponta.
function ruasPinSvg(n){ // {html,w,h}: o mesmo desenho serve ao pino do Leaflet e ao do MapLibre
  const multi=n>1;
  // single: cabeça r=8 em (10,9), ponta em (10,29.5); multi: cabeça r=13 em (16,15), ponta em (16,41)
  const w=multi?32:20, h=multi?42:30;
  const forma=multi
    ? '<path class="pin-body" d="M16 41L12 27.4A13 13 0 1 1 20 27.4Z"/><text x="16" y="19.3" text-anchor="middle">'+n+'</text>'
    : '<path class="pin-body" d="M10 29.5L6.8 16.3A8 8 0 1 1 13.2 16.3Z"/><circle class="pin-dot" cx="10" cy="9" r="2.8"/>';
  return {w,h,html:'<svg viewBox="0 0 '+w+' '+h+'" width="'+w+'" height="'+h+'" aria-hidden="true" focusable="false">'+forma+'</svg>'};
}
function ruasPinIcon(cls,n){
  const {w,h,html}=ruasPinSvg(n), multi=n>1;
  return L.divIcon({className:'ruas-pin '+cls+(multi?' multi':''),html,
    iconSize:[w,h],iconAnchor:[w/2,h],popupAnchor:[0,-h+6],tooltipAnchor:[0,-h+8]});
}
function ruasAglomera(grupos){
  const z=map.getZoom(), cel=new Map();
  for(const g of grupos){
    const p=map.project([g.lat,g.lng],z);
    const k=Math.floor(p.x/RUAS_CELULA_PX)+':'+Math.floor(p.y/RUAS_CELULA_PX);
    let c=cel.get(k); if(!c){ c=[]; cel.set(k,c); } c.push(g);
  }
  return [...cel.values()];
}
function ruasPinoGrupo(g,nivelDistrito){ // ponto único: uma obra ou várias na mesma coordenada
  const n=g.obras.length, cls=ruasClasseGrupo(g);
  const icon=ruasPinIcon(cls,n);
  const mk=L.marker([g.lat,g.lng],{icon,pane:'pinosObras',riseOnHover:true,keyboard:true,title:n>1?`${n} obras neste ponto`:(g.obras[0].codigo_obra||'')});
  if(n>1){
    mk.bindPopup(ruasPopupGrupo(g),{className:'ruas-popup',maxWidth:340,minWidth:240,autoPanPadding:[30,30]});
    mk.bindTooltip(escHtml(`${n} obras neste ponto — clique para ver`),{direction:'top'});
  } else {
    const o=g.obras[0];
    mk.bindTooltip(`<b>${escHtml(o.codigo_obra||('#'+o.id_obra))}</b><br>${escHtml(o.objeto.length>110?o.objeto.slice(0,107)+'…':o.objeto)}<br>${nivelDistrito&&o.municipioTxt?escHtml(o.municipioTxt)+' · ':''}${escHtml(o.statusObra)}`,{direction:'top'});
    mk.on('click',()=>openModal(o));
  }
  return mk;
}
function ruasPinoAglomerado(gs){ // vários pontos próximos: contagem de obras; clique aproxima ou, sem mais zoom possível, lista
  const obras=gs.flatMap(g=>g.obras), n=obras.length, cls=ruasClasseGrupo({obras});
  const b=L.latLngBounds(gs.map(g=>[g.lat,g.lng])), c=b.getCenter();
  const icon=ruasPinIcon(cls,n);
  const mk=L.marker(c,{icon,pane:'pinosObras',riseOnHover:true,keyboard:true,title:`${n} obras nesta área`});
  mk.bindTooltip(escHtml(`${n} obras nesta área — clique para aproximar`),{direction:'top'});
  mk.on('click',()=>{
    const z=map.getBoundsZoom(b,false,L.point(60,60));
    if(z>map.getZoom()+.01) map.fitBounds(b,{...fitPad(60),maxZoom:map.getMaxZoom()});
    else mk.unbindTooltip().bindPopup(ruasPopupGrupo({obras}),{className:'ruas-popup',maxWidth:340,minWidth:240,autoPanPadding:[30,30]}).openPopup();
  });
  return mk;
}
function desenhaMarcadoresRuas(){
  const ids=ruasIds(), nivelDistrito=st.level===2, obras=ids.flatMap(id=>obrasOf(id));
  const sig=st.level+'|'+(nivelDistrito?st.group+'|'+map.getZoom():st.city)+'|'+obras.map(o=>o.id_obra+(o.loc?':'+o.loc.lat+','+o.loc.lng:'')).join(';');
  if(sig===_ruasSig&&_ruasResumo) return;
  _ruasSig=sig;
  _ruasResumo=ruasClassifica(ids);
  if(!ruasLayer) ruasLayer=L.layerGroup().addTo(map); else ruasLayer.clearLayers();
  if(nivelDistrito){
    for(const gs of ruasAglomera(_ruasResumo.grupos)) (gs.length>1?ruasPinoAglomerado(gs):ruasPinoGrupo(gs[0],true)).addTo(ruasLayer);
  } else for(const g of _ruasResumo.grupos) ruasPinoGrupo(g,false).addTo(ruasLayer);
}
function fitRuas(instant){
  const pts=_ruasResumo?_ruasResumo.grupos:[];
  const b=pts.length?L.latLngBounds(pts.map(g=>[g.lat,g.lng])):boundsOfIds([st.city]);
  if(!b) return;
  const o={...fitPad(60),maxZoom:pts.length?(pts.length===1?16:17):13}; if(instant) o.animate=false;
  map.fitBounds(b,o);
}
function limpaMarcadoresRuas(){ if(ruasLayer) ruasLayer.clearLayers(); _ruasSig=''; _ruasResumo=null; }
function entraRuas(){
  tip.remove();
  map.setMaxZoom(18);
  if(!ruasTiles) ruasTiles=novoTileOSM();
  if(!map.hasLayer(ruasTiles)) ruasTiles.addTo(map);
}
function saiRuas(){
  if(ruasTiles&&map.hasLayer(ruasTiles)) map.removeLayer(ruasTiles);
  limpaMarcadoresRuas();
  map.setMaxZoom(11);
  refit(); // o zoom pode ter passado de 11 com o mapa de ruas: volta ao enquadramento do nível
}
// ---- mapa de ruas em MapLibre ----
// Nos níveis distrito e município o modo ruas é desenhado pelo MapLibre (assets/js/mapa-ruas-gl.js), carregado
// só no primeiro clique. O Leaflet segue por baixo, intacto, e assume sozinho no nível Estado e sempre que o
// MapLibre não existir: sem WebGL2, script que não chega ou estilo que não carrega (GLST='falhou').
let GLST='nao'; // 'nao' | 'carregando' | 'ok' | 'falhou'
let glCtl=null, _glOn=false, _glSig='', _glNav='';
function glIniciar(){
  if(GLST!=='nao') return;
  if(!window.MapaRuasGL||!MapaRuasGL.suportado()){ GLST='falhou'; return; }
  GLST='carregando';
  MapaRuasGL.carregar().then(()=>{
    glCtl=MapaRuasGL.criar(map.getContainer(),{corLinha:TOKENS.ng,corPreench:BASE,chaveEsri:window.ESRI_API_KEY||'',aoFalhar:glFalhou,
      buscar:glBuscaObras,aoEscolher:glEscolheObra,caixa:LOC_CE,rotaUrl:glRotaUrl});
    // o painel do MapLibre fica dentro do contêiner do Leaflet: sem isto, arrastar e rolar moveriam o mapa escondido
    L.DomEvent.disableClickPropagation(glCtl.el); L.DomEvent.disableScrollPropagation(glCtl.el);
    GLST='ok';
  }).catch(e=>{ console.warn('Mapa de ruas em MapLibre indisponível; usando o mapa de contornos:',(e&&e.message)||e); GLST='falhou'; })
    .then(()=>render());
}
function glFalhou(motivo){
  console.warn('Mapa de ruas em MapLibre falhou; usando o mapa de contornos:',motivo);
  GLST='falhou'; _glOn=false; _glSig=''; _glNav=''; _ruasResumo=null;
  const c=glCtl; glCtl=null;
  if(c) setTimeout(()=>{ try{ c.destruir(); }catch(_){} },0);
  render();
}
function glContornos(ids){
  const set=new Set(ids.map(String));
  return {type:'FeatureCollection',features:GEO.features.filter(f=>set.has(String(f.properties.id)))};
}
// mesmo destino do botão "Rota" da Ficha (locRotaHtml): o Google Maps abre a rota a partir de onde o usuário está
const glRotaUrl=(lat,lng)=>`https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}`;
function glLinkRota(lat,lng){
  const a=document.createElement('a'); a.className='ruas-rota'; a.href=glRotaUrl(lat,lng); a.target='_blank'; a.rel='noopener';
  a.textContent='Como chegar'; return a;
}
// busca do mapa: as obras que passam pelos filtros (as mesmas do mapa), por contrato, código, município ou objeto
const glNorm=s=>String(s==null?'':s).normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
function glBuscaObras(q){
  const tk=glNorm(q).split(/\s+/).filter(Boolean); if(!tk.length) return [];
  const res=[];
  for(const id of allIds){ // o município em si, para "Sobral" abrir Sobral e não a primeira obra de lá
    const m=DB.municipios[id], n=m?obrasOf(id).length:0, nome=m&&m.nome;
    if(n&&nome&&tk.every(t=>glNorm(nome).includes(t))) res.push({peso:-1,titulo:nome,sub:`Município · ${n} ${n===1?'obra':'obras'}`,semLoc:false,mun:id});
  }
  for(const id of allIds) for(const o of obrasOf(id)){
    const mun=o.municipioTxt||((DB.municipios[id]||{}).nome)||'', obj=o.objeto||'';
    const cod=glNorm((o.codigo_obra||'')+' '+(o.contrato||'')), m=glNorm(mun), tudo=cod+' '+m+' '+glNorm(obj);
    if(!tk.every(t=>tudo.includes(t))) continue;
    const s=o.loc?locStatus(o):null, loc=!!(s&&s.ok);
    const peso=(tk.some(t=>cod.startsWith(t))?0:tk.some(t=>cod.includes(t))?1:tk.some(t=>m.includes(t))?2:3)+(loc?0:10); // com ponto no mapa primeiro
    res.push({peso,titulo:o.codigo_obra||String(o.contrato||('#'+o.id_obra)),sub:(mun?mun+' · ':'')+(obj.length>80?obj.slice(0,77)+'…':obj),semLoc:!loc,obra:o});
  }
  return res.sort((a,b)=>a.peso-b.peso).slice(0,8);
}
function glEscolheObra(it){
  if(it.mun!=null){ goCity(it.mun); return; }
  const o=it.obra; if(!o||!glCtl) return;
  if(!(st.level===3&&st.city===o.munId)) goCity(o.munId); // abre o município da obra; o mapa enquadra os pontos dele
  if(it.semLoc){ glCtl.avisar('Esta obra ainda não tem localização no mapa; abri o município dela.'); return; }
  glCtl.irPara(o.loc.lng,o.loc.lat,17);
}
// modelo de um pino para o MapLibre: gs = grupos de obras que cabem no mesmo pino (vários = aglomerado)
function glModeloPino(gs){
  const obras=gs.flatMap(g=>g.obras), n=obras.length, sv=ruasPinSvg(n);
  const m={n,cls:ruasClasseGrupo({obras}),svg:sv.html,h:sv.h};
  if(gs.length>1){
    const la=gs.map(g=>g.lat), ln=gs.map(g=>g.lng), s=Math.min(...la), nn=Math.max(...la), w=Math.min(...ln), e=Math.max(...ln);
    return {...m,lat:(s+nn)/2,lng:(w+e)/2,bounds:[[w,s],[e,nn]],titulo:`${n} obras nesta área`,
      tip:escHtml(`${n} obras nesta área — clique para aproximar`),popup:fechar=>ruasPopupGrupo({obras},fechar)};
  }
  const g=gs[0];
  if(n>1) return {...m,lat:g.lat,lng:g.lng,titulo:`${n} obras neste ponto`,
    tip:escHtml(`${n} obras neste ponto — clique para ver`),
    popup:fechar=>{ const nd=ruasPopupGrupo(g,fechar); nd.insertBefore(glLinkRota(g.lat,g.lng),nd.children[1]||null); return nd; }};
  const o=obras[0];
  return {...m,lat:g.lat,lng:g.lng,titulo:o.codigo_obra||('#'+o.id_obra),abrir:()=>openModal(o),rota:true,
    tip:`<b>${escHtml(o.codigo_obra||('#'+o.id_obra))}</b><br>${escHtml(o.objeto.length>110?o.objeto.slice(0,107)+'…':o.objeto)}<br>${st.level===2&&o.municipioTxt?escHtml(o.municipioTxt)+' · ':''}${escHtml(o.statusObra)}<br><a class="ruas-rota" href="${glRotaUrl(g.lat,g.lng)}" target="_blank" rel="noopener">Como chegar</a>`};
}
// mesmo enquadramento do Leaflet: município com pontos = os pontos; sem pontos, ou distrito = o contorno
function glFit(){
  const pts=_ruasResumo?_ruasResumo.grupos:[];
  let b, maxZoom;
  if(st.level===3&&pts.length){
    const la=pts.map(g=>g.lat), ln=pts.map(g=>g.lng);
    b=[[Math.min(...ln),Math.min(...la)],[Math.max(...ln),Math.max(...la)]]; maxZoom=pts.length===1?16:17;
  } else {
    const lb=boundsOfIds(ruasIds());
    b=lb?[[lb.getWest(),lb.getSouth()],[lb.getEast(),lb.getNorth()]]:null; maxZoom=st.level===3?13:18;
  }
  glCtl.ajustar(b,{maxZoom,padding:{top:60,bottom:60,right:60,left:60+ctrlOverlayWidth()}});
}
function glSync(usa){
  if(!glCtl) return;
  if(!usa){
    if(_glOn){ glCtl.ocultar(); _glOn=false; _glSig=''; _glNav=''; _ruasResumo=null; refit(true); } // o Leaflet volta ao enquadramento do nível
    return;
  }
  const entrou=!_glOn;
  if(entrou){ tip.remove(); glCtl.mostrar(); _glOn=true; }
  glCtl.definirCores(TOKENS.ng,BASE); // a troca de tema re-deriva as duas (repaintTheme)
  const ids=ruasIds(), obras=ids.flatMap(id=>obrasOf(id));
  const sig=st.level+'|'+(st.level===2?st.group:st.city)+'|'+obras.map(o=>o.id_obra+(o.loc?':'+o.loc.lat+','+o.loc.lng:'')).join(';');
  if(sig!==_glSig||!_ruasResumo){
    _glSig=sig; _ruasResumo=ruasClassifica(ids); // o painel lateral lê este resumo
    glCtl.definirContornos(glContornos(ids));
    glCtl.definirPinos({grupos:_ruasResumo.grupos,agrupar:st.level===2,fabrica:glModeloPino});
  }
  const nav=st.level+'|'+(st.level===2?st.group:st.city);
  if(entrou||nav!==_glNav){ _glNav=nav; glFit(); }
}
// chamada por render(): liga/desliga o modo e mantém os marcadores em dia com filtros e cadastro
function syncRuas(){
  const on=ruasAtivo();
  if(on&&st.level>=2&&GLST==='nao') glIniciar(); // pode virar 'falhou' na hora (sem WebGL2)
  const gl=on&&st.level>=2&&GLST!=='falhou';     // distrito/município: quem desenha é o MapLibre
  const usaGL=gl&&GLST==='ok', leafOn=on&&!gl;   // Estado, ou sem MapLibre: Leaflet com os tiles do OSM
  if(ruasBtn){
    ruasBtn.hidden=modoReplan();
    ruasBtn.classList.toggle('on',on); ruasBtn.setAttribute('aria-pressed',String(on));
    ruasBtn.querySelector('span').textContent=!on?'Ruas e rotas':(gl&&GLST==='carregando'?'Carregando mapa…':'Ocultar ruas e rotas');
  }
  document.body.classList.toggle('modo-ruas',on);
  document.body.classList.toggle('modo-gl',usaGL);
  document.body.dataset.ruasNivel=on?String(st.level):''; // o CSS esconde os rótulos só no município
  const mudou=leafOn!==_ruasOn; _ruasOn=leafOn;
  if(mudou&&leafOn) entraRuas();
  if(leafOn){
    if(st.level>=2){ desenhaMarcadoresRuas(); if(mudou&&st.level===3) fitRuas(); } // pinos com distrito ou município aberto
    else limpaMarcadoresRuas();
  }
  else if(mudou) saiRuas();
  glSync(usaGL);
}
// bloco do painel lateral (nível município com o modo ligado)
function ruasPainelHtml(){
  if(!ruasAtivo()||!_ruasResumo) return '';
  const {grupos,semLoc,invalidas}=_ruasResumo, distrito=st.level===2;
  const plot=grupos.reduce((s,g)=>s+g.obras.length,0);
  const leg=[['s-exec','Em execução'],['s-wait','Aguardando OS'],['s-stop','Paralisada'],['hist','Encerrada']]
    .map(([c,t])=>`<span class="ruas-leg-i"><i class="ruas-dot ${c}"></i>${t}</span>`).join('');
  const lista=(arr,rot)=>arr.length?`<div class="sec-h" style="margin-top:12px"><span>${rot}</span><span>${arr.length}</span></div>`
    +arr.slice(0,15).map(o=>`<button type="button" class="ruas-sem" data-loc-obra="${escHtml(String(o.id_obra))}"><b>${escHtml(o.codigo_obra||('#'+o.id_obra))}</b><span>${escHtml(o.objeto)}</span></button>`).join('')
    +(arr.length>15?`<div class="empty">+ ${arr.length-15} obras…</div>`:''):'';
  return `<div class="ruas-resumo"><div><b>${NUM.format(plot)}</b> no mapa · <b>${NUM.format(semLoc.length)}</b> sem localização${invalidas.length?` · <b>${NUM.format(invalidas.length)}</b> com coordenada que não confere`:''}</div>`
    +`<div class="ruas-leg">${leg}</div>`
    +(LOC_ERRO?`<div class="ruas-aviso">Não foi possível carregar as localizações agora; recarregue a página para tentar de novo.</div>`:'')
    +(distrito?`<div class="fc-hnote">Os pinos se agrupam conforme o zoom. Para cadastrar ou corrigir a localização de uma obra, abra o município dela.</div>`:'')
    +`</div>`
    +(distrito?'':lista(invalidas,'Coordenada não confere (não plotada)')+lista(semLoc,podeLocalizar()?'Sem localização — clique para cadastrar':'Sem localização'));
}
function obraPorIdObra(idObra){
  const m=DB.municipios[st.city]; if(!m) return null;
  return m.obras.find(o=>String(o.id_obra)===String(idObra))||null;
}
document.getElementById('body').addEventListener('click',e=>{
  const b=e.target.closest&&e.target.closest('[data-loc-obra]'); if(!b) return;
  const o=obraPorIdObra(b.dataset.locObra); if(o) abreLocalizacaoDaObra(o);
});

// ---- cartão "Localização da obra" na Ficha e diálogo do mapa ----
// O cartão mostra a localização atual e o botão "Cadastrar localização". O botão abre um diálogo com um mapa
// grande: o clique (ou o arrasto do marcador) preenche latitude/longitude, e "Cadastrar" grava. Digitar as
// coordenadas e usar a posição do aparelho são atalhos dentro do mesmo diálogo.
let _locMini=null; // {map,marker,sel,o} — o mapa do diálogo; vive só enquanto o diálogo existe
function destroyLocMini(){
  if(_locMini){ try{ _locMini.map.remove(); }catch(e){ /* já fora do DOM */ } _locMini=null; }
  const d=document.getElementById('locDlgBg'); if(d) d.remove();
}
function locDialogoAberto(){ return !!document.getElementById('locDlgBg'); }
function fechaLocDialogo(){ destroyLocMini(); }
function locResumoHtml(o){
  if(!o.loc) return '<div class="fc-hnote">Esta obra ainda não tem localização cadastrada.</div>';
  const s=locStatus(o), l=o.loc;
  const quem=l.por?` por ${escHtml(l.por)}`:'', quando=l.em?` em ${fmtDateTimeBR(l.em)}`:'';
  return `<div class="loc-coord"><b>${fmtCoord(l.lat)}, ${fmtCoord(l.lng)}</b>`
    +` <a class="loc-gm" href="https://www.google.com/maps?q=${l.lat},${l.lng}" target="_blank" rel="noopener">Abrir no Google Maps</a></div>`
    +`<div class="fc-hnote">Fonte: ${escHtml(LOC_FONTE_ROT[l.fonte]||l.fonte||'—')}${quem}${quando}</div>`
    +(s&&!s.ok?`<div class="loc-msg erro">Esta coordenada não confere e por isso não aparece no mapa: ${escHtml(s.motivo)}</div>`:'');
}
// botão "Rota", ao lado das abas da Ficha: abre o Google Maps com o destino já preenchido, a partir de onde
// a pessoa estiver. Só existe para obra com ponto válido (o mapa não calcula trajeto, o Google Maps calcula).
function locRotaHtml(o){
  const s=locStatus(o); if(!s||!s.ok) return '';
  return `<a class="mrota" href="https://www.google.com/maps/dir/?api=1&amp;destination=${o.loc.lat},${o.loc.lng}" target="_blank" rel="noopener"`
    +` title="Abrir a rota até a obra no Google Maps" aria-label="Rota até a obra (abre o Google Maps)">`
    +`<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 11l18-8-8 18-2-8z"/></svg>Rota</a>`;
}
function locIrmasSemPonto(o){
  return obrasDoContrato(o).filter(x=>x!==o&&x.munId===o.munId&&!x.loc);
}
function locCorpoHtml(o){
  // "Ver no mapa" só com ponto que confere (o mesmo critério do pino e do botão Rota)
  const s=locStatus(o);
  const ver=s&&s.ok?`<button type="button" class="loc-btn prim" id="locVer">Ver no mapa</button>`:'';
  let acoes;
  if(podeLocalizar()){
    const remover=o.loc&&PAPEIS_LOC_REMOVER.includes(USER_PAPEL);
    acoes=`<div class="loc-acoes">${ver}<button type="button" class="loc-btn${o.loc?'':' prim'}" id="locCadastrar">${o.loc?'Alterar localização':'Cadastrar localização'}</button>`
      +(remover?`<button type="button" class="loc-btn perigo" id="locRemover">Remover localização</button>`:'')+`</div>`;
  } else acoes=(ver?`<div class="loc-acoes">${ver}</div>`:'')
    +'<div class="fc-hnote">Você pode consultar a localização, mas não tem autorização para cadastrá-la. Peça ao administrador.</div>';
  return `<div id="locResumo">${locResumoHtml(o)}</div><div class="loc-msg" id="locCardMsg" role="status" aria-live="polite"></div>${acoes}`;
}
function buildLocCard(o){
  return fcSec('Localização da obra','local',`<div id="locCardCorpo">${locCorpoHtml(o)}</div>`);
}
function locMsg(txt,tipo){ // mensagem do diálogo
  const el=document.getElementById('locMsg'); if(!el) return;
  el.textContent=txt||''; el.className='loc-msg'+(tipo?' '+tipo:'');
}
function locCardMsg(txt,tipo){ // mensagem do cartão
  const el=document.getElementById('locCardMsg'); if(!el) return;
  el.textContent=txt||''; el.className='loc-msg'+(tipo?' '+tipo:'');
}
function iniciaLocMini(o){
  const el=document.getElementById('locMapa'); if(!el) return;
  if(_locMini){ try{ _locMini.map.remove(); }catch(e){ /* ignora */ } _locMini=null; }
  const m=L.map(el,{minZoom:6,maxZoom:19,zoomSnap:.5});
  m.attributionControl.setPrefix(false);
  novoTileOSM().addTo(m);
  const feat=GEO.features.find(f=>String(f.properties.id)===String(o.munId));
  let b=null;
  if(feat){
    const gj=L.geoJSON(feat,{interactive:false,style:{fill:false,color:TOKENS.ng,weight:2.2,opacity:.95,dashArray:'7 5'}}).addTo(m);
    b=gj.getBounds();
  }
  _locMini={map:m,marker:null,sel:null,o};
  if(o.loc&&locNoCE(o.loc.lat,o.loc.lng)){
    colocaMarcadorLoc(o.loc.lat,o.loc.lng); m.setView([o.loc.lat,o.loc.lng],16);
    const li=document.getElementById('locLat'), ln=document.getElementById('locLng');
    if(li&&ln){ li.value=fmtCoord(o.loc.lat); ln.value=fmtCoord(o.loc.lng); }
  }
  else if(b) m.fitBounds(b); else m.setView([-5.2,-39.3],7);
  m.on('click',e=>locDefine(e.latlng.lat,e.latlng.lng,'mapa'));
  setTimeout(()=>{ if(_locMini) _locMini.map.invalidateSize(); },0);
}
function colocaMarcadorLoc(lat,lng){
  const L_=_locMini; if(!L_) return;
  if(L_.marker){ L_.marker.setLatLng([lat,lng]); return; }
  const icon=ruasPinIcon('s-sel',1);
  L_.marker=L.marker([lat,lng],{icon,draggable:true,keyboard:false}).addTo(L_.map);
  L_.marker.on('dragend',()=>{ const p=L_.marker.getLatLng(); locDefine(p.lat,p.lng,'mapa'); });
}
// define o ponto escolhido (clique, arrasto, campos ou GPS): valida, move o marcador, preenche os campos
// e libera o "Cadastrar"
function locDefine(lat,lng,fonte,extra){
  if(!_locMini) return;
  const o=_locMini.o, v=locValidaPonto(o,lat,lng);
  _locMini.sel=v.ok?{lat,lng,fonte}:null;
  const li=document.getElementById('locLat'), ln=document.getElementById('locLng');
  if(li&&ln&&fonte!=='digitada'){ li.value=isFinite(lat)?fmtCoord(lat):''; ln.value=isFinite(lng)?fmtCoord(lng):''; }
  if(isFinite(lat)&&isFinite(lng)&&locNoCE(lat,lng)){
    colocaMarcadorLoc(lat,lng);
    if(fonte!=='mapa') _locMini.map.setView([lat,lng],Math.max(_locMini.map.getZoom(),16));
  }
  locMsg(v.ok?`${fmtCoord(lat)}, ${fmtCoord(lng)} — ${v.msg}${extra?' '+extra:''}`:v.msg,v.ok?'ok':'erro');
  const s=document.getElementById('locSalvar'); if(s){ s.disabled=!v.ok; s.textContent='Cadastrar'; }
}
function abreLocDialogo(o){
  destroyLocMini();
  const irmas=locIrmasSemPonto(o), n=irmas.length;
  const bg=document.createElement('div'); bg.className='ele-dialog-bg'; bg.id='locDlgBg';
  bg.innerHTML=`<div class="ele-dialog loc-dlg" role="dialog" aria-modal="true" aria-label="Localizar a obra no mapa" tabindex="-1">`
    +`<div class="ele-dialog-head"><span>${o.loc?'Alterar a localização':'Cadastrar a localização'} · ${escHtml(o.codigo_obra||('#'+o.id_obra))}</span>`
    +`<button type="button" class="ele-dialog-x" id="locDlgX" aria-label="Fechar">&times;</button></div>`
    +`<div class="fc-hnote loc-dica">Clique no mapa onde fica a obra. Arraste o marcador para ajustar e aproxime o zoom para achar a rua.</div>`
    +`<div class="loc-mapa" id="locMapa"></div>`
    +`<div class="loc-campos"><label>Latitude<input id="locLat" type="text" inputmode="decimal" autocomplete="off" placeholder="-3.731900"></label>`
    +`<label>Longitude<input id="locLng" type="text" inputmode="decimal" autocomplete="off" placeholder="-38.526700"></label>`
    +`<button type="button" class="loc-btn" id="locGps">Usar minha posição</button></div>`
    +`<div class="fc-hnote" id="locGpsInfo">Você também pode digitar ou colar as coordenadas (como o Google Maps copia, ou em graus, minutos e segundos).</div>`
    +`<div class="loc-msg" id="locMsg" role="status" aria-live="polite"></div>`
    +(n?`<label class="loc-chk"><input type="checkbox" id="locIrmas"> Usar este mesmo ponto ${n===1?'na outra obra':`nas outras ${n} obras`} deste contrato em ${escHtml(o.municipioTxt||'')} que ainda não ${n===1?'tem':'têm'} localização</label>`:'')
    +`<div class="loc-acoes"><button type="button" class="loc-btn prim" id="locSalvar" disabled>Cadastrar</button>`
    +`<button type="button" class="loc-btn" id="locCancelar">Cancelar</button></div></div>`;
  document.getElementById('modal').appendChild(bg);
  const $=id=>document.getElementById(id);
  bg.addEventListener('click',e=>{ if(e.target===bg) fechaLocDialogo(); });
  $('locDlgX').onclick=fechaLocDialogo; $('locCancelar').onclick=fechaLocDialogo;
  const doCampos=()=>{
    const li=$('locLat'), ln=$('locLng'); if(!_locMini) return;
    const p=!ln.value.trim()?parseCoordTexto(li.value):null; // "lat, lng" colado de uma vez no primeiro campo
    if(p){ li.value=fmtCoord(p.lat); ln.value=fmtCoord(p.lng); locDefine(p.lat,p.lng,'digitada'); return; }
    if(!li.value.trim()||!ln.value.trim()){ _locMini.sel=null; $('locSalvar').disabled=true; locMsg('Clique no mapa ou informe latitude e longitude.',''); return; }
    locDefine(Number(li.value.trim().replace(',','.')),Number(ln.value.trim().replace(',','.')),'digitada');
  };
  for(const id of ['locLat','locLng']){ $(id).onchange=doCampos; $(id).onkeydown=e=>{ if(e.key==='Enter'){ e.preventDefault(); doCampos(); } }; }
  $('locGps').onclick=()=>{
    const info=$('locGpsInfo');
    if(!navigator.geolocation){ info.textContent='Este navegador não oferece localização.'; return; }
    info.textContent='Obtendo a posição…';
    navigator.geolocation.getCurrentPosition(pos=>{
      if(!_locMini) return;
      const prec=Math.round(pos.coords.accuracy||0);
      info.textContent=`Posição obtida (precisão de cerca de ${NUM.format(prec)} m).`;
      locDefine(pos.coords.latitude,pos.coords.longitude,'gps',prec>100?'Precisão baixa: confira o marcador antes de cadastrar.':'');
    },err=>{
      info.textContent=err.code===1?'Acesso à localização negado. Autorize no navegador ou clique no mapa.':'Não foi possível obter a posição agora. Clique no mapa.';
    },{enableHighAccuracy:true,timeout:15000,maximumAge:0});
  };
  $('locSalvar').onclick=()=>salvaLocalizacao(o);
  iniciaLocMini(o);
  bg.querySelector('.loc-dlg').focus();
}
// "Ver no mapa" (cartão da Ficha): mapa de ruas só de leitura sobre a própria Ficha, no lugar de levar ao mapa
// principal — o botão "Localizar no mapa" do cabeçalho saiu em 05/10/2026 justamente por perder o caminho de volta.
// Reaproveita o diálogo e o `_locMini` do cadastro, então Esc, clique fora e fechar a Ficha já o desmontam.
function abreVerNoMapa(o){
  const s=locStatus(o); if(!s||!s.ok) return;
  destroyLocMini();
  const cod=escHtml(o.codigo_obra||('#'+o.id_obra));
  const bg=document.createElement('div'); bg.className='ele-dialog-bg'; bg.id='locDlgBg';
  bg.innerHTML=`<div class="ele-dialog loc-dlg loc-ver" role="dialog" aria-modal="true" aria-label="Localização da obra no mapa" tabindex="-1">`
    +`<div class="ele-dialog-head"><span>Localização · ${cod}</span>`
    +`<button type="button" class="ele-dialog-x" id="locDlgX" aria-label="Fechar">&times;</button></div>`
    +`<div class="loc-mapa" id="locMapa"></div>`
    +locResumoHtml(o)
    +`<div class="loc-acoes">${locRotaHtml(o).replace('class="mrota"','class="loc-btn prim loc-rota"')}`
    +`<button type="button" class="loc-btn" id="locCancelar">Fechar</button></div></div>`;
  document.getElementById('modal').appendChild(bg);
  bg.addEventListener('click',e=>{ if(e.target===bg) fechaLocDialogo(); });
  document.getElementById('locDlgX').onclick=fechaLocDialogo; document.getElementById('locCancelar').onclick=fechaLocDialogo;
  const el=document.getElementById('locMapa');
  const m=L.map(el,{minZoom:6,maxZoom:19,zoomSnap:.5});
  m.attributionControl.setPrefix(false);
  novoTileOSM().addTo(m);
  const feat=GEO.features.find(f=>String(f.properties.id)===String(o.munId));
  if(feat) L.geoJSON(feat,{interactive:false,style:{fill:false,color:TOKENS.ng,weight:2.2,opacity:.95,dashArray:'7 5'}}).addTo(m);
  const cls=ruasClasseGrupo({obras:[o]});
  const icon=ruasPinIcon(cls,1);
  const mk=L.marker([o.loc.lat,o.loc.lng],{icon,keyboard:false,interactive:false}).addTo(m);
  m.setView([o.loc.lat,o.loc.lng],16);
  _locMini={map:m,marker:mk,sel:null,o};
  setTimeout(()=>{ if(_locMini) _locMini.map.invalidateSize(); },0);
  bg.querySelector('.loc-dlg').focus();
}
function wireLocalizacao(o){
  const $=id=>document.getElementById(id);
  const ver=$('locVer'); if(ver) ver.onclick=()=>abreVerNoMapa(o);
  const cad=$('locCadastrar'); if(cad) cad.onclick=()=>abreLocDialogo(o);
  const rm=$('locRemover'); if(rm) rm.onclick=()=>removeLocalizacao(o,rm);
}
// "Sem localização — clique para cadastrar" (painel): abre a Ficha e já leva ao mapa de cadastro
function abreLocalizacaoDaObra(o){
  openModal(o);
  const b=document.getElementById('locCadastrar'); if(b) b.click();
}
function aplicaLocNaObra(x,r){
  const loc={lat:Number(r.latitude),lng:Number(r.longitude),fonte:r.fonte||'',por:r.atualizado_por||'',em:r.atualizado_em||''};
  LOCS.set(r.id_obra,loc); x.loc=loc; x._locSt=undefined;
}
function locAtualizaTela(o,msg,tipo){
  const c=document.getElementById('locCardCorpo'); if(c){ c.innerHTML=locCorpoHtml(o); wireLocalizacao(o); }
  const rp=document.getElementById('locRotaSlot'); if(rp) rp.innerHTML=locRotaHtml(o);
  if(msg) locCardMsg(msg,tipo);
  _ruasSig=''; _glSig=''; if(ruasAtivo()) render(); // marcadores e contagens do painel
}
async function salvaLocalizacao(o){
  const s=_locMini&&_locMini.sel; if(!s) return;
  const btn=document.getElementById('locSalvar'); btn.disabled=true; btn.textContent='Cadastrando…';
  const alvo=[o];
  const chk=document.getElementById('locIrmas'); if(chk&&chk.checked) alvo.push(...locIrmasSemPonto(o));
  const rows=alvo.map(x=>({id_obra:x.id_obra,latitude:+s.lat.toFixed(7),longitude:+s.lng.toFixed(7),fonte:s.fonte}));
  try{
    await tokenVigente();
    const {data,error}=await window.sbClient.from(SB_LOCAL).upsert(rows,{onConflict:'id_obra'}).select(LOC_COLS);
    if(error) throw error;
    // RLS que recusa a escrita não dá erro: devolve menos linhas (ou nenhuma)
    if(!data||data.length<rows.length) throw new Error('o banco não gravou todas as linhas (permissão?)');
    for(const r of data){ const x=alvo.find(a=>a.id_obra===r.id_obra); if(x) aplicaLocNaObra(x,r); }
    fechaLocDialogo();
    locAtualizaTela(o,`Localização cadastrada${alvo.length>1?` em ${alvo.length} obras`:''}.`,'ok');
  }catch(e){
    console.error('Falha ao cadastrar a localização:',e);
    locMsg('Não foi possível cadastrar: '+(e&&e.message||e),'erro');
    btn.disabled=false; btn.textContent='Cadastrar';
  }
}
async function removeLocalizacao(o,btn){
  if(btn.dataset.armado!=='1'){ // duas etapas no lugar de confirm(): clicar de novo em 4 s confirma
    btn.dataset.armado='1'; btn.textContent='Clique de novo para remover';
    setTimeout(()=>{ if(btn.isConnected){ btn.dataset.armado=''; btn.textContent='Remover localização'; } },4000); return;
  }
  btn.disabled=true;
  try{
    await tokenVigente();
    const {data,error}=await window.sbClient.from(SB_LOCAL).delete().eq('id_obra',o.id_obra).select('id_obra');
    if(error) throw error;
    if(!data||!data.length) throw new Error('o banco não removeu a localização (permissão?)');
    LOCS.delete(o.id_obra); o.loc=null; o._locSt=undefined;
    locAtualizaTela(o,'Localização removida.','ok');
  }catch(e){
    console.error('Falha ao remover a localização:',e);
    locCardMsg('Não foi possível remover: '+(e&&e.message||e),'erro');
    btn.disabled=false; btn.dataset.armado=''; btn.textContent='Remover localização';
  }
}

// ---- modal com os dados do contrato ----
function fmtContratoExt(v){
  if(v===null||v===undefined||v==='') return '—';
  const s=String(v).trim();
  if(/\d\/\d{4}/.test(s)) return escHtml(s);
  const d=s.replace(/\D/g,'');
  if(d.length>4) return `${d.slice(0,-4)}/${d.slice(-4)}`;
  return escHtml(s);
}
function fmtDateBR(v){
  if(!v) return '—';
  const s=String(v);
  const m=s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if(m) return `${m[3]}/${m[2]}/${m[1]}`;
  const d=new Date(s); if(!isNaN(d)) return d.toLocaleDateString('pt-BR');
  return escHtml(s);
}
// Achado do usuário, 2026-09-22: a versão anterior extraía os dígitos do texto na marra
// (regex, sem `Date`), então um `timestamptz` devolvido em UTC pelo PostgREST (é o padrão
// — `ultima_atualizacao`/`atualizado_em` são `timestamptz`, que o PostgREST sempre
// serializa com offset UTC explícito, `Z` ou `+00:00`, não importa se a coluna foi
// gravada via `.toISOString()` do JS deste repo — caso de `processos.ultima_atualizacao`
// — ou por um sync externo, como `contratos_edificacao.atualizado_em`, escrito pelo
// script Python `sigsop_contratos.py`) aparecia com a HORA de UTC rotulada como se já
// fosse horário do Ceará — 3h adiantado (sem horário de verão no Brasil desde 2019, a
// diferença é sempre exata).
// Passou despercebido porque as datas mostradas (contrato atualizado há dias/semanas) não
// deixavam o desvio óbvio; ficou claro só quando "Base atualizada em" (achado do painel
// de fiscais) passou a mostrar um horário de HOJE, à frente do relógio de quem via a tela.
// Fix: `Date` de verdade + `timeZone:'America/Fortaleza'` explícito — corrige também o
// "Atualizado em" da ficha de obra (mesma função, mesmo bug).
function fmtDateTimeBR(v){
  if(!v) return '—';
  const d=new Date(v);
  if(isNaN(d)) return escHtml(String(v));
  const data=d.toLocaleDateString('pt-BR',{timeZone:'America/Fortaleza'});
  const hora=d.toLocaleTimeString('pt-BR',{timeZone:'America/Fortaleza',hour:'2-digit',minute:'2-digit'});
  return `${data} ${hora}`;
}
function fmtVal(v){ return (v===null||v===undefined||v==='') ? '—' : escHtml(String(v)); }
function fmtCNPJ(v){
  if(v===null||v===undefined||v==='') return '—';
  const d=String(v).replace(/\D/g,'');
  if(d.length!==14) return escHtml(String(v));
  return `${d.slice(0,2)}.${d.slice(2,5)}.${d.slice(5,8)}/${d.slice(8,12)}-${d.slice(12,14)}`;
}
function mSection(title,fields){
  return `<div class="msec">${title}</div><div class="mgrid">`
    +fields.map(([l,d,extra])=>`<div><div class="l">${l}</div><div class="d">${d}${extra||''}</div></div>`).join('')
    +`</div>`;
}
// ---- gráficos legados do modal ----
// donutGauge / pieLegend / divergingBars / timelineGauge NÃO são mais chamados pelo
// modal desde a Etapa B (o modelo do usuário usa tabelas e barras próprias). Ficam
// no arquivo por decisão de escopo (spec §3.1) — remoção seria mudança fora do que
// a Etapa B autoriza. `prazoCalc` (usado por todos) segue vivo e compartilhado.
// anel/gauge de 1 valor (0-100%).
function donutGauge(pct,color,size){
  size=size||110;
  const stroke=Math.round(size*0.13), r=(size-stroke)/2, c=2*Math.PI*r;
  const p=Math.max(0,Math.min(100,pct)), dash=c*p/100;
  return `<svg viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" role="img" aria-label="${p.toFixed(1)}% medido">
    <circle class="donut-track" cx="${size/2}" cy="${size/2}" r="${r}" fill="none" stroke-width="${stroke}"/>
    <circle cx="${size/2}" cy="${size/2}" r="${r}" fill="none" stroke="${color}" stroke-width="${stroke}" stroke-linecap="round"
      stroke-dasharray="${dash.toFixed(2)} ${(c-dash).toFixed(2)}" transform="rotate(-90 ${size/2} ${size/2})"/>
  </svg>`;
}
// legenda em lista (dot + rótulo + valor) compartilhada pelas duas fábricas de gráfico
// acima — "neutral" usa a cor de "trilho" do CSS em vez de uma cor de dado (evita
// hardcode de cor aqui pra algo que não representa categoria nenhuma, só o restante).
function pieLegend(items){
  return `<div class="pie-leg">${items.map(s=>
    `<div class="pie-item"><span class="pie-dot${s.neutral?' neutral':''}"${s.neutral?'':` style="background:${s.color}"`}></span>`
    +`<span class="pie-l">${escHtml(s.label)}</span><span class="pie-v">${s.pctLabel}</span></div>`).join('')}</div>`;
}
// barras DIVERGENTES (eixo zero ao centro) pra Acréscimo/Supressão/Repercussão — o
// gráfico certo pra esse dado específico: Acréscimo é sempre ganho (positivo, cresce
// pra direita), Supressão é sempre perda conceitual mesmo guardada como número
// positivo na base (por isso entra com sinal invertido aqui, cresce pra esquerda), e
// Repercussão é a diferença líquida das duas (valor_aprovado−valor_supressao) — pode
// dar positiva OU negativa de verdade, então precisa de um eixo que aceite os dois
// lados. Uma pizza não serve (fatia negativa não existe — foi o motivo da 1ª versão
// desta função ter tirado a Repercussão da pizza); barras na mesma direção também não
// (não mostram que Supressão é uma redução, nem pra que lado a Repercussão pende).
// Cada barra escala em relação ao maior |percentual| dos três — o rótulo ao lado
// sempre mostra o percentual real (sobre o valor original), a barra só dá a
// comparação visual entre os três.
function divergingBars(rows){
  const maxAbs=Math.max(.1,...rows.map(r=>Math.abs(r.pct)));
  return `<div class="divbars">${rows.map(r=>{
    const w=Math.abs(r.pct)/maxAbs*48; // até 48% de cada lado do centro, deixa folga da borda
    const left=r.pct<0 ? (50-w) : 50;
    return `<div class="divbar-row"><div class="divbar-h"><span class="divbar-l">${escHtml(r.label)}</span><span class="divbar-v" style="color:${r.color}">${r.valLabel}</span></div>
      <div class="divbar-track"><i class="divbar-mid"></i><i class="divbar-fill" style="left:${left.toFixed(2)}%;width:${w.toFixed(2)}%;background:${r.color}"></i></div></div>`;
  }).join('')}</div>`;
}
function parseISODate(s){
  const m=s&&String(s).match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? new Date(Date.UTC(+m[1],+m[2]-1,+m[3])) : null;
}
// linha de prazo: início → fim + quanto já passou (barra) + dias restantes/vencidos.
// Usa as datas JÁ vigentes do contrato (data_inicio_real/data_fim_previsto/
// data_fim_vigencia_contrato) — esses campos vêm de contratos_edificacao e já refletem
// qualquer aditivo de prazo aprovado até hoje, então não precisa somar dias de aditivo
// em aditivo pra saber "o prazo atual": a base já faz essa conta.
// núcleo do cálculo de prazo — MESMA fórmula de sempre, extraída para ser
// compartilhada entre a linha visual (timelineGauge, aba Aditivos) e os blocos
// Prazo/Execução da aba Resumo (Etapa B). Devolve null quando faltam datas.
function prazoCalc(startStr,endStr){
  const start=parseISODate(startStr), end=parseISODate(endStr);
  if(!start||!end) return null;
  const [ty,tm,td]=hojeISOLocal().split('-').map(Number), today=new Date(Date.UTC(ty,tm-1,td));
  const totalDays=Math.round((end-start)/86400000);
  const remainingDays=Math.round((end-today)/86400000);
  const pct=totalDays>0?Math.max(0,Math.min(100,(totalDays-remainingDays)/totalDays*100)):100;
  const overdue=remainingDays<0;
  const daysTxt=overdue?`Vencido há ${NUM.format(Math.abs(remainingDays))} dia${Math.abs(remainingDays)===1?'':'s'}`
    :`${NUM.format(remainingDays)} dia${remainingDays===1?'':'s'} restante${remainingDays===1?'':'s'}`;
  const color=overdue?TOKENS.statusStop:(remainingDays<=30?TOKENS.amber:TOKENS.ng);
  return {totalDays,remainingDays,pct,overdue,daysTxt,color};
}
// cor de TEXTO por estado (Etapa B / Bloco 7 — acessibilidade). A cor "cheia" de
// vermelho/âmbar/verde de TOKENS serve para preenchimentos (barras, pontos), mas em
// TEXTO pequeno sobre fundo claro ela não alcança WCAG AA — aqui mapeamos para as
// variantes de texto do tema (--status-stop-text / --amber-text / --ng-light), que
// o CSS já define escuras o suficiente no tema claro. Preenchimentos continuam com
// a cor cheia (TOKENS.*), inalterados.
function statusTextColor(c){
  if(c===TOKENS.statusStop) return 'var(--status-stop-text)';
  if(c===TOKENS.statusWait || c===TOKENS.amber) return 'var(--amber-text)';
  if(c===TOKENS.ng) return 'var(--ng-light)';
  return c;
}
function timelineGauge(label,startStr,endStr){
  const c=prazoCalc(startStr,endStr);
  if(!c) return `<div class="tl-row"><div class="tl-h"><span class="tl-l">${escHtml(label)}</span><span class="tl-days">—</span></div><div class="empty" style="padding:2px 0">Datas insuficientes pra calcular o prazo.</div></div>`;
  return `<div class="tl-row">
    <div class="tl-h"><span class="tl-l">${escHtml(label)}</span><span class="tl-days" style="color:${c.color}">${c.daysTxt}</span></div>
    <div class="tl-track"><i style="width:${c.pct.toFixed(1)}%;background:${c.color}"></i></div>
    <div class="tl-dates"><span>${fmtDateBR(startStr)}</span><span>${fmtDateBR(endStr)}</span></div>
  </div>`;
}
// card de indicador do modal (rótulo + valor) — .mkpi/.mkpis ainda estilizados no
// CSS; helper mantido para reuso futuro (nenhum pane o chama após a Etapa B).
function mkpi(label,valHtml){ return `<div class="mkpi"><div class="l">${label}</div><div class="v">${valHtml}</div></div>`; }
// botão discreto que recolhe/expande a lista de cards de um dos dois grupos de
// aditivo (valor/prazo) — o resumo (barras/timeline) fica sempre visível, só o
// detalhe por aditivo (mais verboso, cresce com o nº de aditivos) começa recolhido.
// Mesmo padrão de toggle já usado no botão "Comissão completa" de Dados Gerais.
function adToggle(targetId,n,kindLabel){
  return `<button type="button" class="adToggle" data-target="${targetId}" aria-expanded="false" aria-controls="${targetId}">
    <span>Ver ${n} aditivo${n===1?'':'s'} ${kindLabel}</span> <span class="adToggle-car">▾</span></button>`;
}
// cabeçalho do card de aditivo. Hoje só a lista "Outros aditivos" (buildAdValorPane)
// usa isto — valor e prazo têm tabelas próprias (.adv-*/.adp-*).
function adRowHeader(a){
  const obs=adObs(a);
  return `<div class="adrow-h"><span class="adnum">Aditivo ${fmtVal(a.nr_aditivo)}</span><span class="chip">${fmtVal(a.tipo_aditivo)}</span><span class="addate">${fmtDateBR(adPubDate(a))}</span></div>
    <div class="adproto">Processo ${fmtVal(a.nr_protocolo)}</div>${obs?`<div class="adobs">${escHtml(obs)}</div>`:''}`;
}
// Etapa B / Bloco 1 — a antiga aba única "Aditivos" foi dividida em duas:
// "Aditivos de valor" e "Aditivos de prazo". adCompute() é o prelúdio comum
// (as 3 sublistas), pra não duplicar a filtragem entre os dois panes.
function adCompute(o,raw){
  const list=(o.aditivos||[]);
  // aditivos_contrato é NÍVEL CONTRATO (não separa por obra) — as abas de aditivo
  // trabalham com o valor original DO CONTRATO, não o da obra.
  const orig=num(o.valorOriginalContrato)||num(raw.valor_original);
  const hasValor=a=>!!(num(a.valor_aprovado)||num(a.valor_supressao)||num(a.valor_repercussao));
  const hasPrazo=a=>!!(num(a.execucao_aprovado)||num(a.prazo_aprovado));
  return {
    orig,
    valorList:list.filter(a=>hasValor(a)&&!ehAditivoReajuste(a)),
    reajList:list.filter(a=>hasValor(a)&&ehAditivoReajuste(a)),
    prazoList:list.filter(hasPrazo),
    outrosList:list.filter(a=>!hasValor(a)&&!hasPrazo(a)),
  };
}
// Aditivos de valor: UMA tabela (um aditivo por linha, total no pé) e uma frase sobre o limite do
// art. 125. Sem faixa de cartões nem barras — valor original, aditivo e atual já estão em "Valores"
// na ficha. Mesmo desenho das tabelas de Medições/Comissão (.fc-tab/.fc-tg/.fc-tr). As Σ
// acréscimo/supressão/repercussão são as mesmas de antes; o limite é Σ acréscimo ÷ valor_original
// contra a constante legal de 25% (não é dado novo).
function buildAdValorPane(o,raw){
  const {valorList,reajList,outrosList,orig}=adCompute(o,raw);
  if(!valorList.length && !reajList.length && !outrosList.length)
    return `<div class="msec">Aditivos de valor</div><div class="empty">Nenhum aditivo de valor registrado para este contrato.</div>`;

  const pctS=v=>orig?fmtPct1(v/orig*100)+'%':'—';
  // aditivos_contrato não separa por obra: nos contratos multi-obra estes números
  // são do CONTRATO INTEIRO (todas as obras).
  let out=advScopeNote(o,'Aditivos do contrato — abrangem todas as obras deste contrato (a base não os separa por obra).');

  if(valorList.length){
    const acres =valorList.reduce((s,a)=>s+num(a.valor_aprovado),0);
    const supr  =valorList.reduce((s,a)=>s+num(a.valor_supressao),0);
    const reperc=valorList.reduce((s,a)=>s+num(a.valor_repercussao),0);

    // valor em reais + % sobre o original logo abaixo; só o negativo ganha cor
    const vc=(n,tipo)=>{
      if(!n) return '<div class="r fc-zero">—</div>';
      const neg=tipo==='s'||n<0;
      const val=tipo==='s'?'−'+BRL2.format(Math.abs(n)):tipo==='r'?signedBRL(n):BRL2.format(n);
      return `<div class="r"><span${neg?' class="fc-neg"':''}>${val}</span><span class="fc-pc">${neg?'−':'+'}${pctS(Math.abs(n))}</span></div>`;
    };
    const trows=valorList.map(a=>`<div class="fc-tr">
        <div class="fc-num">${fmtVal(a.nr_aditivo)}</div>
        <div class="fc-n">${fmtVal(a.nr_protocolo)}</div>
        <div class="fc-n">${fmtDateBR(adPubDate(a))}</div>
        ${vc(num(a.valor_aprovado),'a')}${vc(num(a.valor_supressao),'s')}${vc(num(a.valor_repercussao),'r')}
        ${adObsRow(a,'fc')}</div>`).join('');
    const total=valorList.length>1
      ? `<div class="fc-tr t"><div class="fc-tl">Total dos ${NUM.format(valorList.length)} aditivos</div>${vc(acres,'a')}${vc(supr,'s')}${vc(reperc,'r')}</div>`
      : '';

    const pctA=orig?acres/orig*100:0;
    const lc=pctA>=25?TOKENS.statusStop:pctA>=20?TOKENS.amber:null;
    const lTxt=pctA>=25
      ? 'Limite atingido: novo acréscimo depende de justificativa e enquadramento legal.'
      : `Margem restante de ${fmtPct1(25-pctA)}%.`;
    const limite=`<p class="fc-lim"${lc?` style="color:${statusTextColor(lc)}"`:''}>Os acréscimos somam ${fmtPct1(pctA)}% do valor original; o limite legal é 25% (art. 125 da Lei 14.133/2021). ${lTxt}</p>`;

    out+=`<h4 class="fc-sh">Aditivos de valor</h4><div class="fc-hnote">Percentuais sobre o valor original do contrato.</div>
      <div class="fc-tab"><div class="fc-tg fc-adv">
        <div class="fc-tr h"><div>Nº</div><div>Processo (NUP)</div><div>Publicação</div><div class="r">Acréscimo</div><div class="r">Supressão</div><div class="r">Repercussão</div></div>
        ${trows}${total}
      </div></div>${limite}`;
  }

  // Reajustes formalizados por termo aditivo: tabela própria, sem acréscimo/supressão nem limite de 25%.
  if(reajList.length){
    const tot=reajList.reduce((s,a)=>s+(num(a.valor_repercussao)||num(a.valor_aprovado)),0);
    const rrows=reajList.map(a=>{
      const v=num(a.valor_repercussao)||num(a.valor_aprovado);
      return `<div class="fc-tr">
        <div class="fc-num">${fmtVal(a.nr_aditivo)}</div>
        <div class="fc-n">${fmtVal(a.nr_protocolo)}</div>
        <div class="fc-n">${fmtDateBR(adPubDate(a))}</div>
        <div>${fmtVal(a.tipo_aditivo)}</div>
        <div class="r"><span>${signedBRL(v)}</span><span class="fc-pc">${v<0?'−':'+'}${pctS(Math.abs(v))}</span></div>
        ${adObsRow(a,'fc')}</div>`;
    }).join('');
    const rtot=reajList.length>1?`<div class="fc-tr t"><div class="fc-tl">Total dos ${NUM.format(reajList.length)} reajustes</div><div class="r"><span>${signedBRL(tot)}</span></div></div>`:'';
    out+=`<h4 class="fc-sh">Reajustes formalizados por aditivo</h4><div class="fc-hnote">Realinhamento de preço não é acréscimo: não entra no limite de 25% e aparece em "Total realinhado" (ou "Reajuste") nos Valores da obra.</div>
      <div class="fc-tab"><div class="fc-tg fc-adr">
        <div class="fc-tr h"><div>Nº</div><div>Processo (NUP)</div><div>Publicação</div><div>Tipo</div><div class="r">Valor</div></div>
        ${rrows}${rtot}
      </div></div>`;
  }

  if(outrosList.length){
    const rows=outrosList.map(a=>`<div class="adrow">${adRowHeader(a)}</div>`).join('');
    out+=`<div class="msec">Outros aditivos (${outrosList.length})</div><div class="adlist">${rows}</div>`;
  }
  return out;
}
// Aditivos de prazo: um bloco por prazo (execução / vigência), cada um um livro-caixa em dias —
// prazo original, uma linha por prorrogação (em ordem cronológica) e o prazo vigente no pé; a coluna
// "Prazo acumulado" fecha com o vigente. "Original" = coluna autoritativa do contrato (prazo_execucao /
// prazo_vigencia_contrato — 100% preenchidas na base); "Prorrogado" = Σ dos dias dos aditivos de
// prazo (auditável linha a linha); "Vigente" = Original + Prorrogado (prazo CONTRATUAL, não o span de
// datas, que absorve as paralisações). Data-limite e dias restantes já aparecem em "Prazos" e em
// "Dados do contrato", por isso não se repetem aqui.
function buildAdPrazoPane(o,raw){
  const {prazoList}=adCompute(o,raw);
  const dd=n=>{ const r=Math.round(n); return NUM.format(r)+' dia'+(Math.abs(r)===1?'':'s'); };
  const sgn=d=>d<0?'−':'+';
  const block=(titulo,sub,aditField,origField,vazioLabel)=>{
    // `prazoList` vem da publicação mais recente para a mais antiga; o acumulado só faz sentido somado
    // em ordem CRONOLÓGICA, então a tabela é invertida.
    const lista=prazoList.filter(a=>num(a[aditField])).reverse();
    const prorrog=lista.reduce((s,a)=>s+num(a[aditField]),0);
    const original=num(raw[origField]);
    const vigente=original+prorrog;
    // sem prazo original na base (coluna vazia) não há % a calcular: antes a base virava o vigente,
    // o bloco saía em 100% e a tela afirmava que "as prorrogações dobraram o prazo" — falso.
    const semOrig=!(original>0);
    const base=semOrig?0:original;
    const pctBlock=base>0?prorrog/base*100:0;
    const cor=pctBlock>=100?TOKENS.statusStop:(pctBlock>=50?TOKENS.amber:null);
    const pc=d=>base>0?`<span class="fc-pc">${sgn(d)}${fmtPct1(Math.abs(d)/base*100)}%</span>`:'';
    let acc=original;
    const trows=lista.map(a=>{
      const d=num(a[aditField]); acc+=d;
      return `<div class="fc-tr">
        <div class="fc-num">${fmtVal(a.nr_aditivo)}</div>
        <div class="fc-n">${fmtVal(a.nr_protocolo)}</div>
        <div class="fc-n">${fmtDateBR(adPubDate(a))}</div>
        <div class="r">${sgn(d)}${dd(Math.abs(d))}${pc(d)}</div>
        <div class="r fc-b">${dd(acc)}</div>
        ${adObsRow(a,'fc')}</div>`;
    }).join('');
    const txt=semOrig
      ? 'Prazo original não informado na base.'
      : pctBlock>=100
        ? 'As prorrogações já dobraram o prazo originalmente contratado.'
        : `As prorrogações somam ${fmtPct1(pctBlock)}% do prazo original.`;
    const corpo=lista.length
      ? `<div class="fc-tab"><div class="fc-tg fc-adp">
          <div class="fc-tr h"><div>Nº</div><div>Processo (NUP)</div><div>Publicação</div><div class="r">Prorrogação</div><div class="r">Prazo acumulado</div></div>
          <div class="fc-tr"><div class="fc-tl">Prazo original</div><div></div><div class="r fc-b">${semOrig?'—':dd(original)}</div></div>
          ${trows}
          ${lista.length>1?`<div class="fc-tr t"><div class="fc-tl">Prazo vigente</div><div class="r">${sgn(prorrog)}${dd(Math.abs(prorrog))}${pc(prorrog)}</div><div class="r">${dd(vigente)}</div></div>`:''}
        </div></div>
        <p class="fc-lim"${cor?` style="color:${statusTextColor(cor)}"`:''}>${txt}</p>`
      : `<div class="empty">${vazioLabel}</div>`;
    return `<div class="fc-adblk"><h4 class="fc-sh">${titulo}</h4><div class="fc-hnote">${sub}</div>${corpo}</div>`;
  };
  // o prazo contratual original (prazo_execucao/prazo_vigencia_contrato) aparece mesmo sem aditivos
  // (obra "Aguardando OS") — não esconder só porque não há o que listar.
  if(!prazoList.length && !(num(raw.prazo_execucao)>0) && !(num(raw.prazo_vigencia_contrato)>0))
    return `<div class="msec">Aditivos de prazo</div><div class="empty">Nenhum aditivo de prazo registrado para este contrato.</div>`;
  // "Original" (prazo_execucao/prazo_vigencia_contrato) é por OBRA; as prorrogações
  // (aditivos_contrato) são do CONTRATO. Nos contratos multi-obra os dois níveis
  // aparecem juntos — aviso explícito.
  return advScopeNote(o,'Original é o prazo desta obra; as prorrogações vêm dos aditivos do contrato (a base não os separa por obra).')
    +block('Prazo de execução','Período para conclusão física da obra','execucao_aprovado','prazo_execucao','Nenhum aditivo de prazo de execução registrado.')
    +block('Prazo de vigência','Período de validade jurídica do contrato','prazo_aprovado','prazo_vigencia_contrato','Nenhum aditivo de prazo de vigência registrado.');
}
// ---- Aba "Resumo" (dashboard executivo — Etapa B, revisado a partir de modelo do
// usuário). Só leitura; valores de UMA obra já carregada. Os percentuais são razão de
// valores que já existem; a curva plota o `total` LÍQUIDO ACUMULADO no cliente (a base
// entrega por período, já com glosas descontadas) ÷ valor da obra. Ícones = SVG inline. ----
const RS_ICO={
  obj:'<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 21h18M6 21V7l6-4 6 4v14M10 21v-4h4v4"/><path d="M9 10h.01M15 10h.01M9 13.5h.01M15 13.5h.01"/></svg>',
  pin:'<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 21s7-7.16 7-12A7 7 0 0 0 5 9c0 4.84 7 12 7 12z"/><circle cx="12" cy="9" r="2.4"/></svg>',
  dist:'<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 21V8l5-3 5 3v13M14 21V11l6-3v10M3 21h18M8 10v.01M8 13v.01"/></svg>',
  pessoa:'<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8" r="3.5"/><path d="M5.5 20a6.5 6.5 0 0 1 13 0"/></svg>',
  banco:'<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 10 12 4l9 6M5 10v9M19 10v9M9 10v9M15 10v9M3 20h18"/></svg>',
  valor:'<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="7" width="18" height="10" rx="2"/><circle cx="12" cy="12" r="2.6"/></svg>',
  comissao:'<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="8" r="3"/><path d="M3 20a6 6 0 0 1 12 0"/><path d="M16 6.6a3 3 0 0 1 0 5.6M21 20a6 6 0 0 0-4-5.6"/></svg>',
  clock:'<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',
  chart:'<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 4v16h16M8 14l3-3 3 2 4-5"/></svg>',
  voltar:'<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M19 12H5M12 19l-7-7 7-7"/></svg>',
  lixeira:'<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M9 7V4h6v3M6 7l1 13a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-13"/><path d="M10 11v6M14 11v6"/></svg>',
  baixar:'<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v11"/><path d="M7.5 10.5 12 15l4.5-4.5"/><path d="M5 20h14"/></svg>',
  info:'<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 11v5.5"/><circle cx="12" cy="7.6" r=".9" fill="currentColor" stroke="none"/></svg>',
  suite:'<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M10 5H6a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-4"/><path d="M14 4h6v6"/><path d="M20 4 11 13"/></svg>',
  lapis:'<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20h4L19 9a2.1 2.1 0 0 0-4-4L4 16z"/><path d="M13.5 6.5l4 4"/></svg>',
  ficha:'<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4"/><path d="M9.5 12h5M9.5 15.5h5"/></svg>',
};
// Baixa o relatório pelo GECOPE: a Edge Function eletrica-drive-download confere a sessão
// e a RLS e devolve o arquivo lido do Drive privado da conta do setor. O link direto do
// Drive (uc?export=download) dava 403 pra quem não é dono do arquivo. Vira blob e clica
// num <a download> temporário — precisa ser fetch (não link) pra mandar o Authorization.
async function baixarRelatorioEletrica(idRelatorio){
  const {data:sessao}=await window.sbClient.auth.getSession();
  const token=sessao&&sessao.session?sessao.session.access_token:null;
  if(!token) throw new Error('Sua sessão do GECOPE expirou. Entre novamente.');
  const resp=await fetch(`${SB_URL}/functions/v1/eletrica-drive-download`,{
    method:'POST',
    headers:{'Content-Type':'application/json',Authorization:'Bearer '+token,apikey:SB_KEY},
    body:JSON.stringify({id_relatorio:Number(idRelatorio)}),
  });
  if(!resp.ok){
    const j=await resp.json().catch(()=>({}));
    throw new Error(j.erro||'Não consegui baixar o relatório agora. Tente novamente.');
  }
  const cd=resp.headers.get('Content-Disposition')||'';
  const m=/filename\*=UTF-8''([^;]+)/i.exec(cd)||/filename="([^"]+)"/i.exec(cd);
  let nome='relatorio';
  if(m){ try{ nome=decodeURIComponent(m[1]); }catch(_){ nome=m[1]; } }
  const url=URL.createObjectURL(await resp.blob());
  const a=document.createElement('a');
  a.href=url; a.download=nome; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(()=>URL.revokeObjectURL(url),10000);
}
// toast simples ("Baixando relatório…"/erro) fixo no rodapé — o delay do Drive (troca de
// token + leitura do arquivo) não é instantâneo, e só o cursor de espera passava batido
// dentro de um modal. Um elemento só, reaproveitado por cima de tudo (inclusive o modal,
// que tem seu próprio z-index) — não precisa recriar a cada clique.
function toastEletrica(msg,tipo){
  let el=document.getElementById('eleToast');
  if(!el){
    el=document.createElement('div'); el.id='eleToast'; el.className='ele-toast';
    document.body.appendChild(el);
  }
  el.textContent=msg; el.className='ele-toast'+(tipo?` ele-toast-${tipo}`:'');
  el.hidden=false;
  clearTimeout(el._t);
  if(tipo==='erro') el._t=setTimeout(()=>{ el.hidden=true; },4000);
}
function esconderToastEletrica(){ const el=document.getElementById('eleToast'); if(el) el.hidden=true; }
// ".ele-suite-btn" (botaoAbrirSuite) é um <a target="_blank"> comum — só precisa de
// stopPropagation porque mora dentro de linhas clicáveis (.eng-ver-row); a navegação
// em si o navegador já faz sozinho.
function wireAbrirSuite(raiz){
  raiz.querySelectorAll('.ele-suite-btn').forEach(el=>{
    el.addEventListener('click',e=>e.stopPropagation());
  });
}
// liga todo elemento [data-rel-id] dentro de `raiz`; desabilita durante o download e avisa
// em caso de erro. stopPropagation: o botão mora dentro de linhas clicáveis.
function wireBaixarRelatorio(raiz){
  raiz.querySelectorAll('[data-rel-id]').forEach(el=>{
    el.addEventListener('click',async e=>{
      e.preventDefault(); e.stopPropagation();
      if(el.dataset.baixando) return;
      el.dataset.baixando='1'; el.style.opacity='.5';
      toastEletrica('Baixando relatório…');
      try{ await baixarRelatorioEletrica(el.dataset.relId); esconderToastEletrica(); }
      catch(err){ toastEletrica(err.message||'Não consegui baixar o relatório agora.','erro'); }
      finally{ delete el.dataset.baixando; el.style.opacity=''; }
    });
  });
}
// medição NO NÍVEL DA OBRA: Σ do `total` LÍQUIDO das medições desta obra (já com as
// glosas descontadas — não `valor_medido`, que é o bruto) ÷ valor da obra. Denominador =
// `o.valor` (valor_atual da obra em contratos_edificacao — autoritativo; medicoes.valor_atual
// é cópia denormalizada, fica de fallback). `denom` é reexposto para a curva do Resumo (R4)
// usar o MESMO. Sem linhas de medição da obra: só cai na ficha (NÍVEL CONTRATO) quando é
// contrato de obra única; multi-obra fica "—" (a ficha somaria todas as obras).
function medObraStats(o){
  if(o.medStats) return o.medStats; // preenchido 1x no loadData (obraEmAtencaoEletrica/passF/roster chamam isto por obra a cada render)
  const meds=o.medicoes||[];
  const denom=num(o.valor)||Math.max(0,...meds.map(m=>num(m.valor_atual)))||0;
  if(meds.length){
    const total=meds.reduce((s,m)=>s+num(m.total),0);
    return {total, pct:denom?total/denom*100:0, saldo:Math.max(0,denom-total), denom, fonte:'obra'};
  }
  if((o.nObras||1)===1 && o.ficha && o.ficha.total_medido!=null){
    const total=num(o.ficha.total_medido);
    return {total, pct:num(o.ficha.percentual_total_medido), saldo:Math.max(0,denom-total), denom, fonte:'ficha'};
  }
  return {total:null, pct:null, saldo:null, denom, fonte:'nenhuma'};
}
// gráfico de linha simples (SVG inline, sem lib) — série única: % de medição por
// período. Largura total do cartão, com linhas de grade horizontais (modelo).
function rsLineChart(pts){
  if(!pts.length) return `<div class="empty">Sem medições registradas para este contrato.</div>`;
  const W=920,H=210,PADL=8,PADR=14,PADT=16,PADB=24, iw=W-PADL-PADR, ih=H-PADT-PADB;
  // eixo sempre de 0 a 100%: escalar até o maior ponto fazia 15% parecer quase concluído (acima de 100% o eixo cresce)
  // acima de 100% o teto sobe em múltiplos de 40 (120, 160…): com 4 intervalos, os degraus do eixo vertical saem inteiros
  const topo=Math.max(100,...pts.map(p=>p.y));
  const maxY=topo>100?Math.ceil(topo/40)*40:100;
  const X=i=>PADL+(pts.length<2?iw/2:i/(pts.length-1)*iw);
  const Y=v=>PADT+ih-(Math.max(0,Math.min(maxY,v))/maxY)*ih;
  // Eixo vertical (pedido do usuário, 2026-10-05): os percentuais são HTML ao lado do SVG, e não <text>,
  // porque o SVG é esticado à largura do cartão (preserveAspectRatio="none") e deformaria os rótulos.
  // Cada rótulo fica na altura da sua linha de grade (mesma proporção de H); a escala é a de Y().
  const fmtTick=v=>NUM.format(Math.round(v))+'%';
  const yAxis=[1,.75,.5,.25,0].map(f=>`<span style="top:${((PADT+ih*(1-f))/H*100).toFixed(2)}%">${fmtTick(maxY*f)}</span>`).join('');
  const eixo=`<line class="rs-lc-axis" x1="${PADL}" x2="${PADL}" y1="${PADT}" y2="${PADT+ih}"/>`;
  const grid=[0,.25,.5,.75,1].map(f=>`<line class="rs-lc-grid" x1="${PADL}" x2="${(W-PADR).toFixed(1)}" y1="${(PADT+ih*f).toFixed(1)}" y2="${(PADT+ih*f).toFixed(1)}"/>`).join('');
  const line=pts.map((p,i)=>`${i?'L':'M'}${X(i).toFixed(1)},${Y(p.y).toFixed(1)}`).join(' ');
  const area=`${line} L${X(pts.length-1).toFixed(1)},${(PADT+ih).toFixed(1)} L${X(0).toFixed(1)},${(PADT+ih).toFixed(1)} Z`;
  const dots=pts.map((p,i)=>`<circle cx="${X(i).toFixed(1)}" cy="${Y(p.y).toFixed(1)}" r="2.6"/>`).join('');
  const idxs=pts.length<=6?pts.map((_,i)=>i):[0,Math.round((pts.length-1)/2),pts.length-1];
  const xlabs=idxs.map(i=>`<text x="${X(i).toFixed(1)}" y="${H-7}" text-anchor="${i===0?'start':i===pts.length-1?'end':'middle'}" class="rs-lc-lab">${escHtml(String(pts[i].label||'').slice(0,7))}</text>`).join('');
  const last=pts[pts.length-1];
  return `<div class="rs-lc-wrap"><div class="rs-lc-y" aria-hidden="true">${yAxis}</div>`
    +`<svg viewBox="0 0 ${W} ${H}" class="rs-lc" preserveAspectRatio="none" role="img" aria-label="Evolução da medição: ${fmtPct1(last.y)}% no último período">
    ${grid}${eixo}<path class="rs-lc-area" d="${area}"/><path class="rs-lc-line" d="${line}"/>${dots}
    <text x="${X(pts.length-1).toFixed(1)}" y="${Math.max(12,Y(last.y)-7).toFixed(1)}" text-anchor="end" class="rs-lc-val">${fmtPct1(last.y)}%</text>${xlabs}</svg></div>`;
}
// ---- Aba "Ficha Obra" (remodelação de 04/10/2026 a partir do modelo ficha_obra.pdf do SIGSOP) ----
// Os blocos seguem a ordem e as posições da ficha impressa: Dados do contrato → Dados da obra,
// Prazos e Valores (3 colunas) → Comissão de fiscalização → Medições. O que a base não tem fica
// de fora de propósito (Dt Propos./Orçam., STP, Ajuste, divisão do reajuste em Preço × Medição,
// Histórico). Fonte de Rec. e Valor PI existem na base e entraram na ficha em 05/11/2026. Os extras entram fora do corpo da ficha: a faixa de
// pontos de atenção só aparece quando há alerta; a curva de evolução fecha a página. Os aditivos
// de valor/prazo (buildAdValorPane/buildAdPrazoPane, inalterados) viram detalhe recolhível dos
// blocos Valores e Prazos.
// Escopo dos números: valor atual do contrato e aditivos são do CONTRATO; o resto é da OBRA.
// Cada parte da ficha é um cartão: faixa de título (ícone de traço na cor de acento + nome) e corpo.
// A cor de acento é uma só de propósito — vermelho/âmbar/verde ficam reservados ao que significam
// dentro do conteúdo (situação, alerta), nunca ao cartão.
const FC_ICO={
  contrato:'<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4"/><path d="M9 12h6"/><path d="M9 16h6"/>',
  obra:'<path d="M3 21h18"/><path d="M6 21V9l6-5 6 5v12"/><path d="M10 21v-5h4v5"/>',
  prazos:'<rect x="4" y="5" width="16" height="16" rx="2"/><path d="M4 10h16"/><path d="M9 3v4"/><path d="M15 3v4"/>',
  valores:'<circle cx="12" cy="12" r="8.5"/><path d="M12 7v10"/><path d="M14.5 9.2c-.6-.8-1.6-1.2-2.6-1.2-1.7 0-2.9.9-2.9 2.1 0 1.3 1.1 1.8 2.9 2.3 1.8.5 2.9 1 2.9 2.3 0 1.2-1.2 2.1-2.9 2.1-1 0-2-.4-2.6-1.2"/>',
  comissao:'<circle cx="9" cy="8" r="3.2"/><path d="M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6"/><path d="M16 5.2a3 3 0 0 1 0 5.6"/><path d="M18 14.4c1.8.9 3 2.7 3 5.6"/>',
  local:'<path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11z"/><circle cx="12" cy="10" r="2.4"/>',
  medicoes:'<path d="M4 20V11"/><path d="M10 20V4"/><path d="M16 20v-7"/><path d="M21 20H3"/>',
};
function fcSec(titulo,ico,corpo,cls){
  return `<section class="${cls||'fc-sec'}"><h3 class="fc-h"><svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${FC_ICO[ico]}</svg><span>${titulo}</span></h3><div class="fc-body">${corpo}</div></section>`;
}
function buildFichaPane(o,raw){
  const multiObra=(o.nObras||1)>1;
  const orig=num(raw.valor_original);
  // `o.aditivo` já foi corrigido no loadData (Σ repercussão líquida, fallback total_aditivo)
  const adit=num(o.aditivo);
  const aditRows=o.aditivos||[];
  const origC=num(o.valorOriginalContrato)||orig;        // valor original do CONTRATO (todas as obras)
  // art. 125 da Lei 14.133/2021: acréscimo BRUTO ÷ valor original DO CONTRATO (limite legal é do contrato)
  const pctAcr=origC?aditRows.filter(a=>!ehAditivoReajuste(a)).reduce((s,a)=>s+num(a.valor_aprovado),0)/origC*100:0;
  const med=medObraStats(o);                             // medição NO NÍVEL DA OBRA
  const medTot=med.total, medPct=med.pct, saldo=med.saldo;
  const pctAdit=orig?adit/orig*100:0;
  const pct1=v=>fmtPct1(v)+'%';
  const dd=n=>NUM.format(Math.abs(n))+' dia'+(Math.abs(n)===1?'':'s');
  const cExec=prazoCalc(raw.data_inicio_real,raw.data_fim_previsto);
  const cVig=prazoCalc(raw.data_inicio_real,raw.data_fim_vigencia_contrato);
  // obra encerrada/concluída: prazo vencido e dias_paralisado residual são história, não alerta.
  // `dias_paralisado` é acumulado: uma obra que parou e voltou a "Em Execução" continua com o número
  // da base. Só vale como alerta (e cor vermelha) enquanto a situação da obra for mesmo "paralisada".
  const encerrada=o.stBucket==='ok';
  const paral=o.stBucket==='stop'?num(raw.dias_paralisado):0;
  const com=(o.comissao&&o.comissao.length)?o.comissao:[];
  const {valorList,reajList,prazoList,outrosList}=adCompute(o,raw);

  const cel=(l,v,cls)=>`<div class="fc-c${cls?' '+cls:''}"><div class="fc-l">${l}</div><div class="fc-v">${v}</div></div>`;
  const lin=(l,v,cls)=>`<div class="fc-r${cls?' '+cls:''}"><dt>${l}</dt><dd>${v}</dd></div>`;
  // situação = ponto colorido + texto neutro (a cor é do TOKENS de prazo, como nos cartões antigos)
  const stat=(txt,col)=>`<span class="fc-st"><i style="background:${col||'var(--text-dim)'}"></i>${fmtVal(txt)}</span>`;
  const comCnpj=(n,c)=>`${fmtVal(n)}<span class="fc-cnpj">${fmtCNPJ(c)}</span>`;
  const dias=n=>num(n)>0?dd(num(n)):'—';
  const colObra=encerrada?TOKENS.statusOk:(paral>0?TOKENS.statusStop:(cExec?cExec.color:null));
  const colContrato=encerrada?TOKENS.statusOk:(cVig?cVig.color:null);

  // ---- pontos de atenção (só rotula valores já exibidos; limiares fixos) ----
  const att=[];
  if(paral>0) att.push([TOKENS.statusStop, `Obra paralisada há ${dd(paral)}.`]);
  if(!encerrada){
    if(cExec&&cExec.overdue) att.push([TOKENS.statusStop, `Prazo de execução vencido há ${dd(cExec.remainingDays)}.`]);
    else if(cExec&&cExec.color===TOKENS.amber) att.push([TOKENS.amber, `Prazo de execução encerra em ${dd(cExec.remainingDays)}.`]);
    if(cVig&&cVig.overdue) att.push([TOKENS.statusStop, `Vigência contratual vencida há ${dd(cVig.remainingDays)}.`]);
  }
  // as barras travam em 100% e o saldo em 0: sem este ponto, medição acima do valor da obra ficava invisível
  if(medPct!=null && medPct>100.5) att.push([TOKENS.amber, `Medição acumulada de ${pct1(medPct)} — acima do valor ${multiObra?'da obra':'atual do contrato'}.`]);
  if(pctAcr>=25) att.push([TOKENS.statusStop, `Acréscimos somam ${pct1(pctAcr)} do valor original — acima do limite de 25% do art. 125 da Lei 14.133/2021.`]);
  else if(pctAdit>=10) att.push([TOKENS.amber, `Aditivos somam ${pct1(pctAdit)} do valor original.`]);
  // sem alerta a faixa não existe (um "tudo certo" fixo no topo viraria ruído); borda na cor do mais grave
  const attHTML=att.length
    ? `<div class="fc-att" role="status" style="border-left-color:${att.some(a=>a[0]===TOKENS.statusStop)?TOKENS.statusStop:TOKENS.amber}">`
      +att.map(([c,t])=>`<div class="fc-att-i"><i style="background:${c}"></i><span>${escHtml(t)}</span></div>`).join('')+`</div>`
    : '';

  // ---- Dados do contrato (3 colunas independentes: identificação | partes | vigência). Colunas, e não grade
  //      de linhas: com linhas, o CNPJ de Contratada/Contratante esticava a altura das células vizinhas ----
  const bContrato=fcSec('Dados do contrato','contrato',`<div class="fc-contrato">
      <div class="fc-cc s4">
        ${cel('Contrato',fmtContratoExt(raw.nr_contrato_ext))}
        ${cel('Código da obra',fmtVal(raw.codigo_obra||o.codigo_obra))}
        ${cel('Situação',stat(raw.status_contrato,colContrato))}
      </div>
      <div class="fc-cc s5">
        ${cel('Contratada',comCnpj(raw.contratada,raw.cnpj_contratada))}
        ${cel('Contratante',comCnpj(raw.contratante,raw.cnpj_contratante))}
      </div>
      <div class="fc-cc s3">
        ${cel('Data de assinatura',fmtDateBR(raw.data_assinatura))}
        ${cel('Prazo de vigência',dias(raw.prazo_vigencia_contrato))}
        ${cel('Fim da vigência',fmtDateBR(raw.data_fim_vigencia_contrato))}
      </div>
    </div>`);

  // ---- Dados da obra | Prazos | Valores ----
  const diasAdit=prazoList.reduce((s,a)=>s+num(a.execucao_aprovado),0);
  const fimTxt=fmtDateBR(raw.data_fim_previsto)+((cExec&&!encerrada)?`<span class="fc-sub" style="color:${statusTextColor(cExec.color)}">${escHtml(cExec.daysTxt)}</span>`:'');
  const reaj=num(raw.total_reajuste), realin=num(raw.total_realinhado);
  const toggleBtn=(id,txt)=>`<button type="button" class="adToggle fc-more" data-target="${id}" aria-expanded="false" aria-controls="${id}"><span>${txt}</span> <span class="adToggle-car">&#9662;</span></button>`;
  const temAdValor=valorList.length||reajList.length||outrosList.length;
  // tooltip do "Total aditivo": o detalhe que o número resume (acréscimo, supressão, repercussão líquida e
  // % sobre o valor original). Mesmo botão "i" (.kpi-info → mostraRpTip) dos cartões do painel. Os
  // aditivos_contrato são do CONTRATO, então em contrato multi-obra o tooltip diz isso.
  let aditTip='';
  if(valorList.length){
    const acres=valorList.reduce((x,a)=>x+num(a.valor_aprovado),0);
    const supr=valorList.reduce((x,a)=>x+num(a.valor_supressao),0);
    const reperc=valorList.reduce((x,a)=>x+num(a.valor_repercussao),0);
    const pc=v=>origC?fmtPct1(Math.abs(v)/origC*100)+'%':'—';
    const linhas=[
      `Acréscimos: ${BRL2.format(acres)} (+${pc(acres)})`,
      `Supressões: ${supr?'−':''}${BRL2.format(supr)} (${supr?'−':''}${pc(supr)})`,
      `Repercussão: ${signedBRL(reperc)} (${reperc<0?'−':'+'}${pc(reperc)})`,
      'Percentuais sobre o valor original'+(multiObra?' do contrato. Os aditivos são do contrato inteiro: a base não os separa por obra.':'.'),
    ];
    aditTip=`<button type="button" class="kpi-info" data-tip="${escHtml(linhas.join('\n\n'))}" data-tip-t="Total aditivo"`
      +(multiObra?` data-tip-chip="Contrato"`:'')+` aria-label="Detalhe do total aditivo">${RS_ICO.info}</button>`;
  }
  const bObra=fcSec('Dados da obra','obra',`<dl class="fc-list">
      ${lin('Código',fmtVal(raw.codigo_obra||o.codigo_obra))}
      ${lin('Fonte de recurso',fmtVal(raw.fonte_recurso))}
      ${lin('Situação',stat(raw.status_obra,colObra))}
      ${lin('Município',fmtVal(raw.municipio||o.municipioTxt))}
      ${lin('Distrito operacional',fmtVal(raw.distrito_operacional))}
    </dl>`,'fc-col');
  const bPrazos=fcSec('Prazos','prazos',`<dl class="fc-list">
      ${lin('Nº da OS',fmtVal(raw.nr_os))}
      ${lin('Início real',fmtDateBR(raw.data_inicio_real))}
      ${lin('Prazo de execução',dias(raw.prazo_execucao))}
      ${lin('Dias aditivados'+(multiObra&&diasAdit?' (contrato)':''),NUM.format(diasAdit))}
      ${lin('Dias paralisados',`<span${paral>0?` style="color:${statusTextColor(TOKENS.statusStop)}"`:''}>${NUM.format(num(raw.dias_paralisado))}</span>`)}
      ${lin('Fim previsto',fimTxt)}
    </dl>${prazoList.length?toggleBtn('mFcAdPrazo',`Aditivos de prazo (${NUM.format(prazoList.length)})`):''}`,'fc-col');
  // livro-caixa: original → aditivo → reajuste → realinhado → atual, filete antes do total. Tudo da
  // própria linha da obra no SIGSOP (contratos_edificacao), que fecha em 100% das obras:
  // original + total_aditivo + total_reajuste + total_realinhado = valor_atual (conferido em 05/11/2026).
  // Revisão de 05/11/2026: antes o "Total aditivo" podia vir da Σ dos aditivos do contrato (`o.aditivo`)
  // e o "Valor atual" do fallback de `o.valor` (valor original ou valor do CONTRATO quando a obra tinha
  // 0) — as linhas deixavam de fechar. A Σ dos aditivos formalizados, quando difere, vira nota.
  const aditBase=num(raw.total_aditivo);
  const atualObra=num(raw.valor_atual);
  const pi=num(raw.valor_pi);
  // fontes da MESMA obra (o SIGSOP separa cada fonte de recurso num código com a mesma descrição)
  const normD=s=>String(s||'').replace(/\s+/g,' ').trim().toUpperCase();
  const fontes=multiObra?obrasDoContrato(o).filter(x=>x!==o&&normD(x.raw&&x.raw.descricao_obra)===normD(raw.descricao_obra)&&normD(raw.descricao_obra)):[];
  const totalFontes=fontes.reduce((s,x)=>s+num(x.raw&&x.raw.valor_atual),atualObra);
  let notaValores='';
  if(!multiObra && valorList.length){
    const repForm=valorList.reduce((s,a)=>s+num(a.valor_repercussao),0);
    if(Math.abs(repForm-aditBase)>=0.01)
      notaValores+=`<p class="fc-vnota">Os aditivos de valor formalizados somam ${signedBRL(repForm)}; o SIGSOP ainda registra ${signedBRL(aditBase)} nesta obra.</p>`;
  }
  // Fontes da mesma obra (usuário, 2026-12-04: o parágrafo corrido era difícil de ler): um quadrinho alinhado — uma linha
  // por fonte (nome curto da fonte, código, valor atual), a desta ficha primeiro e marcada, e o total da obra no pé.
  if(fontes.length){
    const nomeFonte=x=>String((x.raw&&x.raw.fonte_recurso)||'Fonte não informada').replace(/^recursos\s+d[eoa]s?\s+/i,'');
    const linhaFonte=(x,atual)=>`<div class="fc-fontes-l${atual?' is-atual':''}"><span class="fc-fontes-n"><b>${escHtml(nomeFonte(x))}</b>`
      +`<i>${escHtml(x.codigo_obra)}${atual?' · esta ficha':''}</i></span><span class="fc-fontes-v">${BRL2.format(num(x.raw&&x.raw.valor_atual))}</span></div>`;
    notaValores+=`<div class="fc-fontes"><div class="fc-fontes-t">Obra dividida em ${NUM.format(fontes.length+1)} fontes de recurso</div>`
      +linhaFonte(o,true)+fontes.map(x=>linhaFonte(x,false)).join('')
      +`<div class="fc-fontes-l fc-fontes-tot"><span class="fc-fontes-n"><b>Total da obra</b></span><span class="fc-fontes-v">${BRL2.format(totalFontes)}</span></div></div>`;
  }
  const bValores=fcSec('Valores','valores',`<dl class="fc-list fc-ledger">
      ${lin('Valor original',BRL2.format(orig))}
      ${lin('Total aditivo'+aditTip,signedBRL(aditBase))}
      ${lin('Reajuste',BRL2.format(reaj))}
      ${lin('Total realinhado',BRL2.format(realin))}
      ${lin(multiObra?'Valor atual da obra':'Valor atual',BRL2.format(atualObra),'tot')}
      ${pi&&Math.abs(pi-atualObra)>=0.01?lin('Valor PI',BRL2.format(pi),'sub'):''}
      ${multiObra?lin('Valor atual do contrato',BRL2.format(num(raw.valor_atual_contrato)),'sub'):''}
    </dl>${notaValores}${temAdValor?toggleBtn('mFcAdValor',(valorList.length||outrosList.length?'Aditivos de valor':'Reajustes por aditivo')+` (${NUM.format(valorList.length+reajList.length+outrosList.length)})`):''}`,'fc-col');
  const painelAd=(id,html)=>`<div id="${id}" class="fc-ad" hidden>${html}</div>`;
  const bTri=`<div class="fc-tri">${bObra}${bPrazos}${bValores}</div>`
    +(prazoList.length?painelAd('mFcAdPrazo',buildAdPrazoPane(o,raw)):'')
    +(temAdValor?painelAd('mFcAdValor',buildAdValorPane(o,raw)):'');

  // ---- Comissão de fiscalização (Tipo · Matrícula · Nome completo, ordem de exibição de fetchFiscais) ----
  const tipoFmt=t=>{ const s=String(t||'').toLowerCase(); return escHtml(s.charAt(0).toUpperCase()+s.slice(1)); };
  const bCom=fcSec('Comissão de fiscalização','comissao',(com.length
      ? `<div class="fc-tab"><div class="fc-tg fc-com">
          <div class="fc-tr h"><div>Tipo</div><div>Matrícula</div><div>Nome completo</div></div>
          ${com.map(m=>`<div class="fc-tr"><div>${tipoFmt(m.tipo)}</div><div class="fc-n">${fmtVal(m.matricula)}</div><div>${fmtVal(m.nome)}</div></div>`).join('')}
        </div></div>`
      : `<div class="empty">Sem dados de fiscalização para este contrato.</div>`));

  // ---- Medições (NR · STM · Período · Protocolo · Medido · Glosa · Total) + totais da ficha ----
  const meds=o.medicoes||[];
  let bMed='';
  if(meds.length){
    const trows=meds.map(m=>{ const g=num(m.valor_ref_glosa); return `<div class="fc-tr">
        <div class="fc-n">${fmtVal(m.nr_medicao)}</div>
        <div><span class="fc-stm">${fmtVal(m.sigla_status_medicao)}</span></div>
        <div>${fmtVal(m.periodo)}</div>
        <div class="fc-n">${fmtVal(m.nr_protocolo)}</div>
        <div class="r">${BRL2.format(num(m.valor_medido))}</div>
        <div class="r">${g>0?'−'+BRL2.format(g):'—'}</div>
        <div class="r fc-b">${BRL2.format(num(m.total))}</div></div>`; }).join('');
    bMed+=`<div class="fc-tab"><div class="fc-tg fc-med">
        <div class="fc-tr h"><div>Nr</div><div>STM</div><div>Período</div><div>Protocolo</div><div class="r">Medido</div><div class="r">Glosa</div><div class="r">Total</div></div>
        ${trows}</div></div>`;
  } else {
    bMed+=`<div class="empty">Sem medições registradas para esta obra.</div>`;
  }
  const fi=(l,v)=>`<div class="fc-fi"><div class="fc-l">${l}</div><div class="fc-fv">${v}</div></div>`;
  if(medTot!=null){
    // bruto − glosa − líquido: em algumas obras `total` já embute outras retenções (não
    // registradas em valor_ref_glosa). Mostra a diferença pra o rodapé sempre fechar.
    const glosaTot=meds.reduce((s,m)=>s+num(m.valor_ref_glosa),0);
    const brutoTot=meds.reduce((s,m)=>s+num(m.valor_medido),0);
    const outrasRet=Math.round((brutoTot-glosaTot-medTot)*100)/100;
    bMed+=`<div class="fc-foot">
      ${meds.length?fi('Medido (bruto)',BRL2.format(brutoTot))+fi('Glosas',glosaTot>0?'−'+BRL2.format(glosaTot):BRL2.format(0)):''}
      ${meds.length&&outrasRet>=0.01?fi('Outras retenções','−'+BRL2.format(outrasRet)):''}
      ${fi('Total medido',BRL2.format(medTot))}
      ${fi('Percentual executado',medPct==null?'—':fmtPct1(medPct)+'%')}
      ${fi('Saldo da obra',saldo==null?'—':BRL2.format(saldo))}
    </div>`;
  }
  if(meds.length)
    bMed+=toggleBtn('mFcLeg','Legenda das situações (STM)')
      +`<div id="mFcLeg" class="fc-leg" hidden>${STM_LEGENDA.map(([c,t])=>`<div><b>${escHtml(c)}</b><span>${escHtml(t)}</span></div>`).join('')}</div>`;
  bMed=fcSec('Medições','medicoes',bMed);

  // ---- Evolução da medição: Σ do `total` LÍQUIDO por período (na ordem de nr_medicao) ÷ valor da obra ----
  let acc=0;
  const pts=meds.map(m=>{ acc+=num(m.total); return {label:m.periodo, y:med.denom?acc/med.denom*100:0}; }).filter(p=>isFinite(p.y));
  const lastM=meds[meds.length-1];
  const ultimaTxt=lastM?`Última medição: ${fmtVal(lastM.periodo)}${lastM.nr_medicao!=null?' · '+NUM.format(lastM.nr_medicao)+'ª':''}`:'';
  const bCurva=pts.length
    ? `<section class="fc-sec fc-sec-toggle">${toggleBtn('mFcCurva','Evolução da medição')}`
      +`<div id="mFcCurva" class="fc-curva" hidden>${ultimaTxt?`<div class="fc-hnote">${ultimaTxt}</div>`:''}${rsLineChart(pts)}</div></section>`
    : '';

  // a localização fecha a ficha (pedido de 13/10/2026): é consulta/cadastro pontual, não a leitura principal
  return attHTML+bContrato+bTri+bCom+bMed+bCurva+buildLocCard(o);
}
// obras do mesmo contrato que estão carregadas na tela (DB.municipios[].obras vem do recorte da
// carteira: na ativa só as obras ativas, no histórico a base inteira). Ordem estável por código.
function obrasDoContrato(o){
  const sop=o.raw&&o.raw.nr_contrato_sop;
  const out=[];
  if(sop) for(const c in DB.municipios) for(const x of DB.municipios[c].obras) if(x.raw&&x.raw.nr_contrato_sop===sop) out.push(x);
  if(!out.includes(o)) out.push(o);
  return out.sort((a,b)=>String(a.codigo_obra||a.id_obra).localeCompare(String(b.codigo_obra||b.id_obra),'pt-BR',{numeric:true}));
}
// chips de troca de obra (só em contrato com mais de uma obra); passa de 5 vira menu suspenso
const FICHA_MAX_CHIPS=5;
function fichaObrasNav(o,lista){
  if((o.nObras||1)<2) return '';
  const rot=x=>escHtml(x.codigo_obra||('#'+x.id_obra));
  let nav;
  if(lista.length>FICHA_MAX_CHIPS){
    nav=`<label class="fc-obra-selw"><span class="fc-l">Obra</span><select class="fc-obra-sel" id="fcObraSel" aria-label="Trocar de obra do contrato">`
      +lista.map((x,i)=>`<option value="${i}"${x===o?' selected':''}>${rot(x)}${x.municipioTxt?' — '+escHtml(x.municipioTxt):''}</option>`).join('')+`</select></label>`;
  } else {
    nav=lista.map((x,i)=>`<button type="button" class="fc-obra${x===o?' on':''}" data-i="${i}" aria-pressed="${x===o}" title="${escHtml(x.municipioTxt||'')}">${rot(x)}</button>`).join('');
  }
  // na carteira ativa as obras encerradas do contrato não estão carregadas — avisa em vez de esconder
  const falta=(o.nObras||1)>lista.length
    ? `<span class="fc-obras-nota">O contrato tem ${NUM.format(o.nObras)} obras; ${NUM.format(lista.length)} ${lista.length===1?'está':'estão'} carregada${lista.length===1?'':'s'} nesta carteira${st.dataScope==='ativa'?'. O histórico mostra todas':''}.</span>`
    : '';
  return `<div class="fc-obras" role="group" aria-label="Obras do contrato">${nav}${falta}</div>`;
}
function wireFichaObras(lista,voltarChave){
  const trocar=i=>{
    const x=lista[i]; if(!x||x===_lastModalObra) return;
    const t=document.querySelector('.modal .mtab.on'); const aba=t?t.dataset.tab:'ficha';
    openModal(x,voltarChave);
    if(aba!=='ficha'){ const n=document.querySelector(`.modal .mtab[data-tab="${aba}"]`); if(n) n.click(); }
  };
  document.querySelectorAll('.modal .fc-obra').forEach(b=>{ b.onclick=()=>trocar(+b.dataset.i); });
  const sel=document.getElementById('fcObraSel'); if(sel) sel.onchange=()=>trocar(+sel.value);
}
// obra atualmente exibida no modal — guardada só para redesenhar o modal na troca
// de tema ao vivo (os gráficos internos carregam cor de TOKENS no innerHTML).
let _lastModalObra=null;
// chave do engenheiro de origem (se veio de abreObraNaAbaEletrica), guardada junto pelo
// mesmo motivo — sem isso, um retoque de tema com o modal de obra aberto reabriria sem o
// botão "← Voltar", perdendo o caminho de volta pro modal do engenheiro (achado do
// usuário, 25/09/2026: faltava um jeito de voltar depois de clicar numa vistoria).
let _lastModalVoltarChave=null;
// voltarChave: chave do engenheiro (ROSTER_ELETRICA_COMPUTADO) de quem abriu esta obra a
// partir do seu modal (ver abreObraNaAbaEletrica) — troca o "✕" por "← Voltar" no
// cabeçalho, mesmo padrão de abreModalFiscal(mat, voltarGid). undefined/null = fluxo
// normal (obra aberta direto da lista/mapa), com "✕" de sempre.
function openModal(o,voltarChave){
  destroyLocMini();
  _lastModalObra=o; _lastModalVoltarChave=voltarChave||null;
  const raw=o.raw||{};
  // 2 abas (remodelação de 04/10/2026): "Ficha Obra" (modelo ficha_obra.pdf; aditivos, medições
  // e comissão viraram blocos dela) e "Elétrica" (inalterada).
  const fichaHTML=buildFichaPane(o,raw);
  const eletricaHTML=buildEletricaPane(o);
  const irmas=(o.nObras||1)>1?obrasDoContrato(o):[];
  // (o botão "Localizar no mapa" deste cabeçalho foi removido a pedido do usuário, 2026-10-05: levava
  // para o mapa e perdia o caminho de volta)
  // com voltarChave, "✕" vira "← Voltar" pro modal do engenheiro (mesma troca que
  // abreModalFiscal faz com voltarGid) — Esc/clique fora continuam funcionando igual,
  // fecharOuVoltar() já clica em #modalVoltar quando ele existe.
  const voltarTitulo=voltarChave===CRONO_CHAVE_VOLTAR?'Voltar para o cronograma':voltarChave===FICHA_CHAVE_PROCESSO?'Voltar para o processo':'Voltar para o engenheiro';
  const fecharBtn=voltarChave
    ? `<button type="button" class="m-locate" id="modalVoltar" title="${voltarTitulo}">${RS_ICO.voltar}<span>Voltar</span></button>`
    : `<button class="mx" id="modalX" aria-label="Fechar">✕</button>`;
  document.getElementById('modal').innerHTML=
    `<div class="mtop" data-tab="ficha">
       <div class="mh"><div class="mh-titles">
           <div class="mt">Ficha Obra</div>
           <div class="fc-ctr"><span>Contrato</span> <b>${fmtContratoExt(raw.nr_contrato_ext)}</b>${(o.nObras||1)>1?'':`<span class="fc-ctr-obra">${escHtml(o.codigo_obra||('#'+o.id_obra))}</span>`}</div>
           ${fichaObrasNav(o,irmas)}</div>
         <div class="mh-actions">${fecharBtn}</div></div>
       <div class="mtabs">
         <div class="mtabs-grupo" role="tablist">
           <button type="button" class="mtab on" role="tab" aria-selected="true" aria-controls="mPaneFicha" data-tab="ficha">Ficha Obra</button>
           <button type="button" class="mtab" role="tab" aria-selected="false" aria-controls="mPaneEletrica" data-tab="eletrica">Elétrica</button>
         </div>
         <span class="mtabs-grupo" id="locRotaSlot">${locRotaHtml(o)}</span>
       </div>
     </div>
     <div class="mbody" data-tab="ficha">
       <div class="mobj">${escHtml(o.objeto)}</div>
       <div class="mpane" id="mPaneFicha" role="tabpanel" data-pane="ficha">${fichaHTML}</div>
       <div class="mpane" id="mPaneEletrica" role="tabpanel" data-pane="eletrica" hidden>${eletricaHTML}</div>
       <div class="mupd">Atualizado em ${fmtDateTimeBR(raw.atualizado_em)}</div>
     </div>`;
  document.getElementById('modalBg').classList.add('show');
  const _mx=document.getElementById('modalX'); if(_mx) _mx.onclick=closeModal;
  const _voltar=document.getElementById('modalVoltar');
  if(_voltar) _voltar.onclick=()=>voltarChave===CRONO_CHAVE_VOLTAR?abreCronogramaEletrica({preservar:true})
    :voltarChave===FICHA_CHAVE_PROCESSO?voltaParaProcesso():abreModalEngenheiroEletrica(voltarChave);
  wireModalTabs();
  wireFichaObras(irmas,voltarChave);
  wireAdToggles();
  wireLocalizacao(o);
  wireEletricaPane(o);
}
// mapa id do relatório -> número de versão (V1, V2, …), pela ordem de ENVIO (criado_em),
// não pela ordem de exibição por data_vistoria — um relatório de vistoria retroativa não
// pode "roubar" o número de um mais antigo. Compartilhada entre a aba Elétrica da obra
// (buildEletricaPane) e o modal do engenheiro (grupoDistritoEng): o mesmo relatório tem
// que levar o mesmo "V" nos dois lugares.
function versaoPorIdRelatorio(rel){
  const mapa={};
  [...rel].sort((a,b)=>String(a.criado_em||'').localeCompare(String(b.criado_em||''))).forEach((r,idx)=>{ mapa[r.id]=idx+1; });
  return mapa;
}
// Aba "Elétrica" (Fase 1, grill de 24/09/2026): progresso de medição da obra (mesmo
// medObraStats do Resumo/Medições, nunca duplicado em SQL — única fonte de verdade,
// ver plano da Fase 1) + relatórios de vistoria já enviados. Marcos de 50/70/90% são
// só informativos (Q2/Q10 do grill): não bloqueiam nada, não exigem 1 relatório por
// marco — servem pra equipe se planejar. O formulário de novo relatório é montado à
// parte (Frontend parte 2), porque precisa de wiring de eventos (dropzone) que
// openModal() não repete depois de já ter montado o innerHTML.
function buildEletricaPane(o){
  const med=medObraStats(o);
  const pct=med.pct;
  const pR=pct==null?0:Math.max(0,Math.min(100,pct));
  const marcoAtingido=[...MARCOS_ELETRICA].reverse().find(m=>pR>=m); // só os ticks visuais abaixo (Q4 do grill de 25/09/2026)
  const rel=o.relatoriosEletrica||[];
  const progCard=`<div class="rs-card ele-prog">
    <div class="rs-lbl">${RS_ICO.chart} Medição da obra</div>
    <div class="rs-num big">${pct==null?'—':fmtPct1(pct)+'%'}</div>
    <div class="rs-card-sub">${pct==null?'sem medições registradas':marcoAtingido?`passou de ${marcoAtingido}% de medição`:'abaixo de 50% de medição'}</div>
    <div class="ele-bar-wrap">
      <div class="rs-bar"><i class="amber" style="width:${pR.toFixed(1)}%"></i></div>
      ${MARCOS_ELETRICA.map(m=>`<span class="ele-tick${pR>=m?' on':''}" style="left:${m}%" title="${m}% de medição"></span>`).join('')}
    </div>
  </div>`;
  // segundo cartão da fileira: MESMA categoria do funil do painel lateral
  // (categoriaEletricaObra, LIMIAR_ELETRICA=75% — não o marco visual de 50/70/90
  // acima, que ficou só como referência histórica na barra, Q4 do grill de
  // 25/09/2026). Sem isso o modal podia dizer "aguardando vistoria" numa obra que o
  // painel nem lista em "A Vistoriar" por ainda não ter passado de 75%.
  const cat=categoriaEletricaObra(o);
  // categoria 'vistoriada' cobre 2 situações (3 e 4 do grill de 29/09/2026): relatório
  // enviado (rel.length>0) OU só confirmada pelo engenheiro, sem relatório ainda — a
  // segunda usa o rótulo "Realizada" pra não sugerir que existe um arquivo pra baixar
  // (o botão de baixar só aparece de fato na lista de relatórios, mais abaixo).
  const statusInfo = !cat.ativo
    ? {cls:'',txt:'Fora da carteira ativa', sub:'obra não está em execução nem paralisada'}
    : cat.categoria==='vistoriada'
      ? (rel.length
          ? {cls:'ok',txt:'Vistoriada', sub:`${rel.length} relatório${rel.length===1?'':'s'} enviado${rel.length===1?'':'s'}`}
          : {cls:'teal',txt:'Realizada', sub:'vistoria confirmada pelo engenheiro, ainda sem relatório enviado'})
      : cat.categoria==='agendada'
        ? {cls:'info',txt:'Vistoria agendada', sub:`medição ${pct==null?'—':fmtPct1(pct)+'%'} · aguardando a data agendada`}
        : cat.categoria==='pendente'
          ? {cls:'danger',txt:'Pendente', sub:'a data agendada passou e a vistoria ainda não foi confirmada'}
          : cat.categoria==='avistoriar'
            ? {cls:'warn',txt:'Aguardando vistoria', sub:`passou de ${LIMIAR_ELETRICA}% sem relatório enviado`}
            : {cls:'',txt:'Fora do radar da elétrica', sub:`abaixo do limiar de atenção (${LIMIAR_ELETRICA}% de medição)`};
  const statusCard=`<div class="rs-card ele-status">
    <div class="rs-lbl">${RS_ICO.clock} Situação da vistoria</div>
    <div class="ele-status-chip ${statusInfo.cls}">${statusInfo.txt}</div>
    <div class="rs-card-sub">${statusInfo.sub}</div>
  </div>`;
  const topRow=`<div class="ele-top-row">${progCard}${statusCard}</div>`;
  // só eletrica/admin (PAPEIS_ELETRICA_ESCRITA) veem os botões de agendar/inserir/
  // excluir — a trava real é a RLS de eletrica_vistorias/eletrica_vistorias_agendadas;
  // isto só evita OFERECER a ação a quem não pode gravar (mesmo espírito de
  // PAPEIS_REPLAN). wireEletricaPane() liga abrir/fechar dos diálogos depois que este
  // HTML entra no DOM.
  const podeEnviar=PAPEIS_ELETRICA_ESCRITA.includes(USER_PAPEL);
  const hoje=hojeISOLocal(); // toISOString() é UTC: depois das 21h em Fortaleza virava "amanhã" e divergia do painel/Cronograma
  let nomeSessao=''; try{ nomeSessao=sessionStorage.getItem('sop_user_name')||''; }catch(e){ /* storage bloqueado: segue sem pré-preencher o responsável */ }
  // agendamento de vistoria: independente do relatório (tabelas irmãs, sem FK — ver
  // sql/create_eletrica_vistorias_agendadas.sql). Clicar na obra na lista "Atenção,
  // Elétrica!" abre esta aba direto (pedido do usuário, 24/09/2026) — daqui o
  // usuário escolhe agendar OU inserir um relatório, sem UI própria na lista.
  // Cancelamento é soft-delete (UPDATE excluido_em), nunca DELETE físico.
  // Mostra o agendamento ABERTO; ou, se a obra não tem aberto, o último confirmado SEM relatório (para
  // poder desmarcar a confirmação). Com o agendamento fechado (ou fechado pelo relatório) o botão de
  // agendar volta: uma obra pode ter vários agendamentos ao longo do tempo, nunca dois abertos.
  const aberta=agendamentoAbertoDe(o);
  const agenda=aberta || ((o.agendamentoEletrica&&o.agendamentoEletrica.realizada_em&&!rel.length)?o.agendamentoEletrica:null);
  // Confirmação de realização (grill de 29/09/2026, realizada_em — sql/
  // add_realizada_eletrica_vistorias_agendadas.sql): só aparece depois que a data
  // planejada passou (Q6 do grill — antes disso a visita ainda nem devia ter
  // acontecido). Checkbox porque é reversível (o engenheiro pode desmarcar por
  // engano), não um botão de ação única como "Cancelar agendamento".
  const agendaVenceu=agenda && String(agenda.data_planejada||'')<hoje;
  // cor da caixa segue o mesmo status do chip acima (statusInfo) — pendente em
  // vermelho, realizada em teal, agendada (data futura) no azul de sempre.
  const agendaStatus=agenda?statusAgendamentoEletrica(agenda,hoje):null;
  const agendaCls=agendaStatus==='pendente'?'danger':agendaStatus==='vistoriada'?'teal':'info';
  const agendaInfoHtml=agenda
    ?`<div class="ele-agenda-info ${agendaCls}">
        <span>Agendada para <b>${fmtDateBR(agenda.data_planejada)}</b> · ${escHtml(agenda.responsavel_nome)}${agenda.realizada_em?' · <span class="ele-agenda-ok">vistoria confirmada</span>':''}</span>
        <div class="ele-agenda-acoes">
          ${agendaVenceu?`<label class="ele-agenda-check"><input type="checkbox" id="eleAgendaRealizada"${agenda.realizada_em?' checked':''}><span>Vistoria realizada</span></label>`:''}
          <button type="button" class="ele-agenda-cancelar-btn" id="eleAgendaCancelarBtn">Cancelar agendamento</button>
        </div>
      </div>`
    :'';
  const agendaNovoHtml=aberta?'':`<button type="button" class="ele-btn ele-insert-btn" id="eleAbrirAgenda">${agenda||(o.agendamentoEletrica&&o.agendamentoEletrica.realizada_em)?'Agendar nova vistoria':'Agendar vistoria'}</button>
      <div class="ele-dialog-bg" id="eleAgendaDialogBg" hidden>
        <div class="ele-dialog" role="dialog" aria-modal="true" aria-label="Agendar vistoria">
          <div class="ele-dialog-head"><span>Agendar vistoria</span>
            <button type="button" class="ele-dialog-x" id="eleAgendaDialogX" aria-label="Fechar">&times;</button></div>
          <form id="eleAgendaForm" class="eleform" novalidate>
            <div class="elefields">
              <label>Data planejada<input type="date" id="eleAgendaData" required min="${hoje}" value="${hoje}"></label>
              <label>Responsável<input type="text" id="eleAgendaResp" required maxlength="120" value="${escHtml(nomeSessao)}"></label>
            </div>
            <div class="ele-erro" id="eleAgendaErro" hidden></div>
            <button type="submit" class="ele-btn" id="eleAgendaBtnSalvar">Agendar vistoria</button>
          </form>
        </div>
      </div>`;
  const agendaSecao=!podeEnviar?'':`<div class="msec">Agendamento de vistoria</div>${agendaInfoHtml}${agendaNovoHtml}`;

  const versaoPorId=versaoPorIdRelatorio(rel);
  const lista=rel.length
    ? `<div class="elelist">${rel.map(r=>`<div class="elerow" title="Enviado em ${fmtDateTimeBR(r.criado_em)}">
        <div class="elerow-line">
          <span class="elerow-ver">V${versaoPorId[r.id]}</span>
          <span class="elerow-data">${fmtDateBR(r.data_vistoria)}</span>
          <span class="elerow-resp">${escHtml(r.responsavel_nome)}</span>
          <a class="elerow-link" href="#" data-rel-id="${r.id}" title="Baixar relatório">${escHtml(r.arquivo_nome_original||'Baixar relatório')}</a>
          ${r.nup_processo?`<span class="elerow-nup" title="Processo SUITE">NUP ${escHtml(r.nup_processo)}</span>${botaoAbrirSuite(r.nup_processo)}`:''}
          ${podeEnviar?`<button type="button" class="elerow-excluir" data-id="${r.id}" title="Excluir relatório" aria-label="Excluir relatório de ${fmtDateBR(r.data_vistoria)}">${RS_ICO.lixeira}</button>`:''}
        </div>
        ${r.observacao?`<div class="elerow-obs">${escHtml(r.observacao)}</div>`:''}
      </div>`).join('')}</div>`
    : `<div class="empty">Nenhum relatório de vistoria enviado para esta obra ainda.</div>`;

  // formulário de novo relatório mora dentro de um diálogo próprio (pedido do
  // usuário, 24/09/2026: antes ficava sempre aberto na aba, ocupando espaço mesmo
  // quando ninguém ia enviar nada agora) — o botão "Inserir relatório" abre.
  const trigger=podeEnviar?`<button type="button" class="ele-btn ele-insert-btn" id="eleAbrirForm">Inserir relatório</button>`:'';
  const dialog=podeEnviar?`<div class="ele-dialog-bg" id="eleDialogBg" hidden>
    <div class="ele-dialog" role="dialog" aria-modal="true" aria-label="Novo relatório de vistoria">
      <div class="ele-dialog-head"><span>Novo relatório de vistoria</span>
        <button type="button" class="ele-dialog-x" id="eleDialogX" aria-label="Fechar">&times;</button></div>
      <form id="eleForm" class="eleform" novalidate>
        <div id="eleDrop" class="edrop" tabindex="0" role="button" aria-label="Selecionar relatório">
          <svg class="edrop-icon" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M13 2 4 14h6l-1 8 9-12h-6l1-8Z"/></svg>
          <p class="edrop-txt">Arraste o relatório aqui ou clique para selecionar</p>
          <div class="edrop-fmt"><span>.pdf</span><span>.doc</span><span>.docx</span></div>
          <div class="edrop-nome" id="eleArquivoNome" hidden></div>
          <input type="file" id="eleFile" accept=".pdf,.doc,.docx" hidden>
        </div>
        <div class="elefields">
          <label>Data da vistoria<input type="date" id="eleData" required max="${hoje}" value="${hoje}"></label>
          <label>Responsável<input type="text" id="eleResp" required maxlength="120" value="${escHtml(nomeSessao)}"></label>
          <label class="span2">NUP do processo (SUITE)<input type="text" id="eleNup" required maxlength="20" placeholder="00000.000000/0000-00" inputmode="numeric"></label>
          <label class="span2">Observação<textarea id="eleObs" maxlength="500" rows="2" placeholder="Opcional"></textarea></label>
        </div>
        <div class="ele-erro" id="eleErro" hidden></div>
        <button type="submit" class="ele-btn" id="eleBtnEnviar" disabled>Enviar relatório</button>
      </form>
    </div>
  </div>`:'';

  return topRow+agendaSecao+`<div class="msec">Relatórios enviados (${rel.length})</div>`+lista+trigger+dialog;
}
// upload multipart/related direto pra API do Google Drive v3, com o access_token de
// curta duração devolvido por eletrica-drive-token (Fase 1 — ver comentário no topo
// dessa Edge Function: o arquivo NUNCA passa pelo backend do GECOPE, só pelo Drive).
async function uploadParaDrive(accessToken,folderId,arquivo,nomeArquivo){
  const boundary='-------eletrica'+Math.random().toString(36).slice(2);
  const metadata={name:nomeArquivo,parents:[folderId]};
  const corpo=new Blob([
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n`,
    `--${boundary}\r\nContent-Type: ${arquivo.type}\r\n\r\n`,
    arquivo,
    `\r\n--${boundary}--`,
  ]);
  const resp=await fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,webViewLink',{
    method:'POST',
    headers:{Authorization:'Bearer '+accessToken,'Content-Type':`multipart/related; boundary=${boundary}`},
    body:corpo,
  });
  if(!resp.ok) throw new Error('O Google Drive recusou o upload (HTTP '+resp.status+'). Tente novamente.');
  return resp.json(); // {id, webViewLink}
}
const ELE_TIPOS_ACEITOS={'application/pdf':1,'application/msword':1,
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document':1};
const ELE_TAMANHO_MAX=20*1024*1024; // 20MB — mesmo teto validado em eletrica-drive-token
// NUP do processo SUITE (pedido do usuário, 29/09/2026): a partir de agora todo
// relatório de vistoria exige o número do processo aberto no SUITE, pra obrigar o
// engenheiro a abrir o processo lá e encaminhar ao fiscal responsável. Mesma máscara
// de utils.js:mascaraProcesso — cópia local (não import) porque gecope_mapa_obras.html
// não carrega utils.js (arquivo pesado, só usado pelo index.html — ver
// docs/MAPA-MODULOS.md), mesmo padrão já usado em cronograma.html.
function mascaraNup(val){
  val=String(val||'').replace(/\D/g,'');
  val=val.replace(/^(\d{5})(\d)/,'$1.$2');
  val=val.replace(/^(\d{5})\.(\d{6})(\d)/,'$1.$2/$3');
  val=val.replace(/^(\d{5})\.(\d{6})\/(\d{4})(\d)/,'$1.$2/$3-$4');
  if(val.length>20) val=val.substring(0,20);
  return val;
}
const NUP_REGEX=/^\d{5}\.\d{6}\/\d{4}-\d{2}$/;
// mesmo link "Abrir no SUITE" de modules/processos/processos.js:3418 (NUP só com
// dígitos na URL, senão o SUITE devolve 404) — ícone-botão reaproveitado tanto na aba
// Elétrica da obra (buildEletricaPane) quanto no modal do engenheiro (linhasPorObra).
function botaoAbrirSuite(nup){
  if(!nup) return '';
  const limpo=String(nup).replace(/\D/g,'');
  return `<a class="ele-suite-btn" href="https://suite.ce.gov.br/consultar-processo/${limpo}" target="_blank" rel="noopener noreferrer" title="Abrir processo ${escHtml(nup)} no SUITE" aria-label="Abrir processo ${escHtml(nup)} no SUITE">${RS_ICO.suite}</a>`;
}
// liga a dropzone e o submit do formulário de novo relatório. Chamada de novo a cada
// re-render da aba (sucesso de envio redesenha só #mPaneEletrica), então os listeners
// antigos morrem com o innerHTML velho — mesmo padrão de wireModalTabs/openModal.
function wireEletricaPane(o){
  const pane=document.getElementById('mPaneEletrica'); if(!pane) return;
  wireBaixarRelatorio(pane);
  wireAbrirSuite(pane);
  // botão "Excluir" de cada relatório: soft delete (mesma UPDATE+excluido_em de
  // sql/create_eletrica_vistorias.sql) — não depende do formulário existir, mas só
  // é renderizado junto com ele (mesma trava PAPEIS_ELETRICA_ESCRITA).
  pane.querySelectorAll('.elerow-excluir').forEach(btnDel=>{
    btnDel.addEventListener('click',async()=>{
      if(!window.confirm('Excluir este relatório de vistoria? Essa ação não pode ser desfeita pelo app.')) return;
      btnDel.disabled=true;
      // .select('id'): a RLS pode bloquear o UPDATE sem erro (0 linhas) — sem conferir, a UI dava sucesso falso
      const{data:afet,error}=await window.sbClient.from('eletrica_vistorias').update({excluido_em:new Date().toISOString()}).eq('id',btnDel.dataset.id).select('id');
      if(error||!afet||!afet.length){ window.alert('Não consegui excluir o relatório agora. Tente novamente.'); btnDel.disabled=false; return; }
      const novo=await fetchEletricaVistorias([o.id_obra]).catch(()=>null);
      o.relatoriosEletrica=novo?(novo[o.id_obra]||[]):(o.relatoriosEletrica||[]).filter(r=>String(r.id)!==String(btnDel.dataset.id));
      pane.innerHTML=buildEletricaPane(o);
      wireEletricaPane(o);
      invalidateSessionCache(); render(); renderEleEngenheiros(); // render(): mapa/lista filtrados também refletem a mudança
    });
  });
  // "Cancelar agendamento": soft delete (mesma UPDATE+excluido_em de
  // sql/create_eletrica_vistorias_agendadas.sql).
  const btnCancelarAgenda=pane.querySelector('#eleAgendaCancelarBtn');
  if(btnCancelarAgenda) btnCancelarAgenda.addEventListener('click',async()=>{
    if(!o.agendamentoEletrica) return;
    if(!window.confirm('Cancelar o agendamento de vistoria desta obra?')) return;
    btnCancelarAgenda.disabled=true;
    const{data:afet,error}=await window.sbClient.from(SB_ELETRICA_AGENDA).update({excluido_em:new Date().toISOString()}).eq('id',o.agendamentoEletrica.id).select('id');
    if(error||!afet||!afet.length){ window.alert('Não consegui cancelar o agendamento agora. Tente novamente.'); btnCancelarAgenda.disabled=false; return; }
    // relê: cancelado o aberto, pode restar um agendamento anterior já realizado (histórico)
    const restante=await fetchEletricaAgendamentos([o.id_obra]).catch(()=>({}));
    o.agendamentoEletrica=restante[o.id_obra]||null;
    pane.innerHTML=buildEletricaPane(o);
    wireEletricaPane(o);
    invalidateSessionCache(); render(); renderEleEngenheiros(); // render(): mapa/lista filtrados também refletem a mudança
  });
  // Checkbox "Vistoria realizada": grava/limpa realizada_em (sql/
  // add_realizada_eletrica_vistorias_agendadas.sql) — só existe depois que a data
  // planejada já passou (ver agendaVenceu em buildEletricaPane). Reversível: desmarcar
  // volta a obra pra "Pendente".
  const chkRealizada=pane.querySelector('#eleAgendaRealizada');
  if(chkRealizada) chkRealizada.addEventListener('change',async()=>{
    if(!o.agendamentoEletrica) return;
    const marcar=chkRealizada.checked;
    chkRealizada.disabled=true;
    const{data:afet,error}=await window.sbClient.from(SB_ELETRICA_AGENDA)
      .update({realizada_em:marcar?new Date().toISOString():null}).eq('id',o.agendamentoEletrica.id).select('id');
    if(error||!afet||!afet.length){
      window.alert(`Não consegui ${marcar?'confirmar':'desfazer a confirmação d'}a vistoria agora. Tente novamente.`);
      chkRealizada.checked=!marcar; chkRealizada.disabled=false; return;
    }
    o.agendamentoEletrica={...o.agendamentoEletrica, realizada_em:marcar?new Date().toISOString():null};
    pane.innerHTML=buildEletricaPane(o);
    wireEletricaPane(o);
    invalidateSessionCache(); render(); renderEleEngenheiros(); // render(): mapa/lista filtrados também refletem a mudança
  });
  // "Agendar vistoria" abre um diálogo próprio (mesmo padrão do de "Inserir
  // relatório" logo abaixo) com data planejada + responsável.
  const agendaDialogBg=pane.querySelector('#eleAgendaDialogBg');
  const agendaTrigger=pane.querySelector('#eleAbrirAgenda');
  if(agendaTrigger&&agendaDialogBg){
    const agendaDialogX=pane.querySelector('#eleAgendaDialogX');
    agendaTrigger.onclick=()=>{ agendaDialogBg.hidden=false; };
    if(agendaDialogX) agendaDialogX.onclick=()=>{ agendaDialogBg.hidden=true; };
    agendaDialogBg.addEventListener('click',e=>{ if(e.target===agendaDialogBg) agendaDialogBg.hidden=true; });
  }
  const agendaForm=pane.querySelector('#eleAgendaForm');
  if(agendaForm) agendaForm.addEventListener('submit',async e=>{
    e.preventDefault();
    const data=pane.querySelector('#eleAgendaData').value;
    const resp=pane.querySelector('#eleAgendaResp').value.trim();
    const elErroAgenda=pane.querySelector('#eleAgendaErro');
    const setErroAgenda=m=>{ if(elErroAgenda){ elErroAgenda.textContent=m||''; elErroAgenda.hidden=!m; } };
    if(!data){ setErroAgenda('Informe a data planejada.'); return; }
    if(data<hojeISOLocal()){ setErroAgenda('A data planejada não pode ser anterior a hoje.'); return; }
    if(!resp){ setErroAgenda('Informe o responsável.'); return; }
    // uma obra não pode ter dois agendamentos abertos ao mesmo tempo (o banco também barra)
    if(agendamentoAbertoDe(o)){ setErroAgenda('Esta obra já tem um agendamento aberto. Cancele-o ou confirme a vistoria antes de agendar outro.'); return; }
    setErroAgenda('');
    const btnSalvar=pane.querySelector('#eleAgendaBtnSalvar');
    btnSalvar.disabled=true; const txtOriginal=btnSalvar.textContent; btnSalvar.textContent='Agendando…';
    try{
      const{data:sessao}=await window.sbClient.auth.getSession();
      const email=sessao&&sessao.session&&sessao.session.user?sessao.session.user.email:'';
      // resto "aberto" no banco que a leitura já trata como fechado (relatório posterior; o UPDATE de
      // fechamento falhou antes): fecha agora, senão o índice único de agendamento aberto barra o novo
      const velho=o.agendamentoEletrica;
      if(velho && !velho.realizada_em){
        const{data:fch,error:efch}=await window.sbClient.from(SB_ELETRICA_AGENDA)
          .update({realizada_em:new Date().toISOString()}).eq('id',velho.id).is('realizada_em',null).select('id');
        if(efch||!fch||!fch.length) throw efch||new Error('não consegui fechar o agendamento anterior');
      }
      const{data:inserida,error}=await window.sbClient.from(SB_ELETRICA_AGENDA)
        .insert({id_obra:o.id_obra,data_planejada:data,responsavel_nome:resp,criado_por_email:email||''})
        .select(ELETRICA_AGENDA_COLS).single();
      if(error) throw error;
      o.agendamentoEletrica=inserida;
      pane.innerHTML=buildEletricaPane(o);
      wireEletricaPane(o);
      invalidateSessionCache(); render(); renderEleEngenheiros(); // render(): mapa/lista filtrados também refletem a mudança
    }catch(err){
      setErroAgenda(err&&err.code==='23505'
        ? 'Esta obra já tem um agendamento aberto (alguém acabou de agendar). Feche e reabra a obra para ver.'
        : 'Não consegui salvar o agendamento agora. Tente novamente.');
      btnSalvar.disabled=false; btnSalvar.textContent=txtOriginal;
    }
  });
  // "Inserir relatório" abre o diálogo com o formulário/dropzone — antes ficava
  // sempre aberto na aba (pedido do usuário, 24/09/2026).
  const dialogBg=pane.querySelector('#eleDialogBg');
  const trigger=pane.querySelector('#eleAbrirForm');
  if(trigger&&dialogBg){
    const dialogX=pane.querySelector('#eleDialogX');
    trigger.onclick=()=>{ dialogBg.hidden=false; };
    if(dialogX) dialogX.onclick=()=>{ dialogBg.hidden=true; };
    dialogBg.addEventListener('click',e=>{ if(e.target===dialogBg) dialogBg.hidden=true; });
  }
  const form=pane.querySelector('#eleForm'); if(!form) return; // sem permissão: formulário não existe
  const drop=form.querySelector('#eleDrop'), input=form.querySelector('#eleFile');
  const btn=form.querySelector('#eleBtnEnviar'), elErro=form.querySelector('#eleErro');
  const elNome=form.querySelector('#eleArquivoNome');
  const elNup=form.querySelector('#eleNup');
  elNup.addEventListener('input',()=>{ elNup.value=mascaraNup(elNup.value); });
  let arquivo=null;

  function setErro(msg){ elErro.textContent=msg||''; elErro.hidden=!msg; }
  function limparSelecao(){ arquivo=null; elNome.hidden=true; elNome.textContent=''; btn.disabled=true; }
  function selecionarArquivo(f){
    setErro('');
    if(!ELE_TIPOS_ACEITOS[f.type]){ limparSelecao(); setErro('Envie um arquivo PDF, DOC ou DOCX.'); return; }
    if(f.size>ELE_TAMANHO_MAX){ limparSelecao(); setErro('Arquivo maior que o limite de 20MB.'); return; }
    arquivo=f; elNome.textContent=f.name; elNome.hidden=false; btn.disabled=false;
  }

  drop.onclick=()=>input.click();
  drop.onkeydown=e=>{ if(e.key==='Enter'||e.key===' '){ e.preventDefault(); input.click(); } };
  ['dragenter','dragover'].forEach(ev=>drop.addEventListener(ev,e=>{ e.preventDefault(); drop.classList.add('over'); }));
  ['dragleave','drop'].forEach(ev=>drop.addEventListener(ev,e=>{ e.preventDefault(); drop.classList.remove('over'); }));
  drop.addEventListener('drop',e=>{ if(e.dataTransfer.files[0]) selecionarArquivo(e.dataTransfer.files[0]); });
  input.addEventListener('change',()=>{ if(input.files[0]) selecionarArquivo(input.files[0]); });
  // solto fora da caixa mas ainda dentro da aba: sem isso o navegador navega pro
  // arquivo (sai do SPA) — mesmo guard de curva_abc.js:943-944, aplicado ao pane.
  // atribuição (e não addEventListener): wireEletricaPane roda a cada render e acumulava um par de ouvintes por vez
  pane.ondragover=e=>e.preventDefault();
  pane.ondrop=e=>{ e.preventDefault(); if(e.target===drop||drop.contains(e.target)) return; if(e.dataTransfer.files[0]) selecionarArquivo(e.dataTransfer.files[0]); };

  form.onsubmit=async(e)=>{
    e.preventDefault();
    const dataVistoria=form.querySelector('#eleData').value;
    const responsavel=form.querySelector('#eleResp').value.trim();
    const observacao=form.querySelector('#eleObs').value.trim();
    const nupProcesso=elNup.value.trim();
    if(!arquivo){ setErro('Selecione um arquivo.'); return; }
    if(!dataVistoria){ setErro('Informe a data da vistoria.'); return; }
    // data futura viraria "vistoriada" antes de acontecer (o formulário é novalidate: o atributo max não barra)
    if(dataVistoria>hojeISOLocal()){ setErro('A data da vistoria não pode ser futura.'); return; }
    if(!responsavel){ setErro('Informe o responsável.'); return; }
    // exige o NUP do processo aberto no SUITE (pedido do usuário, 29/09/2026): o
    // relatório tem que ser encaminhado por lá ao fiscal responsável, não só
    // anexado aqui. Validado ANTES do upload pro Drive — sem isso um NUP inválido só
    // apareceria depois de já ter gasto o upload inteiro.
    if(!nupProcesso){ setErro('Informe o número NUP do processo aberto no SUITE.'); return; }
    if(!NUP_REGEX.test(nupProcesso)){ setErro('NUP incompleto. Use o formato 00000.000000/0000-00.'); return; }
    setErro('');
    btn.disabled=true; const txtOriginal=btn.textContent; btn.textContent='Enviando…';
    let drive, tokenJson;
    try{
      const {data:sessao}=await window.sbClient.auth.getSession();
      const token=sessao&&sessao.session?sessao.session.access_token:null;
      const emailUsuario=sessao&&sessao.session&&sessao.session.user?sessao.session.user.email:'';
      if(!token) throw new Error('Sua sessão do GECOPE expirou. Entre novamente.');
      const tokenResp=await fetch(`${SB_URL}/functions/v1/eletrica-drive-token`,{
        method:'POST',
        headers:{'Content-Type':'application/json',Authorization:'Bearer '+token,apikey:SB_KEY},
        body:JSON.stringify({id_obra:o.id_obra,arquivo_mime:arquivo.type,arquivo_tamanho_bytes:arquivo.size}),
      });
      tokenJson=await tokenResp.json().catch(()=>({}));
      if(!tokenResp.ok||!tokenJson.ok) throw new Error(tokenJson.erro||'Não consegui autorizar o envio agora. Tente novamente.');

      const nomeSeguro=responsavel.replace(/[\\/:*?"<>|]/g,'-');
      const nomeNoDrive=`${dataVistoria}_${nomeSeguro}_${arquivo.name}`;
      drive=await uploadParaDrive(tokenJson.accessToken,tokenJson.folderId,arquivo,nomeNoDrive);

      const {error:erroInsert}=await window.sbClient.from('eletrica_vistorias').insert({
        id_obra:o.id_obra, data_vistoria:dataVistoria, responsavel_nome:responsavel, nup_processo:nupProcesso, observacao:observacao||null,
        arquivo_nome_original:arquivo.name, arquivo_mime:arquivo.type, arquivo_tamanho_bytes:arquivo.size,
        drive_file_id:drive.id, drive_folder_id:tokenJson.folderId, drive_web_view_link:drive.webViewLink||null,
        criado_por_email:emailUsuario||'',
      });
      if(erroInsert) throw new Error('O arquivo foi enviado ao Drive, mas não consegui salvar o registro: '+erroInsert.message);
    }catch(err){
      setErro((err&&err.message)||'Não consegui enviar o relatório agora. Tente novamente.');
      btn.disabled=false; btn.textContent=txtOriginal;
      return;
    }
    // Envio e gravação JÁ confirmados neste ponto — uma falha daqui em diante é só de
    // ATUALIZAÇÃO DA TELA, não do envio. Tratada à parte para não fazer o usuário
    // reenviar (e duplicar) um relatório que já foi salvo com sucesso.
    try{
      // regra: enviar o relatório FECHA o agendamento aberto (realizada_em). Se o UPDATE falhar ou a
      // RLS bloquear, nada se perde: agAbertoCom() já trata como fechado o agendamento anterior a um
      // relatório; só não fica gravado. Por isso não bloqueia o fluxo.
      const aberto=agendamentoAbertoDe(o);
      if(aberto){
        try{
          const{data:fechado,error:erroFecha}=await window.sbClient.from(SB_ELETRICA_AGENDA)
            .update({realizada_em:new Date().toISOString()}).eq('id',aberto.id).is('realizada_em',null).select(ELETRICA_AGENDA_COLS);
          if(!erroFecha&&fechado&&fechado.length) o.agendamentoEletrica=fechado[0];
          else console.warn('não consegui fechar o agendamento após o relatório:',erroFecha&&erroFecha.message);
        }catch(e){ console.warn('não consegui fechar o agendamento após o relatório:',e.message); }
      }
      const novo=await fetchEletricaVistorias([o.id_obra]);
      o.relatoriosEletrica=novo[o.id_obra]||[];
      pane.innerHTML=buildEletricaPane(o);
      wireEletricaPane(o);
      invalidateSessionCache(); render(); renderEleEngenheiros(); // render(): mapa/lista filtrados e painéis "Elétrica"/"Engenheiros" refletem o novo relatório
    }catch(err){
      setErro('Relatório enviado com sucesso, mas não consegui atualizar a lista aqui. Feche e reabra esta obra para ver.');
      btn.textContent=txtOriginal;
    }
  };
}
// troca de aba: cada openModal() reconstrói o innerHTML do zero, então os listeners
// são refeitos a cada abertura — igual ao padrão já usado pro botão de fechar/comissão.
function wireModalTabs(){
  const tabs=[...document.querySelectorAll('.modal .mtab')];
  const body=document.querySelector('.modal .mbody');
  const top=document.querySelector('.modal .mtop');
  tabs.forEach(t=>t.onclick=()=>{
    tabs.forEach(x=>{ const on=x===t; x.classList.toggle('on',on); x.setAttribute('aria-selected',String(on)); });
    document.querySelectorAll('.modal .mpane').forEach(p=>{ p.hidden=p.dataset.pane!==t.dataset.tab; });
    if(body) body.dataset.tab=t.dataset.tab;
    if(top) top.dataset.tab=t.dataset.tab;
    // telas estreitas: as abas não cabem todas; traz a aba ativa para dentro da faixa
    // rolável (block:'nearest' evita pulo vertical da página).
    try{ t.scrollIntoView({inline:'nearest',block:'nearest'}); }catch(_){}
  });
}
// mesmo padrão do botão de comissão (Dados Gerais), generalizado pros 2 toggles de
// lista de aditivo (valor/prazo) — reconstruído a cada openModal(), então não precisa
// de delegação de evento nem de limpar listener velho.
function wireAdToggles(){
  document.querySelectorAll('.modal .adToggle, .modal .dsh-tile[data-target], .modal .dd-cab').forEach(btn=>{
    btn.onclick=ev=>{
      if(ev&&ev.target.closest&&ev.target.closest('.kpi-info')) return;
      const el=document.getElementById(btn.dataset.target); if(!el) return;
      const willOpen=el.hidden;
      el.hidden=!willOpen; btn.setAttribute('aria-expanded',String(willOpen));
      const car=btn.querySelector('.adToggle-car'); if(car) car.textContent=willOpen?'▴':'▾';
      // Abriu por um ladrilho lá em cima, a lista pode estar fora da tela — sem isso o
      // clique "não faz nada" aos olhos de quem não rolou a janela primeiro.
      if(willOpen) requestAnimationFrame(()=>el.scrollIntoView({behavior:'smooth',block:'nearest'}));
    };
  });
  // números da linha do cartão do tempo médio: os que têm data-card ("fiscais", "despachos") abrem o cartão deles
  document.querySelectorAll('.modal .dd-n[data-card]').forEach(n=>{
    n.onclick=()=>{
      const cab=document.querySelector('.modal .dd-cab[data-target="'+n.dataset.card+'"]'); if(!cab) return;
      if(cab.getAttribute('aria-expanded')!=='true') cab.click();
      else document.getElementById(n.dataset.card).scrollIntoView({behavior:'smooth',block:'nearest'});
    };
  });
  // Ladrilho que só aponta pra uma seção JÁ visível (ex.: "Fiscais no período" → os
  // cartões de Fiscalização, que nunca ficam escondidos) — sem esconder/mostrar, só rola.
  document.querySelectorAll('.modal .dsh-tile[data-scrollto]').forEach(btn=>{
    btn.onclick=ev=>{
      if(ev&&ev.target.closest&&ev.target.closest('.kpi-info')) return;
      const el=document.getElementById(btn.dataset.scrollto); if(!el) return;
      el.scrollIntoView({behavior:'smooth',block:'start'});
    };
  });
}
// Modo "só a ficha" (?embed=1&ficha=1): a página é aberta pelo módulo Processos num iframe por cima da lista deles
// (ver "Ficha da obra" em modules/processos/processos.js). Ela só mostra a ficha, aberta por pedido do pai.
const FICHA_SO=document.documentElement.classList.contains('ficha-so');
function avisaPaiFicha(msg){ try{ window.parent.postMessage(msg,location.origin); }catch(e){} }
function closeModal(){ destroyLocMini(); _lastModalObra=null; _origemProc=null; escondeEdTip(); document.getElementById('modalBg').classList.remove('show'); delete document.getElementById('modal').dataset.rpDistrito; delete document.getElementById('modal').dataset.rpJanela;
  if(FICHA_SO) avisaPaiFicha({tipo:'gecope-ficha-fechada'}); }
// Fecha OU volta um nível: se a janela do fiscal está aberta por cima de um distrito
// (o botão "#modalVoltar" existe), Esc e clicar fora devem se comportar como o próprio
// "← Voltar" faria — não só o clique nele. Sem isso os dois gestos mais comuns de
// dispensar um modal reabriam exatamente o beco que a E5 devia fechar (achado do
// rev-produto, 2026-09-18): o "✕" ganhava o "Voltar", mas Esc/clicar fora continuavam
// pulando direto pro mapa, perdendo a janela de distrito de origem.
// `closeModal` não limpa o innerHTML do `#modal` (só esconde), então "#modalVoltar" da
// última janela renderizada continua existindo no DOM, escondido, depois de fechar. Sem
// este guard, apertar Esc DEPOIS de já ter fechado tudo clicaria nesse botão fantasma e
// REABRIRIA o modal — pior que o beco original. Só age com o modal de fato visível.
function fecharOuVoltar(){
  if(_metaPop){ fechaMetaPop(); return; }   // a janelinha da meta é a camada de cima
  // diálogos da aba Elétrica ("novo relatório"/"agendar vistoria") são uma camada
  // acima do modal — Esc fecha o que estiver aberto primeiro, mesmo padrão de
  // early-return por camada já usado no handler de Esc que limpa a seleção combinada
  // (checa modalBg/.msel.on/fullscreen abaixo).
  if(locDialogoAberto()){ fechaLocDialogo(); return; } // diálogo do mapa de cadastro da localização
  for(const id of ['eleDialogBg','eleAgendaDialogBg']){
    const dlg=document.getElementById(id);
    if(dlg&&!dlg.hidden){ dlg.hidden=true; return; }
  }
  if(!document.getElementById('modalBg').classList.contains('show')) return;
  const v=document.getElementById('modalVoltar'); if(v){ v.click(); return; } closeModal();
}
document.getElementById('modalBg').addEventListener('click',e=>{ if(e.target.id==='modalBg') fecharOuVoltar(); });
// Obra do pedido do Processos: pelo município quando ele é conhecido (o mesmo critério de obraDoProcesso); sem
// município, só vale se o código for único em todo o estado — na dúvida, não abre a ficha de outra obra.
function acharObraPorCodigo(codigo,municipio){
  const igual=x=>String(x.codigo_obra==null?'':x.codigo_obra).trim()===codigo;
  const cod=municipio?NAMEIDX[normTxt(municipio)]:null;
  if(cod&&DB.municipios[cod]) return DB.municipios[cod].obras.find(igual)||null;
  const achadas=[];
  for(const c in DB.municipios) for(const o of DB.municipios[c].obras) if(igual(o)) achadas.push(o);
  return achadas.length===1?achadas[0]:null;
}
// Espera a carga das obras (a página acabou de abrir, ou nem terminou de carregar) e abre a ficha. O resultado volta
// ao pai, que mostra o carregando ou o aviso.
function abrirFichaPedida(d){
  const codigo=String(d.codigo_obra==null?'':d.codigo_obra).trim();
  const resp=(ok,motivo)=>avisaPaiFicha({tipo:'gecope-ficha-resultado',ok,motivo:motivo||null});
  if(!codigo){ resp(false,'sem-vinculo'); return; }
  const inicio=Date.now();
  const abre=()=>{
    const o=acharObraPorCodigo(codigo,d.municipio);
    if(!o){ resp(false,'sem-obra'); return; }
    const modal=document.getElementById('modal');
    _origemProc=null; delete modal.dataset.rpJanela;   // sem janela de origem: "✕" e não "← Voltar"
    openModal(o);
    modal.scrollTop=0;
    resp(true);
  };
  if(_cargaOk){ abre(); return; }
  // ainda carregando: abre no instante em que a carga termina (sem esperar um ciclo de verificação);
  // o intervalo só vigia erro e tempo esgotado
  _esperaCarga.push(abre);
  const vigia=setInterval(()=>{
    if(_cargaOk){ clearInterval(vigia); return; }
    const erro=document.getElementById('dataError');
    const falha=(erro&&!erro.hidden)?'erro':(Date.now()-inicio>45000?'tempo':null);
    if(!falha) return;
    clearInterval(vigia);
    const i=_esperaCarga.indexOf(abre); if(i>=0) _esperaCarga.splice(i,1);
    resp(false,falha);
  },250);
}
if(FICHA_SO){
  window.addEventListener('message',e=>{
    if(e.origin!==location.origin || e.source!==window.parent) return;
    const d=e.data; if(!d) return;
    if(d.tipo==='gecope-abrir-ficha') abrirFichaPedida(d);
    else if(d.tipo==='gecope-ficha-fechar' && document.getElementById('modalBg').classList.contains('show')) closeModal();
  });
  avisaPaiFicha({tipo:'gecope-ficha-pronta'});
}
// E5 — a janela de distrito lista a equipe em linhas (.frow), e cada uma abre o painel
// daquele fiscal por cima. #modal fica fora de #body, então precisa do próprio listener.
// `dataset.rpDistrito` (gravado por abreModalDistrito, sobrevive à troca de innerHTML)
// é de onde a janela do fiscal sabe que foi aberta por cima de um distrito, e não do
// ranking lateral — é essa origem que decide se o cabeçalho mostra "← Voltar" ou "✕".
document.getElementById('modal').addEventListener('click',e=>{
  const mb=e.target.closest('.metaBtn');
  if(mb){ abreMetaPop(mb); return; }
  const fb=e.target.closest('.fichaBtn');
  if(fb){ abreFichaDoProcesso(fb); return; }
  const per=e.target.closest('[data-rp-per]');
  if(per){ trocaPeriodoJanela(per.dataset.rpPer); return; }
  const fc=e.target.closest('.frow');
  if(fc){ abreModalFiscal(fc.dataset.mat,document.getElementById('modal').dataset.rpDistrito); return; }
});
document.getElementById('modal').addEventListener('keydown',e=>{
  if(e.key!=='Enter'&&e.key!==' ') return;
  const fc=e.target.closest('.frow');
  if(fc){ e.preventDefault(); abreModalFiscal(fc.dataset.mat,document.getElementById('modal').dataset.rpDistrito); return; }
  const tl=e.target.closest('.dsh-tile[role="button"],.dd-cab[role="button"],.dd-n[role="button"]');
  if(tl && !e.target.closest('.kpi-info')){ e.preventDefault(); tl.click(); }
});
document.addEventListener('keydown',e=>{ if(e.key==='Escape') fecharOuVoltar(); });
// Esc limpa a seleção combinada (Ctrl+clique) — mas só quando não há nada "mais
// em cima" pra fechar primeiro (modal aberto, dropdown de filtro aberto), senão
// um só Esc fecharia o modal E perderia a seleção ao mesmo tempo, e só fora de
// tela cheia: dentro dela o navegador reserva o Esc pra sair da tela cheia (não
// dá pra bloquear isso por código, é assim de propósito, por segurança — já
// tentamos religar a tela cheia em seguida e não é confiável, o navegador
// bloqueia de propósito essa reentrada). Sair da tela cheia (botão OU Esc) nunca
// mexe na seleção — ela só é limpa clicando em espaço vazio do mapa (ver
// map.on('click',...) mais abaixo) ou no botão/chip dedicados no painel.
document.addEventListener('keydown',e=>{
  if(e.key!=='Escape' || !st.sel) return;
  if(document.getElementById('modalBg').classList.contains('show')) return;
  if(document.querySelector('.msel.on')) return;
  if(document.fullscreenElement) return;
  if(isSiblingPopoverOpen()) return; // mesma regra: fecha o popover de irmãos primeiro, não perde a seleção no mesmo Esc
  clearSelection();
});
// Etapa C: genérico — qualquer chave de st.f que seja um Set com itens conta como
// filtro ativo (não só as que já têm def em FILTER_DEFS).
// 'obras' agora FILTRA (status Em Execução/Paralisada — Q5 do grill de 25/09/2026),
// diferente do antigo 'atencao' (universo inteiro, sem efeito no mapa): qualquer
// categoria selecionada, incluindo 'obras', conta como filtro ativo.
function hasActiveFilter(){ return !!st.f.q || Object.keys(st.f).some(k=>st.f[k] instanceof Set && st.f[k].size>0)
  || (st.metric==='eletrica' && !!eleFiltroCategoria); }
// Etapa C — sufixo "· N contrato(s) encontrado(s)" na linha de escopo do painel,
// visível em TODOS os níveis quando há filtro ativo (o nível Estado/Distritos já
// tinha o seu; aqui cobre distrito, município e seleção combinada). N sai de
// aggIds → obrasOf → passF, a mesma fonte de tudo no painel.
function resultsSuffix(ids){
  if(!hasActiveFilter()) return '';
  const n=aggIds(ids).obras;
  return ` · <b>${NUM.format(n)}</b> contrato${n===1?'':'s'} encontrado${n===1?'':'s'}`;
}
// Descreve o recorte REAL, não o nível de navegação. scopeIds() também honra
// st.sel (Ctrl+clique) e st.hoverGroup (mouse sobre um distrito no nível 1) — e
// passar o mouse é o gesto mais comum do mapa. Derivar o rótulo só de st.level
// fazia o painel trocar os números para um distrito e continuar escrito
// "Ceará . Todos os Distritos Operacionais".
function escopoReplanTxt(){
  if(st.sel && st.sel.ids.size){
    const k=st.sel.kind==='group'?'distrito':'município', n=st.sel.ids.size;
    return `${NUM.format(n)} ${k}${n===1?'':'s'} selecionado${n===1?'':'s'}`;
  }
  if(st.level===1 && st.hoverGroup!=null){
    const nome=grpById(st.hoverGroup).nome.replace(/^D\.O\.\s*/,'');
    return `Obras em ${nome}`;
  }
  if(st.level<=1) return 'Ceará . Todos os Distritos Operacionais';
  if(st.level===2) return `Obras em ${grpById(st.group).nome.replace(/^D\.O\.\s*/,'')}`;
  return `Obras em ${DB.municipios[st.city].nome}`;
}
// dias com uma casa decimal. fmtPct1 fazia o mesmo, mas o nome dela promete
// percentual e mentia no call site.
function fmtDias(v){ return v.toFixed(1).replace('.',',')+' dias'; }
// Tempo MÉDIO em dias inteiros (usuário, 2026-10-07): a casa decimal de uma média sobre poucos despachos é falsa
// precisão e poluía as janelas. Tempo de UM processo continua em fmtDias (valor medido, não média).
function fmtDiasMedia(v){ const n=Math.round(v); return NUM.format(n)+' dia'+(n===1?'':'s'); }
// anel de rosca com N fatias (usuário, 2026-09-17: Atrasado × No prazo × Sem prazo dentro
// da Fiscalização). Cor só por classe CSS (`cls`), nunca hex aqui — mesma regra do
// quadrante (docs/painel-fiscais/revisores.md, rev-aderencia). Fatias de tamanho 0 não
// desenham arco (dasharray zerado gera artefato visual).
function donutMulti(segs,size){
  size=size||118;
  const total=segs.reduce((s,x)=>s+x.n,0);
  const stroke=Math.round(size*.17), r=(size-stroke)/2, c=2*Math.PI*r, cx=size/2, cy=size/2;
  const aria=segs.map(s=>`${s.label}: ${NUM.format(s.n)}`).join(', ');
  if(!total) return `<svg viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" role="img" aria-label="Sem processos">
    <circle class="donut-track" cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke-width="${stroke}"/></svg>`;
  let acc=0;
  const arcos=segs.filter(s=>s.n>0).map(s=>{
    const len=c*(s.n/total), offset=-acc; acc+=len;
    return `<circle class="donut-seg ${s.cls}" cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke-width="${stroke}" `
      +`stroke-dasharray="${len.toFixed(2)} ${(c-len).toFixed(2)}" stroke-dashoffset="${offset.toFixed(2)}" `
      +`transform="rotate(-90 ${cx} ${cy})"><title>${escHtml(s.label)}: ${NUM.format(s.n)} (${fmtPct1(s.n/total*100)}%)</title></circle>`;
  }).join('');
  return `<svg viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" role="img" aria-label="${escHtml(aria)}">
    <circle class="donut-track" cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke-width="${stroke}"/>${arcos}
    <text class="donut-ctr" x="${cx}" y="${cy}" text-anchor="middle" dominant-baseline="central">${NUM.format(total)}</text></svg>`;
}
// legenda da rosca: dot + rótulo + valor + percentual, uma linha por fatia com n > 0.
function donutLeg(segs){
  const total=segs.reduce((s,x)=>s+x.n,0);
  return `<div class="donut-leg">${segs.filter(s=>s.n>0).map(s=>
    `<div class="donut-leg-i"><span class="donut-dot ${s.cls}"></span>`
    +`<span class="donut-leg-l">${escHtml(s.label)}</span>`
    +`<span class="donut-leg-v">${NUM.format(s.n)} <span class="donut-leg-p">(${total?fmtPct1(s.n/total*100):'0,0'}%)</span></span></div>`
  ).join('')}</div>`;
}
// ---- painel do modo Replanilhamentos (E3) ----
// Ordem de leitura da lista de processos: quem está parado na fila há mais tempo primeiro,
// depois o que está na GECOPE, o histórico já despachado (mais recente antes) e, no fim, os
// arquivados no meio do trâmite.
function rpOrdemProc(a,b){
  const pos=p=>p.naFila?0:p.despachado?2:p.foraDoCiclo?3:1;
  if(pos(a)!==pos(b)) return pos(a)-pos(b);
  // na fila sem dias na unidade (ainda tramitando até o fiscal) vai para o fim da fila
  if(a.naFila) return (b.diasNaUnidade??-1)-(a.diasNaUnidade??-1);
  if(a.despachado) return String(b.dataDespacho||'').localeCompare(String(a.dataDespacho||''));
  return 0;
}
// ---- Ficha da obra a partir de um processo (pedido do usuário, 2026-10-05) ----
// Todo processo listado (cartão do distrito/da cidade, linha do fiscal) ganha um botão só de ícone ao
// lado do número, que abre a ficha da obra dele. A obra é achada pelo codigo_obra no município do
// processo (mesma origem das duas bases). Sem obra carregada (encerrada: sai de contratos_edificacao,
// ver mapProcesso), o botão aparece apagado e diz o porquê, para as linhas não mudarem de alinhamento.
// Aberto de dentro de uma janela do modo Replanilhamentos, o "← Voltar" da ficha reabre aquela mesma
// janela no mesmo ponto: rolagem, listas abertas e período (que é global) — e destaca o processo de origem.
function obraDoProcesso(p){
  if(!p.codigo_obra) return null;
  const m=p.municipioCod?DB.municipios[p.municipioCod]:null;
  return (m&&m.obras.find(x=>x.codigo_obra===p.codigo_obra))||null;
}
function fichaBtn(p){
  const ok=!!obraDoProcesso(p);
  const rot=ok?'Ficha da obra':(p.codigo_obra?'Obra encerrada':'Processo sem obra vinculada');
  return `<button type="button" class="fichaBtn" data-ficha-proc="${escHtml(String(p.id))}" title="${rot}" aria-label="${ok?'Abrir a ficha da obra do processo '+escHtml(p.processo):rot}"${ok?'':' aria-disabled="true"'}>${RS_ICO.ficha}</button>`;
}
// Segundo botão ao lado do NUP (usuário, 2026-10-07): abre o processo no SUITE, onde se vê o histórico de tramitação.
// Mesma URL de botaoAbrirSuite()/processos.js (NUP só com dígitos, senão o SUITE devolve 404); é um link, não precisa de listener.
function suiteBtn(p){
  const limpo=String(p.processo||'').replace(/\D/g,'');
  if(!limpo) return '';
  const rot='Ver histórico no SUITE';
  return `<a class="fichaBtn suiteBtn" href="https://suite.ce.gov.br/consultar-processo/${limpo}" target="_blank" rel="noopener noreferrer" title="${rot}" aria-label="${rot} — processo ${escHtml(p.processo)}">${RS_ICO.suite}</a>`;
}
const FICHA_CHAVE_PROCESSO='__processo__';
let _origemProc=null;   // estado da janela de onde a ficha foi aberta; vive enquanto a ficha estiver aberta
// rolagem + listas abertas (botões .adToggle e <details> "Ver os outros N") de uma janela do modal
function estadoJanela(modal){
  return {
    rolagem:modal.scrollTop,
    abertos:[...modal.querySelectorAll('[data-target][aria-expanded="true"]')].map(x=>x.dataset.target),
    detalhes:[...modal.querySelectorAll('details.ver-resto')].map((d,i)=>d.open?i:-1).filter(i=>i>=0),
  };
}
function aplicaEstadoJanela(modal,est){
  est.abertos.forEach(id=>{
    const el=document.getElementById(id); if(!el) return;
    el.hidden=false;
    modal.querySelectorAll('[data-target="'+id+'"]').forEach(btn=>{
      btn.setAttribute('aria-expanded','true');
      const car=btn.querySelector('.adToggle-car'); if(car) car.textContent='▴';
    });
  });
  const dets=modal.querySelectorAll('details.ver-resto');
  est.detalhes.forEach(i=>{ if(dets[i]) dets[i].open=true; });
  modal.scrollTop=est.rolagem;
}
function abreFichaDoProcesso(btn){
  if(btn.getAttribute('aria-disabled')==='true') return;
  const p=PROCESSOS.find(x=>String(x.id)===btn.dataset.fichaProc); if(!p) return;
  const o=obraDoProcesso(p); if(!o) return;
  const modal=document.getElementById('modal');
  // só as janelas de distrito/fiscal têm para onde voltar; no painel lateral a ficha abre por cima do
  // mapa e fechar já devolve o painel como estava
  if(btn.closest('#modal') && modal.dataset.rpJanela){
    _origemProc={...estadoJanela(modal), janela:modal.dataset.rpJanela, pid:String(p.id)};
    openModal(o,FICHA_CHAVE_PROCESSO);
  } else {
    _origemProc=null;
    openModal(o);
  }
  modal.scrollTop=0;   // openModal não zera a rolagem: a ficha herdaria a da janela de origem
}
function voltaParaProcesso(){
  const s=_origemProc; _origemProc=null;
  if(!s){ closeModal(); return; }
  const modal=document.getElementById('modal');
  const [tipo,a,b]=s.janela.split('|');
  if(tipo==='d') abreModalDistrito(a); else abreModalFiscal(a,b||undefined);
  if(_lastModalObra){ closeModal(); return; }   // a janela de origem não abriu (sem dados): não deixar a ficha sem saída
  aplicaEstadoJanela(modal,s);
  realcaProcessoNaJanela(modal,s.pid);
}
// destaca (e foca o botão de ficha de) um processo da janela que acabou de ser reaberta
function realcaProcessoNaJanela(modal,pid){
  // o mesmo processo pode estar em mais de um cartão (Processos/Despachos e Obras): fica a linha que está à vista
  const linhas=[...modal.querySelectorAll('[data-pid="'+pid+'"]')];
  const linha=linhas.find(l=>l.offsetParent!==null)||linhas[0]; if(!linha) return;
  const mr=modal.getBoundingClientRect(), lr=linha.getBoundingClientRect();
  if(lr.top<mr.top+60||lr.bottom>mr.bottom-20) linha.scrollIntoView({block:'center'});
  linha.classList.add('proc-volta');
  linha.addEventListener('animationend',()=>linha.classList.remove('proc-volta'),{once:true});
  const b=linha.querySelector('.fichaBtn'); if(b) b.focus({preventScroll:true});
}
// ---- Meta do processo editável na janela do fiscal (pedido do usuário, 2026-10-05) ----
// Mesma regra do módulo Processos: só administrador altera a meta manualmente (o trigger
// processos_restringir_prioridade_meta recusa o resto), então o botão nem aparece para os demais. Grava o mesmo campo
// (processos.data_compromisso_fiscal), o histórico (historico_metas) e a atividade — o módulo Processos mostra a meta
// nova ao carregar. O `meta:<processo>` do localStorage também é atualizado: é o cache que aquele módulo usa quando o
// banco não traz data, e uma meta removida aqui "ressuscitaria" por ele.
function ehAdmin(){ return USER_PAPEL==='admin'; }
function metaBtnHtml(p){
  const nome=escHtml(p.processo);
  return p.dataMeta
    ? `<button type="button" class="metaBtn" data-meta-pid="${escHtml(String(p.id))}" title="Alterar a meta" aria-label="Alterar a meta do processo ${nome}">`
      +`<b>${fmtDateBR(p.dataMeta)}</b>${RS_ICO.lapis}</button>`
    : `<button type="button" class="metaBtn vazio" data-meta-pid="${escHtml(String(p.id))}" title="Definir a meta" aria-label="Definir a meta do processo ${nome}">`
      +`<span>Definir meta</span>${RS_ICO.lapis}</button>`;
}
let _metaPop=null;
function fechaMetaPop(){
  if(!_metaPop) return;
  const m=document.getElementById('modal');
  document.removeEventListener('mousedown',_metaPop.fora,true); window.removeEventListener('resize',fechaMetaPop);
  if(m) m.removeEventListener('scroll',fechaMetaPop);
  const voltaFoco=_metaPop.btn; _metaPop.el.remove(); _metaPop=null;
  if(voltaFoco&&voltaFoco.isConnected) voltaFoco.focus({preventScroll:true});
}
function abreMetaPop(btn){
  if(!ehAdmin()) return;
  const p=PROCESSOS.find(x=>String(x.id)===btn.dataset.metaPid); if(!p) return;
  const jaAberta=_metaPop&&_metaPop.btn===btn; fechaMetaPop(); if(jaAberta) return;   // clicar de novo no mesmo botão fecha
  const el=document.createElement('div'); el.className='metaPop'; el.setAttribute('role','dialog'); el.setAttribute('aria-label','Meta do processo '+p.processo);
  const dataAtual=/^\d{4}-\d{2}-\d{2}/.test(p.dataMeta||'')?p.dataMeta.slice(0,10):'';
  el.innerHTML=`<div class="metaPop-t">Meta do processo</div><div class="metaPop-n">${escHtml(p.processo)}</div>`
    +`<label class="metaPop-l" for="metaPopData">Data máxima esperada</label>`
    +`<input id="metaPopData" type="date" value="${dataAtual}">`
    +`<div class="metaPop-e" role="alert" hidden></div>`
    +`<div class="metaPop-a">${dataAtual?'<button type="button" class="metaPop-rm">Remover</button>':''}<span class="metaPop-sp"></span>`
    +`<button type="button" class="metaPop-c">Cancelar</button><button type="button" class="metaPop-ok">Salvar</button></div>`;
  document.body.appendChild(el);
  const r=btn.getBoundingClientRect(), w=el.offsetWidth, h=el.offsetHeight;
  el.style.left=Math.max(12,Math.min(r.right-w,window.innerWidth-w-12))+'px';
  el.style.top=(r.bottom+8+h>window.innerHeight-12?Math.max(12,r.top-8-h):r.bottom+8)+'px';
  const fora=e=>{ if(!el.contains(e.target)&&!btn.contains(e.target)) fechaMetaPop(); };
  _metaPop={el,btn,fora};
  document.addEventListener('mousedown',fora,true); window.addEventListener('resize',fechaMetaPop);
  document.getElementById('modal').addEventListener('scroll',fechaMetaPop,{passive:true});
  const inp=el.querySelector('#metaPopData'), err=el.querySelector('.metaPop-e');
  const erro=t=>{ err.textContent=t; err.hidden=!t; };
  const ocupa=on=>el.querySelectorAll('button,input').forEach(x=>{ x.disabled=on; });
  const grava=async iso=>{
    erro(''); ocupa(true);
    try{ await salvaMetaProcesso(p,iso); fechaMetaPop(); }
    catch(e){ ocupa(false); erro('Não foi possível salvar a meta: '+(e&&e.message?e.message:e)); }
  };
  el.querySelector('.metaPop-c').onclick=fechaMetaPop;
  el.querySelector('.metaPop-ok').onclick=()=>{ if(!inp.value){ erro('Escolha uma data ou use Remover.'); inp.focus(); return; } grava(inp.value); };
  const rm=el.querySelector('.metaPop-rm'); if(rm) rm.onclick=()=>grava(null);
  inp.addEventListener('keydown',e=>{ if(e.key==='Enter'){ e.preventDefault(); el.querySelector('.metaPop-ok').click(); } });
  inp.focus();
}
async function salvaMetaProcesso(p,iso){
  const {data,error}=await window.sbClient.from('processos').update({data_compromisso_fiscal:iso}).eq('id',p.id).select('id');
  if(error) throw error;
  if(!data||!data.length) throw new Error('o banco recusou a alteração (só administradores alteram a meta).');
  // dados em memória: a mesma regra da view (atraso = hoje depois da meta, só para quem está na fila do fiscal)
  p.dataMeta=iso||null;
  if(p.raw) p.raw.data_compromisso_fiscal=p.dataMeta;
  if(p.naFila) p.metaEstourada=iso?hojeISOLocal()>iso:null;
  try{ const k='meta:'+p.processo; if(iso) localStorage.setItem(k,iso); else localStorage.removeItem(k); }catch(e){ /* storage bloqueado: só perde o cache */ }
  // histórico e atividade não bloqueiam a tela: a meta já está gravada; falha só vai para o console
  (async()=>{
    try{
      let autor=''; try{ autor=sessionStorage.getItem('sop_user_name')||''; }catch(e){}
      if(!autor){ const {data:s}=await window.sbClient.auth.getSession(); autor=(s&&s.session&&s.session.user&&s.session.user.email)||'Usuário'; }
      const {error:eh}=await window.sbClient.from('historico_metas').upsert([{
        processo_id:p.id, registros:hojeISOLocal(), dias_estipulados:iso?diasAteMeta(iso):null, meta:iso||null, autor
      }],{onConflict:'processo_id,registros,meta,dias_estipulados',ignoreDuplicates:true});
      if(eh) console.error('Falha ao registrar o histórico da meta:',eh.message);
      const acao=iso?`definiu a meta para ${iso.split('-').reverse().join('/')}`:'removeu a meta';
      const {error:ea}=await window.sbClient.from('app_atividades').insert([{
        usuario:autor, perfil:USER_PAPEL||'admin', descricao:`Usuário ${acao} no processo Nº ${p.processo}`, tipo:'PROCESSO',
        contexto:p.processo, obra:p.objeto&&p.objeto!=='—'?p.objeto:'', fiscal:p.fiscalNome||''
      }]);
      if(ea) console.error('Falha ao registrar a atividade da meta:',ea.message);
    }catch(e){ console.error('Falha ao registrar histórico/atividade da meta:',e); }
  })();
  // refaz o painel e a janela do fiscal no mesmo ponto: contagens de atraso, totais do mapa e a linha alterada
  const modal=document.getElementById('modal');
  const [tipo,a,b]=(modal.dataset.rpJanela||'').split('|');
  const est=estadoJanela(modal);
  invalidateAggCache(); render();
  if(tipo==='f'){ abreModalFiscal(a,b||undefined); aplicaEstadoJanela(modal,est); realcaProcessoNaJanela(modal,String(p.id)); }
  else if(tipo==='d'){ abreModalDistrito(a); aplicaEstadoJanela(modal,est); }
}
function procCard(p){
  const estado = p.naFila
    // sem dias: o motivo vem da view; o caso comum é o processo ainda tramitando até o fiscal
    ? (p.diasNaUnidade==null?(/fora da unidade/.test(p.conferencia)||!p.conferencia?'tramitando até o fiscal':'com o fiscal, sem registro no SUITE')
       :`${NUM.format(p.diasNaUnidade)} dia${p.diasNaUnidade===1?'':'s'} com o fiscal`)
    : p.despachado ? (p.dataDespacho?`despachado em ${fmtDateBR(p.dataDespacho)}`:'despachado, sem data')
    : p.foraDoCiclo ? (p.situacao==='arquivado_no_tramite'?'arquivado no trâmite':'aprovado, sem data')
                   : 'na GECOPE';
  // Tempo só do despachado, e só de quem despachou. Sem tempo, diz o porquê quando é regra
  // (aberto já pronto); o caso a conferir fica sem número, nunca com zero.
  const tempo = !p.despachado ? ''
    : p.tempoFiscal!=null ? `${fmtDias(p.tempoFiscal)} no setor`
    : p.abertoJaPronto ? 'aberto já pronto' : '';
  return `<div class="proc${p.metaEstourada?' meta':''}" data-pid="${escHtml(String(p.id))}">`
    +`<div class="proc-h"><span class="proc-id"><span class="proc-n">${escHtml(p.processo)}</span>${fichaBtn(p)}${suiteBtn(p)}</span>`
    +`<span class="proc-s">${escHtml(p.statusTxt)}</span></div>`
    // objeto ausente vem como '—' de mapProcesso: uma linha inteira do cartão para um
    // travessão não diz nada, então ela some
    +(p.objeto&&p.objeto!=='—'?`<div class="proc-o">${escHtml(p.objeto)}</div>`:'')
    +`<div class="proc-m"><span>${escHtml(p.fiscalNome)}</span>`
    +`<span>${escHtml(estado)}${tempo?` · ${escHtml(tempo)}`:''}</span></div>`
    +(p.naFila?`<div class="proc-meta${p.metaEstourada?'':' ok'}">${p.dataMeta?`Meta ${escHtml(fmtDateBR(p.dataMeta))}${p.metaEstourada?' · atrasado':''}`:'Sem data meta'}</div>`:'')+`</div>`;
}
const PROC_LISTA_MAX=15;
// Resto de uma lista cortada em PROC_LISTA_MAX: <details> nativo (sem JS, funciona em painel e em janela), para que
// nenhum processo fique inalcançável atrás de "Mostrando 15 de N".
function restoProcsHtml(resto,fnItem){
  return resto.length?`<details class="ver-resto"><summary>Ver os outros ${NUM.format(resto.length)}</summary>${resto.map(fnItem).join('')}</details>`:'';
}
/* ---- ranking de fiscais por tempo médio (E4) ----
   O mapa compara ÁREAS; esta seção compara PESSOAS, que é a pergunta que sobra depois
   dele: entre os fiscais deste recorte, quem está mais lento. Uma barra horizontal por
   fiscal, do mais lento ao mais rápido — leitura direta, sem eixo nem quadrante para
   explicar antes. O gráfico anterior (dispersão despachos × tempo, com medianas e
   quadrantes) passou por 3 rodadas de revisão, mas exigia explicação verbal para um
   gestor lê-lo; trocado por decisão do usuário em 2026-09-17. O número de despachos
   aparece ao lado de cada barra — explica o volume por trás do tempo, mas não é o que a
   barra mede. */
// Lista compacta de fiscais: os N mais lentos, os N mais rápidos e, entre eles, só a contagem de
// quem ficou de fora; "Ver todos" expande (st.rp.fiscaisAberto). Fixados = fiscais buscados que
// cairiam no meio escondido.
const FQ_LENTOS=5, FQ_RAPIDOS=3, FQ_FIXADOS_MAX=3;
// Agregado por fiscal. NÃO reimplementa as regras de aggProc: agrupa os processos por
// matrícula e chama a mesma função que alimenta os KPIs logo acima, para que o número de
// um fiscal nunca possa divergir do total que o painel afirma três centímetros acima.
// População: quem tem fila hoje OU despacho no período — mais larga que o card FISCAIS
// (2026-09-21: só despacho no período), de propósito: o ranking também é onde um gestor
// vê alguém com fila parada mas nenhum despacho ainda no período, e essa pessoa não pode
// sumir da lista só porque não contribui pro card.
// `procs` já não é filtrado por período (vem de procsDoDistritoRaw/PROCESSOS, histórico
// completo) — o corte de período mora inteiramente dentro de aggProc(), nunca aqui.
function aggFiscais(procs){
  const porMat=new Map(); let semFiscal=0; const semFiscalProcs=[];
  for(const p of procs){
    // Processo sem matrícula não vira linha: "(sem fiscal)" não é uma pessoa, e juntar
    // todos numa linha só criaria um fiscal fantasma com a carga somada de vários. Contado
    // para aparecer no rodapé em vez de encolher a lista em silêncio.
    if(!p.fiscalMat){ semFiscal++; semFiscalProcs.push(p); continue; }
    let a=porMat.get(p.fiscalMat); if(!a){ a=[]; porMat.set(p.fiscalMat,a); }
    a.push(p);
  }
  const lista=[];
  porMat.forEach((ps,mat)=>{
    const a=aggProc(ps);
    // mesma regra do KPI: quem só tem processo na GECOPE não conta como presença
    if(!a.fila && !a.desp) return;
    // o primeiro processo pode ter vindo sem nome (fiscal fora de app_users); outro da mesma matrícula pode tê-lo
    const nome=(ps.find(p=>p.fiscalNome && p.fiscalNome!=='(sem fiscal)')||ps[0]).fiscalNome;
    lista.push({mat, nome, gedop:ps[0].gedop,
                fila:a.fila, desp:a.desp, n:a.nTempo, tempo:a.tempoMedio,
                prontos:a.prontos, semTempo:a.semTempo});
  });
  return {lista, semFiscal, semFiscalProcs};
}
function rpFiscaisRanking(procs){
  const {lista,semFiscal}=aggFiscais(procs);
  // Mesma régua de amostra do mapa, da legenda e dos KPIs: sem despacho COM TEMPO MEDIDO
  // não há média, e sem média não há linha.
  const pts=lista.filter(f=>f.n>=AMOSTRA_MIN);
  // Do mais lento para o mais rápido: a mesma pergunta que o painel inteiro faz.
  pts.sort((a,b)=>b.tempo-a.tempo || b.desp-a.desp || a.nome.localeCompare(b.nome,'pt-BR'));
  // `nFiscais` é o denominador do "N de M" do cabeçalho — a confissão de cobertura
  // parcial que sobrou depois de a seção perder os parágrafos explicativos. É quem DESPACHOU no
  // período, a mesma população do card Fiscais (usuário, 2026-10-13: "44 de 53" não batia com os 45
  // do card porque o 53 somava quem só tem fila hoje, que nunca vira ponto da lista).
  // `nAtuantes` é a população larga (despacho no período OU fila hoje), só para decidir se a seção existe.
  // `semTempoBastante` é o caso que confunde: despachou o bastante, mas os despachos não
  // têm tempo medido no SUITE. Sem esta contagem o leitor vê alguém com 4 despachos fora
  // da lista e conclui que o painel está errado (achado do usuário, 2026-09-17).
  const semTempoBastante=lista.filter(f=>f.n<AMOSTRA_MIN && f.desp>=AMOSTRA_MIN).length;
  return {pts, nFiscais:lista.filter(f=>f.desp>0).length, nAtuantes:lista.length, semFiscal, semTempoBastante};
}
// Lista de fiscais em "pirulitos" (pedido do usuário, 2026-10-05, no lugar das barras): uma linha
// por pessoa — nome à esquerda, haste de 0 até um ponto, tempo à direita. Três leituras que a barra
// não dava: (1) o ponto cresce com o nº de despachos, então média alta sobre 2 despachos não
// parece igual à de 40; (2) a média do recorte é UMA linha vertical que atravessa a lista inteira
// (cada linha desenha o seu trecho, e as linhas encostam umas nas outras), e a dispersão do grupo
// vira uma nuvem de pontos em torno dela; (3) âmbar = mais lento que essa linha, mesma regra de antes.
// Escala linear a partir de 0 (sem zoom nem faixa de tolerância: um limiar novo seria uma segunda
// definição de "lento", diferente da do mapa e do card do topo).
// Nomes longos em colunas estreitas: primeiro nome + iniciais do meio + sobrenome final
// ("DAVI DE ANDRADE CORDEIRO GADELHA" → "Davi A. C. Gadelha"). O nome inteiro vai no title e no
// aria-label, e a janela do fiscal abre no clique.
const FQ_PARTICULAS=new Set(['DE','DA','DO','DAS','DOS','E']);
const FQ_SUFIXOS=new Set(['JUNIOR','JÚNIOR','JR','FILHO','NETO','SOBRINHO']);
function nomeCurtoFiscal(nome){
  const cap=w=>w.charAt(0).toUpperCase()+w.slice(1).toLowerCase();
  const t=String(nome||'').trim().split(/\s+/).filter((w,i)=>w && (i===0||!FQ_PARTICULAS.has(w.toUpperCase())));
  if(t.length<=2) return t.map(cap).join(' ');
  // "Junior", "Filho"… fazem parte do sobrenome: ficam inteiros junto do sobrenome anterior
  const fim=FQ_SUFIXOS.has(t[t.length-1].toUpperCase()) && t.length>=4 ? 2 : 1;
  const meio=t.slice(1,t.length-fim).map(w=>w.charAt(0).toUpperCase()+'.');
  return [cap(t[0]),...meio,...t.slice(t.length-fim).map(cap)].join(' ');
}
// Uma linha. `pos`/`total` só entram no title (posição na ordem do mais lento ao mais rápido).
function fqLinha(p,pos,total,esc){
  const acima=esc.avg!=null&&p.tempo>esc.avg;
  const pct=Math.max(0,Math.min(100,p.tempo/esc.max*100));
  // área proporcional ao volume: 6px (poucos despachos) a 14px (o maior volume da lista)
  const d=(6+8*Math.sqrt(p.n/esc.nmax)).toFixed(1);
  const marca=esc.hits?(esc.hits.has(p.mat)?' hit':' dim'):'';
  const resumo=`${fmtDiasMedia(p.tempo)}, média sobre ${NUM.format(p.n)} despacho${p.n===1?'':'s'}`;
  const fila=p.fila?` · ${NUM.format(p.fila)} na fila agora`:'';
  const tip=`${p.nome} — ${resumo}${fila} · ${pos}º de ${NUM.format(total)}. Clique para ver o painel.`;
  return `<div class="fq-row${acima?' amber':''}${marca}" role="button" tabindex="0" data-mat="${escHtml(p.mat)}"`
    +` title="${escHtml(tip)}" aria-label="${escHtml('Ver painel de '+p.nome+', '+resumo)}">`
    +`<span class="fq-nome">${escHtml(nomeCurtoFiscal(p.nome))}</span>`
    +`<span class="fq-plot"><i class="fq-haste" style="width:${pct}%"></i>`
    +(esc.avg!=null?`<b class="fq-media" style="left:${esc.mediaPct}%"></b>`:'')
    +`<i class="fq-ponto" style="left:${pct}%;width:${d}px;height:${d}px"></i></span>`
    +`<span class="fq-v">${escHtml(fmtDiasMedia(p.tempo))}</span></div>`;
}
// Cabeçalho da régua: o valor da média escrito sobre a linha. O rótulo se ancora pelo lado quando
// a média está perto de uma ponta, para não vazar da coluna.
function fqCabMedia(esc){
  if(esc.avg==null) return '';
  const al=esc.mediaPct>72?' fim':esc.mediaPct<28?' ini':'';
  return `<div class="fq-cab" aria-hidden="true"><span></span><span class="fq-plot">`
    +`<b class="fq-media" style="left:${esc.mediaPct}%"></b>`
    +`<span class="fq-media-r${al}" style="left:${esc.mediaPct}%">média ${escHtml(fmtDiasMedia(esc.avg))}</span></span><span></span></div>`;
}
function fiscaisRankingLista(q,avg,hits){
  const pts=q.pts, total=pts.length;
  const max=Math.max(1,avg||0,...pts.map(p=>p.tempo));
  const esc={avg,max,nmax:Math.max(1,...pts.map(p=>p.n)),hits,
             mediaPct:avg!=null?Math.max(0,Math.min(100,avg/max*100)):null};
  const linha=i=>fqLinha(pts[i],i+1,total,esc);
  const todos=()=>pts.map((_,i)=>linha(i)).join('');
  const escondidos=total-FQ_LENTOS-FQ_RAPIDOS;
  // Sem nada que valha esconder (0 ou 1 fiscal no meio), a lista inteira cabe e o botão não existe.
  if(escondidos<=1) return fqCabMedia(esc)+todos();
  if(st.rp.fiscaisAberto){
    return fqCabMedia(esc)+todos()
      +`<button type="button" class="fq-toggle fq-fim">Mostrar só os extremos</button>`;
  }
  const lentos=[...Array(FQ_LENTOS).keys()];
  const rapidos=[...Array(FQ_RAPIDOS).keys()].map(k=>total-FQ_RAPIDOS+k);
  const visiveis=new Set([...lentos,...rapidos]);
  // Fiscal buscado que cairia no meio escondido é fixado no topo — quem busca um nome não pode
  // perdê-lo atrás de "N fiscais entre eles".
  const fixados=hits?pts.map((p,i)=>i).filter(i=>hits.has(pts[i].mat)&&!visiveis.has(i)).slice(0,FQ_FIXADOS_MAX):[];
  const entre=`<button type="button" class="fq-toggle fq-gap">${escHtml(`${NUM.format(escondidos)} fiscais entre eles`)}</button>`;
  return fqCabMedia(esc)
    +(fixados.length?fixados.map(linha).join('')+'<div class="fq-sep" aria-hidden="true"></div>':'')
    +lentos.map(linha).join('')+entre+rapidos.map(linha).join('')
    +`<button type="button" class="fq-toggle fq-fim">${escHtml(`Ver todos os ${NUM.format(total)}`)}</button>`;
}
// Botão "i" de cabeçalho de seção: mesma janelinha dos cartões (kpi-info → mostraRpTip). Leva o que
// antes ficava em linhas de texto sob o título (recorte, régua, notas), para não poluir o painel.
function secInfoHtml(titulo,tip,chip,lista){
  return `<button type="button" class="kpi-info" data-tip="${escHtml(tip)}" data-tip-t="${escHtml(titulo)}"`
    +(chip?` data-tip-chip="${escHtml(chip)}"`:'')+(lista?` data-tip-lista="1"`:'')+` aria-label="O que é ${escHtml(titulo)}?">${RS_ICO.info}</button>`;
}
function rpFiscaisRankingHtml(procs,a){
  // Do nível 2 para baixo o recorte é geográfico (município/cidade): os fiscais que
  // aparecem ali são só os que atuaram naquelas obras, uma fatia pequena demais do
  // trabalho de cada um para comparar pessoa com pessoa. No nível dos distritos a régua
  // "Fiscal × Obra" que existia aqui foi removida (2026-09-23): o painel considera sempre
  // o distrito da obra, e a seção passou a existir também nesse recorte — mede quem está
  // resolvendo o trabalho deste distrito, não a carreira inteira de cada fiscal (o mesmo
  // critério que a janela do distrito usa desde a mesma mudança).
  if(st.level>1){
    return `<div class="statwrap"><div class="sec-h"><span>Fiscais · tempo médio</span></div>`
      +`<div class="qd-aviso">Esta comparação entre fiscais não aparece dentro de uma cidade ou processo aberto: o recorte já não é mais um distrito inteiro.</div></div>`;
  }
  return fiscaisRankingBlockHtml(procs,a);
}
// E5 — núcleo do ranking de fiscais, separado de rpFiscaisRankingHtml() porque este
// devolve, antes dele, o aviso de por que a comparação não existe fora do nível distrito.
function fiscaisRankingBlockHtml(procs,a){
  // `procs`/`a` são o recorte do painel, JÁ com o filtro "Buscar fiscal". Esta lista ignora só essa
  // busca (pedido do usuário, 2026-10-05): ao buscar um nome, ele é destacado e o resto do grupo
  // esmaece, para ver onde a pessoa cai em relação a todos. Um ponto sozinho numa régua vazia, e uma
  // média que seria só a dele, não diriam nada. KPIs e mapa continuam filtrados.
  const busca=st.rp.filtro.q;
  const base=busca?procsDoRecorteRaw().filter(p=>passFRp(p,true)):procs;
  const ag=busca?aggProc(base):a;
  const q=rpFiscaisRanking(base);
  if(!q.nAtuantes && !q.semFiscal) return '';
  const per=RP_PERIODO[st.rp.periodo].txt;
  // Média do recorte sem a busca; sem a busca é a mesma do card "Tempo médio" (topo do painel).
  // Some junto com o card, pela mesma régua de amostra (AMOSTRA_MIN).
  const avg=ag&&ag.nTempo>=AMOSTRA_MIN?ag.tempoMedio:null;
  // A linha da média, o âmbar e o tamanho do ponto são marcas cujo significado não se deduz olhando;
  // moram na janelinha do "i" (pedido do usuário, 2026-10-13: as linhas de texto sob o título
  // poluíam o painel). A nota de quem despachou sem tempo medido — a única exclusão que o leitor não
  // deduz do cabeçalho — vai junto, só quando o caso existe.
  const tipF=[
    'Tempo médio que cada fiscal ficou com os processos que despachou, do mais lento ao mais rápido. Clique numa linha para ver o painel do fiscal.',
    (avg!=null?'A linha vertical é a média do recorte; em âmbar, os fiscais acima dela. ':'')+'Quanto maior o ponto, mais despachos o fiscal tem.',
  ];
  if(q.semTempoBastante) tipF.push(`${NUM.format(q.semTempoBastante)} ${q.semTempoBastante===1?'fiscal despachou':'fiscais despacharam'} `
    +`no período, mas nenhum despacho tem tempo medido no SUITE — a média sai do tempo, não da contagem.`);
  const cab=`<div class="sec-h"><span class="sec-t">Fiscais · tempo médio`
    +secInfoHtml('Fiscais · tempo médio',tipF.join('\n\n'),per.charAt(0).toUpperCase()+per.slice(1))+`</span>`
    +`<span title="Fiscais com média no período, entre os que despacharam algum processo nele">${NUM.format(q.pts.length)} de ${NUM.format(q.nFiscais)} com média</span></div>`;
  if(!q.pts.length){
    return `<div class="statwrap">${cab}`
      +`<div class="empty">Nenhum fiscal deste recorte tem despacho com tempo medido no período — sem média, não há ponto para comparar.</div></div>`;
  }
  // Fiscais que casam com a busca (mesma regra de passFRp) entre os que têm média. Sem nenhum, a
  // lista não esmaece ninguém e uma nota explica por que o buscado não aparece.
  const alvo=busca?normSearch(busca):'';
  const hits=alvo?new Set(q.pts.filter(p=>normSearch(`${p.nome} ${p.mat}`).includes(alvo)).map(p=>p.mat)):null;
  const semHit=hits&&!hits.size;
  // "Acima" é estritamente acima da média (a mesma regra do âmbar); igual conta como abaixo.
  const nAcima=avg!=null?q.pts.filter(p=>p.tempo>avg).length:0;
  const resumo=avg!=null
    ? `<div class="fq-resumo"><span class="fq-chave amber"><i></i><b>${NUM.format(nAcima)}</b> acima da média</span>`
      +`<span class="fq-chave"><i></i><b>${NUM.format(q.pts.length-nAcima)}</b> abaixo</span></div>`
    : '';
  const notas=[];
  if(semHit) notas.push(`Nenhum fiscal da busca “${busca}” tem média neste recorte.`);
  const nota=notas.map(t=>`<div class="foot-note">${escHtml(t)}</div>`).join('');
  return `<div class="statwrap fq">${cab}${resumo}<div class="fq-lista">${fiscaisRankingLista(q,avg,semHit?null:hits)}</div>${nota}</div>`;
}

/* ---- E5 — janelas de detalhe de distrito e de fiscal ----
   Duas janelas de leitura (sem edição, sem abas), reaproveitando o modal genérico que a
   obra já usa (#modalBg/#modal) em vez de um segundo overlay: só um modal fica aberto por
   vez, e o padrão de abrir/fechar/clicar fora já existe e já foi revisado. */

// Seletor de período das janelas de distrito e de fiscal (pedido do usuário, 2026-10-01):
// o período é o MESMO estado de Controles (st.rp.periodo) — trocar aqui redesenha o mapa
// por trás e a própria janela, sem fechá-la. Mostra também a data de corte, para que
// "últimos 6 meses" seja um intervalo que se pode conferir.
function periodoJanelaHtml(){
  const corte=corteDespacho(RP_PERIODO[st.rp.periodo].meses);
  const botoes=Object.keys(RP_PERIODO).map(k=>`<button type="button" data-rp-per="${k}" aria-pressed="${k===st.rp.periodo}"${k===st.rp.periodo?' class="on"':''}>${RP_PERIODO_ROT[k]}</button>`).join('');
  return `<div class="dsh-per"><span class="dsh-per-l" id="dshPerL">Período</span>`
    +`<div class="dsh-per-seg" role="group" aria-labelledby="dshPerL">${botoes}</div>`
    +(corte?`<span class="dsh-per-d">Despachos de ${escHtml(fmtDateBR(corte))} até hoje</span>`:'')+`</div>`;
}
// Troca o período e refaz a janela aberta no mesmo ponto: rolagem e listas abertas voltam
// como estavam. A janela atual vem de dataset.rpJanela ('d|gid' ou 'f|mat|gidDeOrigem').
function trocaPeriodoJanela(v){
  if(!RP_PERIODO[v] || st.rp.periodo===v) return;
  const modal=document.getElementById('modal');
  const [tipo,a,b]=(modal.dataset.rpJanela||'').split('|');
  if(tipo!=='d' && tipo!=='f') return;
  const est=estadoJanela(modal);
  st.rp.periodo=v;
  document.querySelectorAll('#segRpPeriodo button').forEach(x=>x.classList.toggle('on',x.dataset.v===v));
  render();
  if(tipo==='d') abreModalDistrito(a); else abreModalFiscal(a,b||undefined);
  aplicaEstadoJanela(modal,est);
  const novo=modal.querySelector('.dsh-per-seg button.on'); if(novo) novo.focus({preventScroll:true});
}
function mostraJanelaGenerica(){
  escondeEdTip();   // o innerHTML já trocou; a bolinha-âncora de uma tooltip antiga sumiu junto
  document.getElementById('modalBg').classList.add('show');
  const x=document.getElementById('modalX'); if(x) x.onclick=closeModal;
  wireAdToggles();   // listas recolhidas das duas janelas (ver verToggle)
  document.getElementById('modal').scrollTop=0;   // reabrir por cima de outra janela herdava a rolagem dela
}
// Mesma mecânica do .adToggle das abas de aditivo (wireAdToggles liga qualquer botão
// dentro de .modal pelo data-target), com o texto livre: aqui o que se abre é a lista de
// processos, e não um grupo de aditivos.
function verToggle(targetId,texto){
  return `<button type="button" class="adToggle" data-target="${targetId}" aria-expanded="false" aria-controls="${targetId}">`
    +`<span>${escHtml(texto)}</span> <span class="adToggle-car">▾</span></button>`;
}

/* ---- a régua única das duas janelas: DIAS ----
   O mesmo eixo horizontal desenha as três comparações que os painéis fazem — cada
   despacho de um fiscal, cada fiscal da base, cada distrito do estado. Quem aprende a
   ler a primeira já sabe ler as outras duas, e nenhuma delas precisa de uma escala
   própria para ser explicada antes. Um ponto é um caso real na posição do número dele;
   pontos sobrepostos escurecem uns aos outros (densidade) em vez de se esconderem.
   `marcas` são as referências verticais — a média de quem a janela é e a média geral. */
function eixoDias(pts,marcas,opts){
  opts=opts||{};
  if(!pts.length) return `<div class="empty">${escHtml(opts.vazio||'Sem despachos com tempo medido para comparar.')}</div>`;
  marcas=(marcas||[]).filter(m=>m&&m.v!=null);
  const W=640,H=opts.altura||92,PADL=16,PADR=16,iw=W-PADL-PADR;
  const topo=Math.max(...pts.map(p=>p.v),...marcas.map(m=>m.v),1);
  // A escala termina numa dezena redonda, não no maior valor da amostra: o eixo é lido em
  // voz alta numa reunião, e "0 a 213" não é um número que alguém repita.
  const passo=topo>400?100:topo>150?50:topo>60?20:10;
  const max=Math.max(passo,Math.ceil(topo/passo)*passo);
  const X=v=>PADL+Math.max(0,Math.min(1,v/max))*iw;
  // Gráfico alto (janelas de distrito/fiscal): os pontos ficam no meio da área, não colados à base.
  const yBase=H-20, yPt=H>=110?Math.round((10+yBase)/2):yBase-15;
  let grade='';
  for(let v=0;v<=max;v+=passo){
    // A unidade vai no último tique, não numa legenda à parte: um rótulo faz os dois
    // trabalhos, e o eixo deixa de precisar de um "dias" solto ao lado dele.
    const rot=v===max?`${v} dias`:String(v);
    grade+=`<line class="ed-tick" x1="${X(v).toFixed(1)}" x2="${X(v).toFixed(1)}" y1="10" y2="${yBase}"/>`
      +`<text class="ed-tlab" x="${X(v).toFixed(1)}" y="${H-6}" text-anchor="${v===max?'end':'middle'}">${rot}</text>`;
  }
  // E5, 2026-09-23 — destaque maior da marca de referência: uma bandeirola no topo além
  // da linha tracejada. Antes a única pista de qual linha era "a média" ficava na legenda
  // abaixo do gráfico; a bandeirola torna a marca reconhecível de cara, sem precisar ler
  // a legenda primeiro.
  const linhas=marcas.map(m=>{
    const xn=X(m.v), x=xn.toFixed(1);
    const bandeira=m.cls==='ref'
      ?`<polygon class="ed-flag" points="${(xn-5).toFixed(1)},1 ${(xn+5).toFixed(1)},1 ${x},10"/>`
      :'';
    return `${bandeira}<line class="ed-mark ${escHtml(m.cls||'')}" x1="${x}" x2="${x}" y1="6" y2="${yBase}"/>`;
  }).join('');
  // data-label alimenta o tooltip por clique/toque (mostraEdTip(), mais abaixo) — o
  // <title> nativo continua para quem passa o mouse; nenhum dos dois é exclusivo do outro.
  const dots=pts.map(p=>`<circle class="ed-dot${p.on?' on':''}${p.on&&p.acima?' acima':''}" cx="${X(p.v).toFixed(1)}" cy="${yPt}" r="${p.on?6.5:5}" data-label="${escHtml(p.label||'')}">`
    +`<title>${escHtml(p.label||'')}</title></circle>`).join('');
  const aria=`${NUM.format(pts.length)} pontos entre 0 e ${max} dias`
    +marcas.map(m=>`; ${m.label}: ${fmtDiasMedia(m.v)}`).join('');
  const leg=marcas.length?`<div class="ed-leg">`
    +marcas.map(m=>`<span class="ed-leg-i"><i class="ed-key ${escHtml(m.cls||'')}"></i>${escHtml(m.label)} <b>${escHtml(fmtDiasMedia(m.v))}</b></span>`).join('')
    +`</div>`:'';
  return `<div class="ed-wrap"><svg viewBox="0 0 ${W} ${H}" class="ed" preserveAspectRatio="none" role="img" aria-label="${escHtml(aria)}">`
    +`${grade}<line class="ed-base" x1="${PADL}" x2="${W-PADR}" y1="${yBase}" y2="${yBase}"/>${linhas}${dots}</svg>${leg}</div>`;
}
// Cartão-herói: o número que a janela existe para dizer, com a distância dele até a
// referência logo abaixo. Um por janela — é o único lugar com tipo grande, e o resto do
// painel fica deliberadamente quieto em volta dele.
// ext (opcional, só a janela do distrito usa): {tip} põe o "i" ao lado do rótulo; {nums} acrescenta a linha de
// números (ver numerosDistritoHtml) no pé do cartão.
function heroTempo(valor,n,referencia,rotuloRef,ext){
  ext=ext||{};
  const info=ext.tip?`<button type="button" class="kpi-info" data-tip="${escHtml(ext.tip)}" data-tip-t="Tempo médio no setor" aria-label="O que significam estes números?">${RS_ICO.info}</button>`:'';
  const rot=`<div class="rs-lbl">${RS_ICO.clock} Tempo médio no setor${info}</div>`;
  if(valor==null){
    return `<div class="dsh-hero dsh-hero-vazio">${rot}<div class="dsh-big">—</div>`
      +`<div class="dsh-sub">Nenhum despacho com tempo medido neste período</div>${ext.nums||''}</div>`;
  }
  // Compara os valores já arredondados: "12 dias, 1 dia acima da média (12)" não faz sentido na tela.
  const d=referencia!=null?Math.round(valor)-Math.round(referencia):null;
  // O sinal é o que o conselho lê primeiro: acima da referência é âmbar e aponta para
  // cima, abaixo é verde e aponta para baixo, na média é neutro. Sem referência, nada.
  const igual=d!=null&&d===0;
  const delta=d==null?'':igual
    ? `<div class="dsh-delta igual">Sem diferença para a referência (${escHtml(fmtDiasMedia(referencia))})</div>`
    : `<div class="dsh-delta ${d>0?'acima':'abaixo'}"><span class="dsh-seta">${d>0?'▲':'▼'}</span>${escHtml(`${fmtDiasMedia(Math.abs(d))} ${d>0?'acima':'abaixo'} ${rotuloRef} (${fmtDiasMedia(referencia)})`)}</div>`;
  return `<div class="dsh-hero${d!=null&&!igual&&d>0?' dsh-hero-acima':''}">${rot}`
    +`<div class="dsh-big">${escHtml(String(Math.round(valor)))}<span class="dsh-un">${Math.round(valor)===1?'dia':'dias'}</span></div>`
    +delta
    +`<div class="dsh-sub">${escHtml(`Média de ${NUM.format(n)} despacho${n===1?'':'s'} com tempo medido`)}</div>${ext.nums||''}</div>`;
}
// Ladrilho pequeno: o terceiro e mais leve peso de superfície da janela (herói → gráfico →
// ladrilho). Não repete o .mkpi do modal de obra para não herdar o tamanho dele aqui.
// `opts.target` faz do ladrilho um gatilho a mais para uma lista que já existe escondida
// no resto da janela (mesmo mecanismo de .adToggle, ver wireAdToggles) — abre a lista por
// trás do número. `opts.scrollTo` é para o caso do ladrilho "Fiscais no período": a lista
// (os .fcard da seção Fiscalização) já fica sempre visível, então o clique só rola a
// janela até ela, sem esconder/mostrar nada.
function tile(valor,label,sub,opts){
  opts=opts||{};
  const attrs=opts.target
    ? ` role="button" tabindex="0" data-target="${escHtml(opts.target)}" aria-expanded="false" aria-controls="${escHtml(opts.target)}"`
    : opts.scrollTo
      ? ` role="button" tabindex="0" data-scrollto="${escHtml(opts.scrollTo)}"`
      : '';
  return `<div class="dsh-tile${attrs?' dsh-tile-clic':''}"${attrs}><div class="dsh-tv">${escHtml(valor)}</div>`
    +(opts.tip
      // subtítulo num tooltip (!) igual ao dos cards da tela inicial (kpi-info/mostraRpTip)
      ? `<div class="dsh-tl">${escHtml(label)}<button type="button" class="kpi-info" data-tip="${escHtml(opts.tip)}"`
        +(opts.tipTitulo?` data-tip-t="${escHtml(opts.tipTitulo)}"`:'')+(opts.tipChip?` data-tip-chip="${escHtml(opts.tipChip)}"`:'')
        +` aria-label="O que é ${escHtml(label)}?">${RS_ICO.info}</button></div>`
      : `<div class="dsh-tl">${escHtml(label)}</div>`+(sub?`<div class="dsh-ts">${escHtml(sub)}</div>`:''))+`</div>`;
}
/* Referências da janela do fiscal, TODAS no período ativo (decisão do usuário,
   2026-09-17: "tudo segue o período"). Antes a janela lia a carreira inteira da pessoa e
   a comparava com a média histórica; a lista de processos, porém, passou a ser separada
   pelo filtro, e a tela ficou com três recortes ao mesmo tempo. Uma tela, uma pergunta,
   uma janela — é o que sobrevive a alguém perguntando "isso é de quando?" numa reunião.
   Nenhuma das duas tem cache: o período muda, e servir número velho num painel de
   desempenho é pior que recalcular 400 linhas ao abrir uma janela. */
function refGeral(){
  const a=aggProc(PROCESSOS);
  return {media:a.nTempo>=AMOSTRA_MIN?a.tempoMedio:null, n:a.nTempo};
}
// O time inteiro do ESTADO, sempre pela LOTAÇÃO do fiscal (gedop) — a janela do fiscal
// compara pessoas, e agrupar pelo local da obra (como o mapa e a janela de distrito fazem
// desde 2026-09-23) fatiaria cada uma pela geografia das obras que passou, não pela carga
// inteira dela. Não é `aggFiscais(PROCESSOS)` (versão anterior): PROCESSOS é a base bruta,
// sem excluir quem não tem lotação válida nos 11 distritos (semGedop/gedopSemDistrito) —
// exatamente quem o ranking lateral também não mostra. Comparar "onde este fiscal está"
// contra esses fantasmas inflava o denominador e podia dar uma posição que não bate com
// nada visível na tela (achado do rev-correcao na revisão da E5, 2026-09-18). A carga
// da pessoa (tiles da janela) segue sempre estadual pelo mesmo motivo dos vizinhos — não é
// recortada por onde a janela foi aberta (hover/seleção no mapa, ou um cartão dentro de um
// distrito específico): a pergunta "essa pessoa é rápida ou lenta" não muda com a fatia
// geográfica de onde alguém entrou.
// Janela do fiscal aberta por um distrito: a média de referência é a do DISTRITO (todos os
// despachos com tempo medido das obras dele no período — ponderada, portanto, pelo número de
// despachos de cada fiscal) e a coorte é só quem despachou nessas obras.
function refDoDistrito(gid){
  const a=aggProc(procsDoDistritoRaw(gid));
  return {media:a.nTempo>=AMOSTRA_MIN?a.tempoMedio:null, n:a.nTempo};
}
function coorteFiscaisDistrito(gid){
  return aggFiscais(procsDoDistritoRaw(gid)).lista
    .filter(f=>f.n>=AMOSTRA_MIN)
    .map(f=>({mat:f.mat, nome:f.nome, n:f.n, media:f.tempo}))
    .sort((x,y)=>x.media-y.media);
}
function coorteFiscais(){
  return aggFiscais(groupsList().flatMap(g=>procsEquipeDistrito(g.id))).lista
    .filter(f=>f.n>=AMOSTRA_MIN)
    .map(f=>({mat:f.mat, nome:f.nome, n:f.n, media:f.tempo}))
    .sort((x,y)=>x.media-y.media);
}
// Os 11 distritos NO PERÍODO ATIVO, sempre pelo local da obra — a mesma fonte que decide
// como o mapa pinta cada distrito: ao contrário da coorte de fiscais acima (sempre pessoa,
// nunca geografia), aqui o recorte precisa ser o mesmo que a janela do distrito mostra no
// corpo, senão "onde este distrito está" compara uma coisa contra outra. procsDoDistritoRaw()
// é essa mesma fonte, sem aplicar o filtro da E6 (não é procsDoDistrito) pelo mesmo motivo
// do resto desta janela. Sem cache: o período muda.
function coorteDistritos(){
  return groupsList().map(g=>{
    const a=aggProc(procsDoDistritoRaw(g.id));
    return {gid:String(g.id),nome:g.nome.replace(/^D\.O\.\s*/,''),
            media:a.nTempo>=AMOSTRA_MIN?a.tempoMedio:null,n:a.nTempo};
  }).filter(d=>d.media!=null).sort((a,b)=>a.media-b.media);
}
// Média do estado no período ativo, pela mesma fonte (pelo local da obra) da janela de
// distrito (ver coorteDistritos() acima).
function refEstadoPeriodo(){
  const a=aggProc(groupsList().flatMap(g=>procsDoDistritoRaw(g.id)));
  return {media:a.nTempo>=AMOSTRA_MIN?a.tempoMedio:null,n:a.nTempo};
}
// "Onde isto está" — a coorte inteira no eixo de dias, com o item da janela destacado.
// Um gráfico só responde a pergunta que o conselho faz de verdade ("somos bons ou ruins
// nisto?") melhor que uma lista de 11 ou 58 barras: mostra a POSIÇÃO e a DISPERSÃO na
// mesma linha — se todo mundo está mal, ou se este é o ponto fora da curva.
function posicaoHtml(titulo,coorte,chave,valorChave,ref,rotuloRef,unidade){
  if(coorte.length<2) return '';
  // Fora da coorte (amostra abaixo de AMOSTRA_MIN) a seção não existe: um eixo cheio de
  // pares sem nenhum ponto destacado responde "onde este está" com "em lugar nenhum", e
  // o herói ao lado já disse por que não há média.
  const idx=coorte.findIndex(c=>String(c[chave])===String(valorChave));
  if(idx<0) return '';
  const pts=coorte.map(c=>({v:c.media,on:String(c[chave])===String(valorChave),acima:ref!=null&&c.media>ref,
                            label:`${c.nome}: ${fmtDiasMedia(c.media)}`}));
  const marcas=ref!=null?[{v:ref,label:rotuloRef,cls:'ref'}]:[];
  // Conta pela ponta mais próxima: "19º mais rápido de 20" é verdade, mas a frase que o
  // conselho precisa ouvir sobre esse caso é "2º mais lento de 20". A coorte vem ordenada
  // do mais rápido para o mais lento, então a posição pelo fim é o espelho da do começo.
  const txtPos=idx<coorte.length/2
    ? `${NUM.format(idx+1)}º mais rápido de ${NUM.format(coorte.length)} ${unidade}`
    : `${NUM.format(coorte.length-idx)}º mais lento de ${NUM.format(coorte.length)} ${unidade}`;
  const pos=`<div class="dsh-pos">${escHtml(txtPos)}</div>`;
  return `<div class="dsh-plot"><div class="rs-lbl">${RS_ICO.chart} ${escHtml(titulo)}</div>${pos}`
    +eixoDias(pts,marcas,{altura:100})+`</div>`;
}

// Equipe lotada no distrito, sempre — usada só pela coorte de FISCAIS (coorteFiscais(),
// acima), que compara pessoas e por isso nunca muda com o modo como o mapa agrupa (pelo
// local da obra fatiaria cada fiscal pela geografia das obras que passou, não pela carga
// inteira dela). A janela do distrito em si (abreModalDistrito()) NÃO usa mais esta função
// — desde 2026-09-22 ela segue sempre o local da obra via procsDoDistritoRaw(), a mesma
// fonte do mapa.
function procsEquipeDistrito(gid){ return _procPorEquipe.get(String(gid))||[]; }
/* Sobre QUANTOS despachos a média foi tirada — e, quando ela não existe, por quê.
   O corte de AMOSTRA_MIN é sobre despachos COM TEMPO MEDIDO no SUITE, não sobre
   despachos: quem despachou 4 vezes mas só tem 1 tempo registrado fica sem média. Sem
   esta frase o painel mostrava o buraco sem explicá-lo, e o usuário encontrou o caso em
   Fortaleza (2026-09-17) sem ter como saber a causa. Os dois motivos de um despacho não
   ter tempo são diferentes e aparecem separados: "aberto já pronto" é regra (menos de
   1 dia com o fiscal), "sem tempo no SUITE" é caso a conferir no cadastro. */
/* Reescrito em 2026-10-03 (pedido do usuário: o texto antigo, "12 de 13 despachos com tempo
   medido — 1 aberto já pronto", repetia a contagem do rodapé do cartão e misturava duas
   ideias numa frase só). Agora devolve duas linhas com papéis distintos: `t` diz sobre
   QUANTOS despachos a média foi tirada; `m` (só quando falta algum) diz quais ficaram de fora
   e por quê. Devolve null quando não há o que explicar (média sobre todos os despachos). */
function baseDaMedia(f){
  if(!f.desp) return {t:'Sem despacho no período'};
  const fora=[];
  if(f.prontos) fora.push(`${NUM.format(f.prontos)} aberto${f.prontos===1?'':'s'} já pronto${f.prontos===1?'':'s'}`);
  if(f.semTempo) fora.push(`${NUM.format(f.semTempo)} sem tempo no SUITE`);
  // Linhas curtas de propósito (cabem numa linha do cartão, ~30 caracteres): o cartão reserva
  // altura para elas em TODOS os cartões da grade, e frase longa quebrava o alinhamento.
  if(!f.n) return {t:'Média indisponível',m:`Sem tempo medido: ${fora.join(' · ')}`};
  if(f.n===f.desp) return {t:f.desp===1?'Média do único despacho':'Média de todos os despachos'};
  return {t:`Média de ${NUM.format(f.n)} dos ${NUM.format(f.desp)} despachos`,m:`Fora da média: ${fora.join(' · ')}`};
}
// Os fiscais do distrito em cartões, cada um com o macro dele (pedido do usuário,
// 2026-09-17). Do mais lento ao mais rápido — a mesma pergunta que o painel inteiro faz.
// Quem ainda não tem amostra comparável vai para o fim com "sem média", e não com um
// número: a régua de AMOSTRA_MIN vale aqui igual ao mapa, ao ranking e aos KPIs.
// Pedido do usuário, 2026-10-01 (reverte o de 2026-09-23, que fixava toda a equipe), restringido em 2026-10-13: a lista
// é de quem DESPACHOU nas obras deste distrito no período escolhido, e muda com o período. Lotado no distrito que não fez
// nada nele não aparece, nem quem só tem fila hoje; quem despachou sem tempo medido vem como "sem média". Os números de cada cartão (f.desp, f.fila,
// f.tempo…) saem de aggProc() sobre os processos do distrito, portanto só contam o distrito.
// Cartão recolhido da janela do distrito (redesenho de 2026-10-05, pedido do usuário: "cards demais"): cabeçalho
// com título, uma frase de resumo e o total; clicar abre o detalhe, com a explicação do que se está vendo.
// O cabeçalho é um role="button" (não um <button>) porque leva o "i" dentro — mesmo padrão dos ladrilhos (.dsh-tile).
// wireAdToggles liga qualquer .dd-cab pelo data-target; `tip` = {t, chip} do "i" do título.
function ddCard(id,titulo,tip,resumoHtml,n,rotN,corpoHtml){
  const info=`<button type="button" class="kpi-info" data-tip="${escHtml(tip.t)}" data-tip-t="${escHtml(titulo)}"`
    +(tip.chip?` data-tip-chip="${escHtml(tip.chip)}"`:'')+` aria-label="O que é ${escHtml(titulo)}?">${RS_ICO.info}</button>`;
  return `<section class="dd-card"><div class="dd-cab" role="button" tabindex="0" data-target="${id}" aria-expanded="false" aria-controls="${id}">`
    +`<div class="dd-cab-t"><div class="dd-tit">${escHtml(titulo)}${info}</div><div class="dd-res">${resumoHtml}</div></div>`
    +`<div class="dd-tot"><b>${NUM.format(n)}</b><span>${escHtml(rotN)}</span></div><span class="adToggle-car dd-car" aria-hidden="true">▾</span></div>`
    +`<div id="${id}" class="dd-corpo" hidden>${corpoHtml}</div></section>`;
}
// Processo da fila como linha plana (dentro do cartão expandido do distrito, procCard() viraria cartão dentro de cartão).
// O status é o título do grupo, então não se repete aqui. data-pid + .fichaBtn: mesma volta da ficha da obra do procCard.
function procLinha(p){
  // Total de dias com o fiscal só aparece quando a meta foi ultrapassada (atrasado); com o "i" explicando que é o total.
  const dias=p.metaEstourada===true?p.diasNaUnidade:null;
  const meta=(p.dataMeta?`Meta ${fmtDateBR(p.dataMeta)}`:'Sem data meta')+(dias!=null?` · ${NUM.format(dias)} dia${dias===1?'':'s'}`:'');
  const infoHtml=dias!=null?infoDiasFiscal():'';
  return `<div class="pl${p.metaEstourada?' atraso':''}" data-pid="${escHtml(String(p.id))}">`
    +`<div class="pl-h"><span class="pl-n">${escHtml(p.processo)}</span>${fichaBtn(p)}${suiteBtn(p)}</div>`
    +(p.objeto&&p.objeto!=='—'?`<div class="pl-o">${escHtml(p.objeto)}</div>`:'')
    +`<div class="pl-m"><span>${escHtml(p.fiscalNome)}</span><span class="pl-meta${p.metaEstourada?' atraso':''}">${escHtml(meta)}${infoHtml}</span></div></div>`;
}
// Linha de números no pé do cartão do tempo médio (substitui os quatro ladrilhos). "fiscais" (distrito) e "despachos"
// (fiscal) abrem o cartão correspondente; obras e valor são só leitura. "Processos" não entra: o cartão logo abaixo traz o total.
function numerosLinhaHtml(itens){
  return `<div class="dd-nums">`+itens.map(i=>`<span class="dd-n"${i.card?` role="button" tabindex="0" data-card="${i.card}"`:''}><b>${escHtml(i.b)}</b>${escHtml(i.rot)}</span>`).join('')+`</div>`;
}
// valor em reais abreviado ("R$ 123,5 mi") para caber numa linha; o valor completo mora no "i"
function brlCompacto(v){
  const f=(x,u)=>'R$ '+x.toFixed(1).replace('.',',').replace(/,0$/,'')+' '+u;
  return v>=1e9?f(v/1e9,'bi'):v>=1e6?f(v/1e6,'mi'):v>=1e3?f(v/1e3,'mil'):BRL.format(v);
}
function numerosDistritoHtml(a,nObras){
  const pl=(n,s,p)=>n===1?s:p;
  // Sem "processos" (usuário, 2026-10-13): o cartão Processos, logo abaixo, já mostra esse total.
  return numerosLinhaHtml([{b:NUM.format(a.desp),rot:pl(a.desp,'despacho','despachos')},
    {b:NUM.format(a.fiscais),rot:pl(a.fiscais,'fiscal','fiscais'),card:'ddFisc'},{b:NUM.format(nObras),rot:pl(nObras,'obra','obras')}]);
}
function equipeCardsHtml(procs,refMedia,perTxt){
  const {lista:atuantes,semFiscal,semFiscalProcs}=aggFiscais(procs);
  // Só quem DESPACHOU no período escolhido (usuário, 2026-10-13: "a ideia é conter quem despachou nos últimos
  // meses, conforme o seletor"). Quem só tem fila hoje, sem despacho no período, sai da lista — assim o total do cartão
  // é o mesmo "N fiscais" da linha de números do cartão do tempo médio (a.fiscais). A fila de cada um continua na coluna
  // "Em tramitação".
  const lista=atuantes.filter(f=>f.desp>0);
  const chipPer=perTxt.charAt(0).toUpperCase()+perTxt.slice(1);
  const tip={t:'Fiscais que despacharam processos das obras deste distrito, conforme o período escolhido.\n\nEm âmbar (▲), fiscais com média acima da média do distrito; em verde (▼), na média ou abaixo. Os dias ao lado de cada seta são a diferença para a média do distrito.',chip:chipPer};
  if(!lista.length){
    return ddCard('ddFisc','Fiscalização',tip,'Nenhum fiscal despachou nas obras deste distrito no período.',0,'fiscais','');
  }
  const comMedia=lista.filter(f=>f.n>=AMOSTRA_MIN).sort((a,b)=>b.tempo-a.tempo);
  const sem=lista.filter(f=>f.n<AMOSTRA_MIN)
                 .sort((a,b)=>b.desp-a.desp||a.nome.localeCompare(b.nome,'pt-BR'));
  // Régua = média do DISTRITO no período (pedido do usuário, 2026-10-05; antes era a do estado): âmbar = mais lento
  // que o distrito, verde = na média ou mais rápido. É a mesma média do número grande da janela e da janela do fiscal
  // aberta por cima do distrito (refDoDistrito).
  const avg=refMedia!=null?refMedia:null;
  const linha=f=>{
    const tem=f.n>=AMOSTRA_MIN, acima=avg!=null&&tem&&f.tempo>avg, abaixo=avg!=null&&tem&&!acima;
    // diferença para a média do distrito: o sinal que permite ler a lista sem comparar os números de cabeça
    const dif=avg!=null&&tem?f.tempo-avg:null;
    const difR=dif==null?null:Math.round(f.tempo)-Math.round(avg);
    const delta=dif==null?'':difR===0?'na média':`${dif>0?'▲':'▼'} ${fmtDiasMedia(Math.abs(difR))}`;
    // Sem média, a linha diz POR QUE (fiscal com despachos e nenhum número era o buraco achado em
    // Fortaleza, 2026-09-17); com média só aparece a base quando algum despacho ficou de fora.
    const b=baseDaMedia(f);
    const sub=(tem&&!b.m)?'':[b.t,b.m].filter(Boolean).join(' · ');
    return `<div class="frow${acima?' acima':abaixo?' abaixo':''}" role="button" tabindex="0" data-mat="${escHtml(f.mat)}" title="Ver painel de ${escHtml(f.nome)}" aria-label="Ver painel de ${escHtml(f.nome)}">`
      +`<div class="frow-n">${escHtml(f.nome)}${sub?`<span class="frow-sub">${escHtml(sub)}</span>`:''}</div>`
      +`<div class="frow-m${acima?' acima':''}">${tem?escHtml(fmtDiasMedia(f.tempo)):'<span class="frow-sem">sem média</span>'}${delta?`<span class="frow-d">${escHtml(delta)}</span>`:''}</div>`
      +`<div class="frow-c">${NUM.format(f.desp)}</div><div class="frow-c">${NUM.format(f.fila)}</div></div>`;
  };
  const nota=semFiscal
    ? `<div class="foot-note">${escHtml(`${NUM.format(semFiscal)} processo${semFiscal===1?'':'s'} destas obras `
      +`${semFiscal===1?'está':'estão'} sem matrícula de fiscal gravada e ${semFiscal===1?'fica':'ficam'} fora desta lista.`)}`
      // NUP de quem ficou de fora (usuário, 2026-10-07: "vamos investigar que processo é este"): só a contagem não dava por onde começar.
      +`<div class="foot-nups">${semFiscalProcs.slice(0,8).map(p=>`<span class="foot-nup">${escHtml(p.processo)}${fichaBtn(p)}${suiteBtn(p)}</span>`).join('')}`
      +(semFiscalProcs.length>8?`<span>e mais ${NUM.format(semFiscalProcs.length-8)}</span>`:'')+`</div></div>`
    : '';
  const acima=avg!=null?comMedia.filter(f=>f.tempo>avg).length:0;
  const dentro=avg!=null?comMedia.length-acima:0;
  const nSem=sem.length+(avg==null?comMedia.length:0);
  const resumo=[acima?`<span class="atraso">${NUM.format(acima)} acima da média do distrito</span>`:'',
    dentro?`${NUM.format(dentro)} na média ou abaixo`:'',nSem?`${NUM.format(nSem)} sem média`:''].filter(Boolean).join(' · ');
  const corpo=`<div class="frow-h"><div>Fiscal</div><div>Tempo médio</div><div>Despachos</div><div>Em tramitação</div></div>`
    +comMedia.map(linha).join('')+sem.map(linha).join('')+nota;
  return ddCard('ddFisc','Fiscalização',tip,resumo,lista.length,lista.length===1?'fiscal':'fiscais',corpo);
}
// Cartão "Processos" da janela do distrito. `a` é o aggProc() do distrito.
function filaDistritoHtml(a,noPrazo,semPrazo,filaDist){
  const tot=a.fila;
  // Lista por status da fila (Análise Fiscal e Reanálise Fiscal), e dentro de cada um do
  // processo há mais tempo com o fiscal para o há menos (sem dias, no fim). O subtítulo de cada grupo
  // diz há quanto tempo está o mais antigo — o que um gestor quer saber antes de ler a lista.
  const grupos=new Map();
  filaDist.forEach(p=>{ const k=String(p.statusTxt||'—').trim().toUpperCase(); if(!grupos.has(k)) grupos.set(k,[]); grupos.get(k).push(p); });
  const ordemSt=k=>k==='ANÁLISE FISCAL'?0:k==='REANÁLISE FISCAL'?1:2;
  const titulo=k=>k.toLowerCase().replace(/(^|\s)\S/g,c=>c.toUpperCase());
  const listaHtml=[...grupos.entries()].sort((x,y)=>ordemSt(x[0])-ordemSt(y[0])||x[0].localeCompare(y[0],'pt-BR')).map(([k,ps])=>{
    // atrasados primeiro (a lista corta em PROC_LISTA_MAX: sem isto os N atrasados do cabeçalho podiam ficar de fora)
    ps.sort((x,y)=>ordemMeta(x)-ordemMeta(y) || (y.diasNaUnidade??-1)-(x.diasNaUnidade??-1));
    const v=ps.map(p=>p.diasNaUnidade).filter(x=>x!=null);
    const mx=v.length?Math.max(...v):null;
    const sub=mx!=null?`Mais antigo: ${NUM.format(mx)} dia${mx===1?'':'s'} com o fiscal`:'Sem tempo registrado';
    return `<div class="fila-g${classeStatusFila(k)}"><div class="fila-gh"><span>${escHtml(titulo(k))}</span><b>${NUM.format(ps.length)}</b></div>`
      +`<div class="fila-gs">${escHtml(sub)}</div>`
      +ps.slice(0,PROC_LISTA_MAX).map(procLinha).join('')
      +restoProcsHtml(ps.slice(PROC_LISTA_MAX),procLinha)+`</div>`;
  }).join('');
  const gecope=a.naGecope
    ? `<div class="foot-note">${escHtml(`Outros ${NUM.format(a.naGecope)} processo${a.naGecope===1?'':'s'} destas obras `
        +`${a.naGecope===1?'está':'estão'} na GECOPE, fora das mãos do fiscal.`)}</div>`
    : '';
  const resumo=[a.metaEst?`<span class="atraso">${NUM.format(a.metaEst)} em atraso</span>`:'',
    noPrazo?`${NUM.format(noPrazo)} no prazo`:'',semPrazo?`${NUM.format(semPrazo)} sem prazo`:''].filter(Boolean).join(' · ');
  return ddCard('ddProc','Processos',{t:'Processos em tramitação hoje com a fiscalização (status Análise Fiscal e/ou Reanálise Fiscal).',chip:'Hoje'},
    resumo,tot,tot===1?'processo':'processos',listaHtml+gecope);
}
function abreModalDistrito(gid){
  const g=grpById(gid); if(!g) return;
  // procsDoDistritoRaw() é a mesma fonte do mapa (sempre pelo local da obra), sem aplicar
  // o filtro da E6 (continua NÃO sendo procsDoDistrito) pelo mesmo motivo de sempre: a
  // janela mostra o panorama completo do distrito, não a fatia que o filtro do painel
  // deixou visível (ver comentário de filtraRp()).
  const procs=procsDoDistritoRaw(gid), a=aggProc(procs);
  const nome=g.nome.replace(/^D\.O\.\s*/,'');
  const per=RP_PERIODO[st.rp.periodo].txt;
  // Obras do RECORTE, não da carga inteira da equipe — mesma régua "tudo segue o período"
  // que a janela do fiscal já aplica (fichaFiscal). Era o único número da janela que ainda
  // contava a carreira toda, e não reagia às trocas de período como os três vizinhos.
  // (achado do rev-correcao na revisão da E5, 2026-09-18)
  const corteObras=corteDespacho(RP_PERIODO[st.rp.periodo].meses);
  // Mapa (não Set): guarda um processo representante de cada obra, é dele que sai a lista
  // por trás do ladrilho "Obras atendidas" (obraResumoCard usa codigo_obra/objeto/
  // município/valor, todos já presentes no próprio processo — ver mapProcesso).
  const obrasMapDist=new Map();
  for(const p of procs){
    if(!p.codigo_obra) continue;
    const dentro=p.naFila || (p.despachado && (corteObras==null || (!!p.dataDespacho && p.dataDespacho>=corteObras)));
    if(dentro && !obrasMapDist.has(p.codigo_obra)) obrasMapDist.set(p.codigo_obra,p);
  }
  // Mesmo tri-estado do card/donut GECOPE × Fiscalização: sem prazo não é "no prazo".
  const noPrazo=Math.max(0,a.comMeta-a.metaEst), semPrazo=Math.max(0,a.fila-a.comMeta);
  const est=refEstadoPeriodo();
  const media=a.nTempo>=AMOSTRA_MIN?a.tempoMedio:null;
  // Mesma frase da dica do mapa (rpOndeGrupo()), sem o "Contado pelas": a janela precisa
  // dizer a mesma coisa que o hover já diz.
  const sub=`<div class="dsh-context">${RS_ICO.dist}<span>Obras localizadas no distrito</span></div>`;
  // Redesenho de 2026-10-05 (pedido do usuário: janela poluída, cartões demais): o número grande e o gráfico de
  // posição ficam; os quatro ladrilhos viraram uma linha de números dentro do cartão do tempo médio (o "i" dele explica
  // os quatro, com o escopo de cada um: Processos é de hoje, os outros seguem o período); Processos e Fiscalização
  // são dois cartões recolhidos (ddCard) que abrem com o detalhe e a explicação.
  const tipHero='Média de dias que os processos despachados ficaram com a fiscalização, no período escolhido.\n\n'
    +'Despachos: realizados pelos fiscais no período escolhido.\n\n'
    +'Fiscais: atuaram nos processos despachados no período escolhido.\n\n'
    +'Obras: relacionadas aos processos despachados e aos em tramitação, no período escolhido.';
  const topo=`<div class="dsh-topo dsh-topo-dd">${heroTempo(media,a.nTempo,est.media,'da média dos distritos',{tip:tipHero,nums:numerosDistritoHtml(a,obrasMapDist.size)})}`
    +posicaoHtml('Desempenho do Distrito Operacional',coorteDistritos(),'gid',String(gid),est.media,'Média dos Distritos Operacionais','distritos comparáveis')
    +`</div>`;
  // Processos = a fila de hoje (não segue o período); cada linha da lista mostra o fiscal (procLinha) porque o
  // recorte do distrito tem vários.
  const filaDist=procs.filter(p=>p.naFila);
  const hoje=a.fila ? filaDistritoHtml(a,noPrazo,semPrazo,filaDist) : '';
  // A régua "Fiscal × Obra" que restringia esta seção à lotação do fiscal foi removida
  // (2026-09-23): o painel considera sempre o distrito da obra, então a comparação passa a
  // ser sobre quem trabalhou nas obras deste distrito — mesmo critério do ranking lateral
  // (rpFiscaisRankingHtml, ajustado junto).
  const equipeSecao=equipeCardsHtml(procs,media,per);
  const corpo=a.total
    ? topo+hoje+equipeSecao
    : `<div class="empty">Nenhum processo de replanilhamento nas obras deste distrito.</div>`;
  _lastModalObra=null; // outra janela no #modal: repaintTheme() não pode reabrir a obra antiga por cima
  document.getElementById('modal').innerHTML=`<div class="mtop"><div class="mh">
      <div class="mh-titles"><div class="mt">${escHtml(nome)}</div>${sub}</div>
      <div class="mh-actions"><button class="mx" id="modalX" aria-label="Fechar">✕</button></div>
    </div>${periodoJanelaHtml()}</div>
    <div class="mbody dsh">${avisoFiltroRpHtml()}${corpo}</div>`;
  // A janela de distrito é sempre a "casa" — nunca chega por "← Voltar" de outra janela —,
  // mas grava o próprio gid no #modal (sobrevive à troca de innerHTML) para que um fiscal
  // aberto por cima saiba pra onde voltar. Ver o listener de .frow, acima.
  document.getElementById('modal').dataset.rpDistrito=String(gid);
  document.getElementById('modal').dataset.rpJanela='d|'+gid;
  mostraJanelaGenerica();
}

// Fiscal: a carga da pessoa em TODOS os distritos (a fatia geográfica de onde a janela foi
// aberta nunca serviu para avaliar alguém), medida no PERÍODO ativo. Passa por aggProc() de
// propósito — a mesma função que imprime os KPIs do painel e monta o ranking —, para que
// nenhum número da janela possa divergir do que a tela ao lado afirma. `todos` continua
// sendo a lista completa: é dela que sai o grupo "Outros processos", que existe para a
// conta da lista fechar em vez de sumirem processos em silêncio.
// `gid` (distrito de origem da janela, opcional): com ele, a ficha é só dos processos de obras
// daquele distrito — o resto da carga do fiscal fica fora e é apenas contado (`foraDoDistrito`).
function fichaFiscal(mat,gid){
  const doFiscal=PROCESSOS.filter(p=>p.fiscalMat===mat);
  const todos=gid!=null&&gid!==''?doFiscal.filter(p=>String(p.gidObra)===String(gid)):doFiscal;
  const a=aggProc(todos);
  // Obras do RECORTE, não da carga inteira: era o único número da janela que ainda
  // contava a carreira, e um ladrilho fora do período no meio de três dentro dele é
  // exatamente a confusão que "tudo segue o período" veio resolver.
  const corte=corteDespacho(RP_PERIODO[st.rp.periodo].meses);
  const dentroPeriodo=p=>p.naFila || (p.despachado && (corte==null || (!!p.dataDespacho && p.dataDespacho>=corte)));
  const noPeriodo=todos.filter(dentroPeriodo);
  // Usuário, 2026-09-22: card "Carga no período" (abreModalFiscal) — quantos processos,
  // quantas obras e o valor somado delas o fiscal teve DENTRO do período ativo. Obra
  // deduplicada (um Map por codigo_obra, não soma o valor uma vez por processo — vários
  // processos da mesma obra não podem inflar o total). Mapa, não Set, porque já guarda o
  // valor da obra ali mesmo — evita um segundo laço só pra achar de novo o valor de cada
  // codigo_obra. `obrasComValor` conta só as obras com `valorObra` conhecido (cobertura é
  // ~99%, não 100% — medido em docs/painel-fiscais/diagnostico-carga-concorrente-tempo.sql,
  // achado E12): sem isso, `valorObras` somaria 0 pras obras sem match e o card mostraria
  // um total menor sem avisar que faltou gente na conta (achado rev-correcao, 2026-09-22)
  // — mesmo princípio do "N de M" já usado em rpFiscaisRanking (nFiscais, acima).
  // Guarda o PROCESSO representante (não só o valor): é dele que sai o cartão da lista por
  // trás do ladrilho "Obras" (obraResumoCard, mesmo padrão de abreModalDistrito).
  const obrasMap=new Map(), procsPorObra=new Map();
  let obrasComValor=0;
  for(const p of noPeriodo){
    if(!p.codigo_obra) continue;
    if(!procsPorObra.has(p.codigo_obra)) procsPorObra.set(p.codigo_obra,[]);
    procsPorObra.get(p.codigo_obra).push(p);
    if(!obrasMap.has(p.codigo_obra)){
      obrasMap.set(p.codigo_obra, p);
      if(p.valorObra!=null) obrasComValor++;
    }
  }
  const obrasList=[...obrasMap.values()].sort((x,y)=>(y.valorObra??-1)-(x.valorObra??-1));
  const valorObras=obrasList.reduce((s,p)=>s+(p.valorObra||0),0);
  return {todos, foraDoDistrito:doFiscal.length-todos.length, a, obras:obrasMap.size, obrasComValor, obrasList, procsPorObra, processosNoPeriodo:noPeriodo.length, valorObrasNoPeriodo:valorObras};
}
// Rótulo de prazo de um processo que está com o fiscal agora. Tri-estado preservado: sem
// data de compromisso não é "no prazo", é "sem prazo" (mesma regra do donut e da barra).
function rotuloPrazo(p){
  const q=p.metaEstourada===true?'Atrasado':p.metaEstourada===false?'No prazo':'Sem prazo';
  const base=p.diasNaUnidade!=null ? `${q} · ${NUM.format(p.diasNaUnidade)} dia${p.diasNaUnidade===1?'':'s'}` : q;
  return p.dataMeta ? `${base} · meta ${fmtDateBR(p.dataMeta)}` : base;
}
// Ordem de leitura da fila de hoje (janela de fiscal e de distrito, mesma régua):
// atrasado primeiro, sem prazo por último; dentro de cada grupo, quem espera há mais
// tempo primeiro (ver o .sort que usa isto).
// Faixa colorida no título do grupo (usuário, 2026-10-07): Análise Fiscal e Reanálise Fiscal precisam saltar aos olhos
// para a lista dizer de relance em qual das duas fases cada processo está. Outros status ficam neutros.
function classeStatusFila(txt){
  const s=String(txt||'').trim().toUpperCase();
  return s==='ANÁLISE FISCAL'?' st-analise':s==='REANÁLISE FISCAL'?' st-reanalise':'';
}
function ordemMeta(p){ return p.metaEstourada===true?0:p.metaEstourada===false?1:2; }
// Dias corridos de hoje (Fortaleza) até a data meta: negativo = já passou, 0 = vence hoje,
// null = sem meta cadastrada. Alimenta o texto e a barra de prazo da janela do fiscal.
// Texto do "i" ao lado dos dias: "Com o fiscal" é o tempo TOTAL desde a chegada, não só o que passou da meta.
const TIP_DIAS_FISCAL='Total de dias corridos que o processo está com o fiscal, contados desde a última chegada à unidade dele no SUITE.';
const infoDiasFiscal=()=>`<button type="button" class="kpi-info" data-tip="${escHtml(TIP_DIAS_FISCAL)}" data-tip-t="Dias com o fiscal" aria-label="O que são os dias com o fiscal?">${RS_ICO.info}</button>`;
function diasAteMeta(dataMeta){
  const m=String(dataMeta||'').match(/^(\d{4})-(\d{2})-(\d{2})/); if(!m) return null;
  const [y,mo,d]=hojeISOLocal().split('-').map(Number);
  return Math.round((Date.UTC(+m[1],+m[2]-1,+m[3])-Date.UTC(y,mo-1,d))/86400000);
}
// `voltarGid` (gid do distrito) só vem preenchido quando a janela abriu por cima de um
// distrito (clique numa .frow) — nesse caso o cabeçalho troca o ✕ por "← Voltar", que
// reabre aquela janela em vez de fechar tudo. Direto do ranking lateral, voltarGid é
// undefined e o comportamento é o de sempre: só fechar. Nunca os dois botões juntos —
// "Voltar" já implica que dar zoom-out primeiro no distrito exige aquele clique, e o ✕
// continua alcançável a partir de lá (ou por Esc/clique fora, que sempre fecham tudo).
function abreModalFiscal(mat,voltarGid){
  const gid=voltarGid||null;
  const f=fichaFiscal(mat,gid); if(!f.todos.length) return;
  const gDist=gid?grpById(gid):null, nomeDist=gDist?gDist.nome.replace(/^D\.O\.\s*/,''):'';
  const ref=f.todos[0], a=f.a;
  const geral=gDist?refDoDistrito(gid):refGeral();
  const rotRef=gDist?'Média do distrito':'Média geral';
  const media=a.nTempo>=AMOSTRA_MIN?a.tempoMedio:null;
  const lot=ref.gedop?` · ${ref.gedop}`:'';
  const perTxt=RP_PERIODO[st.rp.periodo].txt;
  // O subtítulo declara o recorte da janela inteira: era "Carga completa", e passou a ser
  // o período ativo quando todos os números da tela passaram a segui-lo.
  const sub=`<div class="dsh-context">${RS_ICO.pessoa}<span>${ref.fiscalMat?`mat. ${escHtml(ref.fiscalMat)}`:'Fiscal'}${escHtml(lot)}</span></div>`
    +(gDist?`<div class="dsh-escopo">${RS_ICO.dist}<span>Só processos de obras do distrito ${escHtml(nomeDist)}</span></div>`
      // aberta do ranking com distritos selecionados: a janela mostra a carga do estado inteiro
      :(st.sel&&st.sel.ids.size?`<div class="dsh-escopo">${RS_ICO.dist}<span>Carga em todo o estado, não só nos distritos selecionados no painel</span></div>`:''));
  // Redesenho de 2026-10-05 (mesmo da janela do distrito; pedido do usuário: janela poluída): fica o número grande e o
  // gráfico de posição; saem o gráfico "Cada despacho, do mais rápido ao mais lento" e os quatro ladrilhos (viraram a
  // linha de números do cartão do tempo médio); Processos e Despachos são dois cartões recolhidos (ddCard).
  // O valor é exposição financeira, e não medida de desempenho (a relação com o tempo de despacho é fraca): a ressalva
  // mora no "i" do cartão do tempo médio, e não num parágrafo solto.
  const tipHero='Média de dias que os processos despachados por este fiscal ficaram com ele, no período escolhido.\n\n'
    +'Despachos: realizados no período escolhido.\n\n'
    +'Obras: obras com processo no período escolhido.\n\n'
    +'Valor das obras: '+(f.valorObrasNoPeriodo>0?BRL.format(f.valorObrasNoPeriodo)+', soma':'soma')+' do valor das obras com processo no período — exposição financeira, não medida de desempenho: a relação com o tempo de despacho é fraca.'
    +(f.obras>f.obrasComValor?' Valor conhecido em '+NUM.format(f.obrasComValor)+' de '+NUM.format(f.obras)+' obras.':'');
  const pl=(n,s,p)=>n===1?s:p;
  // Sem "processos" (usuário, 2026-10-13): o cartão Processos, logo abaixo, já mostra esse total.
  const nums=numerosLinhaHtml([
    {b:NUM.format(a.desp),rot:pl(a.desp,'despacho','despachos'),card:'ddDesp'},
    {b:NUM.format(f.obras),rot:pl(f.obras,'obra','obras'),card:'ddObrasF'},
    {b:f.valorObrasNoPeriodo>0?brlCompacto(f.valorObrasNoPeriodo):'—',rot:'em obras'}]);
  const topo=`<div class="dsh-topo dsh-topo-dd">${heroTempo(media,a.nTempo,geral.media,gDist?'da média do distrito':'da média geral',{tip:tipHero,nums})}`
    +(gDist
      ? posicaoHtml(`Posição entre os fiscais de ${nomeDist}`,coorteFiscaisDistrito(gid),'mat',mat,geral.media,rotRef,'fiscais do distrito')
      : posicaoHtml('Onde este fiscal está',coorteFiscais(),'mat',mat,geral.media,rotRef,'fiscais comparáveis'))
    +`</div>`;
  const corte=corteDespacho(RP_PERIODO[st.rp.periodo].meses);
  const noPeriodo=p=>p.despachado && !p.naFila && (corte==null || (!!p.dataDespacho && p.dataDespacho>=corte));
  // Fila de hoje: mesma ordem de leitura de ordemMeta() (atrasado primeiro).
  // PROCESSOS usa a mesma definição do card homônimo do painel lateral (aggProc.procs):
  // sempre a posição de hoje (fila), qualquer que seja o período. Despachos e Obras seguem o período.
  const fila=f.todos.filter(p=>p.naFila)
    .sort((x,y)=>ordemMeta(x)-ordemMeta(y) || (y.diasNaUnidade??-1)-(x.diasNaUnidade??-1));
  const despPer=f.todos.filter(noPeriodo);
  // Lista de processos do fiscal: em tramitação separados por status (Análise Fiscal, Reanálise Fiscal), cada processo com a
  // situação do prazo (no prazo / em atraso / sem prazo); os despachados, no outro cartão. Do que está há mais tempo com o
  // fiscal para o que está há menos. Atrasados primeiro, depois mais dias com o fiscal — a lista corta em PROC_LISTA_MAX e o
  // resumo anuncia os atrasados; ordenar só por dias desfazia a ordem de `fila` e podia esconder todos eles.
  const porDias=(x,y)=>ordemMeta(x)-ordemMeta(y) || (y.diasNaUnidade??-1)-(x.diasNaUnidade??-1);
  const stNorm=p=>String(p.statusTxt||'').trim().toUpperCase();
  const emAnalise=fila.filter(p=>stNorm(p)==='ANÁLISE FISCAL').sort(porDias);
  const emReanalise=fila.filter(p=>stNorm(p)==='REANÁLISE FISCAL').sort(porDias);
  const outrosSt=fila.filter(p=>stNorm(p)!=='ANÁLISE FISCAL'&&stNorm(p)!=='REANÁLISE FISCAL').sort(porDias);
  const despOrd=despPer.slice().sort((x,y)=>String(y.dataDespacho||'').localeCompare(String(x.dataDespacho||'')));
  const dd=n=>NUM.format(n)+' dia'+(n===1?'':'s');
  const objDesc=p=>p.objeto&&p.objeto!=='—'?'<div class="pp-desc">'+escHtml(p.objeto)+'</div>':'';
  const celula=(rot,valor,sub)=>'<div class="cf-c" data-l="'+rot+'"><b>'+valor+'</b>'+(sub?'<span>'+sub+'</span>':'')+'</div>';
  const linhaFila=p=>{
    const k=p.metaEstourada===true?'atraso':p.metaEstourada===false?'noprazo':'semprazo';
    // Só a data meta e, se a meta foi ultrapassada, o total de dias com o fiscal (usuário, 2026-10-07): o selo de prazo saiu para a lista não poluir.
    const dias=k==='atraso'?p.diasNaUnidade:null;
    return '<div class="cf-row'+(k==='atraso'?' atraso':'')+'" data-pid="'+escHtml(String(p.id))+'"><div class="pp-main"><div class="pp-n">'+escHtml(p.processo)+fichaBtn(p)+suiteBtn(p)+'</div>'+objDesc(p)+'</div>'
      +(ehAdmin()?'<div class="cf-c" data-l="Meta">'+metaBtnHtml(p)+'</div>':celula('Meta',p.dataMeta?fmtDateBR(p.dataMeta):'—',p.dataMeta?'':'sem data'))
      +celula('Com o fiscal',dias!=null?NUM.format(dias):'—',dias!=null?(dias===1?'dia':'dias'):'')+'</div>';
  };
  const linhaDesp=p=>'<div class="cf-row desp" data-pid="'+escHtml(String(p.id))+'"><div class="pp-main"><div class="pp-n">'+escHtml(p.processo)+fichaBtn(p)+suiteBtn(p)+'</div>'+objDesc(p)+'</div>'
    +celula('Despachado em',p.dataDespacho?fmtDateBR(p.dataDespacho):'—',p.dataDespacho?'':'sem data')
    +celula('Tempo no setor',p.tempoFiscal!=null?escHtml(fmtDias(p.tempoFiscal)):'—',p.tempoFiscal!=null?'':'não medido')+'</div>';
  const corpoGrupo=(ps,fn)=>ps.slice(0,PROC_LISTA_MAX).map(fn).join('')+restoProcsHtml(ps.slice(PROC_LISTA_MAX),fn);
  const resumoGrupo=ps=>{
    const a1=ps.filter(p=>p.metaEstourada===true).length, a2=ps.filter(p=>p.metaEstourada===false).length, a3=ps.length-a1-a2;
    return [a1?'<span class="atraso">'+NUM.format(a1)+' em atraso</span>':'',a2?NUM.format(a2)+' no prazo':'',a3?NUM.format(a3)+' sem prazo':'']
      .filter(Boolean).join(' · ');
  };
  // Maior tempo de espera do grupo: o que um gestor quer saber antes de abrir a lista.
  const maisAntigo=ps=>{ const v=ps.map(p=>p.diasNaUnidade).filter(x=>x!=null); return v.length?Math.max(...v):null; };
  const subSt=ps=>{ const m=maisAntigo(ps); return !ps.length?'Nenhum agora':m==null?'Sem tempo registrado':'Mais antigo: '+dd(m)+' com o fiscal'; };
  // Análise Fiscal e Reanálise Fiscal aparecem sempre, mesmo zeradas, para "nenhuma reanálise" ler-se como dado e não como bloco sumido.
  const grupoFila=(titulo,ps,vazio)=>'<div class="fila-g'+classeStatusFila(titulo)+'"><div class="fila-gh"><span>'+escHtml(titulo)+'</span><b>'+NUM.format(ps.length)+'</b></div>'
    +'<div class="fila-gs">'+escHtml(subSt(ps))+'</div>'
    +(ps.length
      ? '<div class="cf-cols"><span>Processo</span><span>Meta</span><span>Com o fiscal '+infoDiasFiscal()+'</span></div>'+corpoGrupo(ps,linhaFila)
      : '<div class="cf-vazio">'+escHtml(vazio)+'</div>')+'</div>';
  const cardFila=ddCard('ddProcF','Processos',{t:'Processos em tramitação hoje com este fiscal (status Análise Fiscal e/ou Reanálise Fiscal).',chip:'Hoje'},
    resumoGrupo(fila)||'Nenhum processo com o fiscal agora',fila.length,fila.length===1?'processo':'processos',
    grupoFila('Análise Fiscal',emAnalise,'Nenhum processo em Análise Fiscal agora.')
      +grupoFila('Reanálise Fiscal',emReanalise,'Nenhum processo em Reanálise Fiscal agora.')
      +(outrosSt.length?grupoFila('Outros status',outrosSt,''):''));
  const corpoDesp=despOrd.length
    ? '<div class="cf-cols desp" aria-hidden="true"><span>Processo</span><span>Despachado em</span><span>Tempo no setor</span></div>'+corpoGrupo(despOrd,linhaDesp)
    : '<div class="empty">'+escHtml('Nenhum processo despachado — '+perTxt+'.')+'</div>';
  const notaDist=gDist&&f.foraDoDistrito
    ? '<div class="foot-note">'+escHtml('Este fiscal tem mais '+NUM.format(f.foraDoDistrito)+' processo'+(f.foraDoDistrito===1?'':'s')+' em obras de outros distritos operacionais, que não aparecem aqui.')+'</div>'
    : '';
  const cardDesp=ddCard('ddDesp','Despachos',{t:'Processos que este fiscal despachou, conforme o período escolhido.',chip:perTxt.charAt(0).toUpperCase()+perTxt.slice(1)},
    media!=null?'Tempo médio no setor de '+escHtml(fmtDiasMedia(media)):'Sem tempo médio medido no período',despOrd.length,despOrd.length===1?'despacho':'despachos',corpoDesp);
  // Cartão Obras (usuário, 2026-12-04: "vejo 2 obras, R$ 19,2 mi, mas não consigo ver quais"): as mesmas obras que o
  // número da linha conta (f.obrasList, do maior valor para o menor), com os processos do fiscal em cada uma e o valor.
  const linhaObra=p=>{
    const ps=f.procsPorObra.get(p.codigo_obra)||[];
    const loc=[p.municipioTxt,p.codigo_obra?'Obra '+p.codigo_obra:''].filter(Boolean).join(' · ');
    return '<div class="cf-row desp cf-obra" data-pid="'+escHtml(String(p.id))+'"><div class="pp-main"><div class="cf-obra-t">'+escHtml(p.objeto&&p.objeto!=='—'?p.objeto:(p.codigo_obra||'Obra'))+'</div>'
      // botão da ficha junto da identificação da obra (no título, ficava solto no fim da linha quando o nome é longo)
      +'<div class="cf-obra-loc"><span>'+escHtml(loc||'Obra sem código')+'</span>'+fichaBtn(p)+'</div>'
      +'<div class="pp-desc cf-obra-procs">'+escHtml(ps.map(x=>x.processo).join(' · '))+'</div></div>'
      +celula('Processos',NUM.format(ps.length),'')
      +celula('Valor',p.valorObra!=null?escHtml(brlCompacto(p.valorObra)):'—',p.valorObra!=null?'':'sem valor')+'</div>';
  };
  const corpoObras=f.obrasList.length
    ? '<div class="cf-cols desp obras" aria-hidden="true"><span>Obra</span><span>Processos</span><span>Valor</span></div>'+corpoGrupo(f.obrasList,linhaObra)
    : '<div class="empty">'+escHtml('Nenhuma obra com processo deste fiscal — '+perTxt+'.')+'</div>';
  const cardObras=ddCard('ddObrasF','Obras',{t:'Obras com processo deste fiscal em tramitação hoje ou despachado no período escolhido, da de maior valor para a de menor.'+(f.obras>f.obrasComValor?' Valor conhecido em '+NUM.format(f.obrasComValor)+' de '+NUM.format(f.obras)+' obras.':''),chip:perTxt.charAt(0).toUpperCase()+perTxt.slice(1)},
    f.valorObrasNoPeriodo>0?escHtml(brlCompacto(f.valorObrasNoPeriodo))+' em obras':'Valor das obras não informado',f.obras,f.obras===1?'obra':'obras',corpoObras);
  const obrasProcessos=cardFila+cardDesp+cardObras+notaDist;
  const acoes=voltarGid
    ? `<button type="button" class="m-locate" id="modalVoltar" title="Voltar para o distrito">${RS_ICO.voltar}<span>Voltar</span></button>`
    : `<button class="mx" id="modalX" aria-label="Fechar">✕</button>`;
  _lastModalObra=null; // outra janela no #modal: repaintTheme() não pode reabrir a obra antiga por cima
  document.getElementById('modal').innerHTML=`<div class="mtop"><div class="mh">
      <div class="mh-titles"><div class="mt">${escHtml(ref.fiscalNome)}</div>${sub}</div>
      <div class="mh-actions">${acoes}</div>
    </div>${periodoJanelaHtml()}</div>
    <div class="mbody dsh">${avisoFiltroRpHtml()}${topo}${obrasProcessos}</div>`;
  document.getElementById('modal').dataset.rpJanela='f|'+mat+'|'+(voltarGid||'');
  mostraJanelaGenerica();
  const v=document.getElementById('modalVoltar');
  if(v) v.onclick=()=>abreModalDistrito(voltarGid);
}

function renderPanelReplan(scope,body){
  escondeRpTip();   // o innerHTML abaixo apaga o botão âncora; a janelinha ficaria órfã
  const procs=procsDoRecorte(), a=aggProc(procs), per=RP_PERIODO[st.rp.periodo].txt;
  // "Replanilhamentos" já aparece sozinho no cabeçalho (1.1, 2026-09-17): repeti-lo aqui
  // era a mesma poluição que as outras correções da rodada estão tirando (achado do
  // rev-correcao). O escopo some com a palavra sozinho.
  scope.innerHTML=`<b>${escHtml(escopoReplanTxt())}</b>${resultsSuffixRp(procs.length)}`;
  // escapa dentro dos helpers, não em cada chamada: parte dos argumentos (nome de fiscal,
  // descrição de obra, nº do processo) vem do banco.
  const linha=(rot,val,sub,info)=>`<div class="sit"><span class="sit-l">${escHtml(rot)}${info||''}</span>`
    +`<span class="sit-v">${escHtml(val)}${sub?` <span class="sit-p">${escHtml(sub)}</span>`:''}</span></div>`;
  // Pedido do usuário: o cartão mostra só rótulo curto e número; a explicação (e o
  // denominador que antes ia no subtítulo) mora na janelinha do botão "i" — ver rpTip.
  // `sub` fica para o que é DADO e não explicação (atrasados × no prazo, média suprimida).
  const kpi=(rot,val,tip,sub)=>`<div class="kpi kpi-rp"><div class="k">${escHtml(rot)}`
    +`<button type="button" class="kpi-info" data-tip="${escHtml(tip)}" aria-label="O que é ${escHtml(rot)}?">${RS_ICO.info}</button></div>`
    +`<div class="v">${escHtml(val)}</div>`+(sub?`<div class="ks">${sub}</div>`:'')+`</div>`;
  // Anomalias de carga são da BASE INTEIRA — não do recorte —, daí ficarem à parte e o
  // rótulo dizer isso. O subtítulo diz de qual contagem cada uma fica de fora: as duas
  // réguas perdem processos diferentes. Aparecem inclusive no recorte vazio, onde podem
  // ser a explicação do vazio.
  const d=_procDiag, anomalias=[];
  // Cada cartão da conferência abre, no "i", o que ele significa e QUAIS processos são (pedido do
  // usuário, 2026-10-13). A janelinha é de hover: lista só os primeiros CONF_TIP_MAX e diz quantos
  // ficaram de fora. `extra` acrescenta, por processo, o dado que explica por que ele caiu ali.
  const CONF_TIP_MAX=12;
  const limpa=t=>String(t==null?'':t).replace(/\s+/g,' ').trim();
  const confLinha=(rot,lista,sub,expl,extra)=>{
    const itens=lista.slice(0,CONF_TIP_MAX).map(p=>{
      const obj=limpa(p.objeto);
      return '• '+[limpa(p.processo), limpa(p.fiscalNome), obj&&obj!=='—'?(obj.length>50?obj.slice(0,49)+'…':obj):'',
                  extra?limpa(extra(p)):''].filter(Boolean).join(' · ');
    });
    const resto=lista.length-itens.length;
    const tip=expl+'\n\n'+itens.join('\n')+(resto>0?`\n… e mais ${NUM.format(resto)}, que a janelinha não comporta.`:'');
    return linha(rot, NUM.format(lista.length), sub, secInfoHtml(rot,tip,'Base inteira',true));
  };
  const dl=(d&&d.listas)||{};
  if(d&&d.semMunicipio) anomalias.push(confLinha('Sem município reconhecido', dl.semMunicipio||[], 'fora da contagem pelo local da obra',
    'Processos cuja obra não tem município reconhecido. O painel os distribui por distrito pelo local da obra, então eles ficam de fora do mapa e dos totais.',
    p=>'município gravado: '+(p.municipioTxt||'vazio')));
  if(d&&d.semGedop) anomalias.push(confLinha('Fiscal sem lotação', dl.semGedop||[], 'fora da contagem pela equipe',
    'Processos de fiscais sem lotação (GEDOP) preenchida. Ficam de fora da contagem pela equipe do fiscal.'));
  if(d&&d.gedopSemDistrito) anomalias.push(confLinha('Lotação fora dos 11 distritos', dl.gedopSemDistrito||[], 'fora da contagem pela equipe',
    'Processos de fiscais cuja lotação está grafada de um jeito que não casa com nenhum dos 11 distritos.',
    p=>'lotação: '+p.gedop));
  if(d&&d.despSemData) anomalias.push(confLinha('Despachado sem data', dl.despSemData||[], 'fora de todos os períodos',
    'Processos despachados sem data de despacho. Sem data, não entram em nenhum período (6 meses a 2 anos).'));
  if(d&&d.despSemTempo) anomalias.push(confLinha('Despachado sem tempo no SUITE', dl.despSemTempo||[], 'conta como despacho, fora do tempo médio',
    'Processos despachados para os quais o SUITE não trouxe o tempo que ficaram com o fiscal. Contam como despacho, mas não entram na média de dias.',
    p=>p.conferencia?'motivo: '+p.conferencia:''));
  if(d&&d.aprovSemData) anomalias.push(confLinha('Aprovado sem data de aprovação', dl.aprovSemData||[], 'fora de todas as contagens',
    'Processos aprovados sem data de aprovação (erro de cadastro). Ficam fora de todas as métricas.'));
  if(d&&d.semSituacao) anomalias.push(confLinha('Sem cálculo do SUITE', dl.semSituacao||[], 'fora de todas as contagens',
    'Processos sem linha na visão de tempo calculada a partir do SUITE. Ficam fora de todas as métricas.'));
  if(d&&d.abertosProntos) anomalias.push(linha('Aberto já pronto', NUM.format(d.abertosProntos), 'menos de 1 dia com o fiscal: conta como despacho, fora do tempo médio'));
  if(d&&d.divergencia) anomalias.push(linha('Distrito da obra ≠ do fiscal', NUM.format(d.divergencia), `de ${NUM.format(d.comAmbos)} com os dois conhecidos`));
  const conferencia = anomalias.length?`<div class="statwrap">
      <div class="sec-h"><span>Conferência da carga</span><span>base inteira</span></div>
      <div class="statleg cards">${anomalias.join('')}</div>
    </div>`:'';
  if(!a.total){
    // Achado do rev-produto (E6): "nenhum processo aqui" e "seu filtro não bateu nada
    // aqui" são situações diferentes — a primeira é sobre o recorte, a segunda é sobre a
    // busca/seleção que o próprio usuário fez, e confundir as duas lê como bug.
    const msgVazio=hasFiltroRp()
      ? 'Nenhum processo bateu com o filtro ativo neste recorte.'
      : 'Nenhum processo de replanilhamento neste recorte.';
    body.innerHTML=`<div class="empty">${escHtml(msgVazio)}</div>`+conferencia;
    return;
  }
  // Mesma regra do mapa (rpValor): abaixo de AMOSTRA_MIN a média não é exibida — o
  // painel não pode mostrar um número que o mapa se recusou a pintar.
  const tempo = a.nTempo>=AMOSTRA_MIN ? fmtDiasMedia(a.tempoMedio) : '—';
  const nota = st.level>=2
    ? 'Dentro do distrito, cidades e totais contam pelo local da obra; os fiscais são os que atuaram nesses processos, não necessariamente a equipe lotada aqui.'
    : 'Distritos contados pelo local da obra; os fiscais são os que atuaram nesses processos, não a equipe lotada no distrito.';
  // PROCESSOS é sempre a posição de HOJE, nunca o período de Controles (usuário,
  // 2026-09-21 — ver aggProc()). TEMPO MÉDIO, DESPACHOS e FISCAIS sempre seguem o
  // período. O resto é contexto e vem
  // abaixo, em corpo menor.
  const fmtN=(n,s,p)=>`${NUM.format(n)} ${n===1?s:p}`;
  // Atrasado = passou da data de compromisso do fiscal. Processo SEM essa data não é "no
  // prazo" — não há prazo para cumprir —, então vira um terceiro grupo e só aparece
  // quando existe; somá-lo ao "no prazo" inflaria justamente o número que tranquiliza.
  // Só em "Hoje": atraso é condição de quem está com o fiscal agora, e numa janela o card
  // também soma despachados, para os quais "atrasado" não quer dizer nada.
  const noPrazo=a.comMeta-a.metaEst, semPrazo=a.fila-a.comMeta;
  // O card PROCESSOS não leva mais subtexto (usuário, 2026-09-17): "N com o fiscal hoje ·
  // M despachados" (fora de "Hoje") e "N atrasados · M no prazo" (em "Hoje") eram
  // redundantes com os outros cards e com o donut da seção GECOPE × Fiscalização, que já
  // mostra a mesma quebra atrasado/no prazo/sem prazo. `noPrazo`/`semPrazo`/`a.metaEst`
  // continuam vivos — o donut (`segsAtraso`, mais abaixo) é quem os usa agora.
  const procSub='';
  // Textos do "i" em parágrafos (separados por \n\n): mostraRpTip() quebra cada um numa
  // <p>, para não virar um bloco só difícil de ler (usuário, 2026-09-17).
  // Sempre a explicação de "hoje" — não muda com o período (ver aggProc()).
  const tipProc = '1. Processos que estão com os fiscais hoje com status Análise Fiscal ou Devolvido p/ Reanálise Fiscal.\n\n'
    +'2. Atrasado: já passou da data de compromisso do fiscal.\n\n'
    +'3. No prazo: a data estipulada para conclusão da análise/reanálise ainda não chegou.'
    +(semPrazo?'\n\n4. Sem prazo: não tem data de compromisso cadastrada.':'');
  const tipTempo='Média de dias que o processo ficou na unidade do fiscal no SUITE até ir para a GECOPE (ou, sem '
    +'passagem pela GECOPE, para a DIFOR) e ser aprovado, somando idas e voltas.\n\n'
    +'Conta só o tempo de quem despachou, desde que assumiu o processo; o tempo de um fiscal anterior não entra. '
    +'Processo aberto já pronto (menos de 1 dia com o fiscal) conta como despacho, mas não entra na média.\n\n'
    +`Calculada sobre ${fmtN(a.nTempo,'despacho','despachos')} — ${per}. `
    +'Com um único despacho, a média é o tempo desse processo.';
  const tipDesp='Processos aprovados pela GECOPE (Aprovado, ou Arquivado com data de aprovação), na data em que '
    +`saíram da unidade do fiscal no SUITE (sem passagem por ela, na data da ida à GECOPE) — ${per}.\n\n`
    +'Arquivado sem data de aprovação não conta.';
  // Mesma régua de Despachos e Tempo médio (usuário, 2026-09-21): só quem despachou dentro
  // do período conta — não soma mais quem só tem processo na fila agora sem ter despachado
  // nela, que era o que tornava o card confuso (parecia ora "posição de hoje", ora
  // "histórico", sem seguir nenhuma das duas réguas de forma limpa).
  const tipFiscais=`Fiscais que despacharam algum processo — ${per}. Cada fiscal conta uma vez, `
    +'seja qual for o número de despachos dele.'
    +(a.semMatricula?`\n\n${fmtN(a.semMatricula,'processo está','processos estão')} sem matrícula de fiscal gravada e não `
      +`${a.semMatricula===1?'entra':'entram'} nesta conta.`:'');
  const kpis=`<div class="kpis">
      ${kpi('Processos', NUM.format(a.procs), tipProc, procSub)}
      ${kpi('Tempo médio', tempo, tipTempo,
            a.nTempo>=AMOSTRA_MIN ? '' : 'nenhum despacho com tempo medido')}
      ${kpi('Despachos', NUM.format(a.desp), tipDesp)}
      ${kpi('Fiscais', NUM.format(a.fiscais), tipFiscais,
            a.semMatricula ? escHtml(`${fmtN(a.semMatricula,'processo','processos')} sem matrícula`) : '')}
    </div>`;
  // GECOPE: total e a quebra por status, uma linha cada (pedido do usuário). Os cinco
  // status pedidos aparecem sempre, mesmo zerados; qualquer outro que a base tenha (EM
  // REANÁLISE, CONTRATANTE…) só quando existe — sem ele as linhas não fechariam com o total.
  const GECOPE_ST=['DILIGÊNCIA','EM ANÁLISE','AGUAR. ANÁLISE','AGUAR. REANÁLISE','AGUAR. APROVAÇÃO'];
  const extras=[...a.gecope.keys()].filter(k=>!GECOPE_ST.includes(k)).sort((x,y)=>x.localeCompare(y,'pt-BR'));
  const gecRows=[...GECOPE_ST,...extras].map(k=>{
    const n=a.gecope.get(k)||0;
    return `<div class="gec-st${n?'':' zero'}"><span>${escHtml(k)}</span><b>${NUM.format(n)}</b></div>`;
  }).join('');
  // FISCALIZAÇÃO: mesma ideia do GECOPE, quebrado pelos dois status da fila (statusTxt já
  // traz "REANÁLISE FISCAL" no lugar do rótulo longo do banco).
  const FILA_ST=['ANÁLISE FISCAL','REANÁLISE FISCAL'];
  const filaExtras=[...a.filaPorStatus.keys()].filter(k=>!FILA_ST.includes(k)).sort((x,y)=>x.localeCompare(y,'pt-BR'));
  const filaRows=[...FILA_ST,...filaExtras].map(k=>{
    const n=a.filaPorStatus.get(k)||0;
    return `<div class="gec-st${n?'':' zero'}"><span>${escHtml(k)}</span><b>${NUM.format(n)}</b></div>`;
  }).join('');
  // GECOPE × Fiscalização: os dois lados da fila de replanilhamento, hoje. Base = quem está
  // num dos dois grupos (naGecope + fila), não o total do recorte (que inclui já
  // despachado). Pedido do usuário em 2026-09-17: um título só, percentual de cada lado, e
  // um anel mostrando quantos dos que estão na Fiscalização estão atrasados × no prazo —
  // "sem prazo" (sem data de compromisso) entra como terceira fatia só quando existe, pela
  // mesma razão do card PROCESSOS: somá-lo ao "no prazo" inflaria o número que tranquiliza.
  const baseGxF=a.naGecope+a.fila;
  const pctGxF=n=>baseGxF?`${fmtPct1(n/baseGxF*100)}%`:'—';
  const segsAtraso=[
    {n:a.metaEst, label:'Atrasado', cls:'atraso'},
    {n:Math.max(noPrazo,0), label:'No prazo', cls:'noprazo'},
    {n:Math.max(semPrazo,0), label:'Sem prazo', cls:'semprazo'},
  ];
  // Tamanho reduzido (84, não o padrão 118): dentro de .gxf-grp a coluna real do painel
  // fica perto de 170px (achado do rev-design, 2026-09-17) — o anel padrão não cabia nem
  // empilhado sobre a legenda sem sobrar quase nada de largura útil para os rótulos.
  const donut=a.fila?`<div class="gxf-donut">${donutMulti(segsAtraso,84)}${donutLeg(segsAtraso)}</div>`:'';
  const contexto=`<div class="statwrap">
      <div class="sec-h"><span class="sec-t">Processos em Tramitação — GECOPE × FISCALIZAÇÃO${secInfoHtml('Processos em Tramitação',
        'Situação dos processos na GECOPE e na FISCALIZAÇÃO.\n\n'+nota,'Hoje')}</span></div>
      <div class="gxf">
        <div class="gxf-grp">
          <div class="gxf-h"><span>GECOPE</span><b>${NUM.format(a.naGecope)}</b><span class="gxf-pct">${pctGxF(a.naGecope)}</span></div>
          <div class="gec-lista">${gecRows}</div>
        </div>
        <div class="gxf-grp">
          <div class="gxf-h"><span>Fiscalização</span><b>${NUM.format(a.fila)}</b><span class="gxf-pct">${pctGxF(a.fila)}</span></div>
          <div class="gec-lista">${filaRows}</div>
          ${donut}
        </div>
      </div>
    </div>`;
  // Nível 3 (cidade aberta): sem ranking abaixo, a navegação terminaria num beco. A lista
  // dos processos é o detalhe que fecha o caminho macro → micro.
  let lista='';
  if(st.level>=3){
    const ordenados=[...procs].sort(rpOrdemProc), mostra=ordenados.slice(0,PROC_LISTA_MAX);
    lista=`<div class="statwrap">
      <div class="sec-h"><span>Processos</span><span>${NUM.format(procs.length)}</span></div>`
      +`<div class="sec-sub">Todos os processos da cidade, de qualquer período (os números acima seguem o período escolhido). Primeiro os que estão há mais tempo com o fiscal; depois os que estão na GECOPE, os já despachados e os arquivados no trâmite.</div>`
      +mostra.map(procCard).join('')
      +restoProcsHtml(ordenados.slice(PROC_LISTA_MAX),procCard)
      +`</div>`;
  }
  // Ordem de leitura: os quatro números do recorte, o contexto deles, as pessoas (E4), as
  // áreas em lista navegável e, no fim do caminho, os processos.
  body.innerHTML=kpis+contexto+rpFiscaisRankingHtml(procs,a)+lista+conferencia;
}

function renderPanel(){
  const scope=document.getElementById('scope'), body=document.getElementById('body');
  const methodName='Distritos Operacionais';
  // Tira de cena os KPIs e gráficos estáticos de OBRAS no modo novo (regra no CSS).
  // Alternado aqui, e não em setModo, porque renderPanel roda nos dois modos: a volta
  // para Obras — inclusive por reverterParaObras() — limpa a classe sem caminho próprio.
  _asideEl.classList.toggle('modo-replan',modoReplan());
  if(modoReplan()){ renderPanelReplan(scope,body); return; }
  // Depois do desvio: setKPIs agrega obras e redesenha 3 gráficos, e renderPanel roda a
  // cada hover de distrito — no modo novo esse trabalho iria para blocos ocultos.
  setKPIs();
  if(st.sel && st.sel.ids.size){
    // seleção combinada (Ctrl+clique em vários distritos/municípios) tem
    // prioridade sobre o ranking/busca normais — é um recorte explícito do usuário
    const kindLabel=st.sel.kind==='group'?'distrito':'município';
    const chips=[...st.sel.ids].map(id=>{
      const nome=st.sel.kind==='group' ? (grpById(id)?grpById(id).nome.replace(/^D\.O\.\s*/,''):id)
                                        : (DB.municipios[id]?DB.municipios[id].nome:id);
      return `<span class="chip chip-sel" role="button" tabindex="0" data-selid="${id}" title="Remover ${escHtml(nome)} da seleção">${escHtml(nome)} ✕</span>`;
    }).join('');
    const n=st.sel.ids.size;
    scope.innerHTML=`<b>${n}</b> ${kindLabel}${n===1?'':'s'} selecionado${n===1?'':'s'}${resultsSuffix(selectionMunIds())} — Ctrl+clique pra somar/tirar da seleção`
      +` <button class="clearf" id="clearSelBtn" style="display:inline-flex;margin-left:8px;padding:3px 10px;font-size:12px">Limpar seleção</button>`;
    document.getElementById('clearSelBtn').onclick=clearSelection;
    body.innerHTML=`<div class="chips" style="margin-bottom:14px">${chips}</div>`
      +`<div class="sec-h"><span>Contratos combinados</span></div>`+obrasCards(selectionMunIds());
  } else if(st.level<=1 && hasActiveFilter()){
    // busca/filtro ativo com o mapa ainda no nível Estado/Distritos: mostra os
    // contratos encontrados direto (em vez do ranking por distrito), cada um com
    // o município clicável — sem precisar descer manualmente até lá
    const cards=obrasCards(allIds), n=CUROBRAS.length;
    scope.innerHTML=`<b>${NUM.format(n)}</b> contrato${n===1?'':'s'} encontrado${n===1?'':'s'}${n?' — clique no município do card para localizar no mapa':''}`;
    body.innerHTML=`<div class="sec-h"><span>Resultados da busca</span><span>${NUM.format(n)}</span></div>`+cards;
  } else if(st.level<=1){
    if(st.level===1 && st.hoverGroup!=null){
      const g=grpById(st.hoverGroup); const ids=idsOfGroup(st.hoverGroup);
      scope.innerHTML=`Distrito destacado — <b>clique para abrir os municípios</b>${resultsSuffix(ids)}`;
      body.innerHTML=`<div style="font-family:'Montserrat',sans-serif;font-size:18px;font-weight:700;color:${TOKENS.textBrightest};text-shadow:0 0 20px rgba(${TOKENS.ngRgb},.22)">${g.nome}</div>`
        +`<div class="scope" style="margin-top:8px">${ids.length} municípios neste distrito</div>`;
    } else {
      scope.innerHTML=`Estado dividido por <b>${methodName}</b> — passe o mouse ou clique para entrar`; // Etapa D: nível 0 removido
      // na métrica Elétrica o ranking por distrito some daqui (pedido do usuário,
      // 24/09/2026): o mesmo dado já está pintado no mapa por distrito, a lista de
      // texto seria redundante.
      if(st.metric==='eletrica'){ body.innerHTML=''; }
      else{
        const ents=groupEntries();
        body.innerHTML=`<div class="sec-h"><span>${methodName}</span><span>${ents.length}</span></div>`+rankRows(ents,'group');
      }
    }
  } else if(st.level===2){
    const g=grpById(st.group);
    const ids=idsOfGroup(st.group);
    scope.innerHTML=`Distrito selecionado${resultsSuffix(ids)}`;
    const ents=cityEntries(ids);
    body.innerHTML=`<div style="font-family:'Montserrat',sans-serif;font-size:17px;font-weight:700;color:${TOKENS.textBrightest};text-shadow:0 0 20px rgba(${TOKENS.ngRgb},.22)">${g.nome}</div>`
      +ruasPainelHtml()
      +`<div class="sec-h"><span>Cidades (${ents.length})</span><span>clique p/ abrir</span></div>`+rankRows(ents,'city')
      +`<div class="sec-h" style="margin-top:20px"><span>Contratos do distrito</span></div>`+obrasCards(ids);
  } else {
    const id=st.city, g=grpById(gidOf(id));
    scope.innerHTML=`Município selecionado · ${g.nome.replace(/^D\.O\.\s*/,'')}${resultsSuffix([id])}`;
    body.innerHTML=`<div style="font-family:'Montserrat',sans-serif;font-size:18px;font-weight:700;color:${TOKENS.textBrightest};text-shadow:0 0 20px rgba(${TOKENS.ngRgb},.22)">${DB.municipios[id].nome}</div>`
      +ruasPainelHtml()
      +`<div class="sec-h" style="margin-top:12px"><span>Contratos</span><span>${obrasOf(id).length}</span></div>`+obrasCards([id]);
  }
}
function renderCrumb(){
  const c=document.getElementById('crumb');
  const methodName='Distritos';
  // qualquer render() reconstrói a trilha do zero (innerHTML) — a âncora que o popover
  // de irmãos guardava fica órfã, então fecha aqui em vez de tentar reposicionar.
  closeSiblingPopover();
  const sibTrig=(nome)=>`<a data-nav="siblings" class="cur sib" role="button" tabindex="0" aria-haspopup="true" title="Ver outros ${st.level===2?'distritos':'municípios'}"><span class="sib-text">${nome}</span> <span class="sib-caret">▾</span></a>`;
  let h='';
  // Etapa D: nível 1 é a "casa" do app — a trilha começa em "Distritos", sem o
  // "Ceará" isolado que antes representava o nível 0.
  if(st.level===1){h=`<span class="cur">${methodName}</span>`;}
  else if(st.level===2){h=`<a data-nav="sub">${methodName}</a><span class="sep">›</span>${sibTrig(grpById(st.group).nome.replace(/^D\.O\.\s*/,''))}`;}
  else {h=`<a data-nav="sub">${methodName}</a><span class="sep">›</span><a data-nav="group">${grpById(gidOf(st.city)).nome.replace(/^D\.O\.\s*/,'')}</a><span class="sep">›</span>${sibTrig(DB.municipios[st.city].nome)}`;}
  if(st.sel && st.sel.ids.size) h+=`<span class="sep">›</span><span class="cur">${st.sel.ids.size} selecionado${st.sel.ids.size===1?'':'s'}</span>`;
  c.innerHTML=h;
}
function renderFoot(){
  // O clique no mapa faz coisas diferentes nos dois modos (ver onGroup): em Obras desce
  // para as cidades, em Replanilhamentos abre o painel do distrito. O rodapé é o único
  // lugar que explica o gesto, então precisa dizer o que ele faz AQUI.
  const txt=modoReplan()
    ? `Clique num <b>Distrito Operacional</b> no mapa para abrir o painel do distrito; use o ranking ao lado para descer até as cidades.
       Divisão oficial dos 11 D.Os (SOP). Processos de replanilhamento do GECOPE; tempo de resposta pelo histórico do SUITE.`
    : `Fluxo: <b>Distritos Operacionais → cidades</b>. Clique numa área para descer; use a trilha no topo para voltar.
       Divisão oficial dos 11 D.Os (SOP). Dados oficiais da base de contratos de obras da SOP-CE.`;
  document.getElementById('foot').innerHTML=txt;
}

// Classes de modo na raiz E no body. A raiz porque os tokens do modo (paleta calma do escuro,
// piso da rampa) são lidos por getComputedStyle(documentElement) — TOKENS precisa ser relido
// quando o modo vira, senão o JS pintaria o mapa com a paleta do outro modo.
function sincronizaModoRp(){
  const rp=modoReplan(), raiz=document.documentElement;
  const mudou=raiz.classList.contains('modo-rp')!==rp;
  raiz.classList.toggle('modo-rp',rp);
  document.body.classList.toggle('modo-rp',rp);
  if(!mudou) return;
  Object.assign(TOKENS,readTokens());
  BASE=TOKENS.mapBase;
  if(stateShape) stateShape.setStyle({fillColor:TOKENS.mapStateFill,color:`rgba(${TOKENS.ngRgb},.42)`});
  syncStatusColors();
  if(_lastStatus) setStatus(_lastStatus.txt,_lastStatus.ok,_lastStatus.lastSync,_lastStatus.replan);
}
function render(){
  // E2 — reavalia se o filtro Prazo pode ficar visível/aplicado ANTES de qualquer leitura
  // de processo (rpPreparaMapa/filtraRp, logo abaixo): se Situação deixou de ser só
  // "Fiscalização", syncPrazoRp() já limpa st.rp.filtro.prazo neste mesmo render, em vez
  // de deixar um filtro fantasma valer por mais um ciclo.
  syncPrazoRp();
  // Ganchos de CSS do modo Replanilhamentos (rótulos do mapa e escala de peso; ver body.modo-rp).
  sincronizaModoRp();
  if(modoReplan()) rpPreparaMapa();
  else if(st.level===2) _levelMax=Math.max(1,...idsOfGroup(st.group).map(id=>mval(aggIds([id]))));
  // Nível 1 (distritos): o valor de cada distrito é calculado sempre, não só com filtro ativo —
  // groupStyle() pinta a intensidade do verde por ele (revisão de design, B4, 07/10/2026:
  // antes os 11 distritos tinham a mesma cor e 103 obras não se distinguiam de 11).
  if(!modoReplan() && st.level===1){
    _groupValByGid=new Map(); _groupCountByGid=new Map();
    groupsList().forEach(g=>{ const a=aggIds(idsOfGroup(g.id)); _groupValByGid.set(String(g.id),mval(a)); _groupCountByGid.set(String(g.id),a.obras); });
    _levelMaxGroup=Math.max(1,...[..._groupValByGid.values()]);
  } else {
    _groupValByGid=new Map(); _groupCountByGid=new Map();
  }
  layer.setStyle(styleFeature); applyInteractivity(); updateLabels();
  // groupStyle() agora faz trabalho de verdade (idsOfGroup+aggIds) quando há filtro
  // ativo, não só devolve um objeto constante — só compensa recalcular enquanto o
  // próprio groupLayer está visível (nível 1). Ctrl+clique em grupo (st.sel.kind
  // ==='group') também só existe nesse nível (goGroup/goCity/goState/goSub sempre
  // zeram st.sel antes de sair dele), então esta guarda não perde o "reflete seleção
  // sem esperar o zoomend" que esta chamada existe pra garantir.
  // setLayer ANTES do bloco: ao (re)adicionar a camada o Leaflet recria o <path> de cada distrito
  // (SVG._initPath), e o pointer-events/classe aplicados antes iam para um nó descartado.
  setLayer(groupLayer, st.level===1);
  if(st.level===1 && groupLayer){
    groupLayer.setStyle(groupStyle);
    // Etapa C: distrito "sem correspondência" fica sem pointer (cursor normal, não navegável)
    groupLayer.eachLayer(l=>{ if(!l._path) return;
      l._path.style.pointerEvents = noMatchGroup(l.feature.properties.gid)?'none':'';
      l._path.classList.toggle('sem-amostra', semAmostraGrp(l.feature.properties.gid)); });
  }
  setLayer(stateShape, false); // Etapa D: nível 0 removido — stateShape nunca é exibido
  if(st.level===1 && groupLayer) groupLayer.bringToFront();
  syncRuas(); // antes do painel: ele lê o resumo dos marcadores
  renderCrumb(); renderPanel(); renderFoot(); renderFilterChips(); renderFilterChipsRp();
  syncControlesModo(); renderLegendaReplan();
}

// ---- filtros / busca (multi-seleção) ----
// Etapa C — cada def é "de valores" (get:o=>string|null; opções varridas dos dados,
// como Contratada) OU "de categoria fixa" (get:o=>chave do bucket; opções fixas em
// `cats`, com rótulo próprio — faixas e derivados). passF() trata as duas igual;
// só fillFilters() difere. Ordem: navegação → atributos do contrato → pessoas/empresas.
// ocultoEletrica: filtro some do painel na métrica Elétrica (pedido do usuário,
// 24/09/2026, +4 em 25/09/2026 — Fiscal/Contratada/Contratante/Obra paralisada — esses
// 9 não fazem sentido pra quem está planejando vistoria). soEletrica:
// o oposto, só aparece NESSA métrica (caso único hoje: 'vistoria'). filterDefsVisiveis()
// decide qual conjunto mostrar; o clique no seletor de métrica (mais abaixo) limpa o
// valor selecionado de quem estiver saindo de cena, pra nunca sobrar filtro escondido
// recortando resultado sem nenhum chip/selo visível explicando por quê.
const FILTER_DEFS=[
  {key:'distrito',label:'Distrito Operacional',get:o=>o.distrito||null,ocultoEletrica:true},
  {key:'municipio',label:'Município',get:o=>o.municipioTxt||null},
  {key:'tipo',label:'Tipo de contrato',get:o=>o.tipo||null,ocultoEletrica:true},
  {key:'ano',label:'Ano',get:o=>o.ano?String(o.ano):null,numeric:true},
  {key:'status',label:'Status da obra',get:o=>(o.statusObra&&o.statusObra!=='—')?o.statusObra:null},
  {key:'prazoExec',label:'Prazo de execução',get:o=>o.prazoExecBucket,ocultoEletrica:true,cats:[
    {v:'ok',label:'No prazo'},{v:'avencer',label:'A vencer (≤ 30 dias)'},{v:'vencido',label:'Vencido'},{v:'semdata',label:'Sem data'}]},
  {key:'vigencia',label:'Vigência do contrato',get:o=>o.vigenciaBucket,ocultoEletrica:true,cats:[
    {v:'ok',label:'Vigente'},{v:'avencer',label:'A vencer (≤ 30 dias)'},{v:'vencido',label:'Vencida'},{v:'semdata',label:'Sem data'}]},
  {key:'paralisada',label:'Obra paralisada',get:o=>o.paralisadaBucket,ocultoEletrica:true,cats:[
    {v:'sim',label:'Sim'},{v:'nao',label:'Não'}]},
  {key:'faixaValor',label:'Faixa de valor',get:o=>o.faixaValorBucket,ocultoEletrica:true,cats:[
    {v:'ate1m',label:'Até R$ 1 mi'},{v:'1a5m',label:'R$ 1–5 mi'},{v:'5a20m',label:'R$ 5–20 mi'},{v:'acima20m',label:'Acima de R$ 20 mi'}]},
  {key:'medicao',label:'Medição (% executado)',get:o=>o.medicaoBucket,cats:[
    {v:'0a25',label:'0–25%'},{v:'25a50',label:'25–50%'},{v:'50a75',label:'50–75%'},{v:'75a100',label:'75–100%'},{v:'acima100',label:'Acima de 100%'},{v:'semficha',label:'Sem ficha'}]},
  {key:'vistoria',label:'Vistorias',get:o=>(o.relatoriosEletrica&&o.relatoriosEletrica.length)?'realizada':'arealizar',soEletrica:true,cats:[
    {v:'realizada',label:'Realizadas'},{v:'arealizar',label:'A realizar'}]},
  // Mês da vistoria (pedido do usuário, 24/09/2026): "quais obras foram fiscalizadas em
  // julho/2026". `multi:true` porque uma obra pode ter vários relatórios em meses
  // diferentes — get() devolve a LISTA de meses (YYYY-MM, sem repetição) em que ela teve
  // pelo menos 1 vistoria, e passF()/fillFilters() tratam esse caso à parte do valor
  // único que os demais filtros devolvem (ver `d.multi` nos dois). fmtLabel/sortFn
  // trocam "2026-07" bruto por "Julho/2026" e ordenam do mês mais recente pro mais
  // antigo — sort lexicográfico funciona porque a chave já é zero-padded (YYYY-MM).
  {key:'vistoriaMes',label:'Mês da vistoria',soEletrica:true,multi:true,
    get:o=>[...new Set((o.relatoriosEletrica||[]).map(r=>String(r.data_vistoria||'').slice(0,7)).filter(m=>m.length===7))],
    fmtLabel:v=>`${MESES_NOME[+v.slice(5,7)-1]}/${v.slice(0,4)}`,
    sortFn:(a,b)=>b.localeCompare(a)},
  {key:'contratada',label:'Contratada',get:o=>(o.contratada&&o.contratada!=='—')?o.contratada:null,ocultoEletrica:true},
  {key:'contratante',label:'Contratante',get:o=>(o.contratante&&o.contratante!=='—')?o.contratante:null,ocultoEletrica:true},
  {key:'fiscal',label:'Fiscal',get:o=>(o.fiscal&&o.fiscal!=='—')?o.fiscal:null,ocultoEletrica:true},
];
function filterDefsVisiveis(){ return FILTER_DEFS.filter(d=>st.metric==='eletrica'?!d.ocultoEletrica:!d.soEletrica); }
function updateMselBtn(key){
  const m=document.querySelector(`.msel[data-key="${key}"]`); if(!m) return;
  const btn=m.querySelector('.msel-btn'); const label=btn.dataset.label; const n=st.f[key].size;
  btn.innerHTML = n ? `${label} <span class="cnt">(${n})</span>` : `${label}: todos`;
}
function fillFilters(){
  const all=[]; allIds.forEach(id=>DB.municipios[id].obras.forEach(o=>all.push(o)));
  const host=document.getElementById('filtersHost');
  host.innerHTML=filterDefsVisiveis().map(d=>{
    let vals; // [{v,label}]
    if(d.cats){
      // categoria fixa: opções sempre as mesmas; rótulo próprio.
      vals=d.cats.map(c=>({v:c.v,label:c.label}));
    } else {
      const set=new Set();
      // `multi`: get() devolve uma lista (ex.: vistoriaMes) — cada valor da lista vira
      // uma opção própria, em vez da lista inteira virar 1 opção só.
      all.forEach(o=>{ if(d.multi) d.get(o).forEach(v=>{if(v)set.add(v);}); else {const v=d.get(o); if(v)set.add(v);} });
      // poda "fantasma": valor selecionado que não existe mais no recorte carregado
      // (ex.: troca Carteira↔Histórico) não pode continuar recortando.
      if(st.f[d.key].size) st.f[d.key]=new Set([...st.f[d.key]].filter(v=>set.has(v)));
      const sortFn=d.sortFn||(d.numeric?(a,b)=>b-a:(a,b)=>a.localeCompare(b,'pt-BR'));
      vals=[...set].sort(sortFn).map(v=>({v,label:d.fmtLabel?d.fmtLabel(v):v}));
    }
    const empty=vals.length===0;
    const opts=vals.map(x=>`<label class="msel-opt"><input type="checkbox" value="${escHtml(x.v)}">${escHtml(x.label)}</label>`).join('')
      || '<div class="msel-empty">Sem opções neste recorte</div>';
    return `<div class="msel${empty?' is-empty':''}" data-key="${d.key}">
      <button type="button" class="msel-btn" data-label="${escHtml(d.label)}"${empty?' disabled title="Nenhum contrato do recorte atual tem este atributo"':''}></button>
      <div class="msel-panel">
        <div class="msel-query"></div>
        ${opts}
        <div class="msel-noresult">Nenhuma opção encontrada</div>
      </div>
    </div>`;
  }).join('');
  // Escopado a `host` (#filtersHost), não document: sem isso o laço também pega os
  // .msel do Replanilhamentos (#filtersHostRp, já preenchidos por fillFiltersRp() no
  // carregamento do script) e tenta st.f['situacao']/st.f['prazo'], que não existem
  // nesse objeto — TypeError que interrompe o forEach ANTES de chegar em qualquer
  // filtro de Obras, deixando todos os botões sem rótulo (bug relatado: "sumiram os
  // nomes" dos filtros).
  host.querySelectorAll('.msel').forEach(m=>{
    const key=m.dataset.key;
    m.querySelectorAll('.msel-opt input').forEach(cb=>{ cb.checked=st.f[key].has(cb.value); });
    updateMselBtn(key);
  });
}
// busca por digitação direta (sem campo de texto): com o painel aberto, as teclas
// digitadas filtram as opções ao vivo — reseta sozinho após uma pausa ou ao fechar.
function normSearch(s){ return (s==null?'':String(s)).normalize('NFKD').replace(/[̀-ͯ]/g,'').toLowerCase(); }
let mselQuery='', mselQueryTimer=null;
function mselFilterOpts(m){
  const q=normSearch(mselQuery); let anyVisible=false;
  m.querySelectorAll('.msel-opt').forEach(opt=>{
    const show=!q || normSearch(opt.querySelector('input').value).includes(q);
    opt.classList.toggle('hide',!show); if(show) anyVisible=true;
  });
  const qEl=m.querySelector('.msel-query');
  if(qEl){ qEl.textContent=mselQuery?`Buscando: "${mselQuery}"`:''; qEl.classList.toggle('show',!!mselQuery); }
  const nr=m.querySelector('.msel-noresult');
  if(nr) nr.classList.toggle('show', !!mselQuery && !anyVisible);
}
function mselResetQuery(m){ mselQuery=''; if(m) mselFilterOpts(m); }
const _fHost=document.getElementById('filtersHost');
_fHost.addEventListener('click',e=>{
  const btn=e.target.closest('.msel-btn'); if(!btn) return;
  const m=btn.closest('.msel'); const wasOn=m.classList.contains('on');
  document.querySelectorAll('.msel.on').forEach(x=>{x.classList.remove('on'); mselResetQuery(x);});
  if(!wasOn){ m.classList.add('on'); mselResetQuery(m); }
});
_fHost.addEventListener('change',e=>{
  const cb=e.target.closest('.msel-opt input'); if(!cb) return;
  const key=cb.closest('.msel').dataset.key;
  if(cb.checked) st.f[key].add(cb.value); else st.f[key].delete(cb.value);
  updateMselBtn(key); invalidateAggCache(); render(); autoLocateSearch();
});
document.addEventListener('click',e=>{
  if(!e.target.closest('.msel')) document.querySelectorAll('.msel.on').forEach(x=>{x.classList.remove('on'); mselResetQuery(x);});
});
document.addEventListener('keydown',e=>{
  const m=document.querySelector('.msel.on'); if(!m) return;
  if(e.target.tagName==='INPUT' && e.target.type!=='checkbox') return;
  if(e.ctrlKey||e.metaKey||e.altKey) return; // Ctrl+R/F/C etc. continuam do navegador (antes viravam busca + preventDefault)
  if(e.key==='Escape'){ m.classList.remove('on'); mselResetQuery(m); return; }
  if(e.key==='Backspace'){ mselQuery=mselQuery.slice(0,-1); mselFilterOpts(m); e.preventDefault(); }
  else if(e.key.length===1 && /[a-zA-Z0-9À-ÿ]/.test(e.key)){ mselQuery+=e.key; mselFilterOpts(m); e.preventDefault(); }
  else return;
  clearTimeout(mselQueryTimer); mselQueryTimer=setTimeout(()=>mselResetQuery(m),2500);
});
// A pedido: pesquisar nos filtros NÃO reposiciona mais o mapa. Antes, 1 município
// encontrado fazia a câmera voar até ele (fitCity, zoom alto — o "zoom grande sem
// necessidade" reclamado, ex.: busca por "ALVES FREITAS") e vários faziam um
// flyToBounds pra enquadrar todos. Agora a busca só refiltra dados, cores do mapa
// e painel; o enquadramento só muda por navegação explícita (clique numa área).
let _searchNav=false; // mantido por compatibilidade — a busca não navega mais o mapa
function autoLocateSearch(){ /* no-op: busca/filtro não mexe na câmera */ }
let _fSearchTimer=null;
document.getElementById('fSearch').addEventListener('input',e=>{
  // PERFORMANCE: render() reestiliza toda a camada GeoJSON + roda o algoritmo de
  // declutter de rótulos a cada chamada — sem debounce isso rodava a cada tecla digitada.
  st.f.q=e.target.value.trim(); // mantém o caso digitado (o chip mostra); passF() normaliza no compare
  clearTimeout(_fSearchTimer);
  _fSearchTimer=setTimeout(()=>{ invalidateAggCache(); render(); autoLocateSearch(); },150);
});
// Etapa C — zera busca + todos os campos de filtro. Compartilhado pelo botão do
// rodapé do painel (#clearF) e pelo "Limpar tudo" do bloco de chips.
function clearAllFilters(){
  Object.keys(st.f).forEach(k=>{ if(st.f[k] instanceof Set) st.f[k].clear(); });
  st.f.q=''; const fs=document.getElementById('fSearch'); if(fs) fs.value='';
  eleFiltroCategoria=null; // filtro dos cards da Elétrica também conta em hasActiveFilter()
  _fHost.querySelectorAll('.msel-opt input').forEach(cb=>cb.checked=false);
  // Escopado a _fHost pelo mesmo motivo do laço de fillFilters() acima: sem isso pega
  // também os .msel do Replanilhamentos e quebra em st.f['situacao']/st.f['prazo'].
  _fHost.querySelectorAll('.msel').forEach(m=>{updateMselBtn(m.dataset.key); m.classList.remove('on'); mselResetQuery(m);});
  invalidateAggCache(); render(); autoLocateSearch();
}
document.getElementById('clearF').onclick=clearAllFilters;

// Etapa C — bloco "Filtros ativos": um chip por valor selecionado (× remove só
// aquele valor), + "Limpar tudo". Some quando não há filtro. Acende o selo do
// #ctrlToggle. Chamado no fim de render(), então acompanha qualquer mudança.
function fchipLabel(d,v){ if(d.fmtLabel) return d.fmtLabel(v); const c=d.cats&&d.cats.find(x=>x.v===v); return c?c.label:v; }
function renderFilterChips(){
  const host=document.getElementById('filterChips'); if(!host) return;
  const chips=[];
  if(st.f.q) chips.push(`<span class="chip fchip" data-key="__q" role="button" tabindex="0" title="Remover a busca">Busca: “${escHtml(st.f.q)}” <b class="x" aria-hidden="true">✕</b></span>`);
  FILTER_DEFS.forEach(d=>{
    const set=st.f[d.key]; if(!set||!set.size) return;
    [...set].forEach(v=>{
      const lab=`${d.label}: ${fchipLabel(d,v)}`;
      chips.push(`<span class="chip fchip" data-key="${escHtml(d.key)}" data-val="${escHtml(v)}" role="button" tabindex="0" title="Remover ${escHtml(lab)}">${escHtml(lab)} <b class="x" aria-hidden="true">✕</b></span>`);
    });
  });
  // card ativo do resumo da Elétrica: recorta mapa e painel (passF/hasActiveFilter), então precisa
  // de chip — antes o recorte era invisível e "Limpar tudo" não o desfazia.
  if(st.metric==='eletrica' && eleFiltroCategoria){
    const lab='Elétrica: '+({avistoriar:'a vistoriar',agendadas:'agendadas',pendentes:'pendentes',vistoriadas:'vistoriadas',obras:'obras'}[eleFiltroCategoria]||eleFiltroCategoria);
    chips.push(`<span class="chip fchip" data-key="__ele" role="button" tabindex="0" title="Remover ${escHtml(lab)}">${escHtml(lab)} <b class="x" aria-hidden="true">✕</b></span>`);
  }
  host.innerHTML = chips.length
    ? chips.join('')+`<button type="button" class="fchip-clear" id="fchipClear">Limpar tudo</button>`
    : '';
  const c=document.getElementById('fchipClear'); if(c) c.onclick=clearAllFilters;
  // O selo diz "há filtro agindo no mapa". No modo Replanilhamentos os filtros de obras
  // ficam guardados, mas não agem — o selo aí passa a refletir o filtro de PROCESSOS da
  // E6 (hasFiltroRp), não os chips de obras que `chips` acima descreve.
  const tgl=document.getElementById('ctrlToggle'); if(tgl) tgl.classList.toggle('has-filters', modoReplan()?hasFiltroRp():chips.length>0);
  // "+" fica em destaque quando há algum filtro selecionado (podem estar recolhidos)
  const ft=document.getElementById('filtToggle');
  if(ft) ft.classList.toggle('has-active', FILTER_DEFS.some(d=>{const s=st.f[d.key];return s&&s.size;}));
}
function removeFilterChip(chip){
  const key=chip.dataset.key;
  if(key==='__q'){ st.f.q=''; const fs=document.getElementById('fSearch'); if(fs) fs.value=''; }
  else if(key==='__ele'){ eleFiltroCategoria=null; }
  else {
    const val=chip.dataset.val; st.f[key].delete(val); updateMselBtn(key);
    document.querySelectorAll(`.msel[data-key="${key}"] .msel-opt input`).forEach(cb=>{ if(cb.value===val) cb.checked=false; });
  }
  invalidateAggCache(); render(); autoLocateSearch();
}
document.getElementById('filterChips').addEventListener('click',e=>{
  const chip=e.target.closest('.fchip'); if(chip) removeFilterChip(chip);
});
document.getElementById('filterChips').addEventListener('keydown',e=>{
  if(e.key!=='Enter' && e.key!==' ') return;
  const chip=e.target.closest('.fchip'); if(!chip) return;
  e.preventDefault(); removeFilterChip(chip);
});

// painel de filtros recolhível (recolhido por padrão)
const _ctrl=document.getElementById('ctrl'), _ctrlT=document.getElementById('ctrlToggle');
// Etapa C — com ~14 campos o painel pode passar da altura da tela (ainda mais quando
// o cabeçalho quebra em várias linhas em telas estreitas). Limita a altura ao espaço
// real abaixo do topo do painel na viewport; o overflow-y:auto do CSS rola o resto.
function fitCtrlHeight(){
  if(!_ctrl.classList.contains('show')) return;
  const top=_ctrl.getBoundingClientRect().top;
  // limite = o que couber na tela E dentro do #mapWrap (no layout empilhado, ≤860px, o mapa tem 56vh e o
  // painel passaria da borda dele; o CSS já previa isso com calc(100% - 28px))
  const pai=_ctrl.offsetParent, fundo=pai?Math.min(window.innerHeight,pai.getBoundingClientRect().bottom):window.innerHeight;
  _ctrl.style.maxHeight=Math.max(160,fundo-top-14)+'px';
}
// abrir/fechar Controles muda a largura que fitPad() precisa compensar à esquerda
// (ver fitFull/fitGroup/fitCity) — sem o refit() aqui, o mapa só recentraria no
// próximo reenquadramento por outro motivo (navegar, redimensionar a janela).
function openCtrl(o){ _ctrl.classList.toggle('show',o); _ctrlT.style.display=o?'none':''; if(o) fitCtrlHeight(); if(layer) refit(); }
_ctrlT.onclick=()=>openCtrl(true);
document.getElementById('ctrlClose').onclick=()=>openCtrl(false);
window.addEventListener('resize',fitCtrlHeight);
openCtrl(false);

// o bloco de filtros (as ~13 multi-seleções, #filtersHost) começa RECOLHIDO — só
// Métrica + Buscar à mostra. O "+" ao lado de "Filtros" expande/recolhe. Os chips de
// filtro ativo e o botão "Limpar" ficam sempre visíveis (o usuário vê/remove o que
// está filtrando). Reusa _fHost (delegação de eventos das multi-seleções, acima).
const _filtT=document.getElementById('filtToggle');
function toggleFilters(show){
  const on = show===undefined ? _fHost.hidden : !!show;
  _fHost.hidden=!on;
  _filtT.textContent=on?'−':'+';       // − (U+2212) / +
  _filtT.setAttribute('aria-expanded',String(on));
  const t=on?'Recolher filtros':'Mostrar todos os filtros';
  _filtT.title=t; _filtT.setAttribute('aria-label',t);
  if(_ctrl.classList.contains('show')) fitCtrlHeight();
}
if(_filtT){ _filtT.onclick=()=>toggleFilters(); toggleFilters(false); } // estado inicial numa fonte só

// painel lateral (KPIs/ranking) recolhível — aberto por padrão (ver modo apresentação abaixo)
const _mainEl=document.querySelector('main'), _asideT=document.getElementById('asideToggle');
// Lido por renderPanel(). Seguro aqui porque todo render() — o inicial, o de tema e os
// de interação — acontece depois de `layer` existir, e ele só é criado mais abaixo.
const _asideEl=_mainEl.querySelector('aside');
// compartilhada com onGroup() (nível 1) — evita recriar o mesmo closure a cada feature
// em buildGroupLayer() (~11-14x por build/troca de método).
function panelVisible(){ return !_mainEl.classList.contains('aside-collapsed'); }
function openAside(o){
  _mainEl.classList.toggle('aside-collapsed',!o); _asideT.style.display=o?'none':'';
  // ao reabrir, o painel pode estar com conteúdo velho (onGroup pula renderPanel()
  // enquanto está recolhido, ver Fase 7) — atualiza 1x na hora de abrir pra não mostrar
  // o hover de antes de fechar caso o mouse ainda esteja sobre um distrito/região.
  if(o) renderPanel();
  clearTimeout(openAside._t); openAside._t=setTimeout(()=>{ map.invalidateSize(false); refit(); },380);
}
_asideT.onclick=()=>openAside(true);
document.getElementById('asideClose').onclick=()=>openAside(false);

// modo apresentação: layout padrão fixo desta página (tipografia maior) —
// pensado para projetar em reunião (ex.: conselho deliberativo). O painel
// lateral de KPIs começa recolhido (só o mapa à mostra); "Sair" (topo
// esquerdo) sai do módulo; "Filtros" e "Painel" continuam disponíveis.
// O botão "Tela cheia" só liga/desliga a tela cheia real do navegador.
document.body.classList.add('presentation');
openCtrl(false);
openAside(false);

const _btnPresent=document.getElementById('btnPresent'), _btnPresentTxt=document.getElementById('btnPresentTxt');
function syncFullscreenBtn(){
  const on=!!document.fullscreenElement;
  _btnPresent.classList.toggle('on',on);
  _btnPresentTxt.textContent = on ? 'Sair da tela cheia' : 'Tela cheia';
}
function requestRealFullscreen(){
  const root=document.documentElement;
  if(!document.fullscreenElement && root.requestFullscreen) return root.requestFullscreen().catch(()=>{});
  return Promise.resolve();
}
_btnPresent.addEventListener('click',()=>{
  if(document.fullscreenElement) document.exitFullscreen().catch(()=>{});
  else requestRealFullscreen();
});
document.addEventListener('fullscreenchange',syncFullscreenBtn);

// ---- Etapa A / Bloco 1 — alternância de tema (claro/escuro) ----
// A decisão INICIAL do tema roda num <script> inline no topo do <body> (antes de
// qualquer pintura, pra não "piscar"): escolha salva em localStorage 'gecope_theme'
// vence; na ausência dela, segue o prefers-color-scheme do SO; a classe 'theme-dark'
// na raiz e no <body> marca o escuro. Aqui tratamos a troca MANUAL pelo botão, o
// "sensor" do tema do SO, a sincronização do rótulo/ícone do botão e a REPINTURA
// ao vivo (repaintTheme): painel/CSS já reagem sozinhos via var(), mas o mapa
// (camadas Leaflet) e as cores injetadas inline por JS a partir de TOKENS precisam
// ser reaplicadas na troca.
const _btnTheme=document.getElementById('btnTheme');
function isDarkTheme(){ return document.documentElement.classList.contains('theme-dark'); }
// A etiqueta 'theme-dark' vai na raiz do documento E no <body>: a raiz para o CSS
// (:root:not(.theme-dark)) e para o JS que lê as cores via
// getComputedStyle(document.documentElement); o <body> para a convenção
// body.theme-dark compartilhada com o resto do GECOPE. Mantém as duas em sincronia.
function applyThemeClass(dark){
  document.documentElement.classList.toggle('theme-dark',dark);
  document.body.classList.toggle('theme-dark',dark);
}
function syncThemeBtn(){
  if(!_btnTheme) return;
  const txt = isDarkTheme() ? 'Mudar para o tema claro' : 'Mudar para o tema escuro';
  _btnTheme.title=txt; _btnTheme.setAttribute('aria-label',txt);
}
// repintura ao vivo (Bloco 6): a classe do tema já foi trocada na raiz, então
// getComputedStyle volta os valores do novo tema. Reescreve TOKENS no lugar,
// re-deriva o que ficou capturado à parte (BASE), re-estiliza a silhueta do
// estado (stateShape — o render() não a re-estiliza), redesenha o modal se
// estiver aberto (os gráficos internos carregam cor de TOKENS no innerHTML) e
// chama render() UMA vez, que reaplica styleFeature/groupStyle nas camadas,
// refaz os rótulos e regenera KPIs/gráficos/painel a partir de TOKENS.
function repaintTheme(){
  Object.assign(TOKENS, readTokens());
  BASE=TOKENS.mapBase;
  syncStatusColors();                 // cores de STATUS_STATES (dots de "Situação das obras")
  if(_lastStatus) setStatus(_lastStatus.txt,_lastStatus.ok,_lastStatus.lastSync,_lastStatus.replan); // dot de "Base de dados"
  if(!layer) return; // troca antes do init do mapa: o render() inicial já pinta no tema certo
  if(stateShape) stateShape.setStyle({fillColor:TOKENS.mapStateFill,color:`rgba(${TOKENS.ngRgb},.42)`});
  const _mbg=document.getElementById('modalBg');
  // não reabre com um diálogo da Elétrica aberto: o modal é refeito por innerHTML e o formulário
  // (campos digitados, arquivo escolhido) seria perdido — vale também para a troca automática do SO.
  const _dlgAberto=document.querySelector('#eleDialogBg:not([hidden]), #eleAgendaDialogBg:not([hidden])');
  if(_mbg&&_mbg.classList.contains('show')&&_lastModalObra&&!_dlgAberto) openModal(_lastModalObra,_lastModalVoltarChave);
  render();
}
function setTheme(dark){
  applyThemeClass(dark);
  try{ localStorage.setItem('gecope_theme', dark?'dark':'light'); }
  catch(e){ /* privacidade/quota — a troca ainda vale nesta sessão */ }
  syncThemeBtn();
  repaintTheme();
}
if(_btnTheme){
  _btnTheme.addEventListener('click',()=>setTheme(!isDarkTheme()));
  syncThemeBtn();
}
// Embutido no index.html: o botão de tema do sistema principal avisa por postMessage.
window.addEventListener('message',e=>{
  if(e.origin!==location.origin || e.source!==window.parent) return;
  const d=e.data;
  if(!d || d.tipo!=='gecope-tema' || typeof d.dark!=='boolean' || d.dark===isDarkTheme()) return;
  applyThemeClass(d.dark);
  syncThemeBtn();
  repaintTheme();
});
// "sensor" da configuração do SO: só age enquanto NÃO houver escolha manual salva.
// Depois de uma escolha explícita, mudar o tema do SO não mexe mais no módulo.
if(window.matchMedia){
  const _mqLight=window.matchMedia('(prefers-color-scheme: light)');
  const _onOsThemeChange=e=>{
    let pref=null; try{ pref=localStorage.getItem('gecope_theme'); }catch(_){}
    if(pref) return;
    const dark=!e.matches;
    if(dark===isDarkTheme()) return; // evento do SO sem mudança efetiva — nada a repintar
    applyThemeClass(dark);
    syncThemeBtn();
    repaintTheme();
  };
  if(_mqLight.addEventListener) _mqLight.addEventListener('change',_onOsThemeChange);
  else if(_mqLight.addListener) _mqLight.addListener(_onOsThemeChange); // navegadores antigos
}

// A tela cheia é acionada SOMENTE pelo botão "Tela cheia" (ver _btnPresent, acima).
// O gatilho automático no 1º clique/tecla em qualquer lugar da página foi removido
// a pedido — clicar fora do mapa não entra mais em tela cheia.


// alterna entre a carteira ativa (padrão — obras que ainda podem ser geridas) e o
// histórico completo (todas, incluindo as ~90% já concluídas/encerradas)
const _btnScope=document.getElementById('btnScope'), _btnScopeTxt=document.getElementById('btnScopeTxt');
function syncScopeBtn(loading){
  if(!_btnScopeTxt) return;
  _btnScopeTxt.textContent = loading ? 'Carregando…' : (st.dataScope==='ativa' ? 'Carteira ativa' : 'Histórico completo');
  if(_btnScope) _btnScope.classList.toggle('on', st.dataScope==='historico');
}
function setDataScope(scope){
  if(scope===st.dataScope) return;
  st.dataScope=scope; goState();
  syncScopeBtn(true);
  if(_btnScope) _btnScope.disabled=true;
  loadData().finally(()=>{ syncScopeBtn(false); if(_btnScope) _btnScope.disabled=false; });
}
if(_btnScope) _btnScope.addEventListener('click',()=>setDataScope(st.dataScope==='ativa'?'historico':'ativa'));
syncScopeBtn(false);

// Escape hatch para o cache de 1h (ver CACHE_TTL_MS acima): limpa só a entrada do
// escopo atual e recarrega — sem isto, quem precisasse ver uma edição feita minutos
// atrás em outra tela não teria como forçar isso antes do cache expirar sozinho.
const _btnRefresh=document.getElementById('btnRefresh'), _btnRefreshTxt=document.getElementById('btnRefreshTxt');
if(_btnRefresh) _btnRefresh.addEventListener('click',()=>{
  // as DUAS chaves: a mutação vale para os dois escopos, e deixar a do outro viva reidratava
  // (por até 1h) o agendamento já cancelado ao alternar entre carteira ativa e histórico.
  try{ ['ativa','historico'].forEach(sc=>sessionStorage.removeItem(cacheKey(sc))); }catch(e){ /* privacidade/quota — segue sem cache mesmo */ }
  _btnRefresh.disabled=true;
  if(_btnRefreshTxt) _btnRefreshTxt.textContent='Atualizando…';
  loadData().finally(()=>{
    _btnRefresh.disabled=false;
    if(_btnRefreshTxt) _btnRefreshTxt.textContent='Atualizar dados';
  });
});

// (o segmento "Dividir por" — Distrito Op. / Região — foi removido; o módulo opera
//  exclusivamente por Distrito Operacional.)
// ---- seletor de modo (E1) ----
// Revelado só depois que o papel é conhecido.
const _segControle=document.getElementById('segControle'), _lblControle=document.getElementById('lblControle');
// ---- controles e legenda do modo Replanilhamentos (E2) ----
// Declarados antes de `layer`: todo render() — que chama as duas funções abaixo — só
// acontece depois que ele existe (mesma garantia de _asideEl).
const _ctrlReplan=document.getElementById('ctrlReplan'), _ctrlObras=document.getElementById('ctrlObras');
const _rpLeg=document.getElementById('rpLegenda');
// Alterna os blocos de controle pelo modo. Chamada em todo render(), e não em setModo,
// para que reverterParaObras() e qualquer outro caminho de volta a cubram sozinhos.
// Busca e filtros de Obras saem de cena no modo novo (operam sobre contratos); os
// filtros próprios dos processos chegam na E6.
function syncControlesModo(){
  if(!_ctrlReplan||!_ctrlObras) return;
  const rp=modoReplan(), trocou=_ctrlReplan.hidden===rp;
  _ctrlReplan.hidden=!rp; _ctrlObras.hidden=rp;
  if(trocou && _ctrl.classList.contains('show')) fitCtrlHeight();
}
// Legenda da escala. Os extremos são os da escala EM USO (0 até o máximo do nível), para
// que o tom mais escuro do mapa tenha um número ao lado. No nível 3 a cidade aberta é
// pintada cheia, sem escala — a legenda sai.
function renderLegendaReplan(){
  if(!_rpLeg) return;
  const mostra=modoReplan() && st.level<=2;
  _rpLeg.hidden=!mostra; if(!mostra) return;
  const m=st.rp.metrica;
  const max=st.level===1?_rpMaxGrp:_rpMaxMun;
  // max vale 1 quando nenhuma área tem valor positivo (ver rpPreparaMapa). Contagem toda
  // zerada ainda é uma escala (topo 0); tempo sem nenhuma média não é — aí a barra sairia
  // com um extremo vazio, e o que a legenda precisa dizer é por que está tudo cinza.
  const semEscala = m==='tempo' && !_rpTemEscala;
  const temValor = (st.level===1?[..._rpGrp.values()]:[..._rpMun.values()]).some(r=>r.v!=null && r.v>0);
  const topo = m==='tempo' ? `${Math.round(max)} dias` : NUM.format(temValor?max:0);
  const escala = semEscala
    ? `<div class="rp-leg-s">Nenhuma ${st.level===1?'área':'cidade'} com despacho de tempo medido neste período.</div>`
    : `<div class="rp-leg-bar" aria-hidden="true"></div><div class="rp-leg-esc"><span>0</span><span>${escHtml(topo)}</span></div>`;
  _rpLeg.innerHTML=`<div class="rp-leg-t">${escHtml(RP_METRICA[m].label)}</div>`
    +`<div class="rp-leg-s">${escHtml(rpRecorteTxt(st.level===1))}</div>`
    +escala
    // o cinza só precisa de nome enquanto divide o mapa com a escala; quando TUDO está
    // cinza, a frase acima já explicou.
    +(m==='tempo'&&!semEscala?`<div class="rp-leg-item"><span class="rp-leg-sw" aria-hidden="true"></span>Sem despacho no período — sem dado</div>`:'');
}
// Janelinha de explicação dos KPIs do modo Replanilhamentos (botão "i"). Um único
// elemento no <body>, posicionado por coordenada: dentro do cartão (overflow:hidden) ela
// seria cortada, e o painel é refeito por innerHTML a cada render — a delegação no
// document sobrevive a isso. Abre no hover e no foco, para funcionar também no teclado
// e no toque.
function mostraRpTip(btn){
  if(!_rpTip){
    _rpTip=document.createElement('div');
    _rpTip.className='kpi-tip'; _rpTip.id='kpiTip'; _rpTip.setAttribute('role','tooltip');
    document.body.appendChild(_rpTip);
  }
  if(_rpTipAlvo && _rpTipAlvo!==btn) _rpTipAlvo.removeAttribute('aria-describedby');
  _rpTipAlvo=btn; btn.setAttribute('aria-describedby','kpiTip');
  // Parágrafos separados por \n\n (ver tipProc/tipTempo/tipDesp/tipFiscais): cada um
  // numa <p>, para não cair tudo numa única linha justificada.
  // Cabeçalho opcional (data-tip-t título, data-tip-chip escopo: "Hoje" ou o período) — usado
  // nos ladrilhos da janela de distrito, onde a etiqueta de escopo substitui a nota que dizia
  // quais números seguem o período e qual é sempre a fila de hoje.
  const cab=btn.dataset.tipT
    ? `<div class="kpi-tip-h"><b>${escHtml(btn.dataset.tipT)}</b>`
      +(btn.dataset.tipChip?`<span class="kpi-tip-chip">${escHtml(btn.dataset.tipChip)}</span>`:'')+`</div>`
    : '';
  _rpTip.classList.toggle('kpi-tip-lista',!!btn.dataset.tipLista);   // lista de processos: mais larga, quebra por linha
  _rpTip.innerHTML=cab+(btn.dataset.tip||'').split('\n\n').filter(Boolean).map(p=>`<p>${escHtml(p)}</p>`).join('');
  _rpTip.hidden=false;
  const r=btn.getBoundingClientRect(), w=_rpTip.offsetWidth, h=_rpTip.offsetHeight, m=10;
  const x=Math.min(Math.max(m, r.left+r.width/2-w/2), innerWidth-w-m);
  let y=r.bottom+8; if(y+h>innerHeight-m) y=Math.max(m, r.top-h-8);
  _rpTip.style.left=`${x}px`; _rpTip.style.top=`${y}px`;
}
function escondeRpTip(){
  if(_rpTipAlvo) _rpTipAlvo.removeAttribute('aria-describedby');
  _rpTipAlvo=null; if(_rpTip) _rpTip.hidden=true;
}
const kpiInfo=e=>e.target.closest&&e.target.closest('.kpi-info');
document.addEventListener('mouseover',e=>{ const b=kpiInfo(e); if(b) mostraRpTip(b); });
document.addEventListener('mouseout',e=>{ const b=kpiInfo(e); if(b && !b.contains(e.relatedTarget) && document.activeElement!==b) escondeRpTip(); });
document.addEventListener('focusin',e=>{ const b=kpiInfo(e); if(b) mostraRpTip(b); });
document.addEventListener('focusout',e=>{ if(e.target===_rpTipAlvo) escondeRpTip(); });
document.addEventListener('keydown',e=>{ if(e.key==='Escape' && _rpTipAlvo) escondeRpTip(); });
// o painel rola: a âncora sai do lugar e a janelinha ficaria solta sobre outra coisa
window.addEventListener('scroll',()=>{ if(_rpTipAlvo) escondeRpTip(); },true);
// E3 — identifica a bolinha do eixoDias() (distrito ou fiscal) ao clicar/tocar: o <title>
// nativo do SVG já diz quem é no hover do mouse, mas não existe hover em touch. Mesmo
// mecanismo de _rpTip acima (um elemento só no <body>, position:fixed, sobrevive ao
// innerHTML do modal ser refeito), só que disparado por clique — clicar na MESMA bolinha
// fecha, clicar noutra troca, clicar fora/Esc/rolar fecha.
function mostraEdTip(dot){
  if(!_edTip){
    _edTip=document.createElement('div');
    _edTip.className='kpi-tip ed-tip'; _edTip.id='edTip'; _edTip.setAttribute('role','tooltip');
    document.body.appendChild(_edTip);
  }
  _edTipAlvo=dot;
  _edTip.textContent=dot.dataset.label||'';
  _edTip.hidden=false;
  const r=dot.getBoundingClientRect(), w=_edTip.offsetWidth, h=_edTip.offsetHeight, m=10;
  const x=Math.min(Math.max(m, r.left+r.width/2-w/2), innerWidth-w-m);
  // Prioridade para cima da bolinha (não tampa a marca/eixo logo abaixo dela); só desce
  // se não couber em cima.
  let y=r.top-h-8; if(y<m) y=r.bottom+8;
  _edTip.style.left=`${x}px`; _edTip.style.top=`${y}px`;
}
function escondeEdTip(){ _edTipAlvo=null; if(_edTip) _edTip.hidden=true; }
document.addEventListener('click',e=>{
  const dot=e.target.closest&&e.target.closest('.ed-dot');
  if(dot){ if(_edTipAlvo===dot) escondeEdTip(); else mostraEdTip(dot); return; }
  if(_edTipAlvo) escondeEdTip();
});
document.addEventListener('keydown',e=>{ if(e.key==='Escape' && _edTipAlvo) escondeEdTip(); });
window.addEventListener('scroll',()=>{ if(_edTipAlvo) escondeEdTip(); },true);
// Seletores de métrica e período. Um handler para os dois: cada um só troca uma chave de
// st.rp e redesenha.
function ligaSegRp(id,chave){
  const seg=document.getElementById(id); if(!seg) return;
  seg.addEventListener('click',e=>{
    const b=e.target.closest('button'); if(!b || b.disabled || st.rp[chave]===b.dataset.v) return;
    st.rp[chave]=b.dataset.v;
    seg.querySelectorAll('button').forEach(x=>x.classList.toggle('on',x===b));
    render();
  });
}
ligaSegRp('segRpMetrica','metrica'); ligaSegRp('segRpPeriodo','periodo');

/* ---- E6 — filtros do modo Replanilhamentos ----
   Mesma mecânica de multi-seleção do modo Obras (FILTER_DEFS/msel/chips: busca por
   digitação dentro do painel, botão com contagem, chip removível por valor), mas sobre
   PROCESSOS, não contratos, e com estado próprio (st.rp.filtro) — nunca st.f, que é de
   Obras e continua guardado intacto na troca de modo (nota fixa do painel, E2).
   Duplicar os handlers de host/change em vez de generalizar os de Obras é deliberado:
   aqueles tocam o caminho quente de contratos (obrasOf/passF/declutter, vigiado pela
   revisão) — não vale misturar os dois modelos de dado num código genérico só para
   economizar ~15 linhas. O que É genérico e comum aos dois hosts (abrir/fechar um
   .msel, busca por teclado dentro dele, fchipLabel) continua compartilhado, porque já
   opera em qualquer .msel do documento, não num host específico.

   As duas categorias são sempre fixas (Situação com 4 opções, Prazo com 3, nunca
   "descobertas" a partir dos dados carregados) — mesmo tratamento que Obras já dá a
   prazoExec/vigencia/paralisada: sempre as mesmas opções, nunca desabilitadas, sem a
   poda de fantasma que os atributos
   livres (Contratada, Ano…) precisam. */
const FILTER_DEFS_RP=[
  // Situação: as 4 posições de rpOrdemProc (naFila=0, naGecope=1, despachado=2,
  // foraDoCiclo=3), não 3 — "não fila, não despachado" ainda se divide em dois grupos
  // que o resto do arquivo trata como opostos: naGecope (em trâmite normal, fora das
  // mãos do fiscal — base do card GECOPE×Fiscalização) e foraDoCiclo (arquivado no meio
  // do trâmite / aprovado sem data, fora de toda métrica). Usa o campo `foraDoCiclo` já
  // calculado em mapProcesso, não reinventa a partição por ausência de naFila/despachado
  // (achado do rev-correcao e do rev-aderencia na mesma rodada: a versão anterior
  // fundia os dois grupos sob "Fora do ciclo", contradizendo o card GxF do mesmo painel).
  // Rótulos renomeados a pedido do usuário (2026-09-23), os valores internos (`v`) não
  // mudaram: "Na fila" -> "Fiscalização" (está com o fiscal agora), "Na GECOPE" ->
  // "GECOPE" (em trâmite: Diligência, Em Análise, Aguar. Aprovação…), "Despachado"
  // mantido, "Fora do ciclo" -> "Dado Incompleto" (o nome antigo não dizia que o processo
  // fica de fora de toda métrica por falta de data/situação consistente).
  {key:'situacao',label:'Situação',cats:[
    {v:'na_fila',label:'Fiscalização'},{v:'na_gecope',label:'GECOPE'},
    {v:'despachado',label:'Despachado'},{v:'fora_do_ciclo',label:'Dado Incompleto'}],
   get:p=>p.naFila?'na_fila':p.despachado?'despachado':p.foraDoCiclo?'fora_do_ciclo':'na_gecope'},
  // O filtro Prazo só é significativo para processos "Fiscalização" (na_fila): só eles
  // têm data_compromisso_fiscal ativa — em Despachado/GECOPE/Dado Incompleto o campo vem
  // nulo e cai tudo em "Sem prazo", esvaziando a amostra das métricas Tempo médio e
  // Despachos (bug relatado pelo usuário, 2026-09-23: o mapa "perdia os dados" ao marcar
  // Atrasado/No prazo). Por isso ele só aparece na UI quando Situação tem exatamente
  // "Fiscalização" marcada — ver prazoDisponivel()/syncPrazoRp() mais abaixo.
  {key:'prazo',label:'Prazo',cats:[
    {v:'atrasado',label:'Atrasado'},{v:'no_prazo',label:'No prazo'},{v:'sem_prazo',label:'Sem prazo'}],
   get:p=>p.metaEstourada===true?'atrasado':p.metaEstourada===false?'no_prazo':'sem_prazo'},
];
// `semBusca`: ignora só o campo "Buscar fiscal" e mantém os demais filtros — é o que a lista de
// fiscais do painel usa para destacar quem foi buscado em vez de deixá-lo sozinho (ver fiscaisRankingBlockHtml).
function passFRp(p,semBusca){
  const f=st.rp.filtro;
  if(!semBusca && f.q && !normSearch(`${p.fiscalNome||''} ${p.fiscalMat||''}`).includes(normSearch(f.q))) return false;
  for(let i=0;i<FILTER_DEFS_RP.length;i++){
    const d=FILTER_DEFS_RP[i], set=f[d.key];
    if(set.size && !set.has(d.get(p))) return false;
  }
  return true;
}
function hasFiltroRp(){ const f=st.rp.filtro; return !!f.q || FILTER_DEFS_RP.some(d=>f[d.key].size>0); }
// Ponto único de filtragem: toda leitura de processo do modo Replanilhamentos passa por
// aqui (procsDoDistrito, procsDeMuns, e as duas leituras diretas de
// DB.municipios[id].processos no nível de cidade) — o mesmo processo nunca aparece
// filtrado num lugar e não noutro. As janelas de detalhe da E5 (abreModalDistrito/
// abreModalFiscal) NÃO passam por aqui de propósito: usam procsDoDistritoRaw/PROCESSOS
// direto, porque abrir o painel de um distrito/pessoa já escolhido mostra o panorama
// completo dele, não a fatia que o filtro deixou visível no painel — mesmo princípio já
// aplicado à régua/seleção/hover nessas duas janelas (E5, achado do rev-produto).
function filtraRp(procs){ return hasFiltroRp() ? procs.filter(passFRp) : procs; }
// Mesma ideia de resultsSuffix() (Obras, mais acima): quando há filtro ativo, a linha de
// escopo declara quanto do recorte passou — nunca deixa o número parecer o total quando
// é uma fatia. `n` é o tamanho já filtrado (o chamador já tem `procs.length` à mão, não
// vale recalcular); só o denominador (`procsDoRecorteRaw()`) é computado aqui. Achado do
// rev-produto na revisão da E6, 2026-09-18: sem isso, nenhuma superfície do modo
// Replanilhamentos avisava que estava mostrando um subconjunto.
function resultsSuffixRp(n){
  if(!hasFiltroRp()) return '';
  const tot=procsDoRecorteRaw().length;
  return ` · <b>${NUM.format(n)}</b> de ${NUM.format(tot)} processo${tot===1?'':'s'} com o filtro`;
}
// "fiscal 'x' · situação: Na fila, Despachado · prazo: Atrasado" — o mesmo texto que os
// chips já mostram, numa frase só, pra explicar por que as janelas de detalhe (abaixo)
// não bateram com o que o painel filtrado mostrava.
function resumoFiltroRpTxt(){
  const partes=[];
  if(st.rp.filtro.q) partes.push(`fiscal “${st.rp.filtro.q}”`);
  FILTER_DEFS_RP.forEach(d=>{
    const set=st.rp.filtro[d.key]; if(!set.size) return;
    partes.push(`${d.label.toLowerCase()}: ${[...set].map(v=>fchipLabel(d,v)).join(', ')}`);
  });
  return partes.join(' · ');
}
// Aviso dentro das janelas de detalhe da E5 (abreModalDistrito/abreModalFiscal): elas
// ignoram o filtro da E6 de propósito (comentário de filtraRp, acima), mas sem dizer isso
// na tela, ver um fiscal "Atrasado" no ranking filtrado e abrir a janela dele com
// processos no prazo lia como dado inconsistente, não como escolha deliberada (mesmo
// achado do rev-produto). `.adv-scope-note` já existe pra avisos de escopo dentro do
// modal (obra × contrato) — mesma linguagem visual, outro escopo.
function avisoFiltroRpHtml(){
  if(!hasFiltroRp()) return '';
  return `<div class="adv-scope-note">Esta janela mostra o panorama completo, sem aplicar o filtro ativo no painel (${escHtml(resumoFiltroRpTxt())}).</div>`;
}
function updateMselBtnRp(key){
  const m=document.querySelector(`#filtersHostRp .msel[data-key="${key}"]`); if(!m) return;
  const btn=m.querySelector('.msel-btn'); const label=btn.dataset.label; const n=st.rp.filtro[key].size;
  btn.innerHTML = n ? `${label} <span class="cnt">(${n})</span>` : `${label}: todos`;
}
function fillFiltersRp(){
  const host=document.getElementById('filtersHostRp'); if(!host) return;
  host.innerHTML=FILTER_DEFS_RP.map(d=>{
    const opts=d.cats.map(c=>`<label class="msel-opt"><input type="checkbox" value="${escHtml(c.v)}">${escHtml(c.label)}</label>`).join('');
    return `<div class="msel" data-key="${d.key}">
      <button type="button" class="msel-btn" data-label="${escHtml(d.label)}"></button>
      <div class="msel-panel">
        <div class="msel-query"></div>
        ${opts}
        <div class="msel-noresult">Nenhuma opção encontrada</div>
      </div>
    </div>`;
  }).join('');
  document.querySelectorAll('#filtersHostRp .msel').forEach(m=>{
    const key=m.dataset.key;
    m.querySelectorAll('.msel-opt input').forEach(cb=>{ cb.checked=st.rp.filtro[key].has(cb.value); });
    updateMselBtnRp(key);
  });
  syncPrazoRp();
}
// E2 — Prazo só é um filtro significativo com Situação em "Fiscalização" (ver o comentário
// em FILTER_DEFS_RP): fora disso, esconde o botão e limpa a seleção, para nunca deixar um
// filtro escondido continuar valendo sem o usuário perceber quando ele reaparecer.
function prazoDisponivel(){ return st.rp.filtro.situacao.size===1 && st.rp.filtro.situacao.has('na_fila'); }
function syncPrazoRp(){
  const m=document.querySelector('#filtersHostRp .msel[data-key="prazo"]'); if(!m) return;
  const disp=prazoDisponivel();
  m.hidden=!disp;
  if(!disp){
    // Fecha o painel (se estava aberto) e limpa a seleção — nunca deixa um filtro
    // escondido continuar valendo sem o usuário perceber quando ele reaparecer.
    m.classList.remove('on'); mselResetQuery(m);
    if(st.rp.filtro.prazo.size){
      st.rp.filtro.prazo.clear();
      m.querySelectorAll('.msel-opt input').forEach(cb=>cb.checked=false);
      updateMselBtnRp('prazo');
    }
  }
}
const _fHostRp=document.getElementById('filtersHostRp');
if(_fHostRp){
  _fHostRp.addEventListener('click',e=>{
    const btn=e.target.closest('.msel-btn'); if(!btn) return;
    const m=btn.closest('.msel'); const wasOn=m.classList.contains('on');
    document.querySelectorAll('.msel.on').forEach(x=>{x.classList.remove('on'); mselResetQuery(x);});
    if(!wasOn){ m.classList.add('on'); mselResetQuery(m); }
  });
  _fHostRp.addEventListener('change',e=>{
    const cb=e.target.closest('.msel-opt input'); if(!cb) return;
    const key=cb.closest('.msel').dataset.key;
    if(cb.checked) st.rp.filtro[key].add(cb.value); else st.rp.filtro[key].delete(cb.value);
    updateMselBtnRp(key); render();
  });
}
let _fSearchRpTimer=null;
const _fSearchRpEl=document.getElementById('fSearchRp');
if(_fSearchRpEl) _fSearchRpEl.addEventListener('input',e=>{
  st.rp.filtro.q=e.target.value.trim();
  clearTimeout(_fSearchRpTimer);
  _fSearchRpTimer=setTimeout(()=>render(),150);
});
// Sem botão de rodapé próprio (ver nota no HTML) — só o "Limpar tudo" dentro do bloco de
// chips, então clearAllFiltersRp só precisa existir para esse botão chamar.
function clearAllFiltersRp(){
  FILTER_DEFS_RP.forEach(d=>st.rp.filtro[d.key].clear());
  st.rp.filtro.q=''; const fs=document.getElementById('fSearchRp'); if(fs) fs.value='';
  document.querySelectorAll('#filtersHostRp .msel-opt input').forEach(cb=>cb.checked=false);
  document.querySelectorAll('#filtersHostRp .msel').forEach(m=>{updateMselBtnRp(m.dataset.key); m.classList.remove('on'); mselResetQuery(m);});
  render();
}
function renderFilterChipsRp(){
  const host=document.getElementById('filterChipsRp'); if(!host) return;
  const chips=[];
  if(st.rp.filtro.q) chips.push(`<span class="chip fchip" data-key="__q" role="button" tabindex="0" title="Remover a busca">Fiscal: “${escHtml(st.rp.filtro.q)}” <b class="x" aria-hidden="true">✕</b></span>`);
  FILTER_DEFS_RP.forEach(d=>{
    const set=st.rp.filtro[d.key]; if(!set.size) return;
    [...set].forEach(v=>{
      const lab=`${d.label}: ${fchipLabel(d,v)}`;
      chips.push(`<span class="chip fchip" data-key="${escHtml(d.key)}" data-val="${escHtml(v)}" role="button" tabindex="0" title="Remover ${escHtml(lab)}">${escHtml(lab)} <b class="x" aria-hidden="true">✕</b></span>`);
    });
  });
  host.innerHTML = chips.length
    ? chips.join('')+`<button type="button" class="fchip-clear" id="fchipClearRp">Limpar tudo</button>`
    : '';
  const c=document.getElementById('fchipClearRp'); if(c) c.onclick=clearAllFiltersRp;
}
function removeFilterChipRp(chip){
  const key=chip.dataset.key;
  if(key==='__q'){ st.rp.filtro.q=''; const fs=document.getElementById('fSearchRp'); if(fs) fs.value=''; }
  else {
    const val=chip.dataset.val; st.rp.filtro[key].delete(val); updateMselBtnRp(key);
    document.querySelectorAll(`#filtersHostRp .msel[data-key="${key}"] .msel-opt input`).forEach(cb=>{ if(cb.value===val) cb.checked=false; });
  }
  render();
}
const _filterChipsRpEl=document.getElementById('filterChipsRp');
if(_filterChipsRpEl){
  _filterChipsRpEl.addEventListener('click',e=>{ const chip=e.target.closest('.fchip'); if(chip) removeFilterChipRp(chip); });
  _filterChipsRpEl.addEventListener('keydown',e=>{
    if(e.key!=='Enter' && e.key!==' ') return;
    const chip=e.target.closest('.fchip'); if(!chip) return;
    e.preventDefault(); removeFilterChipRp(chip);
  });
}
fillFiltersRp();

function revelarControleModo(){
  const mostrar=podeVerReplanilhamentos()||papelIndefinido();
  if(_segControle) _segControle.hidden=!mostrar;
  if(_lblControle) _lblControle.hidden=!mostrar;
  if(_ctrl&&_ctrl.classList.contains('show')) fitCtrlHeight();
}
const _modoAviso=document.getElementById('modoAviso');
function avisoModo(msg){
  if(!_modoAviso) return;
  if(!msg){ _modoAviso.hidden=true; _modoAviso.textContent=''; return; }
  _modoAviso.textContent=msg; _modoAviso.hidden=false;   // textContent: nunca injeta HTML
  openCtrl(true);                                        // sem isso o aviso nasce dentro da gaveta fechada
}
// Volta o seletor e o status para Obras. Chamado em todo caminho de falha: sem ele o
// botão fica aceso num modo em que não se entrou, e o status continua afirmando erro
// sobre uma carteira de obras que está íntegra.
function reverterParaObras(){
  st.modo='obras';
  document.querySelectorAll('#segControle button').forEach(x=>x.classList.toggle('on',x.dataset.v==='obras'));
  // No caminho do catch o render() do modo novo pode ter escrito parte do painel antes
  // de falhar; sem redesenhar, o cabeçalho continuaria dizendo "Replanilhamentos".
  render();
  atualizarStatusModo();
}
let _trocandoModo=false;
async function setModo(modo){
  if(modo===st.modo || _trocandoModo) return;
  if(modo==='replanilhamentos' && !podeVerReplanilhamentos() && !papelIndefinido()){
    // Última linha de defesa (o botão nem deveria estar visível). Barra, mas não em
    // silêncio: um controle que não responde ao clique parece defeito.
    avisoModo('Este painel é restrito a administradores e gerentes.');
    return;
  }
  _trocandoModo=true;
  avisoModo(null);
  document.querySelectorAll('#segControle button').forEach(x=>x.classList.toggle('on',x.dataset.v===modo));
  // Carregar os replanilhamentos busca a view inteira (tempo no SUITE calculado na
  // leitura, sem coluna materializada) — na primeira troca da sessão isso leva mais de
  // um segundo. Sem aviso nenhum o botão já acendia e a tela ficava parada, parecendo
  // travada (usuário, 2026-09-17). Desabilita os dois botões (evita clique duplo por
  // cima do _trocandoModo) e troca o texto de status até a troca terminar, em qualquer
  // caminho — sucesso, falha ou volta pra Obras já reescrevem o status logo em seguida.
  if(modo==='replanilhamentos'){
    document.querySelectorAll('#segControle button').forEach(x=>x.disabled=true);
    setStatus('Carregando replanilhamentos…', true, null, true);
  }
  try{
    if(modo==='replanilhamentos'){
      const r=await loadProcessos();
      if(!r.ok){
        avisoModo('Sua sessão expirou. Entre no GECOPE novamente para ver os replanilhamentos.');
        reverterParaObras(); return;
      }
      // 0 linhas com sessão válida = a view negou por papel. O botão não deveria estar
      // visível nesse caso, mas o papel pode ter mudado no meio da sessão.
      if(!PROCESSOS.length){
        avisoModo('Este painel é restrito a administradores e gerentes. Seu usuário não tem acesso aos dados de replanilhamento.');
        reverterParaObras(); return;
      }
    }
    st.modo=modo;
    // Mantém nível, distrito e município: scopeIds() é puramente geográfico e os dois
    // conjuntos usam o mesmo índice de município, então trocar de lente sem perder o
    // lugar é o gesto que o painel quer ensinar — "mesmo recorte, outros dados".
    render();
    atualizarStatusModo();
  }catch(e){
    // O detalhe técnico (HTTP, nome de view, RLS) vai para o console, não para a tela
    // de um gestor — lá ele não sugere nenhuma ação possível.
    console.error('Falha ao trocar para o modo Replanilhamentos:',e);
    avisoModo('Não foi possível carregar os replanilhamentos agora. O painel continua na carteira de obras; tente de novo em instantes.');
    reverterParaObras();
  }finally{
    _trocandoModo=false;
    document.querySelectorAll('#segControle button').forEach(x=>x.disabled=false);
  }
}
// A linha "Base de dados · N contratos" do painel passa a falar do conjunto em foco.
function atualizarStatusModo(){
  if(!modoReplan()){
    if(_statusObras) setStatus(_statusObras.txt,_statusObras.ok,_statusObras.lastSync);
    return;
  }
  // Achado do usuário (etapa-8-revisao.md): "Base atualizada em" ficava sempre em "—" no
  // modo Replanilhamentos — `_procLastSync` (o maior `ultima_atualizacao` dos processos
  // carregados) é o equivalente do `lastSync` de contratos no modo Obras.
  setStatus('Replanilhamentos', true, _procLastSync, true);
}
if(_segControle) _segControle.addEventListener('click',e=>{
  const b=e.target.closest('button'); if(!b) return;
  setModo(b.dataset.v);
});

document.getElementById('segMetric').addEventListener('click',e=>{
  const b=e.target.closest('button'); if(!b)return;
  document.querySelectorAll('#segMetric button').forEach(x=>x.classList.remove('on')); b.classList.add('on');
  const metricAntiga=st.metric; st.metric=b.dataset.v;
  if(st.metric!==metricAntiga){
    // troca de métrica pode esconder/revelar filtros (ver FILTER_DEFS.ocultoEletrica/
    // soEletrica) — limpa o valor de quem está saindo de cena antes de reconstruir o
    // painel, senão um filtro escondido continuaria recortando resultado sem nenhum
    // chip/selo visível explicando por quê.
    FILTER_DEFS.forEach(d=>{
      if(st.metric==='eletrica'?d.ocultoEletrica:d.soEletrica) st.f[d.key].clear();
    });
    fillFilters();
  }
  // passF()/hasActiveFilter() mudam com st.metric (filtro de categoria da Elétrica): sem invalidar,
  // obrasOf() devolvia o cache da métrica anterior (já recortado, ou sem o recorte) e os KPIs/mapa
  // mostravam um subconjunto sem chip explicando.
  invalidateAggCache();
  render();
});
document.getElementById('crumb').addEventListener('click',e=>{
  const a=e.target.closest('a'); if(!a)return; const n=a.dataset.nav;
  if(n==='state')goState(); else if(n==='sub')goSub(); else if(n==='group')goGroup(gidOf(st.city));
  else if(n==='siblings') isSiblingPopoverOpen()?closeSiblingPopover():openSiblingPopover(a);
});
// mesmo padrão de teclado já usado em #body pra .rrow/.obra/etc. (Enter/Espaço aciona
// como clique) — só pro gatilho novo; os outros links da trilha (data-nav sem
// "siblings") já não tinham tabindex antes desta fase, fora do escopo consertar aqui.
document.getElementById('crumb').addEventListener('keydown',e=>activateOnKey(e,'a[data-nav="siblings"]'));
// ---- popover de navegação lateral entre irmãos (Fase 8) ----
// mesmo mecanismo nos níveis 2 e 3: o segmento atual da trilha (nome do distrito/
// região ou do município) abre a lista de irmãos pra pular direto — sem precisar
// voltar ao nível 1 primeiro e entrar de novo (antes: sempre 2 navegações + 2 voos
// de câmera; agora, 1). Reaproveita rankRows()/.rrow — mesmo HTML/clique/teclado dos
// rankings que já existem no painel — em vez de um componente novo.
const _crumbPop=document.getElementById('crumbPop');
// #mapWrap tem transform:scale(...) o tempo todo (intro do mapa — mesmo depois de
// terminar, ".in" deixa "scale(1)", não "none") — isso vira o containing block de
// qualquer descendente position:fixed, então um fixed aqui NÃO fica relativo à
// viewport como o nome sugere, fica relativo ao #mapWrap. Resolvido usando
// position:absolute (ver CSS) de propósito, com as coordenadas convertidas pra esse
// referencial — window.innerWidth/innerHeight continuam sendo a régua certa pra
// decidir "cabe na tela", só a atribuição final que precisa do offset do wrap.
const _mapWrapEl=document.getElementById('mapWrap');
function isSiblingPopoverOpen(){ return _crumbPop.classList.contains('show'); }
function closeSiblingPopover(){ _crumbPop.classList.remove('show'); }
function openSiblingPopover(anchorEl){
  let title,entries,kind;
  // "outros" — exclui o grupo/município atual da própria lista (groupEntries/
  // cityEntries devolvem a lista completa, usada como está no ranking do painel;
  // aqui precisa ficar só quem realmente é diferente de onde já se está)
  if(st.level===2){ title='Outros distritos'; entries=groupEntries().filter(e=>String(e.k)!==String(st.group)); kind='group'; }
  else if(st.level===3){ title='Outros municípios'; entries=cityEntries(idsOfGroup(gidOf(st.city)),true).filter(e=>String(e.k)!==String(st.city)); kind='city'; }
  else return;
  // .pop-body é a única parte que rola — o cabeçalho (também a alça de arrasto) e
  // a alça de resize ficam FORA dela de propósito, senão sumiriam de vista assim
  // que o usuário rolasse até o fim da lista de irmãos.
  // No modo Replanilhamentos a lista mostra a métrica do mapa, e precisa dizer de qual
  // recorte ela saiu: sem isto, "93,1 dias" ao lado de um nome não diz nem o período nem
  // a régua que produziu o número.
  const sub=modoReplan()?`<div class="pop-sub">${escHtml(RP_METRICA[st.rp.metrica].label)} · ${escHtml(rpRecorteTxt(kind==='group'))}</div>`:'';
  _crumbPop.innerHTML=`<div class="sec-h" title="Arraste para mover"><span>${title}</span><span>${entries.length}</span></div>`
    +sub
    +`<div class="pop-body">`+(entries.length?rankRows(entries,kind):'<div class="msel-empty">Nenhum resultado neste recorte</div>')+`</div>`
    +`<div class="resize-grip" title="Arraste para redimensionar"></div>`;
  // o gatilho não é o pai direto do popover no DOM (fica fora de #crumb, que
  // reconstrói o innerHTML a cada render() — um filho ali seria apagado a cada
  // navegação), e a trilha muda de largura/posição conforme o nome do grupo/
  // município, então o cálculo de onde abrir tem que ser dinâmico.
  // "show" entra ANTES de medir a largura: o popover é redimensionável (pedido do
  // usuário) e o tamanho escolhido numa abertura anterior persiste — com
  // display:none, offsetWidth sempre devolveria 0, e o clamp usaria um número
  // errado (a versão antiga usava a largura padrão fixa, ficava errada assim que
  // alguém arrastava o canto pra deixar mais largo).
  _crumbPop.classList.add('show');
  const wrapRect=_mapWrapEl.getBoundingClientRect();
  const r=anchorEl.getBoundingClientRect();
  const popW=_crumbPop.offsetWidth;
  const leftVp=Math.max(8,Math.min(window.innerWidth-popW-8,r.left+r.width/2-popW/2));
  _crumbPop.style.left=(leftVp-wrapRect.left)+'px';
  _crumbPop.style.top=(r.bottom+8-wrapRect.top)+'px';
  // clamp vertical contra a viewport de verdade (não o #mapWrap, que em telas
  // estreitas — layout empilhado, mapa só com 56vh — é bem mais baixo que a tela
  // toda) — popover ficou mais alto (pedido do usuário), sem isso ele passava a
  // renderizar parcialmente fora da área visível.
  const popRect=_crumbPop.getBoundingClientRect();
  if(popRect.bottom>window.innerHeight-8){
    const topVp=Math.max(8,window.innerHeight-8-popRect.height);
    _crumbPop.style.top=(topVp-wrapRect.top)+'px';
  }
}
_crumbPop.addEventListener('click',e=>{
  if(_crumbPop.dataset.dragged==='1'){ delete _crumbPop.dataset.dragged; return; } // clique no fim de um arrasto não deve navegar
  const rr=e.target.closest('.rrow'); if(!rr) return;
  closeSiblingPopover();
  goRrow(rr);
});
_crumbPop.addEventListener('keydown',e=>activateOnKey(e,'.rrow'));
// arrasto (mover, pela alça do título) e redimensionar (pela alça .resize-grip no
// canto) — pedido do usuário. Tentamos primeiro a propriedade CSS resize: nativa,
// mas ela se mostrou pouco confiável bem no canto arredondado do popover (o alvo de
// arrasto do navegador fica menor que a área visível ali, e um clique um pouco fora
// do ponto exato virava "clique fora fecha" em vez de redimensionar) — daí a alça
// própria, com uma área de agarrar previsível.
let _popDrag=null, _popResize=null;
// limites em sincronia com min-width/min-height/max-width/max-height de .crumb-pop
// no CSS — CSS não tem como impor esses limites num resize feito via JS puro
// (só existe pra "resize:both" nativo), então o clamp é feito aqui também.
const POP_MIN_W=260,POP_MIN_H=160,POP_MAX_W=560,POP_MAX_H=560;
_crumbPop.addEventListener('mousedown',e=>{
  if(e.target.closest('.resize-grip')){
    _popResize={startW:_crumbPop.offsetWidth,startH:_crumbPop.offsetHeight,startX:e.clientX,startY:e.clientY};
    e.preventDefault();
    return;
  }
  const handle=e.target.closest('.sec-h'); if(!handle) return;
  const wrapRect=_mapWrapEl.getBoundingClientRect();
  const popRect=_crumbPop.getBoundingClientRect();
  _popDrag={dx:e.clientX-popRect.left,dy:e.clientY-popRect.top,wrapRect,moved:false};
  e.preventDefault(); // evita selecionar texto durante o arrasto
});
document.addEventListener('mousemove',e=>{
  if(_popResize){
    const {startW,startH,startX,startY}=_popResize;
    _crumbPop.style.width=Math.max(POP_MIN_W,Math.min(POP_MAX_W,startW+(e.clientX-startX)))+'px';
    _crumbPop.style.height=Math.max(POP_MIN_H,Math.min(POP_MAX_H,startH+(e.clientY-startY)))+'px';
    return;
  }
  if(!_popDrag) return;
  _popDrag.moved=true;
  const {dx,dy,wrapRect}=_popDrag;
  const maxLeft=Math.max(4,wrapRect.width-_crumbPop.offsetWidth-4);
  const maxTop=Math.max(4,wrapRect.height-_crumbPop.offsetHeight-4);
  _crumbPop.style.left=Math.max(4,Math.min(maxLeft,e.clientX-wrapRect.left-dx))+'px';
  _crumbPop.style.top=Math.max(4,Math.min(maxTop,e.clientY-wrapRect.top-dy))+'px';
});
document.addEventListener('mouseup',()=>{
  if(_popResize){ _popResize=null; _crumbPop.dataset.dragged='1'; return; } // mesma supressão do click final usada no arrasto
  if(_popDrag && _popDrag.moved) _crumbPop.dataset.dragged='1'; // suprime o click subsequente no mouseup do arrasto
  _popDrag=null;
});
// clique fora fecha (mesmo padrão do .msel de filtros); clique EM CIMA do próprio
// gatilho não conta como "fora" — senão o toggle do handler de #crumb abriria e este
// listener fecharia de volta no mesmo clique, e o popover nunca apareceria.
document.addEventListener('click',e=>{
  // clique final de um arrasto/resize (mouseup) não conta como "fora", mesmo que o
  // cursor tenha acabado fora do popover — acontece sempre que o usuário arrasta o
  // canto além do tamanho máximo (560px): a caixa para de crescer no limite, mas o
  // cursor continua indo, então solta o botão já fora da área. Sem essa checagem
  // aqui (achado reportado pelo usuário), "ampliar e soltar" fechava o popover.
  if(_crumbPop.dataset.dragged==='1'){ delete _crumbPop.dataset.dragged; return; }
  if(isSiblingPopoverOpen() && !e.target.closest('.crumb-pop') && !e.target.closest('a[data-nav="siblings"]')) closeSiblingPopover();
});
document.addEventListener('keydown',e=>{ if(e.key==='Escape' && isSiblingPopoverOpen()) closeSiblingPopover(); });

document.getElementById('body').addEventListener('click',e=>{
  // ficha da obra a partir da lista de processos da cidade (nível 3)
  const fb=e.target.closest('.fichaBtn');
  if(fb){ abreFichaDoProcesso(fb); return; }
  // chip de item selecionado (Ctrl+clique): clicar nele tira da seleção combinada
  const sc=e.target.closest('.chip-sel');
  if(sc){ toggleSelection(st.sel?st.sel.kind:'group',sc.dataset.selid); return; }
  // linha da lista de fiscais: a linha INTEIRA abre o painel do fiscal (usuário,
  // 2026-09-17). Antes ela só se destacava — um clique que não levava a lugar nenhum — e
  // a janela ficava atrás de um chip de 11px dentro dela.
  const qp=e.target.closest('.fq-row');
  if(qp){ abreModalFiscal(qp.dataset.mat); return; }
  // "Ver todos os N" / "Mostrar só os extremos" / "N fiscais entre eles": alterna a lista compacta.
  // O painel inteiro é redesenhado, então o foco é devolvido ao último botão do bloco.
  if(e.target.closest('.fq-toggle')){
    st.rp.fiscaisAberto=!st.rp.fiscaisAberto; renderPanel();
    const bs=document.querySelectorAll('#body .fq-toggle'); if(bs.length) bs[bs.length-1].focus({preventScroll:true});
    return;
  }
  const rr=e.target.closest('.rrow');
  if(rr){ goRrow(rr); return; }
  // chip de município do card do contrato: leva direto até ele no mapa,
  // em vez de precisar descer Estado → Distrito → Cidade manualmente
  const loc=e.target.closest('.chip.mun.locate');
  if(loc){ goCity(loc.dataset.cod); return; }
  const ob=e.target.closest('.obra'); if(ob){ const o=CUROBRAS[+ob.dataset.oid]; if(o) openModal(o); }
});
// mesmas ações acima, via teclado (Enter/Espaço) — os cards (.rrow/.obra/
// .chip.mun.locate/.chip-sel) são <div>/<span> com role="button" e tabindex,
// não elementos <button> nativos, então não recebem ativação por teclado de graça;
// painel público de órgão estadual precisa ser navegável sem mouse.
document.getElementById('body').addEventListener('keydown',e=>{
  activateOnKey(e,'.fq-row,.rrow,.obra,.chip.mun.locate,.chip-sel');
});
// O Leaflet dispara zoomend E moveend a cada passo de zoom: cada updateLabels() reescreve ~184
// contadores e roda o declutter (layout forçado). Coalescer no quadro faz 1 passada em vez de 2.
let _lblRaf=0;
function updateLabelsSoon(){ if(_lblRaf) return; _lblRaf=requestAnimationFrame(()=>{ _lblRaf=0; updateLabels(); }); }
map.on('zoomend',()=>{ layer.setStyle(styleFeature);
  if(groupLayer&&map.hasLayer(groupLayer)){ groupLayer.setStyle(groupStyle);
    // setStyle em tudo apagava o destaque do distrito sob o mouse enquanto o painel seguia nele (st.hoverGroup)
    if(_hoverGroupLayer && st.hoverGroup!=null) _hoverGroupLayer.setStyle(groupHover()); }
  updateLabelsSoon(); });
map.on('moveend',updateLabelsSoon);
map.on('zoomend',()=>{ if(_ruasOn&&st.level===2) desenhaMarcadoresRuas(); }); // o agrupamento dos pinos depende do zoom
// clicar em espaço vazio do mapa (fora de qualquer distrito/região/município)
// limpa a seleção combinada — caminho alternativo ao Esc que funciona igual
// dentro e fora de tela cheia, sem depender do navegador (ver histórico de
// tentativas com Esc: o navegador reserva Esc pra sair da tela cheia e não dá
// pra garantir que a seleção seja limpa sem sair junto). Clique EM cima de um
// polígono não conta — quem trata isso é o handler de clique do próprio
// polígono (onGroup/onClick), que decide entre navegar e Ctrl+selecionar.
map.on('click',e=>{
  if(!st.sel) return;
  const t=e.originalEvent&&e.originalEvent.target;
  if(t&&t.closest&&t.closest('.leaflet-interactive')) return;
  clearSelection();
});
// clicar fora do mapa inteiro (cabeçalho, painel lateral etc.) também deve limpar
// a seleção combinada — o listener acima só cobre o espaço vazio DENTRO do mapa,
// então antes desse listener um clique no cabeçalho ou no painel lateral não tinha
// efeito nenhum na seleção (achado do usuário). Exceções: modal aberto (mesma regra
// do Esc, linha ~3121 — interagir com o modal não deve mexer no mapa por baixo) e o
// chip .chip-sel do painel, que já tem sua própria lógica pra tirar só UM item da
// seleção (ver document.getElementById('body') acima) — sem essa exceção, o clique
// nele dispararia toggleSelection() e, na mesma bolha, este listener apagaria a
// seleção inteira logo em seguida.
document.addEventListener('click',e=>{
  if(!st.sel) return;
  if(e.target.closest && e.target.closest('#mapWrap')) return;
  if(e.target.closest && e.target.closest('.chip-sel')) return;
  if(document.getElementById('modalBg').classList.contains('show')) return;
  clearSelection();
});

// ---- init ----
// medido (Fase 7): construir as 184 features aqui custa ~6-15ms mesmo invisível
// nos níveis 0/1 (HID) — não compensa adiar/complicar a inicialização por isso.
layer=L.geoJSON(GEO,{style:styleFeature,onEachFeature:onEach}).addTo(map);
fullBounds=layer.getBounds();
// Etapa D: o polígono do estado deixou de ser um destino navegável — sem clique,
// sem hover, sem o tooltip "Clique para dividir". Os 11 polígonos de distrito
// (municípios dissolvidos) já cobrem todo o estado, então stateShape nem é mais
// exibido (ver render()); permanece criado só como objeto inerte para repaintTheme.
stateShape=L.geoJSON(ESTADO,{interactive:false,style:{fillColor:TOKENS.mapStateFill,color:`rgba(${TOKENS.ngRgb},.42)`,weight:1.5,fillOpacity:.96}});
buildCityState(); rebuildGroupLabels(); buildGroupLayer();
// mapa já entra no enquadramento final, sem animação de câmera (pedido do usuário,
// 24/09/2026) — fitFull(true) é instantâneo.
fitFull(true);
render();
// Porta de sessão (plano de permissões por papel, Fase 2): resolve o token e
// delega pra loadData() — que é quem de fato checa SESSION_TOKEN (mesmo guard
// vale tanto pra esta chamada inicial quanto pro clique em #btnScope).
(async()=>{
  SESSION_TOKEN=await _tokenP; // já resolvido (o arranque o disparou lá no topo)
  // sem sessão, mostra o aviso de login (showLoginRequired); com falha real de rede, showDataError.
  // O .catch cobre o que o try interno de loadData() não cobre (fillFilters/render/refit lançando
  // depois de boot-loading já removido): antes virava rejeição não tratada e a tela ficava vazia, sem aviso.
  loadData().catch(e=>{ console.error(e); showDataError('Erro ao montar o painel: '+(e&&e.message||e)); });
  // Roster da Elétrica também em paralelo — pequeno, independente da carga de obras,
  // não vale atrasar o painel esperando por ele (mesmo espírito do papel, abaixo).
  garantirRosterEletrica();
  // Papel resolvido em paralelo com a carga das obras: ele só decide se o seletor de
  // modo aparece, então não vale atrasar o painel esperando por ele.
  USER_PAPEL=await obterPapelUsuario();
  if(!PAPEIS_LOCALIZAR.includes(USER_PAPEL)){ LOC_AUTORIZADO=await obterAutorizacaoLocalizacao(); if(ruasAtivo()) render(); }
  revelarControleModo();
})();

// mantém o mapa centralizado apesar de fontes, layout e barra de endereço (mobile)
function refit(instant){ if(st.level>=3) fitCity(instant); else if(st.level===2) fitGroup(instant); else fitFull(instant); }
// segurança de layout (fontes ainda carregando, resize, orientação, barra de endereço
// do celular somem/aparecem): sempre instantâneo — não é navegação do usuário, é só
// reajuste, então uma animação aqui só chamaria atenção à toa.
// Só reenquadra quando o tamanho do contêiner MUDOU (ou na 1ª vez). Antes, cada um dos ~15
// gatilhos de arranque (7 timeouts + rAF + load + resize + fonts + ResizeObserver) reenquadrava
// incondicionalmente: cada refit dispara moveend → updateLabels (o declutter inteiro) e desfazia
// o zoom/pan que o usuário fizesse nos primeiros 2,5s.
let _ensureSz='';
function ensureSize(){
  map.invalidateSize(false);
  if(glCtl) glCtl.redimensionar();
  const z=map.getSize(), k=z.x+'x'+z.y;
  if(k===_ensureSz) return;
  _ensureSz=k; refit(true);
}
requestAnimationFrame(ensureSize);
[200,900].forEach(t=>setTimeout(ensureSize,t)); // rede de segurança p/ layout tardio; o ResizeObserver cobre o resto
['load','resize','pageshow','orientationchange'].forEach(ev=>window.addEventListener(ev,()=>setTimeout(ensureSize,60)));
// Aba aberta de um dia para o outro: prazos vencidos, meta_estourada, dias na unidade e a "data de hoje" da Elétrica
// ficavam congelados no dia da carga. Ao voltar à aba em outro dia (Fortaleza), recarrega os dados.
let _diaDaCarga=hojeISOLocal();
document.addEventListener('visibilitychange',()=>{
  if(document.hidden) return;
  ensureSize();
  const hoje=hojeISOLocal(); if(hoje===_diaDaCarga) return;
  _diaDaCarga=hoje;
  invalidateSessionCache(); invalidateAggCache();
  _procCarregado=false; // Replanilhamentos relê a view (agora, se já estiver no modo; senão, na próxima entrada)
  if(modoReplan()) loadProcessos().then(r=>{ if(r.ok && modoReplan()){ render(); atualizarStatusModo(); } }).catch(e=>console.error(e));
  else loadData().catch(e=>console.error(e));
});
// fonte web muda a largura dos rótulos (não o tamanho do mapa): re-decide as colisões, sem reenquadrar
if(document.fonts && document.fonts.ready) document.fonts.ready.then(()=>{ ensureSize(); updateLabels(); });
if(window.ResizeObserver){ let t; new ResizeObserver(()=>{ clearTimeout(t); t=setTimeout(ensureSize,50); }).observe(document.getElementById('map')); }

}catch(e){
  console.error('Erro fatal na inicialização do painel:',e);
  if(typeof showDataError==='function') showDataError('Ocorreu um erro ao carregar o painel: '+(e&&e.message||e));
  window.__bootError=(e&&e.stack)||String(e);
}
})();
