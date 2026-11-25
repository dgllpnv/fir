-- ===========================================================================
-- A CONTA DO MEDX TAMBÉM PELA CHAVE (spec `medx-o-que-e-desta-clinica` R1,
-- NG-1-v2; ticket T2). Forward-only.
--
-- A 0116 resolvia a conta só pelas impressões das unidades. Quando o MedX
-- corrige o documento de TODAS as unidades que a chave alcança (uma conta de
-- uma unidade só é o caso comum), nenhuma impressão nova cruza as antigas, e
-- o resolver criava uma conta nova: a clínica "mudava de conta" sem mudar de
-- nada, perdia a autorização do titular e os vínculos de paciente (R7, R8).
--
-- A R1 já diz como deve ser: "a mesma `impressao_da_chave` aponta sempre para
-- a mesma conta" e "uma unidade cujo documento mudou ganha impressão nova, mas
-- continua na mesma conta". Por isso o resolver passa a receber também a
-- impressão da chave do teste, e a conta em que ela é a VIGENTE entra no
-- conjunto de candidatas, junto com as das impressões:
--   - uma candidata: é ela, e as impressões vistas se juntam a ela;
--   - nenhuma: conta nova;
--   - duas ou mais (a chave é vigente numa conta e as unidades estão em
--     outra): NULL, "Conta do MedX ambígua" — nada se funde sozinho.
--
-- Quem chama (o teste de conexão, T2) só passa a chave quando ela já foi
-- PROVADA nesta conta — o último teste dela nesta clínica foi verde e caiu
-- aqui. A chave recém-colada ou trocada ("Trocar a chave da conta" muda a
-- vigente antes de qualquer teste) não serve de prova: com ela, um token de
-- outra conta juntaria as unidades dessa outra conta a esta (SG-10).
--
-- O segundo parâmetro tem DEFAULT NULL: a chamada de um argumento continua
-- valendo e se comporta como a da 0116.
--
-- E o gatilho da R3 passa a conferir a R2 ANTES da chave vigente. Na 0116, uma
-- clínica de OUTRO grupo que testasse outro token da conta recebia "esta conta
-- já está ligada com outra chave": a recusa dizia que a conta existe em outro
-- lugar, e o SG-4 pede uma frase só para toda recusa do grupo. Agora fora do
-- grupo é sempre "não pode ser usada nesta clínica"; "outra chave" só para
-- quem é do grupo. É a mesma ordem de `conta_do_medx_admissivel()`.
-- ===========================================================================
SELECT set_config('app.pessoa_id', 'sistema', true);

DROP FUNCTION resolver_conta_do_medx(text[]);

CREATE FUNCTION resolver_conta_do_medx(p_impressoes text[], p_impressao_da_chave text DEFAULT NULL)
  RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v        text[];
  v_imp    text;
  v_contas uuid[];
  v_conta  uuid;
BEGIN
  IF app_clinica_id() IS NULL THEN
    RAISE EXCEPTION 'resolver_conta_do_medx exige a clínica da transação' USING ERRCODE = '42501';
  END IF;
  v := ARRAY(SELECT DISTINCT x FROM unnest(p_impressoes) x ORDER BY x);
  IF cardinality(v) = 0 OR cardinality(v) > 500
     OR EXISTS (SELECT 1 FROM unnest(v) x WHERE x IS NULL OR x !~ '^[0-9a-f]{64}$') THEN
    RAISE EXCEPTION 'impressões de unidade inválidas' USING ERRCODE = '22023';
  END IF;
  IF p_impressao_da_chave IS NOT NULL AND p_impressao_da_chave !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'impressão de chave inválida' USING ERRCODE = '22023';
  END IF;
  -- Ordem global das travas: as impressões em ordem crescente, depois a
  -- chave. Dois testes da mesma chave em clínicas diferentes, com unidades
  -- novas, se enfileiram aqui e dão UMA conta (SG-9).
  FOREACH v_imp IN ARRAY v LOOP
    PERFORM pg_advisory_xact_lock(hashtextextended('fir:impressao_da_unidade:' || v_imp, 0));
  END LOOP;
  IF p_impressao_da_chave IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('fir:impressao_da_chave:' || p_impressao_da_chave, 0));
  END IF;
  v_contas := ARRAY(
    SELECT DISTINCT x FROM (
      SELECT m.conta_do_medx_id AS x FROM impressoes_da_conta_do_medx m WHERE m.impressao_da_unidade = ANY (v)
      UNION
      SELECT c.id FROM contas_do_medx c
       WHERE p_impressao_da_chave IS NOT NULL AND c.impressao_da_chave_vigente = p_impressao_da_chave
    ) t ORDER BY 1);
  IF cardinality(v_contas) > 1 THEN
    RETURN NULL;
  END IF;
  IF cardinality(v_contas) = 1 THEN
    v_conta := v_contas[1];
    UPDATE contas_do_medx SET sem_integracao_desde = NULL WHERE id = v_conta AND sem_integracao_desde IS NOT NULL;
  ELSE
    INSERT INTO contas_do_medx DEFAULT VALUES RETURNING id INTO v_conta;
  END IF;
  INSERT INTO impressoes_da_conta_do_medx (impressao_da_unidade, conta_do_medx_id)
  SELECT x, v_conta FROM unnest(v) x
  ON CONFLICT (impressao_da_unidade) DO UPDATE SET vista_em = now();
  RETURN v_conta;
END $$;

REVOKE ALL ON FUNCTION resolver_conta_do_medx(text[], text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION resolver_conta_do_medx(text[], text) TO fir_integracoes;

-- A guarda da 0116 para esta função, de novo: só `fir_integracoes` a executa.
DO $$
DECLARE v_papel text;
BEGIN
  FOR v_papel IN SELECT rolname FROM pg_roles
                  WHERE NOT rolsuper AND rolname <> 'fir_migrate' AND rolname !~ '^pg_' LOOP
    IF has_function_privilege(v_papel, 'resolver_conta_do_medx(text[], text)', 'EXECUTE')
       IS DISTINCT FROM (v_papel = 'fir_integracoes') THEN
      RAISE EXCEPTION '0117: EXECUTE de resolver_conta_do_medx para % está errado', v_papel;
    END IF;
  END LOOP;
END $$;

-- O gatilho da R3 com a R2 antes da chave vigente (o resto, igual à 0116).
CREATE OR REPLACE FUNCTION integracao_do_medx_regras() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_muda_escolha boolean;
  v_vigente      text;
BEGIN
  -- 1. O `escolha_id` é do banco (LG-7, NG-8): novo a cada mudança de conta,
  --    unidade ou setor; mantido em qualquer outra escrita.
  IF TG_OP = 'INSERT' THEN
    v_muda_escolha := NEW.unidade_externa_id IS NOT NULL OR NEW.setor_id IS NOT NULL;
  ELSE
    v_muda_escolha := (NEW.conta_do_medx_id, NEW.unidade_externa_id, NEW.impressao_da_unidade, NEW.setor_id)
                      IS DISTINCT FROM
                      (OLD.conta_do_medx_id, OLD.unidade_externa_id, OLD.impressao_da_unidade, OLD.setor_id);
  END IF;
  IF v_muda_escolha THEN
    IF TG_OP = 'UPDATE' AND OLD.escolha_id IS NOT NULL THEN
      INSERT INTO escolhas_inativas_do_medx (clinica_id, escolha_id)
      VALUES (OLD.clinica_id, OLD.escolha_id) ON CONFLICT DO NOTHING;
    END IF;
    IF NEW.unidade_externa_id IS NULL AND NEW.setor_id IS NULL THEN
      NEW.escolha_id := NULL;
      NEW.escolhida_em := NULL;
    ELSE
      NEW.escolha_id := gen_random_uuid();
      NEW.escolhida_em := now();
    END IF;
  ELSIF TG_OP = 'UPDATE' THEN
    NEW.escolha_id := OLD.escolha_id;
    NEW.escolhida_em := OLD.escolhida_em;
  ELSE
    NEW.escolha_id := NULL;
    NEW.escolhida_em := NULL;
  END IF;

  -- 2. Mudou para OUTRA conta: a autorização do titular de outra conta não
  --    vale (R7, SG-11), e os vínculos de paciente da conta anterior saem (R8).
  IF TG_OP = 'UPDATE' AND NEW.conta_do_medx_id IS NOT NULL
     AND NEW.conta_do_medx_id IS DISTINCT FROM OLD.conta_do_medx_id THEN
    IF NEW.autorizacao_conta_do_medx_id IS DISTINCT FROM NEW.conta_do_medx_id THEN
      NEW.autorizacao_titular_nome := NULL;
      NEW.autorizacao_assinada_por := NULL;
      NEW.autorizacao_em := NULL;
      NEW.autorizacao_versao := NULL;
      NEW.autorizacao_conta_do_medx_id := NULL;
    END IF;
    DELETE FROM pacientes_externos
     WHERE clinica_id = NEW.clinica_id AND provedor = NEW.provedor
       AND paciente_id IS NOT NULL AND suprimido_em IS NULL
       AND conta_do_medx_id IS DISTINCT FROM NEW.conta_do_medx_id;
  END IF;

  -- 3. O relógio dos vínculos (R10).
  IF NEW.conta_do_medx_id IS NOT NULL THEN
    NEW.sem_conta_desde := NULL;
  ELSIF TG_OP = 'INSERT' OR OLD.conta_do_medx_id IS NOT NULL THEN
    NEW.sem_conta_desde := now();
  ELSE
    NEW.sem_conta_desde := coalesce(OLD.sem_conta_desde, now());
  END IF;

  -- 4. Saiu da conta, ou trocou de chave nela: se ninguém mais da conta usa a
  --    chave vigente, ela deixa de ser a vigente. Sem isso, uma conta cujas
  --    clínicas removeram a chave ficaria presa a ela para sempre, e a mesma
  --    chave não poderia ser a de outra conta (`conta_do_medx_chave_unica`).
  IF TG_OP = 'UPDATE' AND OLD.conta_do_medx_id IS NOT NULL AND OLD.impressao_da_chave IS NOT NULL
     AND (NEW.conta_do_medx_id IS DISTINCT FROM OLD.conta_do_medx_id
          OR NEW.impressao_da_chave IS DISTINCT FROM OLD.impressao_da_chave) THEN
    PERFORM travar_conta_do_medx(OLD.conta_do_medx_id);
    UPDATE contas_do_medx c SET impressao_da_chave_vigente = NULL
     WHERE c.id = OLD.conta_do_medx_id AND c.impressao_da_chave_vigente = OLD.impressao_da_chave
       AND NOT EXISTS (SELECT 1 FROM integracoes_da_clinica i
                        WHERE i.conta_do_medx_id = OLD.conta_do_medx_id AND i.clinica_id <> OLD.clinica_id
                          AND i.impressao_da_chave = OLD.impressao_da_chave);
  END IF;

  -- 5. A conta, a chave e a escolha passam pela trava da conta, pela chave
  --    vigente e pela R2. Sem conta, não há o que conferir.
  IF NEW.conta_do_medx_id IS NULL THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND NOT v_muda_escolha
     AND NEW.impressao_da_chave IS NOT DISTINCT FROM OLD.impressao_da_chave
     AND NOT (NEW.agenda_ligada AND NOT OLD.agenda_ligada)
     AND NOT (NEW.faturamento_ligado AND NOT OLD.faturamento_ligado) THEN
    RETURN NEW;
  END IF;
  PERFORM travar_conta_do_medx(NEW.conta_do_medx_id);
  -- A R2 ANTES da chave vigente (0117): a recusa do grupo é a mesma frase
  -- para todo caso (SG-4), e uma clínica fora do grupo não pode aprender,
  -- pela recusa "outra chave", que a conta está ligada em outro lugar.
  IF NOT conjunto_admissivel_na_conta_do_medx(clinicas_na_conta_do_medx(NEW.conta_do_medx_id) || NEW.clinica_id) THEN
    RAISE EXCEPTION 'esta conta do MedX não pode ser usada nesta clínica'
      USING ERRCODE = '23514', CONSTRAINT = 'conta_do_medx_fora_do_grupo';
  END IF;
  SELECT impressao_da_chave_vigente INTO v_vigente FROM contas_do_medx WHERE id = NEW.conta_do_medx_id;
  IF NEW.impressao_da_chave IS NOT NULL THEN
    IF v_vigente IS DISTINCT FROM NEW.impressao_da_chave THEN
      -- Só há outra chave a respeitar se outra clínica da conta a usa (a
      -- pausa da troca de chave, SG final 2). Sem ninguém, a nova assume.
      IF v_vigente IS NOT NULL AND EXISTS (
           SELECT 1 FROM integracoes_da_clinica i
            WHERE i.conta_do_medx_id = NEW.conta_do_medx_id AND i.clinica_id <> NEW.clinica_id
              AND i.impressao_da_chave = v_vigente) THEN
        RAISE EXCEPTION 'esta conta do MedX já está ligada com outra chave'
          USING ERRCODE = '23514', CONSTRAINT = 'conta_do_medx_outra_chave';
      END IF;
      -- A chave sai de conta que nenhuma integração usa mais (esperando a
      -- retenção); a que está em uso noutra conta, a UNIQUE
      -- `conta_do_medx_chave_unica` recusa.
      UPDATE contas_do_medx c SET impressao_da_chave_vigente = NULL
       WHERE c.impressao_da_chave_vigente = NEW.impressao_da_chave AND c.id <> NEW.conta_do_medx_id
         AND NOT EXISTS (SELECT 1 FROM integracoes_da_clinica i WHERE i.conta_do_medx_id = c.id);
      UPDATE contas_do_medx SET impressao_da_chave_vigente = NEW.impressao_da_chave WHERE id = NEW.conta_do_medx_id;
    END IF;
  END IF;
  RETURN NEW;
END $$;
