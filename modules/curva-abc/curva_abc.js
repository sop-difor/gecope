/* Curva ABC — análise de relevância dos itens de aditivo por valor.
   Adaptado de curva_abc.html para rodar como aba dentro do GECOPE.
   Usa o XLSX (cdn.sheetjs.com), baixado sob demanda por window.carregarBiblioteca('xlsx'). */
(function () {
  "use strict";

  var pane = document.getElementById("pane-curva-abc");
  if (!pane) return;

  function $(id) { return document.getElementById(id); }
  var state = {
    rows: [], cols: [], headerRow: 0, fileName: "", valueIdx: null, curva: [], total: 0, limite: 0,
    arquivoOriginal: null,
    aoaAprovado: null, /* matriz completa da planilha enviada (serviços inalterados incluídos) — usada na Conferência Orçamentária */
    tipoPlanilha: null, avisoPlanilha: "", /* "completa" | "alteracoes" | null (ConferenciaMotor.tipoPlanilha) */
    /* vínculo com um processo (Gerenciar Processo): curva_abc_versoes/curva_abc_itens */
    processoVinculado: null, versaoCarregadaDb: null, versaoMaisRecenteDoVinculo: null, somenteLeitura: false,
    versoesDoVinculo: [] /* todas as versões do processo vinculado (mais nova primeiro) — usada pela comparação entre versões */
  };

  /* ---------- utilidades ---------- */
  function norm(s) {
    return String(s == null ? "" : s)
      .normalize("NFD").replace(/[̀-ͯ]/g, "")
      .toLowerCase().replace(/\./g, " ").replace(/\s+/g, " ").trim();
  }
  function toNum(v) {
    if (v == null || v === "") return NaN;
    if (typeof v === "number") return v;
    var s = String(v).replace(/ /g, " ").replace(/r\$/i, "").replace(/\s/g, "");
    if (s === "") return NaN;
    var neg = /^\(.*\)$/.test(s); if (neg) s = s.slice(1, -1);
    var sinal = 1;
    if (s.charAt(0) === "-") { sinal = -1; s = s.slice(1); }
    else if (s.charAt(0) === "+") { s = s.slice(1); }
    var pontos = (s.match(/\./g) || []).length, virgulas = (s.match(/,/g) || []).length;
    if (virgulas > 1) return NaN;
    if (virgulas === 1) {
      if (pontos && !/^\d{1,3}(\.\d{3})+,\d+$/.test(s)) return NaN;
      s = s.replace(/\./g, "").replace(",", ".");
    } else if (pontos > 1) {
      if (!/^\d{1,3}(\.\d{3})+$/.test(s)) return NaN;   /* 4.2.11 nao e numero */
      s = s.replace(/\./g, "");
    }
    if (!/^\d*\.?\d+$/.test(s)) return NaN;
    var n = parseFloat(s);
    if (!isFinite(n)) return NaN;
    return sinal * (neg ? -n : n);
  }
  function money(v) { return (v == null || !isFinite(v)) ? "—" : v.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
  function qty(v) { return (v == null || !isFinite(v)) ? "—" : v.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
  /* Supressão é sempre exibida com sinal de menos: a planilha do SIGSOP traz o valor
     positivo, e na tabela ele ficava indistinguível de um acréscimo. Só exibição —
     o valor gravado/exportado continua o da planilha. */
  function negSupr(v) { return (v == null || !isFinite(v) || v === 0) ? v : -Math.abs(v); }
  function pct(v) { return v.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + "%"; }
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]; }); }
  function erro(msg) { var e = $("cv-err"); e.innerHTML = msg; e.classList.add("on"); }
  function limpaErro() { $("cv-err").classList.remove("on"); }
  /* debounce local (PERFORMANCE): não reaproveita window.debounce de main.js porque
     este arquivo carrega antes de main.js (ver ordem de <script src> em index.html) —
     nesse ponto do carregamento a função ainda não existe no escopo global. */
  function cvDebounce(fn, wait) {
    var t;
    return function () {
      var args = arguments, ctx = this;
      clearTimeout(t);
      t = setTimeout(function () { fn.apply(ctx, args); }, wait);
    };
  }

  /* janelas de aviso/confirmação: usa o SweetAlert2 já carregado pelo index.html
     (mesma biblioteca usada no resto do GECOPE) em vez do alert()/confirm()
     nativo do navegador, que foge do visual do sistema. Cai pro nativo só se,
     por algum motivo, a biblioteca não tiver carregado ainda. */
  /* Verde de ação dos botões das janelas: o único do tema claro (mesmo --gc-acao de
     shared/tokens.css; passa em AA com texto branco). O escuro mantém o verde antigo. */
  function cvVerdeAcao() { return document.body.classList.contains("theme-dark") ? "#22a155" : "#007233"; }

  function cvAlerta(titulo, texto, icone) {
    if (typeof Swal === "undefined") { alert(texto ? titulo + "\n\n" + texto : titulo); return; }
    Swal.fire({ icon: icone || "error", title: titulo, html: texto || undefined, confirmButtonColor: cvVerdeAcao() });
  }
  async function cvConfirmar(titulo, texto, opts) {
    opts = opts || {};
    if (typeof Swal === "undefined") return confirm(texto ? titulo + "\n\n" + texto : titulo);
    var r = await Swal.fire({
      icon: opts.icone || "question",
      title: titulo,
      html: texto,
      showCancelButton: true,
      confirmButtonText: opts.confirmarTexto || "Sim, continuar",
      cancelButtonText: "Cancelar",
      confirmButtonColor: opts.perigo ? "#e1274a" : cvVerdeAcao(),
      cancelButtonColor: "#64798c",
      reverseButtons: true,
      focusCancel: !!opts.perigo
    });
    return r.isConfirmed;
  }

  /* ---------- leitura do arquivo ---------- */
  function lerArquivo(file) {
    limpaErro();
    state.fileName = file.name;
    state.arquivoOriginal = file;
    /* SheetJS é baixado sob demanda (primeiro arquivo lido) */
    window.carregarBiblioteca("xlsx").then(function () {
      var fr = new FileReader();
      fr.onload = function (e) {
        try {
          var wb = XLSX.read(new Uint8Array(e.target.result), { type: "array", cellDates: false });
          var ws = wb.Sheets[wb.SheetNames[0]];
          var aoa = XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: null, blankrows: false });
          processarAoa(aoa);
        } catch (ex) {
          erro("<b>Não consegui ler este arquivo.</b> Verifique se é uma planilha .xlsx, .xls ou .csv válida. (" + esc(ex.message) + ")");
        }
      };
      fr.readAsArrayBuffer(file);
    }, function () {
      erro("<b>Biblioteca de planilhas não carregou.</b> Verifique a conexão e tente novamente.");
    });
  }

  function acharLinhaCabecalho(aoa) {
    for (var i = 0; i < Math.min(aoa.length, 30); i++) {
      var r = aoa[i] || [], txt = 0, temDesc = false;
      for (var j = 0; j < r.length; j++) {
        var n = norm(r[j]);
        if (n) { txt++; if (/descri/.test(n)) temDesc = true; }
      }
      if (temDesc && txt >= 3) return i;
    }
    return 0;
  }

  /* Layout novo da matriz do SIGSOP (Qtd. Base / Qtd. Final, sem Vl. Replan.) traduzido para o
     antigo: ver ConferenciaMotor.normalizarReplanilhamento. */
  function cvNormalizarLayout(aoa) {
    var M = window.ConferenciaMotor;
    return M && M.normalizarReplanilhamento ? M.normalizarReplanilhamento(aoa) : aoa;
  }

  function processarAoa(aoa) {
    if (!aoa || aoa.length < 2) { erro("<b>Planilha vazia.</b> Nenhuma linha de dados encontrada."); return; }
    aoa = cvNormalizarLayout(aoa);
    state.versaoCarregadaDb = null; /* upload novo: ainda não foi salvo como versão de nenhum processo */
    state.aoaAprovado = aoa;
    cvConfLimpar();
    cvCmpLimpar(); /* upload novo ainda não é versão salva: nada a comparar */
    cvClassificarPlanilha(aoa);
    var h = acharLinhaCabecalho(aoa);
    state.headerRow = h;
    var head = aoa[h] || [];
    var largura = 0;
    for (var i = h; i < aoa.length; i++) largura = Math.max(largura, (aoa[i] || []).length);

    var cols = [];
    for (var c = 0; c < largura; c++) cols.push({ idx: c, raw: head[c], nome: String(head[c] == null ? "" : head[c]).trim(), n: norm(head[c]) });
    state.cols = cols;

    var dados = aoa.slice(h + 1);
    state.dados = dados;

    /* colunas numéricas viram candidatas a coluna de valor */
    var cands = [];
    var naoValor = /^(conta|item|comp|cod|codigo|descri|servico|un|und|unid)/;
    cols.forEach(function (col) {
      if (!col.nome || naoValor.test(col.n)) return;
      var ok = 0, tot = 0;
      for (var i = 0; i < dados.length; i++) {
        var v = (dados[i] || [])[col.idx];
        if (v == null || v === "") continue;
        tot++; if (isFinite(toNum(v))) ok++;
      }
      if (tot > 0 && ok / tot > 0.7) cands.push(col);
    });
    if (!cands.length) { erro("<b>Nenhuma coluna numérica encontrada.</b> Confira se o cabeçalho está na primeira linha da planilha."); return; }

    /* layout padrão do replanilhamento (bloco VALORES: Vl. Acresc. / Vl. Suprim. /
       Vl. Replan., ou V. ACRESC. / V. SUPR. / V. REPLAN.): quando essas 3 colunas
       existem, a curva só pode ser feita com base nelas — as demais colunas
       numéricas (quantidades, saldos etc.) ficam de fora do seletor. Sem elas,
       cai no comportamento genérico de hoje (qualquer coluna numérica). */
    var reValoresPadrao = [/^vl?\s+acresc/, /^vl?\s+supr/, /^vl?\s+replan/];
    var candsPadrao = reValoresPadrao
      .map(function (re) { return cands.filter(function (c) { return re.test(c.n); })[0]; })
      .filter(Boolean);

    if (candsPadrao.length) {
      cands = candsPadrao;
    } else {
      /* ordem de preferência: Vl. Acresc. primeiro */
      var pref = [/^vl acresc/, /acresc/, /^vl suprim/, /^vl replan/, /total/];
      cands.sort(function (a, b) {
        function score(x) { for (var i = 0; i < pref.length; i++) if (pref[i].test(x.n)) return i; return 99; }
        return score(a) - score(b);
      });
    }

    var sel = $("cv-selCol"); sel.innerHTML = "";
    cands.forEach(function (col) {
      var o = document.createElement("option"); o.value = col.idx; o.textContent = col.nome; sel.appendChild(o);
    });
    sel.value = cands[0].idx;

    $("cv-params").style.display = "";
    $("cv-drop").style.display = "none";
    calcular();
  }

  /* ---------- localizar colunas descritivas ---------- */
  function achaCol(testes) {
    for (var t = 0; t < testes.length; t++) {
      for (var i = 0; i < state.cols.length; i++) {
        if (state.cols[i].n && testes[t].test(state.cols[i].n)) return state.cols[i].idx;
      }
    }
    return null;
  }
  /* PU quando a planilha não traz a coluna (layout antigo) ou a versão salva é anterior a ela:
     valor ÷ quantidade do primeiro par preenchido (replanilhado, acréscimo, supressão). */
  function cvPuImplicito(it) {
    var pares = [["vReplan", "replanQ"], ["vAcresc", "acrescQ"], ["vSupr", "suprQ"]];
    for (var i = 0; i < pares.length; i++) {
      var v = it[pares[i][0]], q = it[pares[i][1]];
      if (isFinite(v) && isFinite(q) && q !== 0) return Math.round(Math.abs(v) / Math.abs(q) * 100) / 100;
    }
    return NaN;
  }
  /* ---------- cálculo da curva ---------- */
  function calcular() {
    limpaErro();
    if (state.avisoPlanilha) erro(state.avisoPlanilha);
    var vIdx = parseInt($("cv-selCol").value, 10);
    var vCol = state.cols.filter(function (c) { return c.idx === vIdx; })[0];
    if (!vCol) return;
    state.valueIdx = vIdx;

    var iConta = achaCol([/^conta/, /^item/]);
    var iComp = achaCol([/^comp/, /^cod/]);
    var iDesc = achaCol([/descri/, /servic/]);
    var iUn = achaCol([/^un$/, /^und$/, /^unid/]);
    /* bloco CONTRATO (Qtd./QUANT.) + bloco QUANTITATIVO (Acresc./Supr./Replan.)
       + bloco VALORES (Vl. Acresc./Vl. Suprim./Vl. Replan.) — colunas fixas do
       layout padrão do replanilhamento, exibidas lado a lado na tabela final. */
    var iQtdBase = achaCol([/^qtd$/, /^quant/]);
    var iAcrescQ = achaCol([/^acresc/]);
    var iSuprQ = achaCol([/^supr/]);
    var iReplanQ = achaCol([/^replan/]);
    var iVAcresc = achaCol([/^vl?\s+acresc/]);
    var iVSupr = achaCol([/^vl?\s+supr/]);
    var iVReplan = achaCol([/^vl?\s+replan/]);
    /* P.U. Vigente (layout novo do SIGSOP); no antigo não há coluna e o PU sai do valor ÷ quantidade */
    var iPU = achaCol([/^p u( |$)/, /^pu( |$)/, /^preco unit/]);

    function lerNum(row, idx) { return idx == null ? NaN : toNum(row[idx]); }

    var itens = [];
    state.dados.forEach(function (r) {
      if (!r) return;
      var desc = iDesc == null ? "" : String(r[iDesc] == null ? "" : r[iDesc]).trim();
      var conta = iConta == null ? "" : String(r[iConta] == null ? "" : r[iConta]).trim();
      if (!desc && !conta) return;
      /* linhas de grupo (sem Comp. e sem UN) já somam o acréscimo dos serviços de dentro: contá-las de novo infla a curva */
      if (state.tipoPlanilha === "completa" && !(iComp != null && String(r[iComp] == null ? "" : r[iComp]).trim()) &&
        !(iUn != null && String(r[iUn] == null ? "" : r[iUn]).trim())) return;
      var v = toNum(r[vIdx]);
      if (!isFinite(v) || v === 0) return;
      itens.push({
        conta: conta,
        comp: iComp == null ? "" : String(r[iComp] == null ? "" : r[iComp]).trim(),
        desc: desc,
        un: iUn == null ? "" : String(r[iUn] == null ? "" : r[iUn]).trim(),
        qtdBase: lerNum(r, iQtdBase),
        acrescQ: lerNum(r, iAcrescQ),
        suprQ: lerNum(r, iSuprQ),
        replanQ: lerNum(r, iReplanQ),
        vAcresc: lerNum(r, iVAcresc),
        vSupr: lerNum(r, iVSupr),
        vReplan: lerNum(r, iVReplan),
        pu: lerNum(r, iPU),
        valor: v,
        ord: Math.abs(v)
      });
    });

    itens.forEach(function (it) { if (!isFinite(it.pu)) it.pu = cvPuImplicito(it); });

    if (!itens.length) {
      erro("<b>Nenhum item com valor nesta coluna.</b> Escolha outra coluna de valor no seletor acima.");
      ["cv-kpis", "cv-chartbox", "cv-tablebox"].forEach(function (id) { $(id).classList.remove("on"); });
      return;
    }

    itens.sort(function (a, b) { return b.ord - a.ord; });
    var total = itens.reduce(function (s, x) { return s + x.ord; }, 0);

    /* criterio informado por FAIXA de cada classe: A 80% / B 15% / C 5% */
    var cri = $("cv-selCri").value, fA, fB;
    if (cri === "custom") { fA = parseFloat($("cv-cutA").value); fB = parseFloat($("cv-cutB").value); }
    else { var p = cri.split(","); fA = parseFloat(p[0]); fB = parseFloat(p[1]); }
    if (!isFinite(fA) || fA < 1) fA = 1; if (fA > 98) fA = 98;
    if (!isFinite(fB) || fB < 1) fB = 1;
    if (fA + fB > 99) fB = 99 - fA;
    var cA = fA, cB = fA + fB, fC = 100 - cB;   /* cortes no percentual acumulado */
    state.fA = fA; state.fB = fB; state.fC = fC;
    $("cv-cutC").textContent = "C " + fC.toLocaleString("pt-BR", { maximumFractionDigits: 2 }) + "%";
    var borda = $("cv-selBorda").value;

    var acum = 0;
    itens.forEach(function (it, i) {
      var antes = acum / total * 100;
      acum += it.ord;
      it.pos = i + 1;
      it.pctInd = it.ord / total * 100;
      it.pctAcum = acum / total * 100;
      it.classe = (borda === "up")
        ? (antes < cA ? "A" : (antes < cB ? "B" : "C"))
        : (it.pctAcum <= cA ? "A" : (it.pctAcum <= cB ? "B" : "C"));
    });

    var q = $("cv-selQtd").value, lim;
    if (q === "custom") { lim = parseInt($("cv-qtdCustom").value, 10); if (!isFinite(lim) || lim < 1) lim = 1; }
    else lim = parseInt(q, 10) || 0;
    state.limite = (lim > 0) ? Math.min(lim, itens.length) : itens.length;
    $("cv-qtdTotal").textContent = "de " + itens.length;

    state.curva = itens; state.total = total; state.cA = cA; state.cB = cB;
    state.colNome = vCol.nome;
    render();
  }

  /* ---------- render ---------- */
  function render() {
    var it = state.curva, total = state.total;
    $("cv-fArq").textContent = state.fileName;
    $("cv-fArq").title = state.fileName;
    $("cv-fCol").textContent = state.colNome;
    $("cv-fQtd").textContent = (state.limite < it.length)
      ? state.limite + " de " + it.length.toLocaleString("pt-BR")
      : it.length.toLocaleString("pt-BR");
    $("cv-fTot").textContent = "R$ " + money(total);
    $("cv-fCri").textContent = state.fA + " / " + state.fB + " / " + state.fC + " %";
    $("cv-stamp").textContent = "gerado em " + new Date().toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" });

    /* indicadores por classe */
    var g = { A: { n: 0, v: 0 }, B: { n: 0, v: 0 }, C: { n: 0, v: 0 } };
    it.forEach(function (x) { g[x.classe].n++; g[x.classe].v += x.ord; });
    var icoTotal = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 3v18h18"/><path d="M7 15l4-5 3 3 5-7"/></svg>';
    var icoClasse = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="10" width="4" height="10" rx="1"/><rect x="10" y="5" width="4" height="15" rx="1"/><rect x="17" y="13" width="4" height="7" rx="1"/></svg>';
    function cartao(cor, ico, rot, val, cap) {
      return '<div class="cv-kpi"><div class="ic" style="background:' + cor + '">' + ico + '</div>'
        + '<div class="body"><div class="cv-eyebrow">' + rot + '</div><div class="big">' + val + '</div>'
        + '<div class="cap">' + cap + '</div></div></div>';
    }
    var html = cartao("var(--cv-amber)", icoTotal, "Valor total analisado", "R$ " + money(total),
      it.length.toLocaleString("pt-BR") + " itens · coluna " + esc(state.colNome));
    ["A", "B", "C"].forEach(function (k) {
      var faixa = { A: state.fA, B: state.fB, C: state.fC }[k];
      html += cartao("var(--cv-c" + k + ")", icoClasse, "Classe " + k + " · faixa " + faixa + "%", "R$ " + money(g[k].v),
        g[k].n + " itens · " + pct(g[k].n / it.length * 100) + " dos itens · " + pct(total ? g[k].v / total * 100 : 0) + " do valor");
    });
    $("cv-kpis").innerHTML = html;
    $("cv-kpis").classList.add("on");
    $("cv-btnConf").style.display = "";

    desenhaGrafico();
    desenhaTabela();
    $("cv-chartbox").classList.add("on");
    $("cv-tablebox").classList.add("on");
    $("cv-foot").innerHTML = "Critério <code>" + state.fA + " / " + state.fB + " / " + state.fC + "</code>: a classe A reúne os itens que formam os primeiros "
      + "<code>" + state.fA + "%</code> do valor (acumulado até <code>" + state.cA + "%</code>), a classe B os <code>" + state.fB + "%</code> seguintes "
      + "(acumulado até <code>" + state.cB + "%</code>) e a classe C os <code>" + state.fC + "%</code> finais. "
      + "Itens com valor zero ou em branco na coluna <code>" + esc(state.colNome) + "</code> ficam fora da curva."
      + (state.limite < it.length
        ? " Estão sendo exibidos os <code>" + state.limite + "</code> maiores de <code>" + it.length + "</code> itens — os percentuais continuam calculados sobre o valor total de todos eles."
        : "")
      + " Colunas com valores negativos, como <code>Vl. Suprim.</code>, são ordenadas pelo módulo.";

    atualizarBotaoSalvar();
  }

  /* ajusta a tarja de fundo de cada rotulo de corte a largura real do texto */
  function ajustaTarjas() {
    var rotulos = pane.querySelectorAll("#cv-chart text.corte-lbl");
    for (var i = 0; i < rotulos.length; i++) {
      var t = rotulos[i], r = t.previousElementSibling;
      if (!r || r.getAttribute("class") !== "corte-bg") continue;
      var b;
      try { b = t.getBBox(); } catch (e) { continue; }
      if (!b || !b.width) continue;                      /* cartao ainda oculto: mantem a estimativa */
      r.setAttribute("x", (b.x - 7).toFixed(1));
      r.setAttribute("y", (b.y - 3).toFixed(1));
      r.setAttribute("width", (b.width + 14).toFixed(1));
      r.setAttribute("height", (b.height + 6).toFixed(1));
    }
  }

  function desenhaGrafico() {
    $("cv-chartbox").classList.add("on");   /* precisa estar visivel para medir o texto e a largura real */
    var it = state.curva, total = state.total;
    var N = state.limite, top = it.slice(0, N);

    /* desenha em escala real de pixels (1 unidade = 1px), em vez de um viewBox
       abstrato de 1000 unidades: assim a espessura de barras/linhas/fontes não
       "incha" quando o card fica muito largo — ela é definida direto em px. */
    var chartEl = $("cv-chart");
    var Wreal = Math.round(chartEl.getBoundingClientRect().width) || 900;
    var W = Math.max(320, Wreal);
    var H = 480, ml = 58, mr = 46, mt = 28, mb = 92;
    var pwFull = W - ml - mr, ph = H - mt - mb;
    var maxV = top[0].ord || 1;

    /* barra com largura máxima, pra não virar um bloco grosseiro quando há
       poucos itens num card largo — o gráfico fica compacto, sem esticar. */
    var bw = Math.min(pwFull / N, 64), gap = Math.min(8, bw * 0.18), passo = Math.ceil(N / 30);
    var pw = bw * N;
    ml += Math.max(0, (pwFull - pw) / 2);   /* centraliza o gráfico quando as barras não preenchem toda a largura */
    var s = ['<svg viewBox="0 0 ' + W + ' ' + H + '" xmlns="http://www.w3.org/2000/svg">'];

    /* grade horizontal + eixo % à direita */
    for (var g = 0; g <= 100; g += 25) {
      var y = mt + ph - (g / 100 * ph);
      s.push('<line x1="' + ml + '" y1="' + y + '" x2="' + (ml + pw) + '" y2="' + y + '" class="grid" stroke-width="1"/>');
      s.push('<text x="' + (ml + pw + 8) + '" y="' + (y + 3.5) + '" font-size="10.5" class="rot">' + g + '%</text>');
    }
    /* eixo de valores à esquerda */
    for (var k = 0; k <= 4; k++) {
      var vy = mt + ph - (k / 4 * ph), vv = maxV * k / 4;
      s.push('<text x="' + (ml - 8) + '" y="' + (vy + 3.5) + '" font-size="10.5" class="rot" text-anchor="end">' +
        (vv >= 1000 ? (vv / 1000).toLocaleString("pt-BR", { maximumFractionDigits: 0 }) + "k" : vv.toLocaleString("pt-BR", { maximumFractionDigits: 0 })) + '</text>');
    }
    /* barras */
    var cor = { A: "bA", B: "bB", C: "bC" };
    top.forEach(function (x, i) {
      var h = (x.ord / maxV) * ph, xx = ml + i * bw + gap / 2, yy = mt + ph - h;
      s.push('<rect x="' + xx.toFixed(1) + '" y="' + yy.toFixed(1) + '" width="' + Math.max(bw - gap, 1).toFixed(1) + '" height="' + Math.max(h, 1).toFixed(1) + '" class="' + cor[x.classe] + '" rx="2"><title>' + esc(x.desc) + ' — R$ ' + money(x.ord) + '</title></rect>');
      if (i % passo === 0) {
        var cx = ml + i * bw + bw / 2;
        s.push('<text transform="translate(' + cx.toFixed(1) + ',' + (mt + ph + 10) + ') rotate(-55)" font-size="9.5" class="rot" text-anchor="end">' + esc(x.conta || x.comp || ("#" + x.pos)) + '</text>');
      }
    });
    /* linha acumulada */
    var pts = top.map(function (x, i) { return (ml + i * bw + bw / 2).toFixed(1) + "," + (mt + ph - (x.pctAcum / 100 * ph)).toFixed(1); });
    s.push('<polyline points="' + pts.join(" ") + '" class="linha" stroke-width="1.6"/>');
    if (N <= 40) top.forEach(function (x, i) {
      s.push('<circle cx="' + (ml + i * bw + bw / 2).toFixed(1) + '" cy="' + (mt + ph - (x.pctAcum / 100 * ph)).toFixed(1) + '" r="2.4" class="ponto" stroke-width="1.3"><title>acumulado ' + pct(x.pctAcum) + '</title></circle>');
    });
    /* linhas de corte: por cima das barras, rotulo a direita onde nao ha barra alta */
    [[state.cA, "A|B"], [state.cB, "B|C"]].forEach(function (c) {
      var y = mt + ph - (c[0] / 100 * ph);
      s.push('<line x1="' + ml + '" y1="' + y + '" x2="' + (ml + pw) + '" y2="' + y + '" class="corte" stroke-width="1.2" stroke-dasharray="5 3"/>');
      var rot = 'CORTE ' + c[1] + ' — ' + c[0] + '%', lx = ml + pw - 6, lw = rot.length * 6.8 + 16;  /* largura provisoria, ajustada depois pelo getBBox */
      s.push('<rect x="' + (lx - lw) + '" y="' + (y - 23) + '" width="' + lw + '" height="15" rx="3" class="corte-bg"/>');
      s.push('<text x="' + (lx - 8) + '" y="' + (y - 12.5) + '" font-size="9.5" class="corte-lbl" letter-spacing="0.7" text-anchor="end">' + rot + '</text>');
    });
    /* molduras */
    s.push('<line x1="' + ml + '" y1="' + (mt + ph) + '" x2="' + (ml + pw) + '" y2="' + (mt + ph) + '" class="eixo"/>');
    s.push('</svg>');
    $("cv-chart").innerHTML = s.join("");
    ajustaTarjas();
    $("cv-chartN").textContent = (N < it.length) ? N + " maiores de " + it.length + " itens" : it.length + " itens";
  }

  /* comentário é salvo como HTML (rich text); para saber se "tem conteúdo" ou
     para exportar em texto puro é preciso descartar as tags primeiro. */
  function cvTextoSemHtml(html) {
    var tmp = document.createElement("div");
    tmp.innerHTML = html || "";
    return tmp.textContent || tmp.innerText || "";
  }

  function colunasAnalise(x) {
    if (!x.dbId) return '<td class="cv-col-analise"></td><td class="cv-col-analise cv-col-comentario"></td>';
    var podeEditar = cvPodeEscrever() && !state.somenteLeitura;
    var disabledAttr = podeEditar ? "" : "disabled";
    var okOn = x.statusAnalise === "ok" ? "on" : "";
    var incOn = x.statusAnalise === "inconsistencia" ? "on" : "";
    var temComentario = !!(x.comentario && cvTextoSemHtml(x.comentario).trim());
    return '<td class="cv-col-analise cv-center"><div class="cv-status-btns">'
      + '<button type="button" class="cv-status-ok ' + okOn + '" data-db-id="' + x.dbId + '" data-status="ok" ' + disabledAttr + ' title="OK"><i class="bi bi-check-lg"></i></button>'
      + '<button type="button" class="cv-status-inc ' + incOn + '" data-db-id="' + x.dbId + '" data-status="inconsistencia" ' + disabledAttr + ' title="Inconsistência"><i class="bi bi-x-lg"></i></button>'
      + '</div></td>'
      + '<td class="cv-col-analise cv-col-comentario cv-center"><button type="button" class="cv-btn-comentario ' + (temComentario ? "tem" : "") + '" data-comentario-id="' + x.dbId + '" title="' + (temComentario ? "Ver comentário" : "Adicionar comentário") + '"><i class="bi ' + (temComentario ? "bi-chat-left-text-fill" : "bi-chat-left") + '"></i></button></td>';
  }

  function montarColunasTabela() {
    var nome = norm(state.colNome || "");
    var mostrarAcresc = !(/supr|suprim/.test(nome));
    var mostrarSupr = !(/acresc/.test(nome));

    return [
      { key: "rank", title: "#", cls: "cv-rank", mostrar: true, render: function (x) { return '<td class="cv-rank">' + x.pos + '</td>'; } },
      { key: "conta", title: "Conta", cls: "cv-conta", mostrar: true, render: function (x) { return '<td class="cv-conta">' + esc(x.conta) + '</td>'; } },
      { key: "comp", title: "Comp.", cls: "cv-conta", mostrar: true, render: function (x) { return '<td class="cv-conta">' + esc(x.comp) + '</td>'; } },
      { key: "desc", title: "Descrição", cls: "", mostrar: true, render: function (x) { return '<td class="cv-desc">' + esc(x.desc) + (cvCmpAtiva() ? window.CvComparacao.botao(x) : "") + '</td>'; } },
      { key: "un", title: "UN", cls: "cv-center", mostrar: true, render: function (x) { return '<td class="cv-center">' + esc(x.un) + '</td>'; } },
      { key: "qtd", title: "Qtd.", cls: "cv-num", mostrar: true, render: function (x) { return '<td class="cv-num">' + qty(x.qtdBase) + '</td>'; } },
      { key: "acrescQ", title: "Acresc.", cls: "cv-num", mostrar: mostrarAcresc, render: function (x) { return '<td class="cv-num">' + qty(x.acrescQ) + '</td>'; } },
      { key: "suprQ", title: "Supr.", cls: "cv-num", mostrar: mostrarSupr, render: function (x) { return '<td class="cv-num">' + qty(negSupr(x.suprQ)) + '</td>'; } },
      { key: "replanQ", title: "Replan.", cls: "cv-num", mostrar: true, render: function (x) { return '<td class="cv-num">' + qty(x.replanQ) + '</td>'; } },
      { key: "pu", title: "PU", cls: "cv-num", mostrar: true, render: function (x) { return '<td class="cv-num">' + money(x.pu) + '</td>'; } },
      { key: "vAcresc", title: "V. Acresc.", cls: "cv-num", mostrar: mostrarAcresc, render: function (x) { return '<td class="cv-num">' + money(x.vAcresc) + '</td>'; } },
      { key: "vSupr", title: "V. Supr.", cls: "cv-num", mostrar: mostrarSupr, render: function (x) { return '<td class="cv-num">' + money(negSupr(x.vSupr)) + '</td>'; } },
      { key: "vReplan", title: "V. Replan.", cls: "cv-num", mostrar: true, render: function (x) { return '<td class="cv-num">' + money(x.vReplan) + '</td>'; } },
      { key: "pct", title: "%", cls: "cv-num", mostrar: false, render: function (x) { return '<td class="cv-num">' + pct(x.pctInd) + '</td>'; } },
      { key: "pctAcum", title: "% Acum.", cls: "cv-acum-col", mostrar: true, render: function (x) { return '<td class="cv-acum"><span class="fill ' + x.classe + '" style="width:' + x.pctAcum.toFixed(2) + '%"></span><span class="v">' + pct(x.pctAcum) + '</span></td>'; } },
      { key: "classe", title: "Classe", cls: "cv-center", mostrar: true, render: function (x) { return '<td class="cv-center"><span class="cv-chip ' + x.classe + '">' + x.classe + '</span></td>'; } }
    ];
  }

  function renderCabecalhoTabela() {
    var colunas = montarColunasTabela();
    var header = '<tr>' + colunas.filter(function (col) { return col.mostrar; }).map(function (col) {
      return '<th class="' + col.cls + '">' + col.title + '</th>';
    }).join("") + (cvConfAtiva() ? '<th class="cv-col-conf cv-center" title="Resultado da conferência orçamentária. Passe o mouse ou clique no símbolo para ver a explicação.">Conferência</th>' : "") + (state.processoVinculado ? '<th class="cv-col-analise cv-center">Análise</th><th class="cv-col-analise cv-col-comentario cv-center">Comentário</th>' : "") + '</tr>';
    $("cv-thead").innerHTML = header;
    /* nomenclatura (index.html, .cv-nomenclatura): só as siglas das colunas que estão na tabela */
    var visiveis = {};
    colunas.forEach(function (col) { if (col.mostrar) visiveis[col.key] = true; });
    pane.querySelectorAll(".cv-nomenclatura [data-col]").forEach(function (el) {
      el.style.display = visiveis[el.getAttribute("data-col")] ? "" : "none";
    });
  }

  function desenhaTabela() {
    var it = state.curva;
    var f = norm($("cv-busca").value);
    cvAtualizarControlesCmp();
    var fc = cvFiltroCmp();
    var lista = f ? it.filter(function (x) { return norm(x.desc).indexOf(f) > -1 || norm(x.conta).indexOf(f) > -1 || norm(x.comp).indexOf(f) > -1; })
      : (fc ? it.slice() : it.slice(0, state.limite));
    if (fc) lista = lista.filter(function (x) { return window.CvComparacao.filtrar(x, fc); });
    state.listaVisivel = lista; /* a janela da comparação navega por estes itens */
    var colunas = montarColunasTabela();
    var colunasVisiveis = colunas.filter(function (col) { return col.mostrar; });
    var numCols = colunasVisiveis.length + (state.processoVinculado ? 2 : 0) + (cvConfAtiva() ? 1 : 0);
    var rows = [], ultimo = null;
    renderCabecalhoTabela();
    for (var i = 0; i < lista.length; i++) {
      var x = lista[i];
      if (!f && !fc && ultimo && ultimo !== x.classe) {
        rows.push('<tr class="cv-cut"><td colspan="' + numCols + '">corte da classe ' + ultimo + ' para a classe ' + x.classe + ' &nbsp;·&nbsp; acumulado ' + pct(lista[i - 1].pctAcum) + '</td></tr>');
      }
      ultimo = x.classe;
      var linhaClasse = state.processoVinculado
        ? (x.statusAnalise === "ok" ? "cv-row-ok" : (x.statusAnalise === "inconsistencia" ? "cv-row-inc" : ""))
        : "";
      var celulas = colunasVisiveis.map(function (col) { return col.render(x); }).join("");
      rows.push('<tr class="' + linhaClasse + '">' + celulas + (cvConfAtiva() ? window.CvConferencia.celula(x.conta) : "") + (state.processoVinculado ? colunasAnalise(x) : "") + '</tr>');
    }
    if (!rows.length) rows.push('<tr><td colspan="' + numCols + '" style="padding:18px">Nenhum item corresponde ao filtro. Ajuste o texto da busca' + (fc ? " ou o filtro da comparação" : "") + '.</td></tr>');
    $("cv-tbody").innerHTML = rows.join("");
    $("cv-tblN").textContent = (f || fc)
      ? lista.length + " item(ns) encontrado(s)" + (f && fc ? " na busca e no filtro" : (f ? " na busca" : " no filtro"))
      : (lista.length < it.length ? "exibindo os " + lista.length + " maiores de " + it.length : it.length + " itens");
  }

  /* ---------- Conferência Orçamentária (coluna na tabela + janelas: modules/curva-abc/conferencia.js) ---------- */
  function cvMsgSoAlteracoes(n) {
    return "<b>Esta planilha só tem os " + n + " serviços alterados pela fiscalização.</b> A conferência cruza o orçamento inteiro com o revisado: "
      + "sem os serviços inalterados, quase tudo apareceria como \"não localizado\" e os serviços repetidos teriam a quantidade somada pela metade. "
      + "Exporte do SUITE a planilha <b>completa</b> do replanilhamento (não a filtrada por alterações) e envie de novo.";
  }
  /* guarda o tipo da planilha enviada e prepara o aviso da tela; devolve o tipo */
  function cvClassificarPlanilha(aoa) {
    var tp = window.ConferenciaMotor && window.ConferenciaMotor.tipoPlanilha ? window.ConferenciaMotor.tipoPlanilha(aoa) : null;
    state.tipoPlanilha = tp ? tp.tipo : null;
    state.avisoPlanilha = state.tipoPlanilha === "alteracoes" ? cvMsgSoAlteracoes(tp.servicos) : "";
    return state.tipoPlanilha;
  }
  /* A Curva ABC só guarda os serviços com valor na coluna escolhida; a conferência precisa do
     orçamento aprovado inteiro (inclusive o que a fiscalização não alterou). Logo após o
     upload ele está em memória; numa versão salva, vem do .xlsx original no Storage. */
  async function cvObterAoaAprovado() {
    if (state.aoaAprovado) return state.aoaAprovado;
    var v = state.versaoCarregadaDb;
    if (!v || !v.arquivo_url) throw new Error("O arquivo original desta versão não está disponível. Envie a planilha do replanilhamento novamente.");
    await window.carregarBiblioteca("xlsx");
    var resp = await fetch(await window.urlAssinadaStorage(v.arquivo_url)); // bucket privado
    if (!resp.ok) throw new Error("Não consegui baixar o arquivo desta versão (HTTP " + resp.status + ").");
    var wb = XLSX.read(new Uint8Array(await resp.arrayBuffer()), { type: "array", cellDates: false });
    var aoa = cvNormalizarLayout(XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: true, defval: null, blankrows: false }));
    if (cvClassificarPlanilha(aoa) === "alteracoes") throw new Error(cvTextoSemHtml(state.avisoPlanilha));
    state.aoaAprovado = aoa;
    return state.aoaAprovado;
  }
  /* ---------- Comparação entre versões (janelas: modules/curva-abc/comparacao.js) ---------- */
  function cvCmpAtiva() { return !!(window.CvComparacao && window.CvComparacao.ativa()); }
  function cvCmpLimpar() { if (window.CvComparacao) window.CvComparacao.limpar(); }
  function cvCmpContexto() {
    return {
      versoes: state.versoesDoVinculo,
      versaoAtual: state.versaoCarregadaDb,
      itensAtuais: function () { return state.curva; },
      itensVisiveis: function () { return state.listaVisivel || state.curva; },
      podeEditar: function () { return cvPodeEscrever() && !state.somenteLeitura; },
      gravarStatus: cvGravarStatusItem,         /* (dbId, status) -> null | mensagem de erro */
      gravarComentario: cvGravarComentarioItem, /* (dbId, html)   -> null | mensagem de erro */
      aoAtualizar: function () { if (state.curva && state.curva.length) desenhaTabela(); }
    };
  }
  /* só com versão salva do processo em tela e alguma versão anterior a ela */

  /* filtro "Comparação" e botão "OK em lote" na barra da tabela (só com a comparação ligada) */
  function cvFiltroCmp() {
    var sel = $("cv-filtroCmp");
    return (sel && cvCmpAtiva() && sel.value) ? sel.value : "";
  }
  function cvAtualizarControlesCmp() {
    var sel = $("cv-filtroCmp"), btn = $("cv-btnOkLote"), ativa = cvCmpAtiva();
    if (sel) {
      sel.style.display = ativa ? "" : "none";
      if (ativa) {
        var atual = sel.value, ops = window.CvComparacao.opcoesFiltro();
        if (atual && !ops.some(function (o) { return o.v === atual; })) atual = "";
        sel.innerHTML = '<option value="">Comparação com ' + esc(window.CvComparacao.versaoBase()) + ': todos</option>'
          + ops.map(function (o) { return '<option value="' + o.v + '">' + esc(o.rot) + " (" + o.n + ")</option>"; }).join("");
        sel.value = atual;
      } else sel.value = "";
    }
    if (btn) {
      var n = ativa && cvPodeEscrever() && !state.somenteLeitura ? window.CvComparacao.candidatosOkLote().length : 0;
      btn.style.display = n ? "" : "none";
      var t = $("cv-btnOkLoteTxt"); if (t) t.textContent = "OK em lote (" + n + ")";
    }
  }
  /* marca como OK, de uma vez, os itens iguais aos da versão anterior que lá foram analisados como OK */
  async function cvOkEmLote() {
    if (!cvCmpAtiva() || !cvPodeEscrever() || state.somenteLeitura) return;
    var itens = window.CvComparacao.candidatosOkLote();
    if (!itens.length) return;
    var nA = itens.filter(function (x) { return x.classe === "A"; }).length, vb = esc(window.CvComparacao.versaoBase());
    var ok = await cvConfirmar("Marcar " + itens.length + " ite" + (itens.length > 1 ? "ns" : "m") + " como OK?",
      "São itens <b>sem nenhuma alteração</b> de quantidade ou valor em relação à " + vb + ", onde foram analisados como <b>OK</b>"
      + (nA ? " (" + nA + " da classe A)" : "") + ". Itens já analisados nesta versão não são alterados.",
      { confirmarTexto: "Sim, marcar como OK" });
    if (!ok) return;
    var btn = $("cv-btnOkLote"); if (btn) btn.disabled = true;
    var patch = {
      status_analise: "ok",
      analisado_por: sessionStorage.getItem("sop_user_name") || ((typeof getCurrentUserEmail === "function") ? getCurrentUserEmail() : "") || "Usuário",
      analisado_em: new Date().toISOString()
    };
    var feitos = 0, erroMsg = null;
    try {
      for (var i = 0; i < itens.length; i += 200) {
        var parte = itens.slice(i, i + 200);
        var r = await sbClient.from("curva_abc_itens").update(patch).in("id", parte.map(function (x) { return x.dbId; })).eq("status_analise", "pendente");
        if (r.error) { erroMsg = r.error.message; break; }
        parte.forEach(function (x) { x.statusAnalise = "ok"; });
        feitos += parte.length;
      }
    } catch (ex) { erroMsg = "Verifique sua conexão com a internet e tente novamente."; }
    if (btn) btn.disabled = false;
    desenhaTabela();
    if (typeof carregarCurvaAbcResumo === "function" && state.processoVinculado) carregarCurvaAbcResumo(state.processoVinculado.processo, state.processoVinculado.id);
    if (erroMsg) cvAlerta("Erro ao marcar em lote", (feitos ? feitos + " item(ns) foram marcados antes do erro. " : "") + esc(erroMsg));
    else if (typeof registrarAtividade === "function" && state.processoVinculado) {
      registrarAtividade("PROCESSO", "marcou " + feitos + " item(ns) da Curva ABC como OK em lote (sem alteração desde a " + window.CvComparacao.versaoBase() + ")", state.processoVinculado.processo);
    }
  }

  function cvConfAtiva() { return !!(window.CvConferencia && window.CvConferencia.ativa()); }
  function cvConfLimpar() { if (window.CvConferencia) window.CvConferencia.limpar(); }
  function cvAbrirConferencia() {
    if (!window.CvConferencia) { cvAlerta("Conferência indisponível", "O módulo da conferência não carregou. Recarregue a página.", "info"); return; }
    if (state.tipoPlanilha === "alteracoes") { cvAlerta("Planilha incompleta para a conferência", state.avisoPlanilha, "info"); return; }
    window.CvConferencia.abrir({
      processo: state.processoVinculado,
      podeEscrever: cvPodeEscrever(),
      textoReferencia: state.fileName + " " + (state.processoVinculado ? state.processoVinculado.descricao : ""),
      itensCurva: function () { return state.curva; },
      obterAoaAprovado: cvObterAoaAprovado,
      aoAtualizar: function () { if (state.curva && state.curva.length) desenhaTabela(); }
    });
  }

  /* ---------- exportações ---------- */
  function matriz() {
    var recorte = state.curva.slice(0, state.limite);
    var m = [["Curva ABC — " + state.colNome],
    ["Arquivo", state.fileName],
    ["Critério", "A " + state.fA + "% / B " + state.fB + "% / C " + state.fC + "% (cortes no acumulado: " + state.cA + "% e " + state.cB + "%)"],
    ["Total", state.total],
    ["Itens exibidos", recorte.length + " de " + state.curva.length],
    ["Gerado em", new Date().toLocaleString("pt-BR")],
    [],
    ["#", "Conta", "Comp.", "Descrição", "UN", "Qtd.", "Acresc.", "Supr.", "Replan.", "PU", "V. Acresc.", "V. Supr.", "V. Replan.", "%", "% Acum.", "Classe"]];
    recorte.forEach(function (x) {
      m.push([x.pos, x.conta, x.comp, x.desc, x.un,
      isFinite(x.qtdBase) ? x.qtdBase : null, isFinite(x.acrescQ) ? x.acrescQ : null,
      isFinite(x.suprQ) ? x.suprQ : null, isFinite(x.replanQ) ? x.replanQ : null, isFinite(x.pu) ? x.pu : null,
      isFinite(x.vAcresc) ? x.vAcresc : null, isFinite(x.vSupr) ? x.vSupr : null, isFinite(x.vReplan) ? x.vReplan : null,
      +(x.pctInd / 100).toFixed(6), +(x.pctAcum / 100).toFixed(6), x.classe]);
    });
    return m;
  }
  function baixarXlsx() {
    window.carregarBiblioteca("xlsx").then(gerarXlsx, function () {
      cvAlerta("Biblioteca indisponível", "Não foi possível carregar a biblioteca de exportação. Verifique a conexão e tente novamente.", "info");
    });
  }
  function gerarXlsx() {
    var ws = XLSX.utils.aoa_to_sheet(matriz());
    ws["!cols"] = [{ wch: 5 }, { wch: 12 }, { wch: 10 }, { wch: 70 }, { wch: 6 }, { wch: 12 }, { wch: 12 }, { wch: 12 }, { wch: 12 }, { wch: 12 }, { wch: 14 }, { wch: 14 }, { wch: 14 }, { wch: 9 }, { wch: 10 }, { wch: 7 }];
    var ref = XLSX.utils.decode_range(ws["!ref"]);
    for (var r = 8; r <= ref.e.r; r++) {
      ["F", "G", "H", "I", "J", "K", "L", "M", "N", "O"].forEach(function (c) {
        var cell = ws[c + (r + 1)]; if (!cell || cell.t !== "n") return;
        cell.z = (c === "N" || c === "O") ? "0.00%" : "#,##0.00";
      });
    }
    var wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Curva ABC");
    XLSX.writeFile(wb, "curva-abc-" + norm(state.colNome).replace(/\s+/g, "-") + ".xlsx");
  }
  /* ---------- vínculo com um processo (Gerenciar Processo) ---------- */
  function cvPodeEscrever() {
    return (typeof getCurrentUserRole === "function")
      && (getCurrentUserRole() === "admin" || getCurrentUserRole() === "gerente");
  }

  function popularDatalistProcessos() {
    var dl = $("cv-listaProcessos");
    if (!dl) return;
    var lista = window.allData || [];
    dl.innerHTML = lista.map(function (r) {
      return '<option value="' + esc(r.processo) + '">' + esc(r.descricao || "") + '</option>';
    }).join("");
  }

  function resolverProcesso(processoStrDigitado) {
    var alvo = norm(processoStrDigitado);
    if (!alvo) return null;
    var lista = window.allData || [];
    for (var i = 0; i < lista.length; i++) {
      if (norm(lista[i].processo) === alvo) return lista[i];
    }
    return null;
  }

  function atualizarVinculoUI() {
    var caixa = $("cv-vinculo");
    var elStatus = $("cv-vinc-status");
    var formVinc = $("cv-vinc-form");
    var btnVinc = $("cv-btnVincular");
    var btnDesv = $("cv-btnDesvincular");
    /* só o analista (admin/gerente — mesmo papel que já grava status/comentário
       e salva versões) pode vincular/desvincular uma Curva ABC de um processo;
       os demais só veem o vínculo quando chegam via Gerenciar Processo, sem
       controles pra criar ou desfazer esse vínculo por conta própria. */
    var podeVincular = cvPodeEscrever();
    if (state.processoVinculado) {
      if (elStatus) {
        elStatus.textContent = "PROCESSO NUP " + state.processoVinculado.processo
          + (state.processoVinculado.descricao ? " - " + state.processoVinculado.descricao : "");
        elStatus.classList.add("on");
      }
      if (formVinc) formVinc.style.display = "none";
      if (btnVinc) btnVinc.style.display = "none";
      if (btnDesv) btnDesv.style.display = podeVincular ? "" : "none";
    } else {
      if (elStatus) { elStatus.textContent = ""; elStatus.classList.remove("on"); }
      if (formVinc) formVinc.style.display = podeVincular ? "" : "none";
      if (btnVinc) btnVinc.style.display = podeVincular ? "" : "none";
      if (btnDesv) btnDesv.style.display = "none";
      var input = $("cv-vincProcesso");
      if (input) input.value = "";
    }
    /* sem vínculo ativo e sem permissão pra criar um: não há nada útil pra
       mostrar nessa barra, então some com ela por completo */
    if (caixa) caixa.style.display = (podeVincular || state.processoVinculado) ? "" : "none";
    atualizarBotaoSalvar();
  }

  function atualizarBotaoSalvar() {
    var btn = $("cv-btnSalvarAnalise");
    if (!btn) return;
    var mostrar = !!(state.processoVinculado && !state.versaoCarregadaDb && state.curva && state.curva.length && cvPodeEscrever());
    btn.style.display = mostrar ? "" : "none";
  }

  async function carregarVersaoDb(versaoRegistro, somenteLeitura) {
    limpaErro();
    var { data: itensDb, error } = await lerTodasAsLinhas(function () {
      return sbClient
        .from("curva_abc_itens")
        .select("*", { count: "exact" })
        .eq("versao_id", versaoRegistro.id)
        .order("posicao", { ascending: true })
        .order("id", { ascending: true });
    });
    if (error) { erro("Erro ao carregar itens da Curva ABC: " + esc(error.message)); return; }

    var itens = (itensDb || []).map(function (x) {
      return {
        conta: x.conta || "", comp: x.comp || "", desc: x.descricao || "", un: x.unidade || "",
        qtdBase: x.qtd_base != null ? Number(x.qtd_base) : NaN,
        acrescQ: x.acresc != null ? Number(x.acresc) : NaN,
        suprQ: x.suprimido != null ? Number(x.suprimido) : NaN,
        replanQ: x.replan != null ? Number(x.replan) : NaN,
        vAcresc: x.v_acresc != null ? Number(x.v_acresc) : NaN,
        vSupr: x.v_suprim != null ? Number(x.v_suprim) : NaN,
        vReplan: x.v_replan != null ? Number(x.v_replan) : NaN,
        pu: x.pu != null ? Number(x.pu) : NaN,
        valor: Number(x.valor) || 0, ord: Math.abs(Number(x.valor) || 0),
        pos: x.posicao, pctInd: Number(x.pct_individual) || 0, pctAcum: Number(x.pct_acumulado) || 0,
        classe: x.classe, dbId: x.id, statusAnalise: x.status_analise, comentario: x.comentario
      };
    });
    itens.forEach(function (it) { if (!isFinite(it.pu)) it.pu = cvPuImplicito(it); });

    state.cols = []; state.dados = []; state.arquivoOriginal = null; state.aoaAprovado = null;
    state.tipoPlanilha = null; state.avisoPlanilha = "";
    cvConfLimpar();
    cvCmpLimpar(); /* outra versão em tela: a comparação anterior não vale mais */
    state.curva = itens;
    state.total = Number(versaoRegistro.total_valor) || itens.reduce(function (s, x) { return s + x.ord; }, 0);
    state.fA = Number(versaoRegistro.criterio_a) || 80;
    state.fB = Number(versaoRegistro.criterio_b) || 15;
    state.fC = (versaoRegistro.criterio_c != null) ? Number(versaoRegistro.criterio_c) : (100 - state.fA - state.fB);
    state.cA = state.fA; state.cB = state.fA + state.fB;
    state.colNome = versaoRegistro.coluna_valor || "—";
    state.fileName = versaoRegistro.arquivo_nome || ("Versão " + versaoRegistro.versao);
    state.limite = itens.length;
    state.versaoCarregadaDb = versaoRegistro;
    state.somenteLeitura = somenteLeitura;

    var sel = $("cv-selCol"); sel.innerHTML = "";
    var o = document.createElement("option"); o.textContent = state.colNome; sel.appendChild(o);

    $("cv-drop").style.display = "none";
    $("cv-params").style.display = "";

    render();
    /* havendo versão anterior, já liga a comparação: cada serviço ganha o botão que
       compara as quantidades (não bloqueia a abertura da versão) */
    if (window.CvComparacao && state.processoVinculado) window.CvComparacao.preparar(cvCmpContexto());
  }

  async function vincularProcesso(processoStrDigitado) {
    limpaErro();
    if (!cvPodeEscrever()) { cvAlerta("Sem permissão", "Só o analista (perfil admin/gerente) pode vincular uma Curva ABC a um processo.", "warning"); return; }
    var proc = resolverProcesso(processoStrDigitado);
    if (!proc) { erro("Processo não encontrado. Confira o número digitado."); return; }
    await carregarCurvaAbcDoProcesso(proc.id, proc.processo, null, proc.descricao);
  }

  function resetVisualizacao() {
    state.curva = []; state.total = 0; state.cols = []; state.dados = [];
    state.arquivoOriginal = null; state.aoaAprovado = null; state.fileName = ""; state.limite = 0;
    state.tipoPlanilha = null; state.avisoPlanilha = "";
    ["cv-kpis", "cv-chartbox", "cv-tablebox"].forEach(function (id) {
      var e = $(id); if (e) e.classList.remove("on");
    });
    $("cv-btnConf").style.display = "none";
    cvConfLimpar();
    cvCmpLimpar();
    $("cv-tbody").innerHTML = "";
    $("cv-chart").innerHTML = "";
    var busca = $("cv-busca"); if (busca) busca.value = "";
    $("cv-params").style.display = "none";
    $("cv-drop").style.display = "";
    $("cv-file").value = "";
    limpaErro();
  }

  async function desvincularProcesso() {
    if (!state.processoVinculado) return;
    if (!cvPodeEscrever()) { cvAlerta("Sem permissão", "Só o analista (perfil admin/gerente) pode remover o vínculo de uma Curva ABC com um processo.", "warning"); return; }
    var proc = state.processoVinculado;

    /* só existe algo a desfazer no banco se já havia versão(ões) salva(s) para este
       processo; sem isso, "desvincular" é só fechar a visualização em memória */
    if (state.versaoMaisRecenteDoVinculo) {
      var ok = await cvConfirmar(
        "Remover vínculo com o processo?",
        "Isso remove definitivamente o vínculo da Curva ABC com o processo Nº <b>" + esc(proc.processo) + "</b>. "
        + "Os dados de todas as versões continuam no sistema, mas deixam de aparecer nesse processo.",
        { perigo: true, confirmarTexto: "Sim, remover vínculo" }
      );
      if (!ok) return;

      var btnDesv = $("cv-btnDesvincular");
      var textoOriginal = btnDesv ? btnDesv.innerHTML : "";
      if (btnDesv) { btnDesv.disabled = true; btnDesv.innerHTML = "REMOVENDO..."; }

      /* zera processo_id em TODAS as versões deste processo — não só na que está
         em tela — senão a versão anterior viraria a "mais recente" e o vínculo
         reapareceria na próxima vez que o processo fosse aberto. */
      var { error } = await sbClient.from("curva_abc_versoes").update({ processo_id: null }).eq("processo_id", String(proc.id));

      if (btnDesv) { btnDesv.disabled = false; btnDesv.innerHTML = textoOriginal; }
      if (error) { cvAlerta("Erro ao remover vínculo", esc(error.message)); return; }

      if (typeof registrarAtividade === "function") {
        registrarAtividade("PROCESSO", "removeu o vínculo da Curva ABC com o processo Nº " + proc.processo, proc.processo);
      }
    }

    limparVinculoLocal();

    /* se o card de Gerenciar Processo ainda estiver na página (modal fechado, não destruído) */
    if (typeof carregarCurvaAbcResumo === "function") carregarCurvaAbcResumo(proc.processo, proc.id);
  }

  /* limpa só o lado do navegador (vínculo em memória + tela) — não mexe no banco.
     Usada tanto pelo "Desvincular" (depois de já ter tratado o banco, se preciso)
     quanto ao sair da aba, pra não deixar a curva de uma pessoa "vazar" pra próxima
     vez que a aba for aberta. */
  function limparVinculoLocal() {
    state.processoVinculado = null;
    state.versaoCarregadaDb = null;
    state.versaoMaisRecenteDoVinculo = null;
    state.versoesDoVinculo = [];
    state.somenteLeitura = false;
    if (window.CvComparacao) window.CvComparacao.esquecer();
    pane.classList.remove("tem-vinculo");
    atualizarVinculoUI();
    resetVisualizacao();
  }

  async function carregarCurvaAbcDoProcesso(processoId, processoStr, versaoId, descricao, forcarNova) {
    limpaErro();
    /* outro processo: a comparação (e o cache de versões de base) do anterior não vale aqui */
    if (window.CvComparacao && (!state.processoVinculado || String(state.processoVinculado.id) !== String(processoId))) window.CvComparacao.esquecer();
    state.processoVinculado = { id: processoId, processo: processoStr, descricao: descricao || "" };
    pane.classList.add("tem-vinculo");
    atualizarVinculoUI();

    var { data, error } = await sbClient
      .from("curva_abc_versoes")
      .select("*")
      .eq("processo_id", String(processoId))
      .order("versao", { ascending: false });
    if (error) { erro("Erro ao consultar Curva ABC do processo: " + esc(error.message)); return; }

    state.versaoMaisRecenteDoVinculo = (data && data.length) ? data[0] : null;
    state.versoesDoVinculo = data || [];

    if (forcarNova || !data || !data.length) {
      /* nenhuma versão salva ainda (ou o analista pediu explicitamente uma nova
         análise, botão "Nova Curva ABC" em Gerenciar Processo): limpa qualquer
         curva anterior em tela e fica na dropzone, já vinculado a este processo,
         pronta pra um upload novo — sem mexer nas versões já existentes. */
      resetVisualizacao();
      atualizarBotaoSalvar();
      return;
    }

    var alvo = versaoId ? data.find(function (v) { return v.id === versaoId; }) : data[0];
    if (!alvo) alvo = data[0];
    var ehAtual = (alvo.id === data[0].id);
    await carregarVersaoDb(alvo, !cvPodeEscrever() || !ehAtual);
  }

  async function salvarComoNovaVersaoDoProcesso() {
    if (!state.processoVinculado || !cvPodeEscrever()) return;
    if (!state.curva || !state.curva.length) return;

    if (state.versaoMaisRecenteDoVinculo) {
      var ok = await cvConfirmar(
        "Salvar como nova versão?",
        "Uma nova versão vai virar a versão corrente da Curva ABC deste processo. A versão anterior continuará disponível no histórico, somente leitura.",
        { confirmarTexto: "Sim, salvar nova versão" }
      );
      if (!ok) return;
    }

    var btn = $("cv-btnSalvarAnalise");
    var textoOriginal = btn.innerHTML;
    btn.disabled = true;
    btn.innerHTML = "Salvando...";

    try {
      var proximaVersao = (state.versaoMaisRecenteDoVinculo ? state.versaoMaisRecenteDoVinculo.versao : 0) + 1;

      var arquivoUrl = null, arquivoPath = null, arquivoNome = null;
      if (state.arquivoOriginal) {
        arquivoNome = state.arquivoOriginal.name;
        var nomeLimpo = sanitizarNomeArquivo(arquivoNome);
        arquivoPath = "curva_abc/" + state.processoVinculado.id + "/v" + proximaVersao + "_" + Date.now() + "_" + nomeLimpo;
        // cacheControl de 1 ano: caminho com versão + timestamp, nunca reescrito (mesmo
        // raciocínio de modules/orcamentos/orcamentos.js, achado 2026-09-17).
        var up = await sbClient.storage.from("orcamentos").upload(arquivoPath, state.arquivoOriginal, {
          cacheControl: '31536000',
          upsert: false
        });
        if (up.error) throw up.error;
        var pub = sbClient.storage.from("orcamentos").getPublicUrl(arquivoPath);
        arquivoUrl = pub.data.publicUrl;
      }

      var versaoPayload = {
        processo_id: String(state.processoVinculado.id),
        processo_nup: state.processoVinculado.processo,
        versao: proximaVersao,
        arquivo_nome: arquivoNome,
        arquivo_path: arquivoPath,
        arquivo_url: arquivoUrl,
        coluna_valor: state.colNome,
        criterio_a: state.fA,
        criterio_b: state.fB,
        criterio_c: state.fC,
        total_valor: state.total,
        total_itens: state.curva.length,
        autor_nome: sessionStorage.getItem("sop_user_name") || "Usuário Desconhecido",
        autor_email: (typeof getCurrentUserEmail === "function") ? getCurrentUserEmail() : ""
      };

      var insVersao = await sbClient.from("curva_abc_versoes").insert([versaoPayload]).select().single();
      if (insVersao.error) throw insVersao.error;
      var versaoId = insVersao.data.id;

      var itensPayload = state.curva.map(function (x) {
        return {
          versao_id: versaoId,
          posicao: x.pos,
          conta: x.conta,
          comp: x.comp,
          descricao: x.desc,
          unidade: x.un,
          qtd_base: isFinite(x.qtdBase) ? x.qtdBase : null,
          acresc: isFinite(x.acrescQ) ? x.acrescQ : null,
          suprimido: isFinite(x.suprQ) ? x.suprQ : null,
          replan: isFinite(x.replanQ) ? x.replanQ : null,
          v_acresc: isFinite(x.vAcresc) ? x.vAcresc : null,
          v_suprim: isFinite(x.vSupr) ? x.vSupr : null,
          v_replan: isFinite(x.vReplan) ? x.vReplan : null,
          pu: isFinite(x.pu) ? x.pu : null,
          valor: x.valor,
          pct_individual: x.pctInd,
          pct_acumulado: x.pctAcum,
          classe: x.classe,
          status_analise: "pendente"
        };
      });

      // Sem .select(): a linha 850 (carregarVersaoDb) já recarrega os itens da versão
      // logo em seguida — o retorno do insert nunca foi lido (egress, 18/09/2026).
      var insItens = await sbClient.from("curva_abc_itens").insert(itensPayload);
      /* banco ainda sem a coluna pu (sql/add_pu_curva_abc_itens.sql não rodado): salva sem ela;
         ao reabrir, o PU é recalculado pelo valor ÷ quantidade */
      if (insItens.error && /\bpu\b/.test(insItens.error.message || "")) {
        console.warn("curva_abc_itens sem a coluna pu; salvando sem o PU.", insItens.error);
        itensPayload.forEach(function (x) { delete x.pu; });
        insItens = await sbClient.from("curva_abc_itens").insert(itensPayload);
      }
      if (insItens.error) throw insItens.error;

      if (typeof registrarAtividade === "function") {
        registrarAtividade("PROCESSO", "importou uma nova versão da Curva ABC do processo Nº " + state.processoVinculado.processo, state.processoVinculado.processo);
      }

      state.versaoMaisRecenteDoVinculo = insVersao.data;
      state.versoesDoVinculo = [insVersao.data].concat(state.versoesDoVinculo || []);
      await carregarVersaoDb(insVersao.data, false);
      if (typeof carregarCurvaAbcResumo === "function") {
        carregarCurvaAbcResumo(state.processoVinculado.processo, state.processoVinculado.id);
      }
    } catch (err) {
      console.error("Erro ao salvar Curva ABC do processo:", err);
      erro("Erro ao salvar: " + esc(err.message || err));
    } finally {
      btn.disabled = false;
      btn.innerHTML = textoOriginal;
    }
  }

  function cvEncontrarItemPorDbId(dbId) {
    return (state.curva || []).find(function (x) { return x.dbId === dbId; });
  }

  function cvRotuloStatus(s) {
    return s === "ok" ? "OK" : (s === "inconsistencia" ? "Inconsistência" : "Pendente");
  }

  async function cvSetStatusItem(dbId, status) {
    if (!cvPodeEscrever() || state.somenteLeitura) return;
    var item = cvEncontrarItemPorDbId(dbId);
    if (!item) return;

    /* já tem um status marcado: clicar de novo no mesmo botão desmarca (volta
       pra pendente), clicar no outro botão troca — nos dois casos confirma
       antes, pra não perder a marcação por um clique sem querer. */
    var novoStatus = status;
    var atual = item.statusAnalise;
    if (atual && atual !== "pendente") {
      var desmarcando = (atual === status);
      var pergunta = desmarcando
        ? "Este item está marcado como <b>" + cvRotuloStatus(atual) + "</b>. Deseja desmarcar e voltar para pendente?"
        : "Este item está marcado como <b>" + cvRotuloStatus(atual) + "</b>. Deseja alterar para <b>" + cvRotuloStatus(status) + "</b>?";
      var ok = await cvConfirmar(desmarcando ? "Desmarcar item?" : "Alterar status do item?", pergunta, {
        perigo: desmarcando,
        confirmarTexto: desmarcando ? "Sim, desmarcar" : "Sim, alterar"
      });
      if (!ok) return;
      if (desmarcando) novoStatus = "pendente";
    }

    var msg = await cvGravarStatusItem(dbId, novoStatus);
    if (msg) cvAlerta("Erro ao salvar", esc(msg));
  }

  /* grava o status de um item (sem perguntas); devolve null ou a mensagem de erro.
     Usada pela tabela e pela janela da comparação de versões. */
  async function cvGravarStatusItem(dbId, novoStatus) {
    if (!cvPodeEscrever() || state.somenteLeitura) return "Sem permissão para alterar esta versão.";
    var item = cvEncontrarItemPorDbId(dbId);
    if (!item) return "Item não encontrado.";
    var patch = {
      status_analise: novoStatus,
      analisado_por: sessionStorage.getItem("sop_user_name") || ((typeof getCurrentUserEmail === "function") ? getCurrentUserEmail() : "") || "Usuário",
      analisado_em: new Date().toISOString()
    };
    try {
      var { error } = await sbClient.from("curva_abc_itens").update(patch).eq("id", dbId);
      if (error) return error.message;
    } catch (ex) { return "Verifique sua conexão com a internet e tente novamente."; }
    item.statusAnalise = novoStatus;
    desenhaTabela();
    if (typeof carregarCurvaAbcResumo === "function" && state.processoVinculado) {
      carregarCurvaAbcResumo(state.processoVinculado.processo, state.processoVinculado.id);
    }
    return null;
  }

  /* grava o comentário de um item (sem alertas); devolve null ou a mensagem de erro */
  async function cvGravarComentarioItem(dbId, valorHtml) {
    if (!cvPodeEscrever() || state.somenteLeitura) return "Sem permissão para alterar esta versão.";
    var item = cvEncontrarItemPorDbId(dbId);
    if (!item) return "Item não encontrado.";
    var novo = cvTextoSemHtml(valorHtml || "").trim() ? sanitizeRichHTML(valorHtml.trim()) : null;
    if (item.comentario === novo) return null;
    try {
      var { error } = await sbClient.from("curva_abc_itens").update({ comentario: novo }).eq("id", dbId);
      if (error) return error.message;
    } catch (ex) { return "Verifique sua conexão com a internet e tente novamente."; }
    item.comentario = novo;
    desenhaTabela();
    return null;
  }

  async function cvSalvarComentarioItem(dbId, valorHtml) {
    if (!cvPodeEscrever() || state.somenteLeitura) return true;
    var item = cvEncontrarItemPorDbId(dbId);
    if (!item) return true;
    var novo = cvTextoSemHtml(valorHtml).trim() ? sanitizeRichHTML(valorHtml.trim()) : null;
    if (item.comentario === novo) return true;
    /* falha de rede (sem internet, timeout etc.) pode fazer o próprio await
       lançar uma exceção em vez de devolver {error} — sem o try/catch isso ficava
       como uma promise rejeitada sem tratamento: o botão "Salvar" nunca reagia
       de volta e o modal parecia travado, sem fechar e sem avisar nada ao usuário */
    try {
      var { error } = await sbClient.from("curva_abc_itens").update({ comentario: novo }).eq("id", dbId);
      if (error) { cvAlerta("Erro ao salvar comentário", esc(error.message)); return false; }
    } catch (ex) {
      cvAlerta("Erro ao salvar comentário", "Verifique sua conexão com a internet e tente novamente.");
      return false;
    }
    item.comentario = novo;
    return true;
  }

  /* ---------- eventos ---------- */
  var drop = $("cv-drop"), input = $("cv-file");
  drop.addEventListener("click", function () { input.click(); });
  drop.addEventListener("keydown", function (e) { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); input.click(); } });
  ["dragenter", "dragover"].forEach(function (ev) {
    drop.addEventListener(ev, function (e) { e.preventDefault(); drop.classList.add("over"); });
  });
  ["dragleave", "drop"].forEach(function (ev) {
    drop.addEventListener(ev, function (e) { e.preventDefault(); drop.classList.remove("over"); });
  });
  drop.addEventListener("drop", function (e) { if (e.dataTransfer.files[0]) lerArquivo(e.dataTransfer.files[0]); });
  /* previne que soltar o arquivo fora da zona (mas dentro da aba) faça o navegador abrir o arquivo */
  pane.addEventListener("dragover", function (e) { e.preventDefault(); });
  pane.addEventListener("drop", function (e) { e.preventDefault(); if (e.dataTransfer.files[0]) lerArquivo(e.dataTransfer.files[0]); });
  input.addEventListener("change", function () { if (input.files[0]) lerArquivo(input.files[0]); });

  var btnNovo = document.createElement("button");
  btnNovo.className = "cv-ghost"; btnNovo.type = "button"; btnNovo.textContent = "Trocar arquivo";
  btnNovo.addEventListener("click", function () { input.value = ""; input.click(); });
  pane.querySelector(".cv-params").insertBefore(btnNovo, $("cv-btnXlsx"));

  $("cv-selCol").addEventListener("change", calcular);
  $("cv-selBorda").addEventListener("change", calcular);
  $("cv-selCri").addEventListener("change", function () {
    $("cv-ctlCustom").style.display = $("cv-selCri").value === "custom" ? "" : "none";
    calcular();
  });
  $("cv-cutA").addEventListener("change", calcular);
  $("cv-cutB").addEventListener("change", calcular);
  $("cv-busca").addEventListener("input", cvDebounce(desenhaTabela, 200));
  $("cv-selQtd").addEventListener("change", function () {
    $("cv-ctlQtd").style.display = $("cv-selQtd").value === "custom" ? "" : "none";
    calcular();
  });
  $("cv-qtdCustom").addEventListener("change", calcular);
  $("cv-qtdCustom").addEventListener("input", calcular);
  $("cv-btnConf").addEventListener("click", cvAbrirConferencia);
  if ($("cv-filtroCmp")) $("cv-filtroCmp").addEventListener("change", desenhaTabela);
  if ($("cv-btnOkLote")) $("cv-btnOkLote").addEventListener("click", cvOkEmLote);
  $("cv-tbody").addEventListener("click", function (e) {
    var b = e.target.closest("[data-conf-conta]");
    if (b && window.CvConferencia) window.CvConferencia.detalhe(b.getAttribute("data-conf-conta"));
    var c = e.target.closest("[data-cmp-id]");
    if (c && window.CvComparacao) window.CvComparacao.detalhe(Number(c.getAttribute("data-cmp-id")));
  });
  $("cv-btnXlsx").addEventListener("click", baixarXlsx);
  $("cv-btnPrint").addEventListener("click", function () { window.print(); });

  /* ---------- eventos: vínculo com processo e análise item a item ---------- */
  var vincInput = $("cv-vincProcesso");
  if (vincInput) {
    vincInput.addEventListener("focus", popularDatalistProcessos);
    vincInput.addEventListener("keydown", function (e) {
      if (e.key === "Enter") { e.preventDefault(); vincularProcesso(vincInput.value); }
    });
  }
  var btnVincular = $("cv-btnVincular");
  if (btnVincular) btnVincular.addEventListener("click", function () { vincularProcesso(vincInput ? vincInput.value : ""); });
  var btnDesvincular = $("cv-btnDesvincular");
  if (btnDesvincular) btnDesvincular.addEventListener("click", desvincularProcesso);
  var btnSalvarAnalise = $("cv-btnSalvarAnalise");
  if (btnSalvarAnalise) btnSalvarAnalise.addEventListener("click", salvarComoNovaVersaoDoProcesso);

  /* ao sair da aba (trocar de aba/painel), limpa a tela — nada de planilha ou
     vínculo "sobrevive" de uma visita pra outra; quem quiser continuar depois
     precisa vincular/reabrir de novo. Não mexe no banco, só na tela. */
  var tabBtnCurvaAbc = document.querySelector('#dashboardTabs [data-bs-target="#pane-curva-abc"]');
  if (tabBtnCurvaAbc) {
    tabBtnCurvaAbc.addEventListener("hidden.bs.tab", function () {
      limparVinculoLocal();
    });
  }

  var tbody = $("cv-tbody");
  tbody.addEventListener("click", function (e) {
    var btnStatus = e.target.closest("button[data-db-id]");
    if (btnStatus && !btnStatus.disabled) {
      cvSetStatusItem(parseInt(btnStatus.getAttribute("data-db-id"), 10), btnStatus.getAttribute("data-status"));
      return;
    }
    var btnComentario = e.target.closest("button[data-comentario-id]");
    if (btnComentario) cvAbrirComentario(parseInt(btnComentario.getAttribute("data-comentario-id"), 10));
  });

  /* ---------- modal de comentário do item (editor rico: negrito/itálico/alinhamento/tamanho) ---------- */
  function cvAtualizarToolbarComentario(editavel) {
    var tb = $("cv-coment-toolbar");
    if (tb) tb.style.display = editavel ? "" : "none";
    var regua = $("cv-coment-ruler");
    if (regua) regua.classList.toggle("on", editavel);
    if (editavel) setTimeout(cvConstruirReguaTicks, 0);
  }

  function cvAbrirComentario(dbId) {
    var item = cvEncontrarItemPorDbId(dbId);
    if (!item) return;
    var podeEditar = cvPodeEscrever() && !state.somenteLeitura;
    $("cv-coment-db-id").value = dbId;
    $("cv-coment-item-desc").textContent = (item.conta ? item.conta + " — " : "") + item.desc;
    var ed = $("cv-coment-texto");
    ed.innerHTML = sanitizeRichHTML(item.comentario || "");
    ed.contentEditable = "false"; /* sempre abre em modo leitura; só edita depois de clicar em "Editar" */
    cvDesarmarPincel();
    cvAtualizarToolbarComentario(false);
    $("cv-ruler-firstline").style.left = "0px";
    $("cv-ruler-leftindent").style.left = "0px";
    $("cv-coment-btnEditar").style.display = podeEditar ? "" : "none";
    $("cv-coment-btnSalvar").style.display = "none";
    var modalEl = $("modalCvComentario");
    bootstrap.Modal.getOrCreateInstance(modalEl).show();
  }

  /* cola qualquer coisa (Word, Excel, e-mail, outro site) sempre como texto puro,
     nunca com a formatação de origem — sem isso, colar um trecho de outro lugar
     trazia a fonte/tamanho/cor de lá junto, quebrando o padrão Montserrat/11/1,5/
     justificado exigido pro comentário (o texto colado herda o estilo do parágrafo
     onde caiu, igual quando é digitado na mão). */
  var edComentario = $("cv-coment-texto");
  if (edComentario) {
    edComentario.addEventListener("paste", function (e) {
      e.preventDefault();
      var texto = (e.clipboardData || window.clipboardData).getData("text/plain");
      document.execCommand("insertText", false, texto);
    });
  }

  var btnEditarComentario = $("cv-coment-btnEditar");
  if (btnEditarComentario) {
    btnEditarComentario.addEventListener("click", function () {
      var ed = $("cv-coment-texto");
      ed.contentEditable = "true";
      ed.focus();
      /* sem isso, o Enter dentro do contenteditable cria <div> (Chrome) em vez de
         <p> — força o navegador a tratar cada Enter como um novo parágrafo de
         verdade, no padrão exigido pro relatório. */
      try { document.execCommand("defaultParagraphSeparator", false, "p"); } catch (ex) { /* comando indisponível neste navegador */ }
      cvAtualizarToolbarComentario(true);
      btnEditarComentario.style.display = "none";
      $("cv-coment-btnSalvar").style.display = "";
    });
  }

  var btnSalvarComentario = $("cv-coment-btnSalvar");
  if (btnSalvarComentario) {
    btnSalvarComentario.addEventListener("click", async function () {
      /* evita duplo envio: clicar de novo enquanto o salvamento anterior ainda
         está em andamento (rede lenta) parecia "travar" o botão sem dar retorno */
      if (btnSalvarComentario.disabled) return;
      var dbId = parseInt($("cv-coment-db-id").value, 10);
      btnSalvarComentario.disabled = true;
      var ok = await cvSalvarComentarioItem(dbId, $("cv-coment-texto").innerHTML);
      btnSalvarComentario.disabled = false;
      /* falhou (erro já mostrado dentro de cvSalvarComentarioItem): mantém o modal
         aberto com o texto digitado em vez de fechar e perder o que foi escrito */
      if (!ok) return;
      desenhaTabela();
      bootstrap.Modal.getOrCreateInstance($("modalCvComentario")).hide();
    });
  }

  /* barra de ferramentas do editor: usa o clássico document.execCommand — evita
     depender de biblioteca externa de WYSIWYG só para negrito/itálico/alinhamento. */
  var comentToolbar = $("cv-coment-toolbar");
  if (comentToolbar) {
    /* mousedown (não click) + preventDefault: impede que o foco saia do editor
       antes do comando rodar, senão a seleção de texto se perde */
    comentToolbar.addEventListener("mousedown", function (e) {
      if (e.target.closest("button[data-cmd]")) e.preventDefault();
    });
    var mapaAlinhamento = { justifyLeft: "left", justifyCenter: "center", justifyFull: "justify", justifyRight: "right" };
    comentToolbar.addEventListener("click", function (e) {
      var btn = e.target.closest("button[data-cmd]");
      if (!btn) return;
      var cmd = btn.getAttribute("data-cmd");
      if (cmd === "pincel") { cvCliquePincel(); return; }
      /* sem o try/catch, um execCommand não suportado lançava exceção e pulava o
         focus() logo abaixo — o cursor "sumia" do editor e o próximo clique num
         botão parecia não fazer nada (o comando corria sem seleção nenhuma) */
      try {
        if (mapaAlinhamento[cmd]) cvAplicarAlinhamento(mapaAlinhamento[cmd]);
        else document.execCommand(cmd, false, null);
      } catch (ex) { /* comando indisponível neste navegador: ignora e mantém o foco */ }
      $("cv-coment-texto").focus();
    });
    var btnPincel = $("cv-coment-btnPincel");
    if (btnPincel) {
      btnPincel.addEventListener("dblclick", function (e) {
        e.preventDefault();
        if (cvPincelTimer) { clearTimeout(cvPincelTimer); cvPincelTimer = null; }
        cvAcionarPincel(true);
      });
    }
  }

  /* execCommand("justifyX") é inconsistente em contenteditable simples (texto sem
     parágrafo próprio às vezes não visualiza a mudança) — em vez disso, acha (ou
     cria) o bloco que contém a seleção e aplica o estilo direto nele, garantindo
     que o resultado fique dentro do innerHTML salvo (o próprio editor não é
     persistido, só o conteúdo dele). Usado tanto pelo alinhamento quanto pela régua.
     Antes, quando a seleção não tinha um bloco próprio, o código juntava TODO o
     conteúdo do editor num único wrapper "na mão" (moveAllChildren) — isso perdia
     o cursor/seleção no meio da formatação (parecia que o editor tinha travado) e
     ainda misturava parágrafos diferentes num só bloco. Usar o
     execCommand("formatBlock") nativo resolve os dois problemas: o próprio
     navegador cuida de manter a seleção e envolve só o parágrafo atual. */
  function cvBlocoAtual() {
    var editor = $("cv-coment-texto");
    function blocoDireto(sel) {
      var node = (sel.rangeCount ? sel.getRangeAt(0).commonAncestorContainer : null);
      if (!node || !editor.contains(node)) node = editor;
      while (node && node !== editor && node.parentNode !== editor) node = node.parentNode;
      return (node && node !== editor && node.nodeType === 1) ? node : null;
    }
    var achado = blocoDireto(window.getSelection());
    if (achado) return achado;
    try { document.execCommand("formatBlock", false, "p"); } catch (ex) { /* comando indisponível neste navegador */ }
    achado = blocoDireto(window.getSelection());
    return achado || editor;
  }

  function cvAplicarAlinhamento(align) {
    cvBlocoAtual().style.textAlign = align;
  }

  function cvAplicarRecuo(propriedade, valorPx) {
    cvBlocoAtual().style[propriedade] = valorPx + "px";
  }

  /* ---------- régua horizontal (recuo de parágrafo, estilo Google Docs) ---------- */
  var CV_REGUA_PX_POR_CM = 37.8;

  function cvConstruirReguaTicks() {
    var regua = $("cv-coment-ruler"), ticksWrap = $("cv-ruler-ticks");
    if (!regua || !ticksWrap) return;
    var largura = regua.clientWidth;
    if (!largura) return;
    ticksWrap.innerHTML = "";
    var totalCm = Math.floor(largura / CV_REGUA_PX_POR_CM);
    for (var cm = 0; cm <= totalCm; cm++) {
      var x = cm * CV_REGUA_PX_POR_CM;
      var tick = document.createElement("div");
      tick.className = "cv-ruler-tick major";
      tick.style.left = x + "px";
      ticksWrap.appendChild(tick);
      if (cm > 0) {
        var label = document.createElement("span");
        label.className = "cv-ruler-tick-label";
        label.style.left = x + "px";
        label.textContent = cm;
        ticksWrap.appendChild(label);
      }
      if (cm < totalCm) {
        var meio = document.createElement("div");
        meio.className = "cv-ruler-tick minor";
        meio.style.left = (x + CV_REGUA_PX_POR_CM / 2) + "px";
        ticksWrap.appendChild(meio);
      }
    }
  }

  function cvTornarMarcadorArrastavel(marker, aoSoltar) {
    marker.addEventListener("mousedown", function (e) {
      e.preventDefault();
      var regua = $("cv-coment-ruler");
      var rect = regua.getBoundingClientRect();
      marker.classList.add("dragging");
      function mover(ev) {
        var x = ev.clientX - rect.left;
        x = Math.max(0, Math.min(x, rect.width));
        marker.style.left = x + "px";
      }
      function soltar() {
        document.removeEventListener("mousemove", mover);
        document.removeEventListener("mouseup", soltar);
        marker.classList.remove("dragging");
        aoSoltar(parseFloat(marker.style.left) || 0);
      }
      document.addEventListener("mousemove", mover);
      document.addEventListener("mouseup", soltar);
    });
  }

  var reguaFirstline = $("cv-ruler-firstline"), reguaLeftIndent = $("cv-ruler-leftindent");
  if (reguaFirstline && reguaLeftIndent) {
    cvTornarMarcadorArrastavel(reguaFirstline, function (x) { cvAplicarRecuo("textIndent", x); });
    cvTornarMarcadorArrastavel(reguaLeftIndent, function (x) { cvAplicarRecuo("marginLeft", x); });
  }

  /* Tab dentro do editor não insere nada por padrão no navegador (ele só troca o
     foco de elemento) — intercepta e usa como recuo da 1ª linha, 1 "tab stop" de
     1,25cm por vez (Shift+Tab desfaz), igual ao Word. Mantém a régua em sincronia. */
  var comentEditor = $("cv-coment-texto");
  if (comentEditor) {
    comentEditor.addEventListener("keydown", function (e) {
      if (e.key !== "Tab" || comentEditor.contentEditable !== "true") return;
      e.preventDefault();
      var bloco = cvBlocoAtual();
      var passo = 1.25 * CV_REGUA_PX_POR_CM;
      var atual = parseFloat(bloco.style.textIndent) || 0;
      atual = e.shiftKey ? Math.max(0, atual - passo) : atual + passo;
      bloco.style.textIndent = atual + "px";
      reguaFirstline.style.left = atual + "px";
    });
  }

  /* mantém os marcadores da régua sincronizados com o recuo do parágrafo onde
     está o cursor no momento — só reage enquanto o editor está em modo edição */
  document.addEventListener("selectionchange", function () {
    var editor = $("cv-coment-texto");
    if (!editor || editor.contentEditable !== "true") return;
    var sel = window.getSelection();
    if (!sel.rangeCount) return;
    var node = sel.getRangeAt(0).commonAncestorContainer;
    if (!editor.contains(node)) return;
    while (node && node !== editor && node.parentNode !== editor) node = node.parentNode;
    var estilo = (node && node !== editor && node.nodeType === 1) ? node.style : null;
    reguaLeftIndent.style.left = (estilo && parseFloat(estilo.marginLeft) || 0) + "px";
    reguaFirstline.style.left = (estilo && parseFloat(estilo.textIndent) || 0) + "px";
  });
  var comentFontSize = $("cv-coment-fontsize");
  if (comentFontSize) {
    comentFontSize.addEventListener("mousedown", function (e) { e.stopPropagation(); });
    comentFontSize.addEventListener("change", function () {
      var editor = $("cv-coment-texto");
      editor.focus();
      var tamanho = comentFontSize.value;
      /* execCommand("fontSize") só aceita 1-7 (unidades HTML antigas) — usa o
         valor 7 como marcador e troca pelo tamanho real em pt logo em seguida. */
      document.execCommand("fontSize", false, "7");
      var marcados = editor.querySelectorAll('font[size="7"]');
      marcados.forEach(function (f) {
        f.removeAttribute("size");
        f.style.fontSize = tamanho + "pt";
      });
    });
  }

  /* ---------- pincel de formatação (igual ao do Word) ----------
     Copia negrito/itálico/sublinhado, alinhamento, recuo e tamanho de fonte de um
     trecho selecionado e aplica no próximo trecho selecionado. Clique único aplica
     1 vez só; duplo clique deixa "grudado" pra aplicar em vários trechos seguidos,
     até apertar Esc ou clicar de novo no botão. */
  var cvPincelFormato = null, cvPincelPersistente = false, cvPincelTimer = null;

  function cvCapturarFormatoAtual() {
    var editor = $("cv-coment-texto");
    var bloco = cvBlocoAtual();
    var estiloBloco = (bloco && bloco !== editor) ? bloco.style : null;
    var sel = window.getSelection();
    var node = sel.rangeCount ? sel.getRangeAt(0).startContainer : null;
    if (node && node.nodeType === 3) node = node.parentNode;
    /* tamanho de fonte não tem um "queryCommandState" direto — sobe a árvore a
       partir do início da seleção até achar o primeiro font-size explícito */
    var fontSize = null;
    while (node && node !== editor) {
      if (node.style && node.style.fontSize) { fontSize = node.style.fontSize; break; }
      node = node.parentNode;
    }
    return {
      bold: document.queryCommandState("bold"),
      italic: document.queryCommandState("italic"),
      underline: document.queryCommandState("underline"),
      align: estiloBloco ? estiloBloco.textAlign : "",
      textIndent: estiloBloco ? estiloBloco.textIndent : "",
      marginLeft: estiloBloco ? estiloBloco.marginLeft : "",
      fontSize: fontSize
    };
  }

  function cvDesarmarPincel() {
    cvPincelFormato = null;
    cvPincelPersistente = false;
    var btn = $("cv-coment-btnPincel");
    if (btn) btn.classList.remove("ativo");
    var editor = $("cv-coment-texto");
    if (editor) editor.classList.remove("pincel-ativo");
  }

  function cvAcionarPincel(sticky) {
    if (cvPincelFormato) { cvDesarmarPincel(); return; } /* clicar de novo no pincel já armado cancela */
    var sel = window.getSelection();
    if (!sel.rangeCount || sel.isCollapsed) return; /* precisa de um trecho de origem selecionado */
    cvPincelFormato = cvCapturarFormatoAtual();
    cvPincelPersistente = !!sticky;
    $("cv-coment-btnPincel").classList.add("ativo");
    $("cv-coment-texto").classList.add("pincel-ativo");
  }

  /* clique único espera um instante pra ver se vira duplo clique (que cuida de
     tudo sozinho, com sticky=true) — sem essa espera, o clique único já armava o
     pincel e o segundo clique do dblclick caía no cvAcionarPincel de novo,
     desarmando na hora em vez de deixar "grudado" */
  function cvCliquePincel() {
    if (cvPincelTimer) { clearTimeout(cvPincelTimer); cvPincelTimer = null; return; }
    cvPincelTimer = setTimeout(function () {
      cvPincelTimer = null;
      cvAcionarPincel(false);
    }, 220);
  }

  function cvAplicarFormatoNaSelecao(fmt) {
    var editor = $("cv-coment-texto");
    editor.focus();
    try { document.execCommand("removeFormat", false, null); } catch (ex) { /* comando indisponível neste navegador */ }
    try {
      if (fmt.bold) document.execCommand("bold", false, null);
      if (fmt.italic) document.execCommand("italic", false, null);
      if (fmt.underline) document.execCommand("underline", false, null);
    } catch (ex) { /* comando indisponível neste navegador */ }
    if (fmt.fontSize) {
      try {
        document.execCommand("fontSize", false, "7");
        editor.querySelectorAll('font[size="7"]').forEach(function (f) {
          f.removeAttribute("size");
          f.style.fontSize = fmt.fontSize;
        });
      } catch (ex) { /* comando indisponível neste navegador */ }
    }
    var bloco = cvBlocoAtual();
    if (bloco && bloco !== editor) {
      bloco.style.textAlign = fmt.align || "";
      bloco.style.textIndent = fmt.textIndent || "";
      bloco.style.marginLeft = fmt.marginLeft || "";
    }
  }

  if (comentEditor) {
    comentEditor.addEventListener("mouseup", function () {
      if (!cvPincelFormato) return;
      var sel = window.getSelection();
      if (!sel.rangeCount || sel.isCollapsed) return;
      cvAplicarFormatoNaSelecao(cvPincelFormato);
      if (!cvPincelPersistente) cvDesarmarPincel();
    });
  }

  /* Esc cancela o pincel armado, igual ao Word */
  document.addEventListener("keydown", function (e) {
    if (e.key === "Escape" && cvPincelFormato) cvDesarmarPincel();
  });

  /* chamada de fora (do card "CURVA ABC" em Gerenciar Processo) para abrir esta aba já
     carregada com a curva de um processo específico — ver curva_abc_processo.js */
  window.carregarCurvaAbcDoProcesso = carregarCurvaAbcDoProcesso;

})();
