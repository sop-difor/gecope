-- Migração: novos itens no Checklist de Documentação do Aditivo
-- (Processos > Análise Documental), logo após "8. Cronograma":
--   9. Parcela Compensatória
--  10. Ficha da Obra Atualizada
--
-- Nullable porque checklists já finalizados antes desta migração não têm essas
-- respostas; no relatório de Análise Documental eles aparecem como "N/A" nesses itens.
--
-- Uso: rode este arquivo no SQL Editor do Supabase (Dashboard > SQL Editor).
-- IMPORTANTE: aplique ANTES de publicar o código novo — sem as colunas, o insert do
-- checklist falha ("column ... does not exist").

alter table checklist_documentacao_aditivo
  add column if not exists parcela_compensatoria         boolean,
  add column if not exists parcela_compensatoria_obs     text,
  add column if not exists ficha_obra_atualizada         boolean,
  add column if not exists ficha_obra_atualizada_obs     text;

-- Faz o PostgREST recarregar o cache do schema.
notify pgrst, 'reload schema';
