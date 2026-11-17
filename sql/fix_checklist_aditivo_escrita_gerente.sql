-- ============================================================================
-- fix_checklist_aditivo_escrita_gerente.sql — 17/11/2026
--
-- Libera para o papel 'gerente' (Diretor) criar e excluir versões do Checklist de
-- Documentação do Aditivo (Processos > Gerenciar Processo > Análise Documental).
-- Antes só 'admin' podia escrever; gerente já lia (checklist_aditivo_pode_ler).
--
-- As políticas checklist_aditivo_insert / checklist_aditivo_delete já chamam
-- (select checklist_aditivo_pode_escrever()), então basta trocar o corpo da função.
-- Corpo de partida: definição ao vivo lida via pg_get_functiondef em 17/11/2026
-- (search_path vazio, comparação de e-mail case-insensitive) — só a lista de papéis muda.
--
-- Front-end correspondente: modules/contratos/contratos.js (podeGravarChecklistAditivo).
-- ============================================================================

create or replace function public.checklist_aditivo_pode_escrever()
 returns boolean
 language sql
 stable security definer
 set search_path to ''
as $function$
  select exists (select 1 from public.app_users u
    where lower(u.email) = lower(auth.jwt() ->> 'email') and lower(u.role) in ('admin', 'gerente')); $function$;
