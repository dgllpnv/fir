-- ===========================================================================
-- O PAINEL DO MEDX POR GRUPO (spec `medx-o-que-e-desta-clinica` R1 "Uma conta,
-- uma chave", R4, R5 LG-7, R7; ticket T3). Forward-only, EXPAND.
--
--  1. "Trocar a chave da conta" (SG-10, SG final 2): a chave vigente da conta
--     só muda por esta função, sob a trava da conta e com a R2. O painel não
--     tem GRANT em `contas_do_medx` (0116): sem a função, a troca não existe.
--  2. A proveniência do cartão (LG-7): `compromissos_externos.escolha_id`
--     nasce aqui (nullable: o iCal e as linhas antigas não têm escolha); a
--     leitura da agenda por setor (T4) o grava.
--  3. A escolha errada e os cartões em revisão (LG-7): o Operador marca uma
--     escolha INATIVA como errada, e os cartões ABERTOS dela entram numa lista
--     de revisão da clínica. Nada some sozinho (regra 27): a decisão de excluir
--     ou manter é da clínica.
--
-- `fir_migrate` tem BYPASSRLS: dentro das funções SECURITY DEFINER abaixo, o
-- filtro `clinica_id = app_clinica_id()` é ESCRITO em toda consulta — ele é
-- o isolamento, não um enfeite.
-- ===========================================================================
SELECT set_config('app.pessoa_id', 'sistema', true);

-- ---------------------------------------------------------------------------
-- 1. TROCAR A CHAVE DA CONTA. Muda só a vigente; quem grava o segredo novo na
--    integração DESTA clínica é o painel, na mesma transação, e o gatilho da
--    R3 aceita porque a impressão dela passou a ser a vigente. As outras
--    clínicas da conta pausam por derivação (chave diferente da vigente não é
--    admissível) até o teste verde propagar a chave (worker, T2).
-- ---------------------------------------------------------------------------
CREATE FUNCTION trocar_chave_da_conta_do_medx(p_impressao_da_chave text) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_clinica uuid := app_clinica_id();
  v_conta   uuid;
BEGIN
  IF v_clinica IS NULL THEN
    RAISE EXCEPTION 'trocar_chave_da_conta_do_medx exige a clínica da transação' USING ERRCODE = '42501';
  END IF;
  IF p_impressao_da_chave IS NULL OR p_impressao_da_chave !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'impressão de chave inválida' USING ERRCODE = '22023';
  END IF;
  SELECT i.conta_do_medx_id INTO v_conta
    FROM integracoes_da_clinica i WHERE i.clinica_id = v_clinica AND i.provedor = 'medx' FOR UPDATE;
  IF v_conta IS NULL THEN
    RAISE EXCEPTION 'a clínica ainda não tem conta do MedX'
      USING ERRCODE = '23514', CONSTRAINT = 'conta_do_medx_sem_conta';
  END IF;
  PERFORM travar_conta_do_medx(v_conta);
  -- A R2 antes de tudo, com a mesma frase de toda recusa do grupo (SG-4).
  IF NOT conjunto_admissivel_na_conta_do_medx(clinicas_na_conta_do_medx(v_conta)) THEN
    RAISE EXCEPTION 'esta conta do MedX não pode ser usada nesta clínica'
      USING ERRCODE = '23514', CONSTRAINT = 'conta_do_medx_fora_do_grupo';
  END IF;
  -- A chave sai de conta que nenhuma integração usa mais (a mesma regra do
  -- gatilho da R3). A que é vigente numa conta em uso, a UNIQUE
  -- `conta_do_medx_chave_unica` recusa: a mesma chave nunca aponta para duas
  -- contas (NG-1-v2).
  UPDATE contas_do_medx c SET impressao_da_chave_vigente = NULL
   WHERE c.impressao_da_chave_vigente = p_impressao_da_chave AND c.id <> v_conta
     AND NOT EXISTS (SELECT 1 FROM integracoes_da_clinica i WHERE i.conta_do_medx_id = c.id);
  UPDATE contas_do_medx SET impressao_da_chave_vigente = p_impressao_da_chave WHERE id = v_conta;
END $$;

-- ---------------------------------------------------------------------------
-- 2. QUAL ESCOLHA TROUXE CADA CARTÃO (LG-7). Nunca o setor nem o profissional.
-- ---------------------------------------------------------------------------
ALTER TABLE compromissos_externos ADD COLUMN escolha_id uuid;
CREATE INDEX compromissos_por_escolha ON compromissos_externos (clinica_id, escolha_id)
  WHERE escolha_id IS NOT NULL;
COMMENT ON COLUMN compromissos_externos.escolha_id IS
  'A escolha do MedX (unidade e setor) que trouxe o agendamento (spec medx-o-que-e-desta-clinica '
  'R5, LG-7). NULL no iCal e nas linhas de antes da 0118.';

-- ---------------------------------------------------------------------------
-- 3. A ESCOLHA ERRADA E OS CARTÕES EM REVISÃO (LG-7).
-- ---------------------------------------------------------------------------
CREATE TABLE escolhas_erradas_do_medx (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinica_id  uuid NOT NULL REFERENCES clinicas (id),
  escolha_id  uuid NOT NULL,
  -- Por que o Operador marcou (vai também para a trilha, com o ator).
  motivo      text NOT NULL CHECK (length(motivo) BETWEEN 1 AND 300),
  marcada_em  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT escolha_errada_unica UNIQUE (clinica_id, escolha_id)
);
COMMENT ON TABLE escolhas_erradas_do_medx IS
  'A escolha do MedX (inativa) que o Operador marcou como errada (spec medx-o-que-e-desta-clinica '
  'R5, LG-7). Os cartões abertos dela vão para cartoes_em_revisao_do_medx.';

CREATE TABLE cartoes_em_revisao_do_medx (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinica_id    uuid NOT NULL REFERENCES clinicas (id),
  tarefa_id     uuid NOT NULL,
  escolha_id    uuid NOT NULL,
  entrou_em     timestamptz NOT NULL DEFAULT now(),
  -- A decisão é da CLÍNICA (regra 27): excluir ou manter. Até lá, NULL.
  decisao       text CHECK (decisao IN ('excluir', 'manter')),
  decidida_em   timestamptz,
  decidida_por  uuid,
  CONSTRAINT cartao_em_revisao_unico UNIQUE (clinica_id, tarefa_id),
  CONSTRAINT decisao_inteira CHECK (
    (decisao IS NULL) = (decidida_em IS NULL) AND (decisao IS NULL) = (decidida_por IS NULL)),
  CONSTRAINT cartao_em_revisao_da_clinica FOREIGN KEY (tarefa_id, clinica_id)
    REFERENCES tarefas (id, clinica_id),
  CONSTRAINT decidida_por_da_clinica FOREIGN KEY (decidida_por, clinica_id)
    REFERENCES pessoas (id, clinica_id),
  CONSTRAINT revisao_de_escolha_errada FOREIGN KEY (clinica_id, escolha_id)
    REFERENCES escolhas_erradas_do_medx (clinica_id, escolha_id)
);
CREATE INDEX cartoes_em_revisao_pendentes ON cartoes_em_revisao_do_medx (clinica_id, entrou_em)
  WHERE decisao IS NULL;
COMMENT ON TABLE cartoes_em_revisao_do_medx IS
  'Cartão aberto que veio de uma escolha do MedX marcada como errada, à espera de a clínica '
  'decidir excluir ou manter (spec medx-o-que-e-desta-clinica R5, LG-7; regra 27).';

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['escolhas_erradas_do_medx', 'cartoes_em_revisao_do_medx'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE  ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY %I ON %I USING (clinica_id = app_clinica_id()) '
      'WITH CHECK (clinica_id = app_clinica_id())', t || '_por_clinica', t);
    EXECUTE format('REVOKE ALL ON %I FROM PUBLIC, fir_app, fir_painel, fir_carteira, fir_portal, fir_integracoes', t);
    EXECUTE format(
      'CREATE TRIGGER %I AFTER INSERT OR UPDATE OR DELETE ON %I '
      'FOR EACH ROW EXECUTE FUNCTION registrar_auditoria()', t || '_auditoria', t);
  END LOOP;
END $$;

-- Quantos cartões abertos vieram de uma escolha desta clínica (o painel mostra
-- na troca: LG-7). Só a contagem: o painel não lê tarefa nem compromisso.
CREATE FUNCTION cartoes_abertos_da_escolha_do_medx(p_escolha uuid) RETURNS integer
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT count(*)::integer
    FROM compromissos_externos ce
    JOIN tarefas t ON t.id = ce.tarefa_id AND t.clinica_id = ce.clinica_id
   WHERE app_clinica_id() IS NOT NULL
     AND ce.clinica_id = app_clinica_id() AND ce.provedor = 'medx' AND ce.escolha_id = p_escolha
     AND t.status = 'aberta' AND t.excluida_em IS NULL
$$;

-- Marcar uma escolha INATIVA desta clínica como errada. Reentrante: marcar de
-- novo não duplica nada e devolve a mesma contagem. Recusas, pelo nome da
-- constraint (o painel traduz): `escolha_do_medx_desconhecida` (não é escolha
-- desta clínica) e `escolha_do_medx_ativa` (a ativa não se marca: troca-se
-- primeiro). Devolve quantos cartões dessa escolha estão em revisão.
CREATE FUNCTION marcar_escolha_do_medx_como_errada(p_escolha uuid, p_motivo text) RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_clinica uuid := app_clinica_id();
  v_ativa   uuid;
  v_n       integer;
BEGIN
  IF v_clinica IS NULL THEN
    RAISE EXCEPTION 'marcar_escolha_do_medx_como_errada exige a clínica da transação' USING ERRCODE = '42501';
  END IF;
  IF p_escolha IS NULL OR p_motivo IS NULL OR length(btrim(p_motivo)) NOT BETWEEN 1 AND 300 THEN
    RAISE EXCEPTION 'escolha ou motivo inválidos' USING ERRCODE = '22023';
  END IF;
  SELECT i.escolha_id INTO v_ativa
    FROM integracoes_da_clinica i WHERE i.clinica_id = v_clinica AND i.provedor = 'medx' FOR UPDATE;
  IF v_ativa IS NOT DISTINCT FROM p_escolha THEN
    RAISE EXCEPTION 'a escolha ativa não se marca como errada'
      USING ERRCODE = '23514', CONSTRAINT = 'escolha_do_medx_ativa';
  END IF;
  -- Toda escolha que deixou de ser a ativa está aqui (o gatilho da R3 a
  -- registra a cada troca), até a retenção apagá-la em 90 dias.
  IF NOT EXISTS (SELECT 1 FROM escolhas_inativas_do_medx e
                  WHERE e.clinica_id = v_clinica AND e.escolha_id = p_escolha)
     AND NOT EXISTS (SELECT 1 FROM escolhas_erradas_do_medx e
                      WHERE e.clinica_id = v_clinica AND e.escolha_id = p_escolha) THEN
    RAISE EXCEPTION 'escolha do MedX desconhecida nesta clínica'
      USING ERRCODE = '23514', CONSTRAINT = 'escolha_do_medx_desconhecida';
  END IF;
  INSERT INTO escolhas_erradas_do_medx (clinica_id, escolha_id, motivo)
  VALUES (v_clinica, p_escolha, btrim(p_motivo))
  ON CONFLICT (clinica_id, escolha_id) DO NOTHING;
  -- Os cartões ABERTOS dela. Os já em revisão ficam como estão (a decisão
  -- da clínica, se houver, não é desfeita por marcar de novo).
  INSERT INTO cartoes_em_revisao_do_medx (clinica_id, tarefa_id, escolha_id)
  SELECT ce.clinica_id, ce.tarefa_id, ce.escolha_id
    FROM compromissos_externos ce
    JOIN tarefas t ON t.id = ce.tarefa_id AND t.clinica_id = ce.clinica_id
   WHERE ce.clinica_id = v_clinica AND ce.provedor = 'medx' AND ce.escolha_id = p_escolha
     AND t.status = 'aberta' AND t.excluida_em IS NULL
  ON CONFLICT (clinica_id, tarefa_id) DO NOTHING;
  SELECT count(*)::integer INTO v_n FROM cartoes_em_revisao_do_medx r
   WHERE r.clinica_id = v_clinica AND r.escolha_id = p_escolha;
  RETURN v_n;
END $$;

-- ---------------------------------------------------------------------------
-- 4. PRIVILÉGIOS. Só o painel (Operador) executa; o balcão e o worker, nada.
-- ---------------------------------------------------------------------------
REVOKE ALL ON FUNCTION trocar_chave_da_conta_do_medx(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION cartoes_abertos_da_escolha_do_medx(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION marcar_escolha_do_medx_como_errada(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION trocar_chave_da_conta_do_medx(text) TO fir_painel;
GRANT EXECUTE ON FUNCTION cartoes_abertos_da_escolha_do_medx(uuid) TO fir_painel;
GRANT EXECUTE ON FUNCTION marcar_escolha_do_medx_como_errada(uuid, text) TO fir_painel;

-- A guarda pós-migration (a mesma forma da 0116): o EXECUTE é exatamente o
-- declarado, e as tabelas novas não têm GRANT para papel da aplicação.
DO $$
DECLARE
  v_papel text;
  v_f     text;
  v_t     text;
BEGIN
  FOR v_papel IN SELECT rolname FROM pg_roles
                  WHERE NOT rolsuper AND rolname <> 'fir_migrate' AND rolname !~ '^pg_' LOOP
    FOREACH v_f IN ARRAY ARRAY['trocar_chave_da_conta_do_medx(text)', 'cartoes_abertos_da_escolha_do_medx(uuid)',
                               'marcar_escolha_do_medx_como_errada(uuid, text)'] LOOP
      IF has_function_privilege(v_papel, v_f, 'EXECUTE') IS DISTINCT FROM (v_papel = 'fir_painel') THEN
        RAISE EXCEPTION '0118: EXECUTE de % para % está errado', v_f, v_papel;
      END IF;
    END LOOP;
    FOREACH v_t IN ARRAY ARRAY['escolhas_erradas_do_medx', 'cartoes_em_revisao_do_medx'] LOOP
      IF has_table_privilege(v_papel, v_t, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER') THEN
        RAISE EXCEPTION '0118: o papel % tem privilégio em %', v_papel, v_t;
      END IF;
    END LOOP;
  END LOOP;
END $$;
