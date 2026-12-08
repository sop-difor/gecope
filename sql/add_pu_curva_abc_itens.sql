-- Migração: preço unitário (PU) nos itens da Curva ABC
--
-- A matriz do replanilhamento do SIGSOP passou a trazer a coluna "P.U. Vigente"
-- (dez/2026). A tabela da Curva ABC mostra esse valor na coluna PU; esta coluna
-- guarda o PU para a versão salva reabrir com ele.
--
-- Versões salvas antes desta migração ficam com pu nulo: ao reabrir, o sistema
-- calcula o PU por valor ÷ quantidade (replanilhado, acréscimo ou supressão).
-- Enquanto ela não for rodada, salvar uma versão continua funcionando (sem o PU).
--
-- Uso: rode no SQL Editor do Supabase. Seguro rodar de novo.

alter table curva_abc_itens add column if not exists pu numeric;
