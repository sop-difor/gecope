-- Migração: checklist de Documentação do Aditivo para processo APENAS DE SUPRESSÃO
-- (Processos > Análise Documental).
--
-- Regra nova: quando o processo não tem acréscimo (só supressão), a documentação
-- cobrada é apenas "1. Planilha Orçamentária Validada" e "3. Parecer Técnico".
-- Os demais itens (e a pergunta "É o 1º Aditivo?") ficam sem resposta — gravados
-- como NULL, que o relatório já mostra como "N/A". Para isso as colunas abaixo
-- deixam de ser NOT NULL; a obrigatoriedade continua sendo aplicada no cliente
-- (modules/contratos/contratos.js), como já acontece com os itens condicionais.
--
-- apenas_supressao registra em qual modo o checklist foi preenchido; serve para a
-- tela/relatório e para exigir um novo checklist se o processo deixar de ser (ou
-- passar a ser) apenas de supressão.
--
-- Uso: rode este arquivo no SQL Editor do Supabase (Dashboard > SQL Editor).
-- IMPORTANTE: aplique ANTES de publicar o código novo — sem a coluna, o insert do
-- checklist falha ("column apenas_supressao does not exist").

alter table checklist_documentacao_aditivo
  add column if not exists apenas_supressao boolean not null default false;

alter table checklist_documentacao_aditivo
  alter column eh_primeiro_aditivo         drop not null,
  alter column memoria_calculo             drop not null,
  alter column curva_abc                   drop not null,
  alter column composicao_propria          drop not null,
  alter column docs_assinados_fiscalizacao drop not null;

notify pgrst, 'reload schema';
