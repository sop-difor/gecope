-- Migração: Composições — custo unitário gravado no banco + vínculo de cópia da SOP
-- (reformulação do módulo Composições, fase 0 — 10/12/2026).
--
-- O que faz:
--   1. cria composicoes_biblioteca.custo_unitario (numeric, 2 casas): o custo final da
--      composição, para a lista mostrar e ordenar por preço sem abrir os itens;
--   2. cria composicoes_biblioteca.origem_sop_codigo (text): quando uma composição própria
--      for criada a partir de uma da SOP, guarda o código da original ("Baseada na SOP X");
--   3. cria um trigger que recalcula custo_unitario sempre que itens, BDI ou desconto mudam
--      (o front-end não precisa enviar o valor, e ele nunca fica desatualizado);
--   4. preenche custo_unitario das composições que já existem.
--
-- Regra de cálculo (a mesma de modules/composicoes/composicoes_motor.js — decidida em
-- 10/12/2026): soma preço × coeficiente de todos os itens SEM arredondar, aplica BDI e
-- desconto e arredonda só o resultado final para 2 casas.
--   custo_unitario = round(Σ(preço × coef) × (1 + BDI/100) × (1 − desconto/100), 2)
-- Conferido em 10/12/2026: o motor em JS e esta fórmula dão o mesmo valor nas 2.894
-- composições do banco.
--
-- Sobre o trigger de permissão: o preenchimento roda no SQL Editor (sem JWT), onde o
-- trg_composicoes_pode_atualizar recusaria a mudança. Por isso ele é desligado e religado
-- DENTRO da mesma transação (mesmo padrão de fix_composicoes_criador_email.sql). Se qualquer
-- passo falhar, tudo é revertido.
--
-- Ordem dos triggers: o Postgres dispara os BEFORE em ordem alfabética, então
-- trg_composicoes_calcular_custo roda antes de trg_composicoes_pode_atualizar. Um comentário
-- (UPDATE só de comentarios_revisao/status) não dispara o cálculo (UPDATE OF itens, bdi,
-- desconto) e segue liberado para qualquer papel, como hoje.
--
-- Idempotente: pode rodar de novo.
-- Uso: SQL Editor do Supabase (Dashboard > SQL Editor). Precisa estar aplicada antes do
-- código novo: a lista lê custo_unitario e origem_sop_codigo, e o editor grava origem_sop_codigo.

BEGIN;

ALTER TABLE public.composicoes_biblioteca
  ADD COLUMN IF NOT EXISTS custo_unitario    numeric(14,2),
  ADD COLUMN IF NOT EXISTS origem_sop_codigo text;

-- Número a partir do texto gravado: "22,29", "1.234,56", "1234.56", "27,62%", vazio → 0.
-- Mesmo comportamento de ComposicoesMotor.num.
CREATE OR REPLACE FUNCTION public.composicao_num(v text)
 RETURNS numeric
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO ''
AS $function$
DECLARE
  s text := replace(rtrim(btrim(coalesce(v, '')), '%'), ' ', '');
BEGIN
  IF s = '' THEN RETURN 0; END IF;
  IF position(',' in s) > 0 THEN
    s := replace(replace(s, '.', ''), ',', '.');
  END IF;
  RETURN s::numeric;
EXCEPTION WHEN others THEN
  RETURN 0;
END;
$function$;

CREATE OR REPLACE FUNCTION public.composicao_custo_unitario(p_itens jsonb, p_bdi text, p_desconto text)
 RETURNS numeric
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  SELECT round(
           coalesce((
             SELECT sum(public.composicao_num(e ->> 'preco') * public.composicao_num(e ->> 'coeficiente'))
               FROM jsonb_array_elements(
                      CASE WHEN jsonb_typeof(p_itens) = 'array' THEN p_itens ELSE '[]'::jsonb END
                    ) AS e
           ), 0)
           * (1 + public.composicao_num(p_bdi) / 100)
           * (1 - public.composicao_num(p_desconto) / 100),
         2);
$function$;

CREATE OR REPLACE FUNCTION public.composicoes_calcular_custo()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
BEGIN
  NEW.custo_unitario := public.composicao_custo_unitario(NEW.itens, NEW.bdi, NEW.desconto);
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_composicoes_calcular_custo ON public.composicoes_biblioteca;
CREATE TRIGGER trg_composicoes_calcular_custo
  BEFORE INSERT OR UPDATE OF itens, bdi, desconto ON public.composicoes_biblioteca
  FOR EACH ROW EXECUTE FUNCTION public.composicoes_calcular_custo();

-- Preenchimento das composições existentes.
ALTER TABLE public.composicoes_biblioteca DISABLE TRIGGER trg_composicoes_pode_atualizar;

UPDATE public.composicoes_biblioteca
   SET custo_unitario = public.composicao_custo_unitario(itens, bdi, desconto)
 WHERE custo_unitario IS DISTINCT FROM public.composicao_custo_unitario(itens, bdi, desconto);

ALTER TABLE public.composicoes_biblioteca ENABLE TRIGGER trg_composicoes_pode_atualizar;

-- Para a lista nova (ordenar/filtrar por preço).
CREATE INDEX IF NOT EXISTS composicoes_biblioteca_custo_unitario_idx
  ON public.composicoes_biblioteca (custo_unitario);

-- Conferência: aborta (e reverte tudo) se sobrou linha com itens e sem custo, ou se o
-- trigger de permissão não voltou a ficar ativo.
DO $$
DECLARE
  v_sem_custo int;
  v_trigger   char;
BEGIN
  SELECT count(*) INTO v_sem_custo FROM public.composicoes_biblioteca
   WHERE itens IS NOT NULL AND custo_unitario IS NULL;
  SELECT tgenabled INTO v_trigger FROM pg_trigger
   WHERE tgrelid = 'public.composicoes_biblioteca'::regclass AND tgname = 'trg_composicoes_pode_atualizar';

  IF v_sem_custo > 0 THEN
    RAISE EXCEPTION 'Ainda há % composição(ões) com itens e sem custo_unitario.', v_sem_custo;
  END IF;
  IF v_trigger IS DISTINCT FROM 'O' THEN
    RAISE EXCEPTION 'O trigger trg_composicoes_pode_atualizar não ficou habilitado (tgenabled = %).', v_trigger;
  END IF;
END $$;

COMMIT;

-- Faz o PostgREST recarregar o cache do schema.
NOTIFY pgrst, 'reload schema';

-- Depois de aplicar, conferir (esperado: 2.894 linhas, nenhuma sem custo):
--   select usuario = 'SOP' as sop, count(*), count(custo_unitario) com_custo,
--          min(custo_unitario), max(custo_unitario)
--     from public.composicoes_biblioteca group by 1;
