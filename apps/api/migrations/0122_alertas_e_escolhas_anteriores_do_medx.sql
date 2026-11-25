-- ===========================================================================
-- OS ALERTAS AO OPERADOR E AS ESCOLHAS ANTERIORES DO MEDX (spec
-- `medx-o-que-e-desta-clinica` R10.1, R5 LG-7; ticket T6c). Forward-only,
-- EXPAND: uma tabela nova e uma função nova, nada removido.
--
--  1. Alertas ao Operador (R10.1, LG R-1). Até aqui eram só `console.warn`, que
--     o Operador não vê. Agora cada evento do catálogo vira uma linha da
--     clínica onde aconteceu: o TIPO e os instantes, e nada mais — nenhum nome
--     de unidade, de setor, de paciente ou de outra clínica, nenhum id do MedX.
--     Um alerta ABERTO (não visto) por clínica e tipo: repetir o evento conta
--     ocorrências e atualiza o último instante, em vez de criar uma linha por
--     rodada (o worker roda a cada poucos minutos).
--  2. As escolhas anteriores (LG-7), para "Marcar escolha como errada" depois
--     de sair da tela: as escolhas inativas desta clínica, com o nome da
--     unidade e do setor TIRADOS DA TRILHA (a escolha que sai não guarda cópia
--     do nome; a trilha das escolhas já o guarda por contrato mais 5 anos, R10).
--
-- `fir_migrate` tem BYPASSRLS: dentro da função SECURITY DEFINER, o filtro
-- `clinica_id = app_clinica_id()` é ESCRITO em toda consulta.
-- ===========================================================================
SELECT set_config('app.pessoa_id', 'sistema', true);

-- ---------------------------------------------------------------------------
-- 1. OS ALERTAS AO OPERADOR.
-- ---------------------------------------------------------------------------
CREATE TABLE alertas_do_medx (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinica_id   uuid NOT NULL REFERENCES clinicas (id),
  -- O catálogo da R10.1. Um tipo novo é uma migration nova (e uma mensagem
  -- nova no catálogo da API), nunca texto livre.
  tipo         text NOT NULL CHECK (tipo IN (
                 'rodada_fora_do_filtro',   -- rodada abortada por item fora do setor ou da unidade
                 'chave_da_conta_trocada',  -- "Trocar a chave da conta"
                 'troca_de_escolha',        -- troca da unidade ou do setor
                 'mudanca_de_conta',        -- a clínica mudou de conta do MedX
                 'conta_ambigua',           -- "Conta do MedX ambígua"
                 'conta_em_clinica_nova')), -- a mesma conta ligada numa clínica nova
  em           timestamptz NOT NULL DEFAULT now(),
  ultima_em    timestamptz NOT NULL DEFAULT now(),
  ocorrencias  integer NOT NULL DEFAULT 1 CHECK (ocorrencias >= 1),
  visto_em     timestamptz,
  visto_por    uuid REFERENCES operadores (id),
  CONSTRAINT alerta_visto_inteiro CHECK ((visto_em IS NULL) = (visto_por IS NULL)),
  CONSTRAINT alerta_ultima_depois_da_primeira CHECK (ultima_em >= em)
);
-- Um aberto por clínica e tipo: é o alvo do `ON CONFLICT` de quem alerta.
CREATE UNIQUE INDEX alerta_do_medx_aberto_unico ON alertas_do_medx (clinica_id, tipo) WHERE visto_em IS NULL;
CREATE INDEX alertas_do_medx_por_clinica ON alertas_do_medx (clinica_id, ultima_em DESC);
COMMENT ON TABLE alertas_do_medx IS
  'Os alertas ao Operador do MedX por grupo (spec medx-o-que-e-desta-clinica R10.1): só o tipo do '
  'catálogo e os instantes. Nenhum nome nem id externo. Retenção: o visto, 90 dias depois de visto; '
  'o aberto, até ser visto (docs/compliance/retencao.md).';

ALTER TABLE alertas_do_medx ENABLE ROW LEVEL SECURITY;
ALTER TABLE alertas_do_medx FORCE  ROW LEVEL SECURITY;
CREATE POLICY alertas_do_medx_por_clinica ON alertas_do_medx
  USING (clinica_id = app_clinica_id()) WITH CHECK (clinica_id = app_clinica_id());

-- O DELETE só alcança o alerta VISTO há mais de 90 dias (a retenção). Um
-- gatilho, e não uma policy por comando, porque toda policy da tabela tem de
-- ter USING e WITH CHECK pela clínica (`isolamento-de-clinica.test.ts`).
-- Nenhum papel apaga um alerta que o Operador não viu.
CREATE FUNCTION alerta_do_medx_so_sai_pela_retencao() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF OLD.visto_em IS NULL OR OLD.visto_em >= now() - interval '90 days' THEN
    RAISE EXCEPTION 'o alerta do MedX só sai 90 dias depois de visto'
      USING ERRCODE = '23514', CONSTRAINT = 'alerta_do_medx_so_pela_retencao';
  END IF;
  RETURN OLD;
END $$;
CREATE TRIGGER alerta_do_medx_so_sai_pela_retencao
  BEFORE DELETE ON alertas_do_medx
  FOR EACH ROW EXECUTE FUNCTION alerta_do_medx_so_sai_pela_retencao();

REVOKE ALL ON alertas_do_medx FROM PUBLIC, fir_app, fir_painel, fir_carteira, fir_portal, fir_integracoes;
-- O worker alerta (e repete) e aplica a retenção; o painel alerta (troca de
-- escolha, troca da chave), lista e marca como visto. O balcão, nada.
GRANT SELECT, INSERT ON alertas_do_medx TO fir_integracoes, fir_painel;
GRANT UPDATE (ultima_em, ocorrencias) ON alertas_do_medx TO fir_integracoes;
GRANT DELETE ON alertas_do_medx TO fir_integracoes;
GRANT UPDATE (ultima_em, ocorrencias, visto_em, visto_por) ON alertas_do_medx TO fir_painel;

-- Sem trilha, por decisão (registro `ENTIDADES_SEM_TRILHA_POR_DECISAO`): não
-- tem dado pessoal, e cada rodada repetida reescreveria a linha — a trilha
-- guardaria por 5 anos uma linha por rodada. Quem viu fica na própria linha.

-- ---------------------------------------------------------------------------
-- 2. AS ESCOLHAS ANTERIORES (LG-7). Só desta clínica; nunca a ativa; nunca a
--    impressão. As inativas que a retenção ainda não apagou (90 dias) e as
--    marcadas como erradas.
--
--    O nome da unidade e do setor de uma escolha são o estado da integração
--    no instante em que ela nasceu. A trilha de UPDATE guarda só o que mudou
--    (`registrar_auditoria`), então o nome de cada um é o do último registro
--    da trilha, até esse instante, em que a coluna aparece no `para`.
-- ---------------------------------------------------------------------------
CREATE FUNCTION escolhas_anteriores_do_medx()
  RETURNS TABLE (escolha_id uuid, unidade_nome text, setor_nome text, ativa_de timestamptz,
                 ativa_ate timestamptz, cartoes_abertos integer, marcada_errada_em timestamptz)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  WITH ids AS (
    SELECT coalesce(e.escolha_id, x.escolha_id) AS escolha_id, e.inativa_desde, x.marcada_em
      FROM (SELECT ei.escolha_id, ei.inativa_desde FROM escolhas_inativas_do_medx ei
             WHERE ei.clinica_id = app_clinica_id() AND ei.escolha_id IS NOT NULL) e
      FULL JOIN (SELECT ee.escolha_id, ee.marcada_em FROM escolhas_erradas_do_medx ee
                  WHERE ee.clinica_id = app_clinica_id()) x ON x.escolha_id = e.escolha_id
  )
  SELECT ids.escolha_id, un.v, se.v,
         coalesce(nasceu.escolhida_em, nasceu.em),
         coalesce(ids.inativa_desde, saiu.em),
         cartoes_abertos_da_escolha_do_medx(ids.escolha_id),
         ids.marcada_em
    FROM ids
    LEFT JOIN LATERAL (
      SELECT a.id, a.em, (a.para ->> 'escolhida_em')::timestamptz AS escolhida_em
        FROM auditoria a
       WHERE a.clinica_id = app_clinica_id() AND a.entidade = 'integracoes_da_clinica'
         AND a.para ->> 'escolha_id' = ids.escolha_id::text
       ORDER BY a.id LIMIT 1
    ) nasceu ON true
    LEFT JOIN LATERAL (
      SELECT a.para ->> 'unidade_nome' AS v
        FROM auditoria a
       WHERE a.clinica_id = app_clinica_id() AND a.entidade = 'integracoes_da_clinica'
         AND a.id <= nasceu.id AND a.para ? 'unidade_nome'
       ORDER BY a.id DESC LIMIT 1
    ) un ON true
    LEFT JOIN LATERAL (
      SELECT a.para ->> 'setor_nome' AS v
        FROM auditoria a
       WHERE a.clinica_id = app_clinica_id() AND a.entidade = 'integracoes_da_clinica'
         AND a.id <= nasceu.id AND a.para ? 'setor_nome'
       ORDER BY a.id DESC LIMIT 1
    ) se ON true
    LEFT JOIN LATERAL (
      SELECT a.em
        FROM auditoria a
       WHERE a.clinica_id = app_clinica_id() AND a.entidade = 'integracoes_da_clinica'
         AND a.de ->> 'escolha_id' = ids.escolha_id::text AND a.para ? 'escolha_id'
       ORDER BY a.id LIMIT 1
    ) saiu ON true
   WHERE app_clinica_id() IS NOT NULL
     AND ids.escolha_id IS DISTINCT FROM (
           SELECT i.escolha_id FROM integracoes_da_clinica i
            WHERE i.clinica_id = app_clinica_id() AND i.provedor = 'medx')
   ORDER BY coalesce(ids.inativa_desde, saiu.em) DESC NULLS LAST, ids.escolha_id
$$;

REVOKE ALL ON FUNCTION escolhas_anteriores_do_medx() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION escolhas_anteriores_do_medx() TO fir_painel;

-- ---------------------------------------------------------------------------
-- 3. GUARDA PÓS-MIGRATION.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  v_papel text;
BEGIN
  FOR v_papel IN SELECT rolname FROM pg_roles
                  WHERE NOT rolsuper AND rolname <> 'fir_migrate' AND rolname !~ '^pg_' LOOP
    IF has_function_privilege(v_papel, 'escolhas_anteriores_do_medx()', 'EXECUTE')
       IS DISTINCT FROM (v_papel = 'fir_painel') THEN
      RAISE EXCEPTION '0122: EXECUTE de escolhas_anteriores_do_medx() para % está errado', v_papel;
    END IF;
    IF v_papel NOT IN ('fir_painel', 'fir_integracoes')
       AND (has_table_privilege(v_papel, 'alertas_do_medx', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
            OR has_any_column_privilege(v_papel, 'alertas_do_medx', 'SELECT, INSERT, UPDATE, REFERENCES')) THEN
      RAISE EXCEPTION '0122: o papel % tem privilégio em alertas_do_medx', v_papel;
    END IF;
  END LOOP;
  -- O worker não marca como visto; o painel não apaga.
  IF has_column_privilege('fir_integracoes', 'alertas_do_medx', 'visto_em', 'UPDATE')
     OR has_column_privilege('fir_integracoes', 'alertas_do_medx', 'tipo', 'UPDATE')
     OR has_table_privilege('fir_painel', 'alertas_do_medx', 'DELETE')
     OR has_column_privilege('fir_painel', 'alertas_do_medx', 'tipo', 'UPDATE')
     OR has_column_privilege('fir_painel', 'alertas_do_medx', 'clinica_id', 'UPDATE') THEN
    RAISE EXCEPTION '0122: privilégio de escrita em alertas_do_medx está errado';
  END IF;
  IF NOT (SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE relname = 'alertas_do_medx') THEN
    RAISE EXCEPTION '0122: alertas_do_medx sem RLS forçada';
  END IF;
END $$;
