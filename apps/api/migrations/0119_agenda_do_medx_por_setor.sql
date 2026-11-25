-- ===========================================================================
-- A AGENDA DO MEDX POR SETOR (spec `medx-o-que-e-desta-clinica` R5; ticket
-- T4; SG-7, SG-8, LG-7, NG-7, NG-7-v2). Forward-only, EXPAND: só colunas
-- novas, nullable, e um gatilho.
--
--  1. `compromissos_externos.fora_do_filtro_em` e o motivo: o compromisso que
--     saiu do filtro desta clínica. Sai dos "conhecidos" da rodada (não é
--     confirmado por id nem conta como "sumiu"), e o cartão fica (regra 27).
--     Dois motivos:
--       - `outra_clinica` (NG-7 a): a confirmação por id achou o agendamento
--         noutro setor. O cartão sai do fluxo como "foi para outra clínica do
--         MedX", e a posse é liberada na mesma transação;
--       - `filtro_mudou` (NG-7 b): a clínica trocou de setor, ou de conta, ou
--         perdeu o setor. A recepção recebe a proposta "N consultas saíram do
--         filtro da agenda"; a posse fica até ela decidir, ou até a consulta
--         passar.
--  2. `ciclos_da_agenda_externa.escolha_id` (LG-7): qual escolha fez a rodada.
--     Nunca o setor nem o profissional.
--  3. `posse_de_agendamento_externo.uid_externo`: o compromisso DESTA clínica
--     que tomou a posse (o id opaco por clínica, o mesmo de
--     `compromissos_externos`), para liberar a posse de UM compromisso sem
--     reabrir o id do MedX.
--  4. O gatilho que marca o filtro mudado, na MESMA transação da troca, para
--     o painel, o worker (escolha que não sobreviveu ao teste) e SQL manual.
-- ===========================================================================
SELECT set_config('app.pessoa_id', 'sistema', true);

-- ---------------------------------------------------------------------------
-- 1. FORA DO FILTRO.
-- ---------------------------------------------------------------------------
ALTER TABLE compromissos_externos
  ADD COLUMN fora_do_filtro_em     timestamptz,
  ADD COLUMN fora_do_filtro_motivo text,
  ADD CONSTRAINT fora_do_filtro_motivo_conhecido
    CHECK (fora_do_filtro_motivo IS NULL OR fora_do_filtro_motivo IN ('outra_clinica', 'filtro_mudou')),
  ADD CONSTRAINT fora_do_filtro_inteiro
    CHECK ((fora_do_filtro_em IS NULL) = (fora_do_filtro_motivo IS NULL));
CREATE INDEX compromissos_fora_do_filtro ON compromissos_externos (clinica_id, inicio)
  WHERE fora_do_filtro_em IS NOT NULL;
COMMENT ON COLUMN compromissos_externos.fora_do_filtro_em IS
  'O compromisso saiu do filtro da agenda desta clínica (spec medx-o-que-e-desta-clinica R5): '
  'não é confirmado por id nem conta como sumido; o cartão fica. Motivo em fora_do_filtro_motivo.';

-- ---------------------------------------------------------------------------
-- 2. A ESCOLHA DO CICLO (LG-7).
-- ---------------------------------------------------------------------------
ALTER TABLE ciclos_da_agenda_externa ADD COLUMN escolha_id uuid;
COMMENT ON COLUMN ciclos_da_agenda_externa.escolha_id IS
  'A escolha do MedX com que a rodada leu (LG-7). Nunca o setor nem o profissional.';

-- ---------------------------------------------------------------------------
-- 3. QUAL COMPROMISSO TEM A POSSE.
-- ---------------------------------------------------------------------------
ALTER TABLE posse_de_agendamento_externo
  ADD COLUMN uid_externo text CHECK (uid_externo IS NULL OR uid_externo ~ '^h:[0-9a-f]{64}$');
CREATE INDEX posse_por_compromisso ON posse_de_agendamento_externo (clinica_id, uid_externo);
COMMENT ON COLUMN posse_de_agendamento_externo.uid_externo IS
  'O id opaco (por clínica) do compromisso que tomou a posse: liberar a posse de um compromisso '
  'sem reabrir o id do MedX.';

-- ---------------------------------------------------------------------------
-- 4. O FILTRO MUDOU (NG-7 b; R5 "Mudou no FIR" e "A posse é liberada").
--
-- Setor diferente, conta diferente ou setor apagado: todo compromisso do MedX
-- desta clínica que ainda estava no filtro sai dele. A conferência por item
-- (T4) garante que cada um veio do setor anterior, então nenhum está no novo;
-- se algum estiver, a próxima leitura o traz na lista e o devolve ao filtro
-- (com a posse). As linhas passadas também são marcadas: não mudam nada (a
-- rodada só olha o futuro) e a condição fica simples.
--
-- A posse sai junto quando a ESCOLHA é apagada (setor sem valor, outra conta
-- ou nenhuma). Só trocar de setor, na mesma conta, deixa a posse: ela sai
-- quando a recepção decide a proposta, ou quando a consulta passa.
--
-- A trava da linha da agenda serializa com a conciliação (que a toma com FOR
-- UPDATE): uma rodada lida pelo setor antigo e conciliada depois da troca vê
-- a escolha nova e não aplica nada.
--
-- SECURITY DEFINER: `fir_painel` e `fir_integracoes` não escrevem em
-- `compromissos_externos` nem na posse. O dono tem BYPASSRLS, então o filtro
-- `clinica_id = NEW.clinica_id` é ESCRITO em cada comando.
-- ---------------------------------------------------------------------------
CREATE FUNCTION filtro_da_agenda_do_medx_mudou() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_n integer;
BEGIN
  IF NEW.provedor <> 'medx' THEN RETURN NULL; END IF;
  PERFORM 1 FROM agendas_externas a WHERE a.clinica_id = NEW.clinica_id FOR UPDATE;
  UPDATE compromissos_externos
     SET fora_do_filtro_em = now(), fora_do_filtro_motivo = 'filtro_mudou'
   WHERE clinica_id = NEW.clinica_id AND provedor = 'medx' AND fora_do_filtro_em IS NULL;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF NEW.setor_id IS NULL OR NEW.conta_do_medx_id IS DISTINCT FROM OLD.conta_do_medx_id THEN
    DELETE FROM posse_de_agendamento_externo WHERE clinica_id = NEW.clinica_id;
  END IF;
  -- Só a contagem (R10.1): nem o setor, nem paciente.
  IF v_n > 0 THEN
    RAISE NOTICE 'medx: % compromisso(s) saíram do filtro da agenda de uma clínica', v_n;
  END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION filtro_da_agenda_do_medx_mudou() FROM PUBLIC;

CREATE TRIGGER filtro_da_agenda_do_medx_mudou
  AFTER UPDATE OF setor_id, conta_do_medx_id ON integracoes_da_clinica
  FOR EACH ROW
  WHEN (OLD.setor_id IS DISTINCT FROM NEW.setor_id OR OLD.conta_do_medx_id IS DISTINCT FROM NEW.conta_do_medx_id)
  EXECUTE FUNCTION filtro_da_agenda_do_medx_mudou();
