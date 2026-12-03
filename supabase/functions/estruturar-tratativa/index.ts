// index.ts — Edge Function: estruturar-tratativa (03/12/2026)
//
// Tratativas com a Fiscalização (modules/processos/tratativas.js): o admin digita a conversa
// livremente e, ao salvar, a tela chama esta função, que devolve a mesma informação
// reorganizada como um registro de reunião estruturado (seções numeradas, tópicos, negrito no
// estilo WhatsApp *assim*). A tela grava o resultado em processo_tratativas.ata_estruturada;
// o texto digitado continua em relato/definido/participantes (fonte da verdade).
//
// Recebe { data_contato, meio, participantes, relato, definido, compromisso?, autor } com o
// JWT do usuário em Authorization. Só admin (quem pode registrar tratativa).
// Devolve { ok: true, ata } ou { ok: false, erro }. Não grava nada no banco.
//
// Secrets: GEMINI_API_KEY (a mesma da gecope-assistant), SUPABASE_URL e
// SUPABASE_SERVICE_ROLE_KEY (automáticos).
// Deploy: supabase functions deploy estruturar-tratativa

import { createClient } from "jsr:@supabase/supabase-js@2";

const ORIGENS_PERMITIDAS = [
  "https://sop-difor.github.io",
  /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/,
];

function corsHeaders(req: Request): Record<string, string> {
  const origem = req.headers.get("Origin") ?? "";
  const ok = ORIGENS_PERMITIDAS.some((o) => (typeof o === "string" ? o === origem : o.test(origem)));
  return {
    "Access-Control-Allow-Origin": ok ? origem : ORIGENS_PERMITIDAS[0] as string,
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
  };
}

function json(body: unknown, cors: Record<string, string>, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, "Content-Type": "application/json" },
  });
}

// Mesma cadeia da gecope-assistant (supabase/functions/gecope-assistant/llm.ts). Ao atualizar
// lá, atualizar aqui.
const GEMINI_MODELOS = ["gemini-3.6-flash", "gemini-3.5-flash", "gemini-3.5-flash-lite"];
// A tela chama em segundo plano (depois de salvar), então dá para esperar mais que o
// assistente: um registro inteiro leva bem mais que uma linha de SQL para ser gerado.
const GEMINI_TIMEOUT_MS = 40000;
const PRAZO_TOTAL_MS = 80000;

const MEIOS: Record<string, string> = {
  reuniao: "Reunião presencial",
  telefone: "Ligação telefônica",
  whatsapp: "Conversa por WhatsApp",
  email: "Troca de e-mails",
  videochamada: "Videochamada",
  outro: "Contato",
};
const TIPOS: Record<string, string> = {
  despacho: "Despacho do processo à GECOPE",
  documento: "Envio de documento",
  planilha: "Correção de planilha",
  outro: "Outra providência",
};

const fmt = (iso: string) => (iso ? String(iso).slice(0, 10).split("-").reverse().join("/") : "");
const limpar = (v: unknown, max = 4000) => String(v ?? "").trim().slice(0, max);

type Entrada = {
  data_contato?: string;
  meio?: string;
  participantes?: string;
  relato?: string;
  definido?: string;
  autor?: string;
  compromisso?: { tipo?: string; prazo?: string; descricao?: string } | null;
};

function construirPrompt(e: Entrada): string {
  const data = fmt(limpar(e.data_contato, 10));
  const comp = e.compromisso && e.compromisso.prazo
    ? `${TIPOS[limpar(e.compromisso.tipo, 20)] ?? "Compromisso"}${e.compromisso.descricao ? ` — ${limpar(e.compromisso.descricao, 300)}` : ""}, prazo ${fmt(limpar(e.compromisso.prazo, 10))}`
    : "nenhum";

  return `Você é o redator de atas da GECOPE (Gerência de Controle de Processos da Superintendência de Obras Públicas do Ceará). Reorganize o registro abaixo, de uma conversa entre a GECOPE e a Fiscalização de uma obra, em um REGISTRO DE REUNIÃO estruturado, claro e formal, em português do Brasil.

REGRAS DE CONTEÚDO (obrigatórias):
- Use SOMENTE as informações fornecidas. Não invente fatos, datas, valores, nomes, cargos ou conclusões.
- Não omita nenhuma informação relevante do texto original.
- Pode corrigir ortografia, concordância e pontuação, e reescrever frases para ficarem objetivas e impessoais ("Foi conversada...", "aguarda-se...").
- Nomes de pessoas e empresas em formato de título (ex.: "NILDENO LINHARES ARAGÃO" -> "Nildeno Linhares Aragão"; "forteks" -> "Forteks"). Siglas de órgãos continuam em maiúsculas (GECOPE, SOP, SUITE).
- Datas no formato dd/mm/aaaa. Se o texto citar só dia/mês (ex.: "10/12"), complete com o ano da data do contato.

FORMATO (texto puro, sem markdown de cabeçalho #, sem tabelas, sem blocos de código):
- Negrito com UM asterisco de cada lado: *assim* (nunca **assim**). O negrito abre e fecha na mesma linha e cobre só poucas palavras. Itens de lista começam com "- ".
- Título de seção começa pelo emoji, sem número antes dele: "🔹 *1. TÍTULO*".
- Não copie os rótulos dos DADOS (como "Compromisso de prazo cadastrado:") para o texto; escreva com naturalidade.
- Uma linha em branco entre blocos.
- Estrutura:

📋 *REGISTRO DE REUNIÃO – ${data}*
(se o meio não for reunião, troque "REUNIÃO" pelo tipo de contato, ex.: "REGISTRO DE CONTATO TELEFÔNICO")

Depois, seções numeradas em sequência (1, 2, 3...), cada uma com título em maiúsculas e negrito:
- 🔹 *N. <ASSUNTO>* — uma seção por assunto tratado na conversa (ex.: "PRINCIPAL PENDÊNCIA – COMPOSIÇÃO DO CUBÍCULO"), com os pontos em tópicos "- ". Destaque em negrito empresas, documentos e providências-chave. Observações ou pontos já resolvidos vão ao fim da seção como: ✅ *Observação:* texto.
- 🎯 *N. DEFINIÇÃO E PRAZO* — o que ficou definido e o prazo combinado (data em negrito). Inclua se houver "o que ficou definido" ou compromisso; senão, omita a seção.
- 👥 *N. PARTICIPANTES* — um tópico por participante: "- *GECOPE:* Nome" / "- *Fiscalização:* Nome". Omita se não houver participantes.
- 📝 *N. REGISTRO* — "<Meio do contato> realizada em ${data}." e, em outra linha, "*Responsável pelo registro:* <autor>." (omita a linha do responsável se o autor não for informado).

Responda APENAS com o texto do registro, sem comentários antes ou depois.

DADOS:
Data do contato: ${data}
Meio do contato: ${MEIOS[limpar(e.meio, 20)] ?? "Contato"}
Participantes: ${limpar(e.participantes, 400) || "não informado"}
Responsável pelo registro: ${limpar(e.autor, 200) || "não informado"}
Compromisso de prazo cadastrado: ${comp}

O QUE FOI CONVERSADO (texto digitado pelo usuário):
"""
${limpar(e.relato)}
"""

O QUE FICOU DEFINIDO (texto digitado pelo usuário):
"""
${limpar(e.definido) || "(não preenchido)"}
"""`;
}

async function chamarGemini(prompt: string): Promise<string> {
  const apiKey = Deno.env.get("GEMINI_API_KEY");
  if (!apiKey) throw new Error("GEMINI_API_KEY não configurada.");
  // Reescrever texto não precisa de "raciocínio": com ele ligado (padrão dos Gemini 3) a resposta
  // fica muito mais lenta. Se o modelo recusar o thinkingConfig (400), tenta de novo sem ele.
  const montarCorpo = (comThinking: boolean) => JSON.stringify({
    contents: [{ parts: [{ text: prompt }] }],
    generationConfig: {
      temperature: 0.2,
      responseMimeType: "text/plain",
      ...(comThinking ? { thinkingConfig: { thinkingLevel: "low" } } : {}),
    },
  });
  const prazoFinal = Date.now() + PRAZO_TOTAL_MS;
  let ultimoErro: Error | null = null;

  for (const modelo of GEMINI_MODELOS) {
    let comThinking = true;
    for (let tentativa = 1; tentativa <= 2; tentativa++) {
      const corpo = montarCorpo(comThinking);
      if (Date.now() > prazoFinal) throw ultimoErro ?? new Error("Tempo esgotado.");
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), GEMINI_TIMEOUT_MS);
      let resp: Response;
      try {
        resp = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${modelo}:generateContent`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-goog-api-key": apiKey },
          body: corpo,
          signal: ctrl.signal,
        });
      } catch (e) {
        ultimoErro = new Error(`Rede/timeout em ${modelo}: ${e instanceof Error ? e.message : e}`);
        break;
      } finally {
        clearTimeout(timer);
      }
      if (resp.ok) {
        const dados = await resp.json();
        const partes = dados?.candidates?.[0]?.content?.parts ?? [];
        const texto = partes.map((p: { text?: string }) => p.text ?? "").join("").trim();
        if (texto) return texto;
        ultimoErro = new Error(`Resposta vazia de ${modelo}.`);
        break;
      }
      if (resp.status === 400 && comThinking && tentativa < 2) {
        ultimoErro = new Error(`${modelo} recusou thinkingConfig (400): ${(await resp.text()).slice(0, 200)}`);
        comThinking = false;
        continue;
      }
      if (resp.status === 503 && tentativa < 2 && Date.now() + 1000 < prazoFinal) {
        ultimoErro = new Error(`${modelo} sobrecarregado (503).`);
        await new Promise((r) => setTimeout(r, 1000));
        continue;
      }
      ultimoErro = new Error(`Erro ${resp.status} em ${modelo}: ${(await resp.text()).slice(0, 200)}`);
      break;
    }
  }
  throw ultimoErro ?? new Error("Todos os modelos falharam.");
}

// Tira cercas de código e espaços sobrando que o modelo às vezes devolve.
function sanear(texto: string): string {
  return texto
    .replace(/^```[a-z]*\s*/i, "")
    .replace(/\s*```$/, "")
    .replace(/\r\n/g, "\n")
    // negrito do Markdown (**x**) -> do WhatsApp (*x*)
    .replace(/\*\*([^*\n]+?)\*\*/g, "*$1*")
    .replace(/\*{2,}/g, "*")
    // cabeçalhos Markdown que escapem da instrução
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, 8000);
}

Deno.serve(async (req: Request) => {
  const cors = corsHeaders(req);
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ ok: false, erro: "Método não permitido." }, cors, 405);

  const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

  const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
  if (!token) return json({ ok: false, erro: "Entre no GECOPE." }, cors, 401);
  const { data: { user }, error: erroAuth } = await supabase.auth.getUser(token);
  if (erroAuth || !user) return json({ ok: false, erro: "Sessão expirada." }, cors, 401);

  const { data: perfil } = await supabase.from("app_users").select("role").eq("email", user.email ?? "").maybeSingle();
  if ((perfil?.role ?? "").toLowerCase() !== "admin") {
    return json({ ok: false, erro: "Apenas administradores registram tratativas." }, cors, 403);
  }

  let entrada: Entrada;
  try {
    entrada = await req.json();
  } catch {
    return json({ ok: false, erro: "Corpo inválido." }, cors, 400);
  }
  if (!limpar(entrada.relato)) return json({ ok: false, erro: "Texto da conversa vazio." }, cors, 400);

  try {
    const ata = sanear(await chamarGemini(construirPrompt(entrada)));
    if (!ata) throw new Error("Texto vazio.");
    return json({ ok: true, ata }, cors);
  } catch (e) {
    console.error("[estruturar-tratativa]", e);
    // Só admin chega aqui; o detalhe ajuda a diagnosticar (chave, modelo, cota, timeout).
    const detalhe = e instanceof Error ? e.message : String(e);
    return json({ ok: false, erro: "Não foi possível organizar o texto agora.", detalhe }, cors, 502);
  }
});
