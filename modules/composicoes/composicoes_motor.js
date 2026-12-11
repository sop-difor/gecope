/* Composições — motor de cálculo. Funções puras (sem DOM, banco nem Storage), usadas pelo
   editor, pelo relatório e pela gravação de `custo_unitario`, para que os três mostrem
   sempre o mesmo valor.

   Regra de cálculo (decidida em 10/12/2026): os totais dos itens são somados SEM
   arredondamento; só o custo unitário final é arredondado para 2 casas.
     custo direto  = Σ (preço × coeficiente)
     valor BDI     = custo direto × BDI%
     total c/ BDI  = custo direto + valor BDI
     valor desc.   = total c/ BDI × desconto%
     custo unit.   = arred2(total c/ BDI − valor desc.)
   Subtotais, totais de linha e valores de BDI/desconto são arredondados só na exibição.
   A mesma regra está no trigger trg_composicoes_calcular_custo, que grava `custo_unitario`
   (sql/add_custo_unitario_composicoes.sql).

   Grupos: as composições SOP gravam rótulos ("MÃO DE OBRA", "SERVIÇOS") e as próprias
   gravam chaves ("MAO_DE_OBRA", "SERVICO"). `normalizarGrupo` leva os dois à mesma chave.

   Testes: node --test modules/composicoes/composicoes_motor.test.js */
(function (raiz) {
  "use strict";

  var GRUPOS = [
    { chave: "MAO_DE_OBRA", rotulo: "MÃO DE OBRA" },
    { chave: "MATERIAL", rotulo: "MATERIAIS" },
    { chave: "EQUIPAMENTOS", rotulo: "EQUIPAMENTOS" },
    { chave: "SERVICO", rotulo: "SERVIÇOS" },
    { chave: "ENCARGOS", rotulo: "ENCARGOS COMPLEMENTARES" }
  ];
  /* Grupos que o usuário escolhe no editor (ENCARGOS só aparece em composições SOP). */
  var GRUPOS_EDITAVEIS = ["MAO_DE_OBRA", "MATERIAL", "EQUIPAMENTOS", "SERVICO"];

  /* Fontes com tabela de referência (têm versão e onerada/desonerada). */
  var FONTES_TABELADAS = ["SEINFRA", "SINAPI", "ORSE"];

  function semAcento(s) {
    return String(s == null ? "" : s).normalize("NFD").replace(/[̀-ͯ]/g, "");
  }

  /* Número a partir de number, "1.234,56", "1234.56" ou vazio (→ 0). */
  function num(v) {
    if (v == null || v === "") return 0;
    if (typeof v === "number") return isFinite(v) ? v : 0;
    var s = String(v).replace(/\s/g, "").replace(/%$/, "");
    if (s.indexOf(",") > -1) s = s.replace(/\./g, "").replace(",", ".");
    var n = parseFloat(s);
    return isFinite(n) ? n : 0;
  }

  /* Arredonda para 2 casas, meio para cima, como o round() do Postgres. O toFixed(8) sobre
     o valor já multiplicado por 100 tira o ruído de ponto flutuante (38.425 × 100 dá
     3842.4999999999995 em binário, que arredondaria para baixo). */
  function arred2(v) {
    var n = Number(v) || 0;
    var s = n < 0 ? -1 : 1;
    return s * Math.round(Number((Math.abs(n) * 100).toFixed(8))) / 100;
  }

  function normalizarGrupo(g) {
    var t = semAcento(g).toUpperCase().replace(/[^A-Z]+/g, " ").trim();
    if (!t) return "MATERIAL";
    if (t === "MAO DE OBRA" || t === "MO") return "MAO_DE_OBRA";
    if (t.indexOf("MATERIA") === 0) return "MATERIAL";
    if (t.indexOf("EQUIPAMENTO") === 0) return "EQUIPAMENTOS";
    if (t.indexOf("SERVICO") === 0) return "SERVICO";
    if (t.indexOf("ENCARGO") === 0) return "ENCARGOS";
    return t.replace(/ /g, "_");
  }

  function rotuloGrupo(chave) {
    for (var i = 0; i < GRUPOS.length; i++) if (GRUPOS[i].chave === chave) return GRUPOS[i].rotulo;
    return String(chave || "").replace(/_/g, " ");
  }

  function ordemGrupo(chave) {
    for (var i = 0; i < GRUPOS.length; i++) if (GRUPOS[i].chave === chave) return i;
    return GRUPOS.length;
  }

  /* Sugere o grupo de um item recém-buscado (o usuário pode trocar depois). */
  function classificarGrupo(item) {
    var cat = semAcento((item && item.categoria) || "").toUpperCase();
    var tipo = semAcento((item && (item.tipo || item.tipo_item)) || "").toUpperCase();
    var desc = semAcento((item && item.descricao) || "").toUpperCase();
    /* \bMO\b evita falso positivo em "INSUMO". */
    if (/\bMO\b/.test(cat) || /\bMO\b/.test(tipo) || cat.indexOf("MAO DE OBRA") > -1 || tipo.indexOf("MAO") > -1 ||
      /^(SERVENTE|PEDREIRO|CARPINTEIRO|ARMADOR|ELETRICISTA|ENCANADOR|PINTOR|AJUDANTE|OPERADOR|MESTRE|ENCARREGADO)\b/.test(desc)) {
      return "MAO_DE_OBRA";
    }
    if (cat.indexOf("EQUIP") > -1 || tipo.indexOf("EQUIP") > -1) return "EQUIPAMENTOS";
    if (cat.indexOf("SERV") > -1 || tipo.indexOf("SERV") > -1) return "SERVICO";
    return "MATERIAL";
  }

  /* Item no formato único. Preserva campos extras (retroativo, anexos…). */
  function normalizarItem(item) {
    var it = item || {};
    var out = {};
    for (var k in it) if (Object.prototype.hasOwnProperty.call(it, k)) out[k] = it[k];
    out.fonte = String(it.fonte == null ? "" : it.fonte).trim();
    out.versao = it.versao == null ? "" : String(it.versao).trim();
    out.referencia = it.referencia == null ? "" : String(it.referencia).trim();
    out.codigo = it.codigo == null ? "" : String(it.codigo).trim();
    out.descricao = it.descricao == null ? "" : String(it.descricao);
    out.unidade = it.unidade == null ? "" : String(it.unidade).trim();
    out.coeficiente = num(it.coeficiente);
    out.preco = num(it.preco);
    out.grupo = normalizarGrupo(it.grupo);
    return out;
  }

  /* Origem legível de um item: "SEINFRA 28 · desonerada", "SINAPI JAN/2026 · onerada",
     "ORSE MAR/2025", "Cotação de mercado", "Outra fonte". */
  function rotuloOrigem(item) {
    var it = item || {};
    var fonte = String(it.fonte == null ? "" : it.fonte).trim().toUpperCase();
    if (fonte === "MERCADO") return "Cotação de mercado";
    if (fonte === "OUTRAS") return "Outra fonte";
    var versao = String(it.versao == null ? "" : it.versao).replace(/^tabela\s*/i, "").trim();
    var partes = [String(it.fonte || "").trim(), versao].filter(Boolean).join(" ");
    if (fonte !== "ORSE" && FONTES_TABELADAS.indexOf(fonte) > -1) {
      partes += /deson/i.test(it.referencia || "") ? " · desonerada" : " · onerada";
    }
    return partes || "—";
  }

  function totalItem(item) {
    return num(item.preco) * num(item.coeficiente);
  }

  /* Calcula tudo de uma composição. `itens` pode vir em qualquer formato gravado.
     Retorna grupos na ordem padrão, cada linha com o índice original do item. */
  function calcularTotais(itens, bdi, desconto) {
    var lista = Array.isArray(itens) ? itens : [];
    var porGrupo = {};
    var custoDireto = 0;

    lista.forEach(function (bruto, indice) {
      var item = normalizarItem(bruto);
      var total = totalItem(item);
      custoDireto += total;
      if (!porGrupo[item.grupo]) porGrupo[item.grupo] = { chave: item.grupo, rotulo: rotuloGrupo(item.grupo), linhas: [], subtotal: 0 };
      porGrupo[item.grupo].linhas.push({ item: item, indice: indice, total: total });
      porGrupo[item.grupo].subtotal += total;
    });

    var grupos = Object.keys(porGrupo).map(function (k) { return porGrupo[k]; })
      .sort(function (a, b) { return ordemGrupo(a.chave) - ordemGrupo(b.chave) || a.chave.localeCompare(b.chave); });

    var bdiPct = num(bdi);
    var descPct = num(desconto);
    var valorBDI = custoDireto * bdiPct / 100;
    var totalComBDI = custoDireto + valorBDI;
    var valorDesconto = totalComBDI * descPct / 100;

    return {
      grupos: grupos,
      custoDireto: custoDireto,
      bdiPct: bdiPct,
      descontoPct: descPct,
      valorBDI: valorBDI,
      totalComBDI: totalComBDI,
      valorDesconto: valorDesconto,
      custoUnitario: arred2(totalComBDI - valorDesconto)
    };
  }

  /* Alertas: mistura de onerada/desonerada ou de versões da mesma tabela, e itens com
     coeficiente ou preço suspeitos. Não impedem salvar; o editor mostra os avisos. */
  function verificarConsistencia(itens) {
    var lista = (Array.isArray(itens) ? itens : []).map(normalizarItem);
    var alertas = [];
    var tabelados = lista.filter(function (i) { return FONTES_TABELADAS.indexOf(i.fonte.toUpperCase()) > -1; });

    var encargos = {};
    tabelados.forEach(function (i) {
      var r = semAcento(i.referencia).toLowerCase();
      if (r.indexOf("deson") > -1) encargos.Desonerada = true;
      else if (r.indexOf("oner") > -1) encargos.Onerada = true;
    });
    if (encargos.Desonerada && encargos.Onerada) {
      alertas.push({ tipo: "encargos", mensagem: "Há itens onerados e desonerados na mesma composição." });
    }

    var versoes = {};
    tabelados.forEach(function (i) {
      var f = i.fonte.toUpperCase();
      if (!versoes[f]) versoes[f] = {};
      if (i.versao) versoes[f][i.versao] = true;
    });
    Object.keys(versoes).forEach(function (f) {
      var vs = Object.keys(versoes[f]);
      if (vs.length > 1) {
        alertas.push({ tipo: "versao", fonte: f, versoes: vs, mensagem: "Itens " + f + " de versões diferentes: " + vs.join(", ") + "." });
      }
    });
    /* Itens com valor que costuma ser erro de digitação. */
    lista.forEach(function (i, indice) {
      var desc = i.descricao || "item sem descrição";
      if (desc.length > 50) desc = desc.slice(0, 48).replace(/\s+\S*$/, "") + "…";
      var nome = (i.codigo ? i.codigo + " — " : "") + desc;
      if (i.coeficiente <= 0) {
        alertas.push({ tipo: "coeficiente", indice: indice, mensagem: "Coeficiente zero em " + nome + "." });
      } else if (/^%$/.test(i.unidade.trim()) && i.coeficiente > 1) {
        alertas.push({ tipo: "coeficiente", indice: indice, mensagem: "Coeficiente " + String(i.coeficiente).replace(".", ",") + " num item em %: confira " + nome + " (100% costuma ser coeficiente 1,00)." });
      }
      if (i.preco <= 0) {
        alertas.push({ tipo: "preco", indice: indice, mensagem: "Preço zero em " + nome + "." });
      }
    });
    return alertas;
  }

  raiz.ComposicoesMotor = {
    GRUPOS: GRUPOS,
    GRUPOS_EDITAVEIS: GRUPOS_EDITAVEIS,
    num: num,
    arred2: arred2,
    normalizarGrupo: normalizarGrupo,
    rotuloGrupo: rotuloGrupo,
    classificarGrupo: classificarGrupo,
    normalizarItem: normalizarItem,
    rotuloOrigem: rotuloOrigem,
    totalItem: totalItem,
    calcularTotais: calcularTotais,
    verificarConsistencia: verificarConsistencia
  };
})(typeof window !== "undefined" ? window : globalThis);
