// supabase/functions/sincronizar-suite/index.ts
//
// ATENÇÃO: este arquivo é a versão REAL publicada no servidor, baixada em 22/09/2026.
// A versão que estava aqui antes era de 06/08/2026 e NÃO escrevia `historico_suite_eventos`
// — ela induziu a erro pelo menos duas análises anteriores (ver o aviso em
// docs/painel-fiscais/proposta-tempo-fiscal-suite.md, linhas ~207-209). Se for editar,
// baixe a versão publicada de novo antes: `supabase functions download sincronizar-suite`.
//
// Job central de sincronização com o SUITE. Roda 1x por rodada (disparado pelo pg_cron),
// consulta o SUITE para cada processo, aplica as regras de status e grava sigla + data de
// chegada + status na tabela `processos`, além do histórico completo de eventos em
// `historico_suite_eventos` (deduplicado por `chave_evento`).
//
// Processos ARQUIVADOS não são ignorados para sempre: são rechecados 1x/dia (campo
// `arquivado_check_em`) só para detectar se voltaram a tramitar no SUITE. Quando isso
// acontece, o status volta ao valor salvo em `status_pre_arquivamento`.
//
// ARQUIVAMENTO MANUAL (04/12/2026 — sql/add_arquivamento_manual.sql): processo arquivado pela
// GECOPE na tela (`arquivado_manual = true`, marcado por gatilho) NUNCA é desarquivado aqui,
// mesmo que no SUITE continue tramitando: é decisão da equipe. A rechecagem diária continua
// atualizando sigla, data de chegada e histórico. Só o arquivado pelo SUITE é reativado.
//
// -> 1 invocação de Edge Function por rodada (as consultas ao SUITE são fetch de saída = egress).
//
// REVISÃO 14/10/2026 (Log Ingestion alto): o hash `chave_evento` incluía `permanency` (tempo
// acumulado na unidade, que cresce a cada consulta ao SUITE), então o evento mais recente de
// cada processo ganhava uma linha nova por rodada (75% de `historico_suite_eventos` era
// duplicata) e o PATCH em `processos` rodava toda hora por comparar datas como texto. Agora a
// deduplicação usa a identidade lógica do evento (chaveLogicaEvento) e as datas são comparadas
// por instante (mesmoInstante).
//
// Deploy:  supabase functions deploy sincronizar-suite --no-verify-jwt
// Secret:  SYNC_SECRET  (supabase secrets set SYNC_SECRET=...)
// SUPABASE_URL e SUPABASE_SERVICE_ROLE_KEY já são injetados automaticamente.
//
// LIMITE CONHECIDO (revisão 22/09/2026, não corrigido por decisão): as regras de
// `decidirNovoStatus` só ENTRAM em AGUAR. ANÁLISE / AGUAR. REANÁLISE; não existe regra de
// saída. Um processo que entra em AGUAR. ANÁLISE e depois deixa a GECOPE mantém esse status
// indefinidamente, enquanto a coluna `suite` passa a mostrar a unidade nova (GEFOE, etc.).
// Ver docs/revisoes/2026-09-22-processos.md, seção "O que ficou de fora".
//
// APENSAMENTO (05/11/2026 — sql/add_apensamento_processos.sql e add_apensamento_status.sql):
//   * Quando um evento "Processo Apensado" com o texto "Este processo foi apensado ao NUP: X"
//     chega PELA PRIMEIRA VEZ ao histórico (é gravado nesta rodada), o processo é apensado a X
//     (`apensado_a`, `apensado_em` = data do evento, `apensado_por` = 'SUITE'). Só eventos NOVOS:
//     olhar o histórico inteiro reapensaria a cada rodada um processo desapensado à mão. Os
//     vínculos antigos foram preenchidos pelo bloco [3] de add_apensamento_processos.sql.
//     O evento de DESAPENSAMENTO do SUITE ainda não foi visto — nada é desfeito aqui.
//   * Apenso não passa por `decidirNovoStatus` nem pela volta do arquivamento: o status dele é
//     o do principal, imposto pelo trigger trg_processos_apenso_status (calcular aqui só gerava
//     um UPDATE inútil por rodada, que o banco desfazia).

import { serve } from "https://deno.land/std@0.168.0/http/server.ts"
import { createClient } from "https://esm.sh/@supabase/supabase-js@2"

const SUITE_BASE =
  "https://suite.prod.papel-zero.suite.ce.gov.br/process/public-history"

const supabase = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
)

// ---------- helpers ----------

const extrairSigla = (status: string) => {
  if (!status) return "N/D"

  if (status.includes("/")) {
    const partes = status.split("/")
    return partes[partes.length - 1].trim().toUpperCase()
  }

  return status.toUpperCase()
}

// `permanency` NÃO entra na chave: é o tempo acumulado na unidade e muda a cada consulta ao
// SUITE; com ele, a chave do evento mais recente mudava toda hora (ver cabeçalho).
async function gerarChaveEvento(nup: string, evento: any) {
  const material = JSON.stringify({
    nup,
    name: evento?.name ?? null,
    status: evento?.status ?? null,
    date: evento?.date ?? null,
    capacity: evento?.capacity ?? null,
    external_system_abbreviation:
      evento?.external_system_abbreviation ?? null,
  })

  const bytes = new TextEncoder().encode(material)
  const digest = await crypto.subtle.digest("SHA-256", bytes)

  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")
}

function normalizarNumero(valor: unknown) {
  const numero = String(valor ?? "").replace(/\D/g, "")
  return numero || null
}

// Identidade lógica de um evento: é o que decide se ele já foi gravado. A data é comparada
// por instante (epoch ms), não como texto: a API devolve "...Z" e o PostgREST "...+00:00".
function chaveLogicaEvento(
  nome: unknown,
  status: unknown,
  data: unknown,
  capacity: unknown,
) {
  const t = data ? Date.parse(String(data)) : NaN
  const cap =
    capacity === null || capacity === undefined
      ? ""
      : String(Number(capacity))

  return `${nome ?? ""}|${status ?? ""}|${Number.isNaN(t) ? "" : t}|${cap}`
}

// Compara dois timestamps pelo instante, tolerando formatos de texto diferentes.
function mesmoInstante(a: unknown, b: unknown) {
  if (a === b) return true

  const ta = a ? Date.parse(String(a)) : NaN
  const tb = b ? Date.parse(String(b)) : NaN

  return !Number.isNaN(ta) && ta === tb
}

// ---------- consulta SUITE ----------

async function consultarProcesso(numero: string) {
  const numero_limpo = normalizarNumero(numero)

  if (!numero_limpo) {
    return { sucesso: false }
  }

  try {
    const res = await fetch(`${SUITE_BASE}/${numero_limpo}`)

    if (!res.ok) {
      return { sucesso: false }
    }

    const json = await res.json()

    const historia = Array.isArray(json.history)
      ? json.history
      : []

    if (historia.length === 0) {
      return { sucesso: false }
    }

    historia.sort(
      (a: any, b: any) =>
        new Date(b.date).getTime() -
        new Date(a.date).getTime(),
    )

    const recente = historia[0]

    const sigla = extrairSigla(recente.status)

    let dataChegadaReal = recente.date

    for (let i = 1; i < historia.length; i++) {
      if (extrairSigla(historia[i].status) === sigla) {
        dataChegadaReal = historia[i].date
      } else {
        break
      }
    }

    return {
      sucesso: true,
      sigla,
      data_chegada_unidade: dataChegadaReal,
      status_full: recente.status,
      historia,
    }
  } catch (_e) {
    return {
      sucesso: false,
    }
  }
}

// ---------- histórico SUITE ----------

async function salvarHistoricoSuite(
  processoId: string,
  nup: string,
  historia: any[],
) {
  // Devolve quantos eventos foram gravados E quais (o apensamento só olha os novos).
  if (!Array.isArray(historia) || historia.length === 0) {
    return { gravados: 0, novos: [] as any[] }
  }

  const chaves = await Promise.all(
    historia.map((evento: any) =>
      gerarChaveEvento(nup, evento),
    ),
  )

  const logicas = historia.map((evento: any) =>
    chaveLogicaEvento(
      evento?.name,
      evento?.status,
      evento?.date,
      evento?.capacity,
    ),
  )

  const {
    data: existentes,
    error: erroExistentes,
  } = await supabase
    .from("historico_suite_eventos")
    .select("nome, status, data_evento, capacity")
    .eq("processo_id", processoId)

  if (erroExistentes) {
    console.error(
      `[HISTORICO] Erro ao consultar eventos existentes do processo ${nup}:`,
      erroExistentes.message,
    )

    return { gravados: 0, novos: [] as any[] }
  }

  const conjuntoExistentes = new Set(
    (existentes || []).map((row: any) =>
      chaveLogicaEvento(
        row.nome,
        row.status,
        row.data_evento,
        row.capacity,
      ),
    ),
  )

  // Também deduplica dentro da própria resposta do SUITE: sem `permanency` na chave, dois
  // eventos idênticos no mesmo histórico colidiriam no UNIQUE(chave_evento) e derrubariam
  // o insert inteiro.
  const vistos = new Set<string>()

  const novos = historia
    .map((evento: any, index: number) => ({
      evento,
      index,
    }))
    .filter(({ index }) => {
      const logica = logicas[index]

      if (
        conjuntoExistentes.has(logica) ||
        vistos.has(logica)
      ) {
        return false
      }

      vistos.add(logica)
      return true
    })
    .map(({ evento, index }) => ({
      processo_id: processoId,
      nup,

      ordem_evento: index,

      nome: evento?.name ?? null,

      status: evento?.status ?? null,

      unidade_sigla: extrairSigla(
        evento?.status ?? "",
      ),

      capacity:
        evento?.capacity === null ||
        evento?.capacity === undefined
          ? null
          : Number(evento.capacity),

      data_evento: evento?.date ?? null,

      permanency:
        evento?.permanency === null ||
        evento?.permanency === undefined
          ? null
          : Number(evento.permanency),

      dados_brutos: evento,

      chave_evento: chaves[index],

      sincronizado_em:
        new Date().toISOString(),
    }))

  if (novos.length === 0) {
    return { gravados: 0, novos: [] as any[] }
  }

  const { error } = await supabase
    .from("historico_suite_eventos")
    .insert(novos)

  if (error) {
    console.error(
      `[HISTORICO] Erro ao inserir ${novos.length} eventos do processo ${nup}:`,
      error.message,
    )

    return { gravados: 0, novos: [] as any[] }
  }

  return { gravados: novos.length, novos }
}

// ---------- apensamento ----------

// Do lado do APENSO o SUITE escreve "Este processo foi apensado ao NUP: 43022.005252/2026-27. "
// Devolve o NUP do principal (só dígitos) e a data do evento mais recente desse tipo, ou null.
function apensamentoNosEventos(eventos: any[]) {
  let achado: { nup: string; data: string } | null = null

  for (const e of eventos) {
    if (String(e?.nome ?? "") !== "Processo Apensado") continue

    const m = /foi apensado ao NUP:\s*([0-9./-]+)/i.exec(String(e?.status ?? ""))
    const nup = m ? m[1].replace(/\D/g, "") : ""
    if (!nup) continue

    const t = Date.parse(String(e?.data_evento ?? ""))
    if (!achado || (!Number.isNaN(t) && t > Date.parse(achado.data))) {
      achado = { nup, data: String(e?.data_evento ?? "") }
    }
  }

  return achado
}

// ---------- regras de negócio ----------

function decidirNovoStatus(
  proc: any,
  siglaSuite: string,
): string | null {
  const statusGecope = String(
    proc.status || "",
  )
    .toUpperCase()
    .trim()

  const analista = String(
    proc.analista || "",
  )
    .trim()
    .toUpperCase()

  const isAnalistaEspecial = analista
    ? ["N", "W", "H", "P", "F", "A"].includes(
        analista.charAt(0),
      )
    : false

  // Proteção:
  // processo criado nos últimos 3 minutos
  // não sofre mudança automática.
  if (proc.created_at) {
    const diff =
      Date.now() -
      new Date(proc.created_at).getTime()

    if (
      diff >= 0 &&
      diff < 3 * 60 * 1000
    ) {
      return null
    }
  }

  // Arquivamento — prioridade máxima.
  if (siglaSuite === "ARQUIVADO") {
    return "ARQUIVADO"
  }

  // Aprovação automática.
  if (
    statusGecope === "AGUAR. APROVAÇÃO" &&
    isAnalistaEspecial &&
    siglaSuite !== "DIFOR" &&
    siglaSuite !== "GECOPE" &&
    siglaSuite !== ""
  ) {
    return "APROVADO"
  }

  // Entrada para reanálise.
  if (
    (
      statusGecope === "REANÁLISE FISCAL" ||
      statusGecope ===
        "DEVOLVIDO P/ REANÁLISE FISCAL"
    ) &&
    isAnalistaEspecial &&
    siglaSuite === "GECOPE"
  ) {
    return "AGUAR. REANÁLISE"
  }

  // Entrada para análise.
  if (
    statusGecope === "ANÁLISE FISCAL" &&
    !isAnalistaEspecial &&
    siglaSuite === "GECOPE"
  ) {
    return "AGUAR. ANÁLISE"
  }

  // Aprovado que retorna à GECOPE.
  if (
    statusGecope === "APROVADO" &&
    siglaSuite === "GECOPE"
  ) {
    return "DILIGÊNCIA"
  }

  return null
}

// ---------- pool de concorrência ----------

async function emLotes<T>(
  items: T[],
  size: number,
  fn: (item: T) => Promise<void>,
) {
  for (
    let i = 0;
    i < items.length;
    i += size
  ) {
    await Promise.all(
      items
        .slice(i, i + size)
        .map(fn),
    )
  }
}

// Comparação do segredo em tempo constante (revisão 08/10/2026): `!==` direto sai no primeiro
// caractere diferente, e o tempo de resposta vazaria quantos caracteres do chute estão certos.
// Comparar o SHA-256 dos dois lados também iguala o tamanho antes do XOR.
async function segredoConfere(recebido: string | null, esperado: string | undefined): Promise<boolean> {
  if (!recebido || !esperado) return false
  const enc = new TextEncoder()
  const [a, b] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(recebido)),
    crypto.subtle.digest("SHA-256", enc.encode(esperado)),
  ])
  const x = new Uint8Array(a)
  const y = new Uint8Array(b)
  let diff = 0
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i]
  return diff === 0
}

// ---------- handler ----------

serve(async (req) => {
  // Autenticação por segredo compartilhado.
  const secret =
    req.headers.get("x-sync-secret")

  if (!(await segredoConfere(secret, Deno.env.get("SYNC_SECRET")))) {
    return new Response(
      JSON.stringify({
        erro: "não autorizado",
      }),
      {
        status: 401,
        headers: {
          "Content-Type":
            "application/json",
        },
      },
    )
  }

  const inicio = Date.now()

  // Carrega os processos.
  const {
    data: processos,
    error,
  } = await supabase
    .from("processos")
    .select(
      "id, processo, status, suite, analista, created_at, suite_data_chegada, status_pre_arquivamento, arquivado_check_em, arquivado_manual, apensado_a",
    )

  if (error) {
    return new Response(
      JSON.stringify({
        erro: error.message,
      }),
      {
        status: 500,
        headers: {
          "Content-Type":
            "application/json",
        },
      },
    )
  }

  const UM_DIA_MS =
    24 * 60 * 60 * 1000

  const agora = Date.now()

  // Processos arquivados são consultados
  // apenas uma vez por dia.
  const alvos = (
    processos || []
  ).filter((p) => {
    const isArquivado =
      String(p.status || "")
        .toUpperCase()
        .trim() === "ARQUIVADO"

    if (!isArquivado) {
      return true
    }

    if (!p.arquivado_check_em) {
      return true
    }

    return (
      agora -
        new Date(
          p.arquivado_check_em,
        ).getTime() >=
      UM_DIA_MS
    )
  })

  // Apensamento: NUP (só dígitos) -> ids não excluídos, e o vínculo atual de cada processo.
  // `apensoDe` é atualizado na hora em que um vínculo novo é decidido (antes de qualquer await),
  // para que dois processos do mesmo lote não formem uma cadeia que o trigger recusaria.
  const ehExcluido = (s: unknown) =>
    ["EXCLUÍDO", "EXCLUIDO"].includes(String(s || "").toUpperCase().trim())
  const idsPorNup = new Map<string, string[]>()
  const apensoDe = new Map<string, string | null>()
  for (const p of processos || []) {
    apensoDe.set(p.id, p.apensado_a ?? null)
    if (ehExcluido(p.status)) continue
    const dig = String(p.processo || "").replace(/\D/g, "")
    if (!dig) continue
    if (!idsPorNup.has(dig)) idsPorNup.set(dig, [])
    idsPorNup.get(dig)!.push(p.id)
  }
  const temApensos = (id: string) => {
    for (const v of apensoDe.values()) if (v === id) return true
    return false
  }

  let atualizados = 0
  let semMudanca = 0
  let apensados = 0
  let naoEncontrados = 0
  let reativados = 0
  let eventosGravados = 0

  // Processos que tiveram consulta SUITE
  // bem-sucedida nesta rodada e terão
  // tempo_suite recalculado.
  const processosParaAtualizarTempo =
    new Set<string>()

  // ---------- sincronização ----------

  await emLotes(
    alvos,
    6,
    async (p) => {
      const statusAtual =
        String(p.status || "")
          .toUpperCase()
          .trim()

      const eraArquivado =
        statusAtual === "ARQUIVADO"

      const info =
        await consultarProcesso(
          p.processo,
        )

      if (!info.sucesso) {
        naoEncontrados++

        // Para arquivados, registra a tentativa
        // para não consultar novamente a cada hora.
        if (eraArquivado) {
          await supabase
            .from("processos")
            .update({
              arquivado_check_em:
                new Date().toISOString(),
            })
            .eq("id", p.id)
        }

        return
      }

      // Grava só os eventos que ainda não existem (identidade lógica).
      const historicoGravado =
        await salvarHistoricoSuite(
          p.id,
          String(p.processo),
          info.historia || [],
        )

      const novosEventos = historicoGravado.gravados

      eventosGravados += novosEventos

      const siglaSuite =
        String(info.sigla || "")
          .toUpperCase()
          .trim()

      const patch: Record<
        string,
        any
      > = {}

      // Atualiza a sigla atual.
      if (
        siglaSuite &&
        siglaSuite !==
          String(p.suite || "")
            .toUpperCase()
            .trim()
      ) {
        patch.suite = siglaSuite
      }

      // Atualiza a data de chegada.
      if (
        info.data_chegada_unidade &&
        !mesmoInstante(
          info.data_chegada_unidade,
          p.suite_data_chegada,
        )
      ) {
        patch.suite_data_chegada =
          info.data_chegada_unidade
      }

      // ---------- apensamento (só eventos gravados nesta rodada) ----------

      const apensamento = apensamentoNosEventos(historicoGravado.novos)

      if (apensamento && !apensoDe.get(p.id)) {
        const ids = idsPorNup.get(apensamento.nup) || []
        const principalId = ids.length === 1 ? ids[0] : null
        const motivo =
          ids.length === 0 ? "principal não cadastrado no GECOPE"
          : ids.length > 1 ? "NUP do principal duplicado no GECOPE"
          : principalId === p.id ? "aponta para si mesmo"
          : apensoDe.get(principalId!) ? "principal também é apenso"
          : temApensos(p.id) ? "este processo tem apensos"
          : null

        if (motivo) {
          console.warn(
            `[APENSO] ${p.processo} apensado no SUITE ao NUP ${apensamento.nup}, não vinculado: ${motivo}.`,
          )
        } else {
          patch.apensado_a = principalId
          patch.apensado_em = apensamento.data
          patch.apensado_por = "SUITE"
          apensoDe.set(p.id, principalId)
          apensados++
        }
      }

      // Apenso: o status é o do principal (trigger trg_processos_apenso_status).
      const ehApenso = !!apensoDe.get(p.id)

      // ---------- arquivamento ----------

      if (eraArquivado) {
        patch.arquivado_check_em =
          new Date().toISOString()

        // Arquivado pela GECOPE (decisão da equipe): não desarquiva.
        if (
          siglaSuite !== "ARQUIVADO" &&
          !ehApenso &&
          !p.arquivado_manual
        ) {
          // Desarquivado no SUITE.
          patch.status =
            p.status_pre_arquivamento ||
            "EM ANÁLISE"

          patch.status_pre_arquivamento =
            null

          patch.atualizado_por =
            "AUTOMAÇÃO SUITE"

          patch.ultima_atualizacao =
            new Date().toISOString()

          reativados++
        }
      } else if (!ehApenso) {
        // ---------- regras de status ----------

        const novo =
          decidirNovoStatus(
            p,
            siglaSuite,
          )

        if (
          novo &&
          novo !== statusAtual
        ) {
          patch.status = novo

          patch.atualizado_por =
            "AUTOMAÇÃO SUITE"

          patch.ultima_atualizacao =
            new Date().toISOString()

          if (
            novo === "ARQUIVADO"
          ) {
            patch.status_pre_arquivamento =
              p.status
          }
        }
      }

      // O tempo no SUITE usa now() no período aberto, então processo ativo é recalculado a
      // cada rodada. Arquivado só quando algo mudou de fato: a rechecagem diária dele grava
      // `arquivado_check_em`, o que não altera o tempo.
      const mudouTempo =
        novosEventos > 0 ||
        patch.suite !== undefined ||
        patch.suite_data_chegada !== undefined ||
        patch.status !== undefined

      // Só entra para atualização de tempo
      // depois de uma consulta SUITE bem-sucedida.
      if (!eraArquivado || mudouTempo) {
        processosParaAtualizarTempo.add(
          p.id,
        )
      }

      // Nenhuma alteração nos campos
      // principais do processo.
      if (
        Object.keys(patch).length === 0
      ) {
        semMudanca++
        return
      }

      const {
        error: upErr,
      } = await supabase
        .from("processos")
        .update(patch)
        .eq("id", p.id)

      if (!upErr) {
        atualizados++
      } else {
        console.error(
          `[PROCESSO] Erro ao atualizar ${p.processo}:`,
          upErr.message,
        )
        // O vínculo não foi gravado (ex.: trigger recusou): desfaz a marca em memória.
        if (patch.apensado_a) {
          apensoDe.set(p.id, null)
          apensados--
        }
      }
    },
  )

  // ============================================================
  // ATUALIZAÇÃO DO TEMPO SUITE
  //
  // Usa a função PostgreSQL que já existe:
  //
  // atualizar_tempo_suite_processo(uuid)
  //
  // Não consulta o SUITE novamente.
  // ============================================================

  let temposAtualizados = 0
  let errosTempo = 0

  await emLotes(
    Array.from(
      processosParaAtualizarTempo,
    ),
    10,
    async (processoId) => {
      try {
        const {
          error,
        } = await supabase.rpc(
          "atualizar_tempo_suite_processo",
          {
            p_processo_id:
              processoId,
          },
        )

        if (error) {
          errosTempo++

          console.error(
            "[TEMPO SUITE] Erro ao atualizar tempo_suite:",
            processoId,
            error.message,
          )

          return
        }

        temposAtualizados++
      } catch (e) {
        errosTempo++

        console.error(
          "[TEMPO SUITE] Exceção ao atualizar tempo_suite:",
          processoId,
          e,
        )
      }
    },
  )

  // ---------- resumo ----------

  const resumo = {
    ok: true,

    total_processados:
      alvos.length,

    atualizados,

    reativados,

    sem_mudanca:
      semMudanca,

    nao_encontrados:
      naoEncontrados,

    eventos_historico_gravados:
      eventosGravados,

    apensados_pelo_suite:
      apensados,

    tempos_atualizados:
      temposAtualizados,

    erros_tempo:
      errosTempo,

    duracao_ms:
      Date.now() - inicio,
  }

  console.log(
    "[sincronizar-suite]",
    JSON.stringify(resumo),
  )

  return new Response(
    JSON.stringify(resumo),
    {
      headers: {
        "Content-Type":
          "application/json",
      },
      status: 200,
    },
  )
})