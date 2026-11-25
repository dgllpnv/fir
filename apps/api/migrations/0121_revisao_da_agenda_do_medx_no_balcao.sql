-- ===========================================================================
-- A REVISÃO DA AGENDA DO MEDX NO BALCÃO (spec `medx-o-que-e-desta-clinica`
-- R5, LG-7 e NG-7 b; ticket T6a; dívida D-L6). Forward-only, EXPAND: duas
-- colunas nullable e privilégios mínimos.
--
--  1. Cartões em revisão (LG-7). A clínica passa a LER os cartões de uma
--     escolha marcada como errada e a GRAVAR a decisão (`excluir`/`manter`,
--     quem, quando). Só as colunas da decisão são atualizáveis; a escolha
--     (`escolha_id`) e a tabela das escolhas erradas, com o motivo do
--     Operador, continuam fora do alcance do balcão.
--  2. "Manter sem agenda" (NG-7 b, D-L6). O compromisso que saiu do filtro
--     quando a clínica trocou de setor ganha a decisão EXPLÍCITA de manter o
--     cartão sem a agenda: quem e quando. É ela que libera a posse sem mexer
--     no cartão (antes, só excluir ou mover o cartão a liberava).
-- ===========================================================================
SELECT set_config('app.pessoa_id', 'sistema', true);

-- ---------------------------------------------------------------------------
-- 1. CARTÕES EM REVISÃO: SELECT das colunas que a tela usa e UPDATE só da
--    decisão. Sem INSERT (quem põe na revisão é o painel) e sem DELETE.
--    A RLS forçada (0118) continua sendo a primeira camada.
-- ---------------------------------------------------------------------------
GRANT SELECT (id, clinica_id, tarefa_id, entrou_em, decisao, decidida_em, decidida_por)
  ON cartoes_em_revisao_do_medx TO fir_app;
GRANT UPDATE (decisao, decidida_em, decidida_por) ON cartoes_em_revisao_do_medx TO fir_app;

-- A decisão é uma vez só: decidida, não se troca (a trilha guarda quem, e a
-- exclusão do cartão já aconteceu). Um gatilho, e não só a aplicação, porque
-- o UPDATE da coluna está concedido.
CREATE FUNCTION decisao_da_revisao_do_medx_e_final() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF OLD.decisao IS NOT NULL AND (NEW.decisao, NEW.decidida_em, NEW.decidida_por)
                                 IS DISTINCT FROM (OLD.decisao, OLD.decidida_em, OLD.decidida_por) THEN
    RAISE EXCEPTION 'a decisão da revisão já foi tomada'
      USING ERRCODE = '23514', CONSTRAINT = 'decisao_da_revisao_final';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER decisao_da_revisao_do_medx_e_final
  BEFORE UPDATE ON cartoes_em_revisao_do_medx
  FOR EACH ROW EXECUTE FUNCTION decisao_da_revisao_do_medx_e_final();

-- ---------------------------------------------------------------------------
-- 2. MANTER SEM AGENDA (NG-7 b).
-- ---------------------------------------------------------------------------
ALTER TABLE compromissos_externos
  ADD COLUMN mantido_sem_agenda_em  timestamptz,
  ADD COLUMN mantido_sem_agenda_por uuid,
  ADD CONSTRAINT mantido_sem_agenda_inteiro
    CHECK ((mantido_sem_agenda_em IS NULL) = (mantido_sem_agenda_por IS NULL)),
  -- Só se mantém o que saiu do filtro porque a CLÍNICA trocou de setor. Voltar
  -- ao filtro apaga a decisão (a conciliação limpa as quatro colunas juntas).
  ADD CONSTRAINT mantido_sem_agenda_so_fora_do_filtro
    CHECK (mantido_sem_agenda_em IS NULL OR fora_do_filtro_motivo = 'filtro_mudou'),
  ADD CONSTRAINT mantido_sem_agenda_por_da_clinica
    FOREIGN KEY (mantido_sem_agenda_por, clinica_id) REFERENCES pessoas (id, clinica_id);
COMMENT ON COLUMN compromissos_externos.mantido_sem_agenda_em IS
  'A recepção decidiu manter o cartão sem a agenda (spec medx-o-que-e-desta-clinica R5, NG-7 b): '
  'a consulta saiu do filtro quando a clínica trocou de setor. Libera a posse; o cartão fica como está.';

-- ---------------------------------------------------------------------------
-- 3. GUARDA PÓS-MIGRATION.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  v_papel  text;
  v_coluna text;
BEGIN
  -- O balcão: lê e decide, nunca insere nem apaga, e não lê a escolha.
  IF NOT has_column_privilege('fir_app', 'cartoes_em_revisao_do_medx', 'decisao', 'SELECT')
     OR NOT has_column_privilege('fir_app', 'cartoes_em_revisao_do_medx', 'decisao', 'UPDATE')
     OR has_table_privilege('fir_app', 'cartoes_em_revisao_do_medx', 'SELECT')
     OR has_table_privilege('fir_app', 'cartoes_em_revisao_do_medx', 'INSERT')
     OR has_table_privilege('fir_app', 'cartoes_em_revisao_do_medx', 'DELETE')
     OR has_table_privilege('fir_app', 'cartoes_em_revisao_do_medx', 'TRUNCATE')
     OR has_column_privilege('fir_app', 'cartoes_em_revisao_do_medx', 'escolha_id', 'SELECT') THEN
    RAISE EXCEPTION '0121: privilégio de fir_app em cartoes_em_revisao_do_medx está errado';
  END IF;
  FOREACH v_coluna IN ARRAY ARRAY['id', 'clinica_id', 'tarefa_id', 'escolha_id', 'entrou_em'] LOOP
    IF has_column_privilege('fir_app', 'cartoes_em_revisao_do_medx', v_coluna, 'UPDATE') THEN
      RAISE EXCEPTION '0121: fir_app atualiza cartoes_em_revisao_do_medx.%', v_coluna;
    END IF;
  END LOOP;
  -- As escolhas erradas (com o motivo do Operador) continuam sem GRANT.
  FOR v_papel IN SELECT rolname FROM pg_roles
                  WHERE NOT rolsuper AND rolname <> 'fir_migrate' AND rolname !~ '^pg_' LOOP
    IF has_table_privilege(v_papel, 'escolhas_erradas_do_medx', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
       OR has_any_column_privilege(v_papel, 'escolhas_erradas_do_medx', 'SELECT, INSERT, UPDATE, REFERENCES') THEN
      RAISE EXCEPTION '0121: o papel % tem privilégio em escolhas_erradas_do_medx', v_papel;
    END IF;
    IF v_papel <> 'fir_app'
       AND (has_table_privilege(v_papel, 'cartoes_em_revisao_do_medx', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
            OR has_any_column_privilege(v_papel, 'cartoes_em_revisao_do_medx', 'SELECT, INSERT, UPDATE, REFERENCES')) THEN
      RAISE EXCEPTION '0121: o papel % tem privilégio em cartoes_em_revisao_do_medx', v_papel;
    END IF;
  END LOOP;
  -- A RLS da revisão continua forçada.
  IF NOT (SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE relname = 'cartoes_em_revisao_do_medx') THEN
    RAISE EXCEPTION '0121: cartoes_em_revisao_do_medx sem RLS forçada';
  END IF;
END $$;
