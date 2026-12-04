-- ============================================================================
-- add_arquivamento_manual.sql — arquivamento decidido pela GECOPE não é desfeito pelo SUITE
-- (04/12/2026)
--
-- Problema: a `sincronizar-suite` trata todo processo com status ARQUIVADO como se tivesse sido
-- arquivado PELO SUITE. Na rechecagem (logo na rodada seguinte, porque `arquivado_check_em`
-- está vazio ou velho), ela vê que no SUITE a sigla não é ARQUIVADO, entende que o processo
-- "voltou a tramitar" e devolve o status salvo em `status_pre_arquivamento`. Resultado: o
-- arquivamento feito pela equipe na tela é desfeito minutos depois.
--
-- Solução: a coluna `arquivado_manual` diz QUEM arquivou.
--   * true  = arquivado pela GECOPE (tela, qualquer usuário). A sincronização continua
--             atualizando sigla/histórico do SUITE, mas NUNCA desarquiva sozinha.
--   * false = arquivado pela sincronização (sigla ARQUIVADO no SUITE) — mantém a reativação
--             automática de antes.
-- Quem preenche é o gatilho `trg_processos_arquivamento_origem` (BEFORE), para valer em todos
-- os caminhos de escrita sem depender da tela: ao ENTRAR em ARQUIVADO, é manual se o UPDATE
-- não veio da sincronização (`atualizado_por` <> 'AUTOMAÇÃO SUITE'); ao SAIR, volta a false;
-- enquanto continua ARQUIVADO, fica como estava (a tela não consegue mudar à mão).
-- Ordem dos BEFORE (por nome): roda depois de trg_processos_apenso_status, então enxerga o
-- status final do apenso. Apenso arquivado pela cascata do principal fica como manual, o que
-- é indiferente: a sincronização não reativa apensos.
--
-- Para desfazer um arquivamento manual: mudar o status na tela, como sempre.
--
-- COMO APLICAR: SQL Editor do Supabase, um bloco de cada vez, na ordem. Depois publicar a
-- `sincronizar-suite` (ela passa a ler `arquivado_manual`). Publicar a função ANTES deste
-- script quebra a rodada (coluna inexistente no select).
-- ============================================================================


-- ----------------------------------------------------------------------------
-- [0] CONFIRME ANTES — SOMENTE LEITURA.
--     Processos hoje arquivados no GECOPE, com a sigla do SUITE e quem gravou por último.
--     Os que têm suite <> 'ARQUIVADO' e atualizado_por <> 'AUTOMAÇÃO SUITE' serão marcados
--     como manuais no bloco [1].
-- ----------------------------------------------------------------------------
select processo, status, suite, atualizado_por, status_pre_arquivamento, ultima_atualizacao
from public.processos
where upper(coalesce(status, '')) = 'ARQUIVADO'
order by ultima_atualizacao desc nulls last;


-- ----------------------------------------------------------------------------
-- [1] COLUNA + MARCAÇÃO DOS ARQUIVADOS QUE JÁ EXISTEM (antes do gatilho, de propósito: o
--     gatilho não deixa mudar a marca de quem continua ARQUIVADO).
-- ----------------------------------------------------------------------------
BEGIN;

ALTER TABLE public.processos
  ADD COLUMN IF NOT EXISTS arquivado_manual boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN public.processos.arquivado_manual IS
  'true = arquivado pela GECOPE; a sincronizar-suite não desarquiva. Mantida pelo gatilho trg_processos_arquivamento_origem.';

UPDATE public.processos
   SET arquivado_manual = true
 WHERE upper(coalesce(status, '')) = 'ARQUIVADO'
   AND upper(coalesce(suite, '')) <> 'ARQUIVADO'
   AND coalesce(atualizado_por, '') <> 'AUTOMAÇÃO SUITE';

COMMIT;


-- ----------------------------------------------------------------------------
-- [2] GATILHO
-- ----------------------------------------------------------------------------
BEGIN;

CREATE OR REPLACE FUNCTION public.processos_arquivamento_origem()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  v_arquivado boolean := upper(coalesce(NEW.status, '')) = 'ARQUIVADO';
  v_era_arquivado boolean := TG_OP = 'UPDATE' AND upper(coalesce(OLD.status, '')) = 'ARQUIVADO';
BEGIN
  IF NOT v_arquivado THEN
    NEW.arquivado_manual := false;
  ELSIF v_era_arquivado THEN
    NEW.arquivado_manual := OLD.arquivado_manual;
  ELSE
    NEW.arquivado_manual := coalesce(NEW.atualizado_por, '') <> 'AUTOMAÇÃO SUITE';
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_processos_arquivamento_origem ON public.processos;
CREATE TRIGGER trg_processos_arquivamento_origem
  BEFORE INSERT OR UPDATE ON public.processos
  FOR EACH ROW EXECUTE FUNCTION public.processos_arquivamento_origem();

REVOKE ALL ON FUNCTION public.processos_arquivamento_origem() FROM PUBLIC, anon, authenticated;

COMMIT;


-- ----------------------------------------------------------------------------
-- [3] CONFERÊNCIA — SOMENTE LEITURA.
-- ----------------------------------------------------------------------------
select arquivado_manual, count(*)
from public.processos
where upper(coalesce(status, '')) = 'ARQUIVADO'
group by 1;
