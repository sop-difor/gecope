-- ============================================================================
-- add_tratativas_ata_estruturada.sql — Texto estruturado das tratativas (03/12/2026)
--
-- O admin digita a conversa livremente; ao salvar, a tela (modules/processos/tratativas.js)
-- chama a Edge Function `estruturar-tratativa` (Gemini), que devolve o registro reorganizado
-- em seções (📋 REGISTRO DE REUNIÃO, 🔹 pendências, 🎯 definição e prazo, 👥 participantes,
-- 📝 registro). Esse texto vai para a nova coluna `ata_estruturada`. Os campos digitados
-- (relato, definido, participantes) continuam gravados como estão: são a fonte da verdade e
-- seguem visíveis em "Ver texto original". Se a função falhar, a tratativa é salva sem o
-- texto estruturado (coluna nula) e a tela mostra os campos digitados, como antes.
--
-- A coluna entra na mesma regra do texto: só o autor corrige, nas primeiras 24 h.
--
-- COMO APLICAR: SQL Editor do Supabase, cole do BEGIN ao COMMIT de uma vez só.
-- Depois: supabase functions deploy estruturar-tratativa
-- ============================================================================

BEGIN;

ALTER TABLE public.processo_tratativas
    ADD COLUMN IF NOT EXISTS ata_estruturada text;

COMMENT ON COLUMN public.processo_tratativas.ata_estruturada IS
  'Registro reorganizado pela IA (Edge Function estruturar-tratativa) a partir de relato/definido/participantes. Nulo se a IA falhou.';

CREATE OR REPLACE FUNCTION public.processo_tratativas_protege()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
    v_email text := lower(auth.jwt() ->> 'email');
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW.compromisso_tipo IS NOT NULL AND NEW.compromisso_situacao IS NULL THEN
            NEW.compromisso_situacao := 'pendente';
        END IF;
        IF NEW.repactua_id IS NOT NULL AND NEW.compromisso_tipo IS NULL THEN
            RAISE EXCEPTION 'Repactuação precisa de um novo compromisso com prazo.';
        END IF;
        RETURN NEW;
    END IF;

    -- UPDATE
    IF NEW.processo_id IS DISTINCT FROM OLD.processo_id
       OR NEW.autor_email IS DISTINCT FROM OLD.autor_email
       OR NEW.created_at IS DISTINCT FROM OLD.created_at
       OR NEW.repactua_id IS DISTINCT FROM OLD.repactua_id THEN
        RAISE EXCEPTION 'Processo, autor, data de criação e vínculo de repactuação de uma tratativa não podem ser alterados.';
    END IF;

    IF v_email IS NOT NULL AND (
           NEW.data_contato IS DISTINCT FROM OLD.data_contato
        OR NEW.meio IS DISTINCT FROM OLD.meio
        OR NEW.participantes IS DISTINCT FROM OLD.participantes
        OR NEW.relato IS DISTINCT FROM OLD.relato
        OR NEW.definido IS DISTINCT FROM OLD.definido
        OR NEW.ata_estruturada IS DISTINCT FROM OLD.ata_estruturada
        OR NEW.compromisso_tipo IS DISTINCT FROM OLD.compromisso_tipo
        OR NEW.compromisso_descricao IS DISTINCT FROM OLD.compromisso_descricao
        OR NEW.compromisso_prazo IS DISTINCT FROM OLD.compromisso_prazo) THEN
        IF v_email <> lower(OLD.autor_email) OR OLD.created_at < now() - interval '24 hours' THEN
            RAISE EXCEPTION 'O texto da tratativa só pode ser corrigido pelo autor nas primeiras 24 horas. Para mudar o prazo, use Repactuar.';
        END IF;
    END IF;

    IF NEW.compromisso_situacao IS DISTINCT FROM OLD.compromisso_situacao THEN
        IF NEW.compromisso_situacao <> 'cumprido' THEN
            NEW.cumprido_em := NULL;
            NEW.cumprido_por := NULL;
        END IF;
    END IF;

    NEW.atualizado_em := now();
    NEW.atualizado_por := coalesce(v_email, 'SISTEMA');
    RETURN NEW;
END;
$function$;

COMMIT;

-- Conferência (somente leitura)
select column_name from information_schema.columns
where table_schema = 'public' and table_name = 'processo_tratativas' and column_name = 'ata_estruturada';
