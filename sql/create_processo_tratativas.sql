-- ============================================================================
-- create_processo_tratativas.sql — Tratativas com a Fiscalização (03/12/2026)
--
-- Registro, em forma de pequena ata, das conversas da GECOPE com o fiscal sobre um processo:
-- o que foi conversado, o que ficou definido e, opcionalmente, um COMPROMISSO com data
-- prometida pela Fiscalização. Tela: modules/processos/tratativas.js (botão na coluna Ações
-- da aba Processos).
--
-- Decisões do usuário (03/12/2026):
--   * Quem registra: só admin. Quem lê: admin (Diretoria), gerente e o fiscal do processo
--     (somente leitura). A leitura segue a MESMA visibilidade de `processos` (a política de
--     SELECT consulta `processos`, que já aplica o RLS do papel fiscal).
--   * Prazo em dias corridos. "Vencido" NÃO é gravado: a tela calcula (pendente e prazo < hoje).
--   * Cumprimento automático [3]:
--       - compromisso do tipo DESPACHO: quando o processo chega à GECOPE pelo SUITE
--         (processos.suite passa a 'GECOPE');
--       - QUALQUER compromisso pendente: quando o processo fica APROVADO ou ARQUIVADO.
--     Data de cumprimento = suite_data_chegada (chegada) ou o dia da mudança (status).
--   * Repactuar não apaga o atraso: o compromisso antigo fica 'repactuado' e o novo registro
--     aponta para ele (repactua_id). Cumprir depois do prazo fica visível (cumprido_em > prazo).
--   * Ata é permanente: o texto só pode ser corrigido pelo próprio autor nas primeiras 24 h;
--     excluir é só do admin.
--
-- COMO APLICAR: SQL Editor do Supabase, um bloco de cada vez, na ordem.
-- ============================================================================


-- ----------------------------------------------------------------------------
-- [0] CONFIRME ANTES — SOMENTE LEITURA. A tabela não deve existir ainda, e as funções
--     auxiliares meu_papel() / tem_papel_valido() devem existir.
-- ----------------------------------------------------------------------------
select to_regclass('public.processo_tratativas') as ja_existe;
select proname from pg_proc
where pronamespace = 'public'::regnamespace and proname in ('meu_papel', 'tem_papel_valido');


-- ----------------------------------------------------------------------------
-- [1] TABELA E PERMISSÕES. Cole do BEGIN ao COMMIT de uma vez só.
-- ----------------------------------------------------------------------------
BEGIN;

CREATE TABLE public.processo_tratativas (
    id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    processo_id            uuid NOT NULL REFERENCES public.processos(id) ON DELETE CASCADE,
    data_contato           date NOT NULL DEFAULT ((now() AT TIME ZONE 'America/Fortaleza')::date),
    meio                   text NOT NULL DEFAULT 'reuniao'
                           CHECK (meio IN ('reuniao', 'telefone', 'whatsapp', 'email', 'videochamada', 'outro')),
    participantes          text,
    relato                 text NOT NULL CHECK (length(btrim(relato)) > 0),
    definido               text,
    -- Compromisso (opcional; os três primeiros andam juntos)
    compromisso_tipo       text CHECK (compromisso_tipo IN ('despacho', 'documento', 'planilha', 'outro')),
    compromisso_descricao  text,
    compromisso_prazo      date,
    compromisso_situacao   text CHECK (compromisso_situacao IN ('pendente', 'cumprido', 'repactuado', 'cancelado')),
    cumprido_em            date,
    cumprido_por           text,   -- e-mail de quem marcou, 'SUITE' ou 'STATUS: APROVADO/ARQUIVADO'
    repactua_id            uuid REFERENCES public.processo_tratativas(id) ON DELETE SET NULL,
    autor_email            text NOT NULL DEFAULT lower(auth.jwt() ->> 'email'),
    autor_nome             text,
    created_at             timestamptz NOT NULL DEFAULT now(),
    atualizado_em          timestamptz,
    atualizado_por         text,
    CONSTRAINT processo_tratativas_compromisso_completo CHECK (
        (compromisso_tipo IS NULL AND compromisso_prazo IS NULL AND compromisso_situacao IS NULL)
        OR (compromisso_tipo IS NOT NULL AND compromisso_prazo IS NOT NULL AND compromisso_situacao IS NOT NULL)
    ),
    CONSTRAINT processo_tratativas_cumprido_com_data CHECK (
        (compromisso_situacao = 'cumprido') = (cumprido_em IS NOT NULL)
    )
);

COMMENT ON TABLE public.processo_tratativas IS
  'Atas das conversas GECOPE x Fiscalização por processo, com compromisso de prazo opcional. Ver sql/create_processo_tratativas.sql e modules/processos/tratativas.js.';

CREATE INDEX processo_tratativas_processo_idx ON public.processo_tratativas (processo_id, data_contato DESC);
CREATE INDEX processo_tratativas_pendentes_idx ON public.processo_tratativas (processo_id)
    WHERE compromisso_situacao = 'pendente';

ALTER TABLE public.processo_tratativas ENABLE ROW LEVEL SECURITY;

-- Leitura: quem enxerga o processo enxerga as tratativas dele (o RLS de `processos` decide:
-- fiscal só os seus; admin/gerente todos).
CREATE POLICY processo_tratativas_select ON public.processo_tratativas
    FOR SELECT TO authenticated
    USING (
        (select public.tem_papel_valido())
        AND EXISTS (SELECT 1 FROM public.processos p WHERE p.id = processo_tratativas.processo_id)
    );

CREATE POLICY processo_tratativas_insert ON public.processo_tratativas
    FOR INSERT TO authenticated
    WITH CHECK (
        (select public.meu_papel()) = 'admin'
        AND lower(autor_email) = lower(auth.jwt() ->> 'email')
    );

CREATE POLICY processo_tratativas_update ON public.processo_tratativas
    FOR UPDATE TO authenticated
    USING ((select public.meu_papel()) = 'admin')
    WITH CHECK ((select public.meu_papel()) = 'admin');

CREATE POLICY processo_tratativas_delete ON public.processo_tratativas
    FOR DELETE TO authenticated
    USING ((select public.meu_papel()) = 'admin');

GRANT SELECT, INSERT, UPDATE, DELETE ON public.processo_tratativas TO authenticated;

COMMIT;


-- ----------------------------------------------------------------------------
-- [2] REGRAS DA ATA. Cole do BEGIN ao COMMIT de uma vez só.
--   [A] BEFORE INSERT/UPDATE: campos de identidade não mudam; o texto só é corrigido pelo
--       autor nas primeiras 24 h; mudar a situação carimba atualizado_*.
--       Gravações sem usuário (gatilho de [3], service_role) passam.
--   [B] AFTER INSERT: o registro que repactua um compromisso marca o anterior como
--       'repactuado' (o anterior precisa estar pendente e ser do mesmo processo).
-- ----------------------------------------------------------------------------
BEGIN;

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

DROP TRIGGER IF EXISTS trg_processo_tratativas_protege ON public.processo_tratativas;
CREATE TRIGGER trg_processo_tratativas_protege
    BEFORE INSERT OR UPDATE ON public.processo_tratativas
    FOR EACH ROW EXECUTE FUNCTION public.processo_tratativas_protege();

CREATE OR REPLACE FUNCTION public.processo_tratativas_repactuar()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
    n int;
BEGIN
    IF NEW.repactua_id IS NULL THEN
        RETURN NEW;
    END IF;
    UPDATE public.processo_tratativas
       SET compromisso_situacao = 'repactuado'
     WHERE id = NEW.repactua_id
       AND processo_id = NEW.processo_id
       AND compromisso_situacao = 'pendente';
    GET DIAGNOSTICS n = ROW_COUNT;
    IF n = 0 THEN
        RAISE EXCEPTION 'O compromisso a repactuar não está mais pendente (ou é de outro processo). Atualize a janela.';
    END IF;
    RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_processo_tratativas_repactuar ON public.processo_tratativas;
CREATE TRIGGER trg_processo_tratativas_repactuar
    AFTER INSERT ON public.processo_tratativas
    FOR EACH ROW EXECUTE FUNCTION public.processo_tratativas_repactuar();

COMMIT;


-- ----------------------------------------------------------------------------
-- [3] CUMPRIMENTO AUTOMÁTICO (gatilho em `processos`). Cole do BEGIN ao COMMIT.
--     Vale para todos os caminhos de escrita (sincronizar-suite, tela, SQL).
-- ----------------------------------------------------------------------------
BEGIN;

CREATE OR REPLACE FUNCTION public.processos_cumprir_tratativas()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
    v_hoje    date := (now() AT TIME ZONE 'America/Fortaleza')::date;
    v_status  text := upper(btrim(coalesce(NEW.status, '')));
    v_chegada date;
BEGIN
    -- Processo aprovado ou arquivado: nenhum compromisso fica pendente.
    IF v_status IN ('APROVADO', 'ARQUIVADO')
       AND upper(btrim(coalesce(OLD.status, ''))) IS DISTINCT FROM v_status THEN
        UPDATE public.processo_tratativas
           SET compromisso_situacao = 'cumprido',
               cumprido_em = v_hoje,
               cumprido_por = 'STATUS: ' || v_status
         WHERE processo_id = NEW.id
           AND compromisso_situacao = 'pendente';
    END IF;

    -- Chegou à GECOPE pelo SUITE: o despacho prometido aconteceu.
    IF upper(btrim(coalesce(NEW.suite, ''))) = 'GECOPE'
       AND upper(btrim(coalesce(OLD.suite, ''))) <> 'GECOPE' THEN
        BEGIN
            v_chegada := (nullif(NEW.suite_data_chegada::text, '')::timestamptz AT TIME ZONE 'America/Fortaleza')::date;
        EXCEPTION WHEN others THEN
            v_chegada := NULL;
        END;
        UPDATE public.processo_tratativas
           SET compromisso_situacao = 'cumprido',
               cumprido_em = coalesce(v_chegada, v_hoje),
               cumprido_por = 'SUITE'
         WHERE processo_id = NEW.id
           AND compromisso_tipo = 'despacho'
           AND compromisso_situacao = 'pendente';
    END IF;

    RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_processos_cumprir_tratativas ON public.processos;
CREATE TRIGGER trg_processos_cumprir_tratativas
    AFTER UPDATE OF status, suite ON public.processos
    FOR EACH ROW EXECUTE FUNCTION public.processos_cumprir_tratativas();

COMMIT;


-- ----------------------------------------------------------------------------
-- [4] CONFERÊNCIA — SOMENTE LEITURA.
-- ----------------------------------------------------------------------------
select policyname, cmd from pg_policies where tablename = 'processo_tratativas' order by cmd;
select tgname from pg_trigger
where tgrelid in ('public.processo_tratativas'::regclass, 'public.processos'::regclass)
  and tgname like '%tratativas%';
