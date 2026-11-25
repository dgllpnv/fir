-- ===========================================================================
-- MEDX POR GRUPO — uma conta do MedX de um titular, usada nas clínicas de um
-- grupo; uma unidade e um setor por clínica (spec
-- `docs/specs/medx-o-que-e-desta-clinica.md`, R1–R4, R7, R8, R10, R11; ADR
-- `2026-11-24-medx-por-grupo`; ticket T1). Pareceres: SG-n (appsec), LG-n
-- (LGPD), NG-n (números).
--
-- Forward-only, EXPAND. O que muda:
--  1. `contas_do_medx` e `impressoes_da_conta_do_medx`: a identidade da conta,
--     ENTRE clínicas (exceção à regra 19, ADR item 8). RLS forçada SEM policy,
--     nenhum GRANT: só as funções SECURITY DEFINER abaixo as tocam.
--  2. `integracoes_da_clinica` ganha a conta, a escolha (unidade e setor, com
--     `escolha_id`), a autorização do titular e `usuario_externo_id`. As
--     UNIQUE globais da S-6 caem: a mesma chave vale nas clínicas do grupo, e
--     quem decide é o banco (R3), sob a trava da conta.
--  3. `conta_externa_id` NÃO é renomeada nem apagada nesta migration
--     (expand/contract): `usuario_externo_id` é a coluna nova, preenchida com o
--     valor dela; o código novo só usa a nova. A antiga sai num release seguinte.
--  4. As linhas do faturamento passam a ser POR ESCOLHA (NG-8). As que já
--     existem ficam com `escolha_id NULL` ("conta inteira, antes do filtro"),
--     ninguém as lê, e o job de retenção as apaga em 90 dias.
--  5. Gatilhos da R3: BEFORE na integração (trava da conta, chave vigente, R2);
--     AFTER na participação e em `grupos.ativo` (quem sai do grupo perde a
--     chave na MESMA transação).
--  6. Tabelas por clínica, com RLS: o instantâneo do teste, a posse do
--     agendamento, a supressão por telefone e nome, e as escolhas inativas
--     (o relógio da retenção do faturamento de outra escolha).
--  7. A transição (R11): desliga o que está ligado sem escolha ANTES das CHECK.
--
-- NENHUMA mensagem daqui leva nome de clínica, impressão ou documento.
-- ===========================================================================
SELECT set_config('app.pessoa_id', 'sistema', true);

-- ---------------------------------------------------------------------------
-- 1. A CONTA DO MEDX (R1, SG-9). Sem `clinica_id`: ela descreve a conta
--    externa, não pertence a uma clínica, e não guarda paciente nem valor.
-- ---------------------------------------------------------------------------
CREATE TABLE contas_do_medx (
  id                          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- A chave da conta (SG final 2): uma conta, uma chave. Só "Trocar a chave
  -- da conta" a muda, sob a trava da conta. NULL até a primeira integração
  -- gravar a conta com a sua chave (o gatilho preenche).
  impressao_da_chave_vigente  text CHECK (impressao_da_chave_vigente ~ '^[0-9a-f]{64}$'),
  criada_em                   timestamptz NOT NULL DEFAULT now(),
  -- O relógio da retenção (R10): desde quando nenhuma integração aponta para
  -- ela. Mantido pelo job diário; 90 dias depois, a conta é apagada.
  sem_integracao_desde        timestamptz
);
-- A mesma chave nunca é a vigente de duas contas (NG-1-v2).
CREATE UNIQUE INDEX conta_do_medx_chave_unica
  ON contas_do_medx (impressao_da_chave_vigente) WHERE impressao_da_chave_vigente IS NOT NULL;

CREATE TABLE impressoes_da_conta_do_medx (
  -- PRIMARY KEY global: uma impressão pertence a UMA conta (SG-9).
  impressao_da_unidade  text PRIMARY KEY CHECK (impressao_da_unidade ~ '^[0-9a-f]{64}$'),
  conta_do_medx_id      uuid NOT NULL REFERENCES contas_do_medx (id) ON DELETE CASCADE,
  vista_em              timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX impressoes_por_conta ON impressoes_da_conta_do_medx (conta_do_medx_id);

COMMENT ON TABLE contas_do_medx IS
  'A conta do MedX: o conjunto de unidades que um Token pessoal alcança, identificado pelas '
  'impressões (HMAC) das unidades. ENTRE clínicas, sem clinica_id: RLS forçada sem policy, sem '
  'GRANT; só as funções SECURITY DEFINER da 0116 a leem (ADR 2026-11-24-medx-por-grupo, item 8).';
COMMENT ON TABLE impressoes_da_conta_do_medx IS
  'As impressões (HMAC de id e documento) das unidades de cada conta do MedX. Nunca o documento.';

ALTER TABLE contas_do_medx ENABLE ROW LEVEL SECURITY;
ALTER TABLE contas_do_medx FORCE  ROW LEVEL SECURITY;
ALTER TABLE impressoes_da_conta_do_medx ENABLE ROW LEVEL SECURITY;
ALTER TABLE impressoes_da_conta_do_medx FORCE  ROW LEVEL SECURITY;
-- O ALTER DEFAULT PRIVILEGES do bootstrap deu SELECT/INSERT/UPDATE/DELETE a
-- `fir_app` em toda tabela nova. Aqui, nada para ninguém.
REVOKE ALL ON contas_do_medx, impressoes_da_conta_do_medx FROM PUBLIC, fir_app, fir_painel, fir_carteira,
  fir_portal, fir_integracoes;

-- ---------------------------------------------------------------------------
-- 2. A INTEGRAÇÃO DA CLÍNICA: conta, escolha, autorização do titular.
-- ---------------------------------------------------------------------------
ALTER TABLE integracoes_da_clinica
  -- O id do `usuario-atual` é do USUÁRIO, não da conta (SG-1). Nome novo,
  -- sem UNIQUE: dois usuários da mesma conta são dois ids, e o mesmo usuário
  -- vale nas clínicas do grupo.
  ADD COLUMN usuario_externo_id     text CHECK (length(usuario_externo_id) BETWEEN 1 AND 100),
  ADD COLUMN conta_do_medx_id       uuid REFERENCES contas_do_medx (id),
  -- Desde quando a integração está sem conta: o relógio dos +90 dias dos
  -- vínculos de `pacientes_externos` (R10, D-L4). O gatilho mantém.
  ADD COLUMN sem_conta_desde        timestamptz,
  -- A ESCOLHA (R4, R5). O `escolha_id` é do banco: o gatilho gera um novo a
  -- cada mudança de conta, unidade ou setor, e ninguém o escreve.
  ADD COLUMN escolha_id             uuid,
  ADD COLUMN escolhida_em           timestamptz,
  -- O id da unidade no MedX: bigint COM sinal (negativo é válido).
  ADD COLUMN unidade_externa_id     bigint,
  ADD COLUMN unidade_nome           text CHECK (length(unidade_nome) BETWEEN 1 AND 200),
  ADD COLUMN unidade_cidade         text CHECK (length(unidade_cidade) <= 200),
  -- Copiada do instantâneo do último teste verde, nunca do cliente (SG-6).
  ADD COLUMN impressao_da_unidade   text CHECK (impressao_da_unidade ~ '^[0-9a-f]{64}$'),
  ADD COLUMN setor_id               bigint,
  ADD COLUMN setor_nome             text CHECK (length(setor_nome) BETWEEN 1 AND 200),
  -- Com que escolha o faturamento foi lido por último (NG-8): diferente da
  -- ativa, a leitura seguinte é a completa.
  ADD COLUMN faturamento_escolha_lida uuid,
  -- A AUTORIZAÇÃO DO TITULAR da conta do MedX (R7, SG-11): o nome (sem
  -- documento), quem assinou por ele, quando, a versão do termo e QUAL CONTA
  -- foi autorizada. Ligar exige a conta autorizada igual à conta atual.
  ADD COLUMN autorizacao_titular_nome     text CHECK (length(autorizacao_titular_nome) BETWEEN 1 AND 200),
  ADD COLUMN autorizacao_assinada_por     text CHECK (length(autorizacao_assinada_por) BETWEEN 1 AND 200),
  ADD COLUMN autorizacao_em               date,
  ADD COLUMN autorizacao_versao           text CHECK (length(autorizacao_versao) BETWEEN 1 AND 50),
  ADD COLUMN autorizacao_conta_do_medx_id uuid,
  ADD CONSTRAINT escolha_da_unidade_inteira CHECK (
    (unidade_externa_id IS NULL) = (impressao_da_unidade IS NULL)
    AND (unidade_externa_id IS NULL) = (unidade_nome IS NULL)
    AND (unidade_externa_id IS NOT NULL OR unidade_cidade IS NULL)),
  ADD CONSTRAINT escolha_do_setor_inteira CHECK ((setor_id IS NULL) = (setor_nome IS NULL)),
  -- Escolha só existe dentro de uma conta, e sempre com o seu `escolha_id`.
  ADD CONSTRAINT escolha_exige_conta CHECK (
    (unidade_externa_id IS NULL AND setor_id IS NULL)
    OR (conta_do_medx_id IS NOT NULL AND escolha_id IS NOT NULL AND escolhida_em IS NOT NULL)),
  ADD CONSTRAINT escolha_id_so_com_escolha CHECK (
    (escolha_id IS NULL) = (unidade_externa_id IS NULL AND setor_id IS NULL)),
  ADD CONSTRAINT autorizacao_inteira CHECK (
    (autorizacao_titular_nome IS NULL) = (autorizacao_assinada_por IS NULL)
    AND (autorizacao_titular_nome IS NULL) = (autorizacao_em IS NULL)
    AND (autorizacao_titular_nome IS NULL) = (autorizacao_versao IS NULL)
    AND (autorizacao_titular_nome IS NULL) = (autorizacao_conta_do_medx_id IS NULL));

COMMENT ON COLUMN integracoes_da_clinica.conta_externa_id IS
  'OBSOLETA desde a 0116 (expand/contract): era o id do USUÁRIO do MedX, nunca o da conta (SG-1). '
  'O código usa usuario_externo_id. Sai num release seguinte.';

-- O que valia continua valendo: o usuário do último teste.
UPDATE integracoes_da_clinica SET usuario_externo_id = conta_externa_id WHERE conta_externa_id IS NOT NULL;
-- Toda integração que existe nasce sem conta: o relógio dos vínculos começa agora.
UPDATE integracoes_da_clinica SET sem_conta_desde = now();

-- A S-6 sai (ADR 2026-11-24-medx-por-grupo): a mesma chave e o mesmo usuário
-- valem nas clínicas do grupo. A conta, a chave vigente e a escolha passam a
-- ser decididas pelo gatilho da R3 e pelos índices de exclusividade abaixo.
DROP INDEX integracao_chave_unica;
DROP INDEX integracao_conta_unica;
ALTER TABLE integracoes_da_clinica DROP CONSTRAINT ligar_exige_termo_e_verificacao;

-- Exclusividade nas escolhas ativas (R4). Índices, como na 0092: a recusa vale
-- entre clínicas sem que ninguém leia a linha da outra.
--  - GLOBAL pela impressão: protege o dinheiro mesmo se a R1 falhar;
--  - na conta pelo id: protege quando o documento da unidade muda no MedX.
CREATE UNIQUE INDEX escolha_unidade_unica
  ON integracoes_da_clinica (provedor, impressao_da_unidade) WHERE impressao_da_unidade IS NOT NULL;
CREATE UNIQUE INDEX escolha_unidade_unica_na_conta
  ON integracoes_da_clinica (conta_do_medx_id, unidade_externa_id) WHERE unidade_externa_id IS NOT NULL;
CREATE UNIQUE INDEX escolha_setor_unico_na_conta
  ON integracoes_da_clinica (conta_do_medx_id, setor_id) WHERE setor_id IS NOT NULL;
CREATE INDEX integracoes_por_conta ON integracoes_da_clinica (conta_do_medx_id) WHERE conta_do_medx_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- 3. AS TABELAS POR CLÍNICA (RLS por `app_clinica_id()`, regra 19).
-- ---------------------------------------------------------------------------

-- O relógio da retenção do faturamento de outra escolha (R10): quando cada
-- escolha deixou de ser a ativa. `escolha_id NULL` é o marcador da transição
-- (R11.1): as linhas de antes do filtro, que ninguém lê.
CREATE TABLE escolhas_inativas_do_medx (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinica_id     uuid NOT NULL REFERENCES clinicas (id),
  escolha_id     uuid,
  inativa_desde  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT escolha_inativa_unica UNIQUE NULLS NOT DISTINCT (clinica_id, escolha_id)
);
COMMENT ON TABLE escolhas_inativas_do_medx IS
  'Quando cada escolha do MedX deixou de ser a ativa (NULL: antes do filtro, R11). O job de '
  'retenção apaga o faturamento dela 90 dias depois (spec medx-o-que-e-desta-clinica R10).';

-- O INSTANTÂNEO DO CATÁLOGO (R9, SG-5, LG-4): as unidades e os setores do
-- último teste, só com os campos da lista branca, para a tela "Qual clínica
-- do MedX é esta?". Fora da trilha por decisão (é efêmero: 24 h), e nada para
-- `fir_app`.
CREATE TABLE catalogo_do_teste (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinica_id            uuid NOT NULL REFERENCES clinicas (id),
  provedor              text NOT NULL CHECK (provedor IN ('medx')),
  tipo                  text NOT NULL CHECK (tipo IN ('unidade', 'setor')),
  externo_id            bigint NOT NULL,
  nome                  text NOT NULL CHECK (length(nome) BETWEEN 1 AND 200),
  municipio             text CHECK (length(municipio) <= 100),
  uf                    text CHECK (uf ~ '^[A-Z]{2}$'),
  razao_social          text CHECK (length(razao_social) <= 200),
  -- Só da unidade: a escolha copia daqui (SG-6). Denylist da trilha.
  impressao_da_unidade  text CHECK (impressao_da_unidade ~ '^[0-9a-f]{64}$'),
  -- A chave do teste que gerou a linha: a escolha só vale com a chave atual.
  impressao_da_chave    text NOT NULL CHECK (impressao_da_chave ~ '^[0-9a-f]{64}$'),
  testado_em            timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT catalogo_item_unico UNIQUE (clinica_id, provedor, tipo, externo_id),
  CONSTRAINT catalogo_impressao_so_da_unidade CHECK ((tipo = 'unidade') = (impressao_da_unidade IS NOT NULL)),
  CONSTRAINT catalogo_setor_so_com_nome CHECK (
    tipo = 'unidade' OR (municipio IS NULL AND uf IS NULL AND razao_social IS NULL))
);
COMMENT ON TABLE catalogo_do_teste IS
  'O instantâneo do último Testar conexão: unidades (id, nome, município, UF, razão social, impressão) '
  'e setores (id, nome). Nunca documento, CNES, endereço, CEP nem telefone. Apagado em 24 h, na '
  'escolha, no teste seguinte e quando a chave sai (spec medx-o-que-e-desta-clinica R9).';

-- A POSSE DO AGENDAMENTO (R5, SG-8 a, NG-7-v2): um agendamento da conta vira
-- cartão em UMA clínica. Só o ÍNDICE cruza clínicas, como na 0092; a posse é
-- tomada com ON CONFLICT DO NOTHING e liberada apagando a linha DA PRÓPRIA
-- clínica.
CREATE TABLE posse_de_agendamento_externo (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinica_id        uuid NOT NULL REFERENCES clinicas (id),
  provedor          text NOT NULL CHECK (provedor IN ('medx')),
  -- HMAC(pepper, conta ‖ id cru do agendamento), sem a clínica. Denylist.
  agendamento_hmac  text NOT NULL CHECK (agendamento_hmac ~ '^h:[0-9a-f]{64}$'),
  -- O início da consulta: a posse vale até a consulta passar (R10).
  inicio            timestamptz NOT NULL,
  tomada_em         timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX posse_de_agendamento_unica ON posse_de_agendamento_externo (provedor, agendamento_hmac);
CREATE INDEX posse_por_clinica ON posse_de_agendamento_externo (clinica_id, inicio);
COMMENT ON TABLE posse_de_agendamento_externo IS
  'Qual clínica tem o agendamento do MedX (HMAC de conta e id). Retenção: até a consulta passar '
  'ou até a liberação (spec medx-o-que-e-desta-clinica R5, R10).';

-- A SUPRESSÃO POR TELEFONE E POR NOME (R8, LG-8): gravada quando o titular
-- pede para sair, para que nenhuma agenda externa o recadastre, mesmo depois
-- de anonimizado e mesmo numa conta nova do MedX.
CREATE TABLE supressoes_de_agenda_externa (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinica_id      uuid NOT NULL REFERENCES clinicas (id),
  tipo            text NOT NULL CHECK (tipo IN ('telefone', 'nome')),
  -- HMAC(pepper, rótulo do tipo ‖ forma normalizada). Denylist da trilha.
  supressao_hmac  text NOT NULL CHECK (supressao_hmac ~ '^h:[0-9a-f]{64}$'),
  -- Quem pediu, enquanto o cadastro existir (reativar a pedido apaga a dele;
  -- a anonimização põe NULL). Nunca vai para log.
  paciente_id     uuid,
  criada_em       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT supressao_de_agenda_unica UNIQUE NULLS NOT DISTINCT (clinica_id, tipo, supressao_hmac, paciente_id),
  CONSTRAINT supressao_do_paciente_da_clinica FOREIGN KEY (paciente_id, clinica_id)
    REFERENCES pacientes (id, clinica_id)
);
CREATE INDEX supressoes_por_hmac ON supressoes_de_agenda_externa (clinica_id, supressao_hmac);
COMMENT ON TABLE supressoes_de_agenda_externa IS
  'HMAC do telefone e do nome de quem pediu para sair (spec medx-o-que-e-desta-clinica R8). '
  'Retenção: igual à supressão por id de pacientes_externos (0093).';

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['escolhas_inativas_do_medx', 'catalogo_do_teste', 'posse_de_agendamento_externo',
                           'supressoes_de_agenda_externa'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE  ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY %I ON %I USING (clinica_id = app_clinica_id()) '
      'WITH CHECK (clinica_id = app_clinica_id())', t || '_por_clinica', t);
    EXECUTE format('REVOKE ALL ON %I FROM PUBLIC, fir_app, fir_painel, fir_carteira, fir_portal, fir_integracoes', t);
  END LOOP;
  -- A trilha em todas, MENOS no instantâneo (efêmero, 24 h; ver o registro
  -- `ENTIDADES_SEM_TRILHA_POR_DECISAO` dos testes).
  FOREACH t IN ARRAY ARRAY['escolhas_inativas_do_medx', 'posse_de_agendamento_externo',
                           'supressoes_de_agenda_externa'] LOOP
    EXECUTE format(
      'CREATE TRIGGER %I AFTER INSERT OR UPDATE OR DELETE ON %I '
      'FOR EACH ROW EXECUTE FUNCTION registrar_auditoria()', t || '_auditoria', t);
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- 4. O FATURAMENTO POR ESCOLHA (R6, NG-3, NG-8).
-- ---------------------------------------------------------------------------
ALTER TABLE leituras_de_faturamento_externo
  ADD COLUMN escolha_id          uuid,
  -- Só para mostrar: o id da unidade se repete entre contas.
  ADD COLUMN unidade_externa_id  bigint;
ALTER TABLE historico_de_faturamento_externo
  ADD COLUMN escolha_id          uuid,
  ADD COLUMN unidade_externa_id  bigint;

ALTER TABLE leituras_de_faturamento_externo DROP CONSTRAINT leitura_por_dia;
-- NULLS NOT DISTINCT: as linhas de antes do filtro (escolha NULL) continuam
-- uma por dia, como eram.
ALTER TABLE leituras_de_faturamento_externo
  ADD CONSTRAINT leitura_por_escolha_e_dia UNIQUE NULLS NOT DISTINCT (clinica_id, provedor, escolha_id, dia);
-- Toda linha NOVA é de uma escolha. NOT VALID: as de antes ficam NULL (R11.1).
ALTER TABLE leituras_de_faturamento_externo
  ADD CONSTRAINT leitura_tem_escolha CHECK (escolha_id IS NOT NULL) NOT VALID;
ALTER TABLE historico_de_faturamento_externo
  ADD CONSTRAINT historico_tem_escolha CHECK (escolha_id IS NOT NULL) NOT VALID;
CREATE INDEX historico_de_faturamento_por_escolha ON historico_de_faturamento_externo (clinica_id, escolha_id, dia);

-- O marcador da transição: o relógio dos 90 dias das linhas de antes do filtro.
INSERT INTO escolhas_inativas_do_medx (clinica_id, escolha_id)
SELECT DISTINCT clinica_id, NULL::uuid FROM leituras_de_faturamento_externo
UNION
SELECT DISTINCT clinica_id, NULL::uuid FROM historico_de_faturamento_externo;

-- O vínculo do paciente do MedX passa a dizer de QUAL conta é (R8): ao mudar
-- de conta, os da anterior são apagados. Preenchido pelo gatilho abaixo, da
-- integração da clínica; as linhas antigas ficam NULL (fórmula antiga do HMAC).
ALTER TABLE pacientes_externos ADD COLUMN conta_do_medx_id uuid;

-- ---------------------------------------------------------------------------
-- 5. A REGRA NO BANCO (R2, R3). Todas SECURITY DEFINER com search_path fixo,
--    REVOKE de PUBLIC; o EXECUTE de cada uma está na seção 8.
-- ---------------------------------------------------------------------------

-- A trava da conta. Ordem global: as travas das impressões (resolver) vêm
-- ANTES da trava da conta, e várias contas são travadas em ordem crescente.
CREATE FUNCTION travar_conta_do_medx(p_conta uuid) RETURNS void
  LANGUAGE sql SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT pg_advisory_xact_lock(hashtextextended('fir:conta_do_medx:' || p_conta::text, 0))
$$;

-- As clínicas com integração na conta.
CREATE FUNCTION clinicas_na_conta_do_medx(p_conta uuid) RETURNS uuid[]
  LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT coalesce(array_agg(clinica_id ORDER BY clinica_id), '{}')
    FROM integracoes_da_clinica WHERE conta_do_medx_id = p_conta
$$;

-- R2, sobre o CONJUNTO C de clínicas da conta: |C| <= 1, ou existe exatamente
-- um grupo G que conta para a chave (ativo, não padrão, não arquivo,
-- participação ativa) tal que toda clínica de C participa de G e nenhuma
-- participa de outro grupo que conta. Clínica sem grupo ou em dois grupos não
-- divide a conta com ninguém.
CREATE FUNCTION conjunto_admissivel_na_conta_do_medx(p_clinicas uuid[]) RETURNS boolean
  LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
  WITH c AS (SELECT DISTINCT x AS clinica_id FROM unnest(p_clinicas) x WHERE x IS NOT NULL),
       g AS (SELECT p.clinica_id, p.grupo_id
               FROM participacao_clinica_grupo p JOIN grupos gr ON gr.id = p.grupo_id
              WHERE p.ate IS NULL AND gr.ativo AND NOT gr.padrao AND NOT gr.arquivo
                AND p.clinica_id IN (SELECT clinica_id FROM c))
  SELECT (SELECT count(*) FROM c) <= 1
      OR ((SELECT count(*) FROM g) = (SELECT count(*) FROM c)
          AND (SELECT count(DISTINCT clinica_id) FROM g) = (SELECT count(*) FROM c)
          AND (SELECT count(DISTINCT grupo_id) FROM g) = 1)
$$;

-- A clínica que deixou de poder usar a conta (R3, "Mudança de grupo"): tudo
-- na MESMA transação da mudança de grupo. A trilha é a da clínica afetada
-- (o gatilho de auditoria lê o `clinica_id` da linha), com o ator de quem agiu.
CREATE FUNCTION desligar_integracoes_fora_do_grupo(p_clinicas uuid[]) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_motivo text := coalesce(current_setting('app.motivo', true), '');
  v_n      integer;
BEGIN
  IF cardinality(p_clinicas) = 0 THEN RETURN; END IF;
  PERFORM set_config('app.motivo', 'A clínica saiu do grupo da conta do MedX', true);
  UPDATE integracoes_da_clinica SET
    segredo_cifrado = NULL, segredo_versao = NULL, final_da_chave = NULL, impressao_da_chave = NULL,
    verificacao = 'sem_chave', verificacao_pedida_em = NULL, verificada_em = NULL,
    usuario_externo_nome = NULL, usuario_externo_id = NULL, escopos = '{}', unidades_externas = 0,
    agenda_ligada = false, faturamento_ligado = false, meta_medida_por = 'fir',
    conta_do_medx_id = NULL,
    unidade_externa_id = NULL, unidade_nome = NULL, unidade_cidade = NULL, impressao_da_unidade = NULL,
    setor_id = NULL, setor_nome = NULL,
    autorizacao_titular_nome = NULL, autorizacao_assinada_por = NULL, autorizacao_em = NULL,
    autorizacao_versao = NULL, autorizacao_conta_do_medx_id = NULL,
    ultimo_erro = 'A clínica saiu do grupo da conta do MedX.', atualizada_em = now()
   WHERE clinica_id = ANY (p_clinicas);
  GET DIAGNOSTICS v_n = ROW_COUNT;
  UPDATE agendas_externas SET ativa = false, atualizada_em = now()
   WHERE clinica_id = ANY (p_clinicas) AND provedor = 'medx' AND ativa;
  DELETE FROM posse_de_agendamento_externo WHERE clinica_id = ANY (p_clinicas);
  DELETE FROM catalogo_do_teste WHERE clinica_id = ANY (p_clinicas);
  PERFORM set_config('app.motivo', v_motivo, true);
  RAISE NOTICE 'medx: % integração(ões) fora do grupo da conta: chave apagada e leitura desligada', v_n;
END $$;

-- Reavalia as contas das clínicas afetadas por uma mudança de grupo. Sai quem
-- foi afetado; se o resto também não é admissível, sai a conta inteira (falha
-- fechada).
CREATE FUNCTION reavaliar_contas_do_medx(p_clinicas uuid[]) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_conta  uuid;
  v_contas uuid[];
  v_todas  uuid[];
  v_fora   uuid[];
BEGIN
  v_contas := ARRAY(SELECT DISTINCT conta_do_medx_id FROM integracoes_da_clinica
                     WHERE clinica_id = ANY (p_clinicas) AND conta_do_medx_id IS NOT NULL
                     ORDER BY 1);
  IF cardinality(v_contas) = 0 THEN RETURN; END IF;
  -- TODAS as travas antes de reavaliar qualquer uma, em ordem crescente.
  FOREACH v_conta IN ARRAY v_contas LOOP
    PERFORM travar_conta_do_medx(v_conta);
  END LOOP;
  FOREACH v_conta IN ARRAY v_contas LOOP
    v_todas := clinicas_na_conta_do_medx(v_conta);
    CONTINUE WHEN conjunto_admissivel_na_conta_do_medx(v_todas);
    v_fora := ARRAY(SELECT x FROM unnest(v_todas) x WHERE x = ANY (p_clinicas));
    IF NOT conjunto_admissivel_na_conta_do_medx(ARRAY(SELECT x FROM unnest(v_todas) x WHERE x <> ALL (v_fora))) THEN
      v_fora := v_todas;
    END IF;
    PERFORM desligar_integracoes_fora_do_grupo(v_fora);
  END LOOP;
END $$;

-- O GATILHO DE ESCRITA da integração (R3, R4, R7, R8). Vale para o painel,
-- para o worker e para SQL manual.
CREATE FUNCTION integracao_do_medx_regras() RETURNS trigger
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
  IF NOT conjunto_admissivel_na_conta_do_medx(clinicas_na_conta_do_medx(NEW.conta_do_medx_id) || NEW.clinica_id) THEN
    -- Uma mensagem só, para todo caso de recusa (SG-4): nem o porquê, nem onde.
    RAISE EXCEPTION 'esta conta do MedX não pode ser usada nesta clínica'
      USING ERRCODE = '23514', CONSTRAINT = 'conta_do_medx_fora_do_grupo';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER integracao_do_medx_regras
  BEFORE INSERT OR UPDATE ON integracoes_da_clinica
  FOR EACH ROW EXECUTE FUNCTION integracao_do_medx_regras();

-- Mudança de grupo (R3): entrar num segundo grupo, sair do grupo, o grupo
-- ser desativado ou reativado.
CREATE FUNCTION participacao_reavalia_conta_do_medx() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  PERFORM reavaliar_contas_do_medx(ARRAY[NEW.clinica_id]);
  RETURN NULL;
END $$;
CREATE TRIGGER participacao_reavalia_conta_do_medx
  AFTER INSERT OR UPDATE ON participacao_clinica_grupo
  FOR EACH ROW EXECUTE FUNCTION participacao_reavalia_conta_do_medx();

CREATE FUNCTION grupo_reavalia_conta_do_medx() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  PERFORM reavaliar_contas_do_medx(ARRAY(
    SELECT clinica_id FROM participacao_clinica_grupo WHERE grupo_id = NEW.id AND ate IS NULL));
  RETURN NULL;
END $$;
CREATE TRIGGER grupo_reavalia_conta_do_medx
  AFTER UPDATE OF ativo ON grupos
  FOR EACH ROW WHEN (OLD.ativo IS DISTINCT FROM NEW.ativo)
  EXECUTE FUNCTION grupo_reavalia_conta_do_medx();

-- O vínculo novo do paciente do MedX leva a conta da integração (R8).
CREATE FUNCTION paciente_externo_da_conta() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF NEW.provedor = 'medx' AND NEW.conta_do_medx_id IS NULL THEN
    NEW.conta_do_medx_id := (SELECT i.conta_do_medx_id FROM integracoes_da_clinica i
                              WHERE i.clinica_id = NEW.clinica_id AND i.provedor = NEW.provedor);
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER paciente_externo_da_conta
  BEFORE INSERT ON pacientes_externos
  FOR EACH ROW EXECUTE FUNCTION paciente_externo_da_conta();

-- ---------------------------------------------------------------------------
-- 6. AS FUNÇÕES DE CONSULTA (R1, R3). Nenhuma recebe a clínica: ela vem de
--    `app_clinica_id()`. Nenhuma devolve dado de clínica fora de C.
-- ---------------------------------------------------------------------------

-- `motivo`: NULL quando admissível; 'sem_conta' (a própria clínica não tem
-- conta resolvida); 'outra_chave' (mesma conta e mesmo grupo, chave diferente
-- da vigente: a pausa derivada da troca de chave); e 'nao_pode_usar', o valor
-- ÚNICO de toda recusa da R2 (SG-4: a resposta não é oráculo dos grupos). Os
-- nomes só saem quando admissível.
CREATE FUNCTION conta_do_medx_admissivel()
  RETURNS TABLE (admissivel boolean, motivo text, clinicas_do_mesmo_grupo text[])
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_clinica uuid := app_clinica_id();
  v_conta   uuid;
  v_chave   text;
  v_vigente text;
  v_todas   uuid[];
BEGIN
  IF v_clinica IS NOT NULL THEN
    SELECT i.conta_do_medx_id, i.impressao_da_chave INTO v_conta, v_chave
      FROM integracoes_da_clinica i WHERE i.clinica_id = v_clinica AND i.provedor = 'medx';
  END IF;
  IF v_conta IS NULL OR v_chave IS NULL THEN
    RETURN QUERY SELECT false, 'sem_conta'::text, '{}'::text[];
    RETURN;
  END IF;
  v_todas := clinicas_na_conta_do_medx(v_conta);
  IF NOT conjunto_admissivel_na_conta_do_medx(v_todas) THEN
    RETURN QUERY SELECT false, 'nao_pode_usar'::text, '{}'::text[];
    RETURN;
  END IF;
  SELECT c.impressao_da_chave_vigente INTO v_vigente FROM contas_do_medx c WHERE c.id = v_conta;
  IF v_vigente IS DISTINCT FROM v_chave THEN
    RETURN QUERY SELECT false, 'outra_chave'::text, '{}'::text[];
    RETURN;
  END IF;
  RETURN QUERY SELECT true, NULL::text,
    ARRAY(SELECT cl.nome FROM clinicas cl WHERE cl.id = ANY (v_todas) AND cl.id <> v_clinica ORDER BY cl.nome);
END $$;

-- A lista "bloqueada" da tela (R3, R4): as unidades tomadas por OUTRAS
-- clínicas, com o nome só quando a outra está em C e a conta é admissível.
-- Unidade da conta tomada fora de C (estado de transição) aparece sem nome.
CREATE FUNCTION unidades_tomadas_na_conta()
  RETURNS TABLE (unidade_externa_id bigint, clinica_nome text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_clinica uuid := app_clinica_id();
  v_conta   uuid;
  v_ok      boolean;
BEGIN
  IF v_clinica IS NULL THEN RETURN; END IF;
  SELECT i.conta_do_medx_id INTO v_conta
    FROM integracoes_da_clinica i WHERE i.clinica_id = v_clinica AND i.provedor = 'medx';
  IF v_conta IS NULL THEN RETURN; END IF;
  v_ok := conjunto_admissivel_na_conta_do_medx(clinicas_na_conta_do_medx(v_conta));
  RETURN QUERY
    SELECT i.unidade_externa_id,
           CASE WHEN v_ok AND i.conta_do_medx_id = v_conta THEN cl.nome END
      FROM integracoes_da_clinica i JOIN clinicas cl ON cl.id = i.clinica_id
     WHERE i.clinica_id <> v_clinica AND i.unidade_externa_id IS NOT NULL
       AND (i.conta_do_medx_id = v_conta
            OR i.impressao_da_unidade IN (SELECT m.impressao_da_unidade FROM impressoes_da_conta_do_medx m
                                           WHERE m.conta_do_medx_id = v_conta))
     ORDER BY 1;
END $$;

-- Procurar ou criar a conta (R1, SG-9). As travas das impressões, em ordem
-- crescente, ANTES de ler: dois testes simultâneos da mesma conta nova dão
-- UMA conta. Impressões de duas contas: NULL ("Conta do MedX ambígua"), e
-- nada se funde sozinho. Cada chamada junta à conta as impressões vistas.
CREATE FUNCTION resolver_conta_do_medx(p_impressoes text[]) RETURNS uuid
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
  FOREACH v_imp IN ARRAY v LOOP
    PERFORM pg_advisory_xact_lock(hashtextextended('fir:impressao_da_unidade:' || v_imp, 0));
  END LOOP;
  v_contas := ARRAY(SELECT DISTINCT m.conta_do_medx_id FROM impressoes_da_conta_do_medx m
                     WHERE m.impressao_da_unidade = ANY (v) ORDER BY 1);
  IF cardinality(v_contas) > 1 THEN
    RETURN NULL;
  END IF;
  IF cardinality(v_contas) = 1 THEN
    v_conta := v_contas[1];
    -- Em uso de novo: o job de retenção não a apaga.
    UPDATE contas_do_medx SET sem_integracao_desde = NULL WHERE id = v_conta AND sem_integracao_desde IS NOT NULL;
  ELSE
    INSERT INTO contas_do_medx DEFAULT VALUES RETURNING id INTO v_conta;
  END IF;
  INSERT INTO impressoes_da_conta_do_medx (impressao_da_unidade, conta_do_medx_id)
  SELECT x, v_conta FROM unnest(v) x
  ON CONFLICT (impressao_da_unidade) DO UPDATE SET vista_em = now();
  RETURN v_conta;
END $$;

-- Os ids das clínicas da conta da clínica corrente, para a propagação da
-- chave (SG-10). Só quando a conta é admissível: fora disso, não há para onde
-- propagar.
CREATE FUNCTION clinicas_da_conta() RETURNS SETOF uuid
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_conta uuid;
  v_todas uuid[];
BEGIN
  IF app_clinica_id() IS NULL THEN RETURN; END IF;
  SELECT i.conta_do_medx_id INTO v_conta
    FROM integracoes_da_clinica i WHERE i.clinica_id = app_clinica_id() AND i.provedor = 'medx';
  IF v_conta IS NULL THEN RETURN; END IF;
  v_todas := clinicas_na_conta_do_medx(v_conta);
  IF NOT conjunto_admissivel_na_conta_do_medx(v_todas) THEN RETURN; END IF;
  RETURN QUERY SELECT x FROM unnest(v_todas) x ORDER BY x;
END $$;

-- ---------------------------------------------------------------------------
-- 7. A RETENÇÃO (R10, LG-5). O job diário do worker chama, uma vez por
--    clínica, dentro de `comoIntegracoes`. Reentrante: rodar duas vezes no
--    mesmo dia dá o mesmo banco. Devolve só contagens.
-- ---------------------------------------------------------------------------
CREATE FUNCTION aplicar_retencao_do_medx()
  RETURNS TABLE (catalogo integer, posses integer, leituras integer, historicos integer,
                 vinculos integer, contas integer)
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_clinica uuid := app_clinica_id();
  v_ativa   uuid;
  v_cat     integer;
  v_pos     integer;
  v_lei     integer;
  v_his     integer;
  v_vin     integer;
  v_con     integer;
BEGIN
  IF v_clinica IS NULL THEN
    RAISE EXCEPTION 'aplicar_retencao_do_medx exige a clínica da transação' USING ERRCODE = '42501';
  END IF;
  SELECT i.escolha_id INTO v_ativa
    FROM integracoes_da_clinica i WHERE i.clinica_id = v_clinica AND i.provedor = 'medx';
  -- A trilha de cada linha apagada diz por quê (o ator é o da transação: SISTEMA).
  PERFORM set_config('app.motivo', 'Retenção do MedX (spec medx-o-que-e-desta-clinica R10)', true);

  -- O instantâneo: 24 h.
  DELETE FROM catalogo_do_teste WHERE clinica_id = v_clinica AND testado_em < now() - interval '24 hours';
  GET DIAGNOSTICS v_cat = ROW_COUNT;

  -- A posse: até a consulta passar.
  DELETE FROM posse_de_agendamento_externo WHERE clinica_id = v_clinica AND inicio < now();
  GET DIAGNOSTICS v_pos = ROW_COUNT;

  -- O faturamento de escolha que deixou de ser ativa há 90 dias, inclusive as
  -- linhas de antes do filtro (escolha NULL). A escolha ativa nunca.
  DELETE FROM historico_de_faturamento_externo h
   USING escolhas_inativas_do_medx e
   WHERE h.clinica_id = v_clinica AND e.clinica_id = v_clinica
     AND h.escolha_id IS NOT DISTINCT FROM e.escolha_id
     AND e.inativa_desde < now() - interval '90 days'
     AND e.escolha_id IS DISTINCT FROM v_ativa;
  GET DIAGNOSTICS v_his = ROW_COUNT;
  DELETE FROM leituras_de_faturamento_externo l
   USING escolhas_inativas_do_medx e
   WHERE l.clinica_id = v_clinica AND e.clinica_id = v_clinica
     AND l.escolha_id IS NOT DISTINCT FROM e.escolha_id
     AND e.inativa_desde < now() - interval '90 days'
     AND e.escolha_id IS DISTINCT FROM v_ativa;
  GET DIAGNOSTICS v_lei = ROW_COUNT;
  DELETE FROM escolhas_inativas_do_medx e
   WHERE e.clinica_id = v_clinica AND e.inativa_desde < now() - interval '90 days'
     AND e.escolha_id IS DISTINCT FROM v_ativa;

  -- Os vínculos de paciente (a D-L4 para o MedX): os de outra conta, e todos
  -- depois de 90 dias sem conta. A SUPRESSÃO fica (B.7).
  DELETE FROM pacientes_externos pe
   USING integracoes_da_clinica i
   WHERE pe.clinica_id = v_clinica AND i.clinica_id = v_clinica AND i.provedor = pe.provedor
     AND pe.provedor = 'medx' AND pe.paciente_id IS NOT NULL AND pe.suprimido_em IS NULL
     AND ((i.conta_do_medx_id IS NULL AND i.sem_conta_desde < now() - interval '90 days')
          OR (i.conta_do_medx_id IS NOT NULL AND pe.conta_do_medx_id IS DISTINCT FROM i.conta_do_medx_id));
  GET DIAGNOSTICS v_vin = ROW_COUNT;

  -- As contas (entre clínicas, sem dado de clínica): marca as que ficaram sem
  -- integração, desmarca as que voltaram a ter, e apaga as de mais de 90 dias.
  UPDATE contas_do_medx c SET sem_integracao_desde = now()
   WHERE c.sem_integracao_desde IS NULL
     AND NOT EXISTS (SELECT 1 FROM integracoes_da_clinica i WHERE i.conta_do_medx_id = c.id);
  UPDATE contas_do_medx c SET sem_integracao_desde = NULL
   WHERE c.sem_integracao_desde IS NOT NULL
     AND EXISTS (SELECT 1 FROM integracoes_da_clinica i WHERE i.conta_do_medx_id = c.id);
  DELETE FROM contas_do_medx c
   WHERE c.sem_integracao_desde < now() - interval '90 days'
     AND NOT EXISTS (SELECT 1 FROM integracoes_da_clinica i WHERE i.conta_do_medx_id = c.id);
  GET DIAGNOSTICS v_con = ROW_COUNT;

  RETURN QUERY SELECT v_cat, v_pos, v_lei, v_his, v_vin, v_con;
END $$;

-- ---------------------------------------------------------------------------
-- 8. A TRANSIÇÃO (R11). O teste `medx-por-grupo.e2e.test.ts` executa o trecho
--    entre os marcadores, então ele não pode depender de nada desta migration
--    além do que já existe quando ele roda.
-- ---------------------------------------------------------------------------
-- >>> TRANSICAO R11
DO $$
DECLARE
  r   record;
  v_n integer;
BEGIN
  -- R11.1: as linhas de antes do filtro, por clínica. O deploy confere zero.
  FOR r IN SELECT clinica_id, count(*) AS n FROM leituras_de_faturamento_externo
            WHERE escolha_id IS NULL GROUP BY clinica_id ORDER BY clinica_id LOOP
    RAISE NOTICE 'R11.1: clínica % com % dia(s) de faturamento de antes do filtro (escolha_id NULL); ninguém os lê',
      r.clinica_id, r.n;
  END LOOP;
  -- R11.2: a fórmula do HMAC muda; estas linhas deixariam de casar.
  SELECT count(*) INTO v_n FROM pacientes_externos WHERE provedor = 'medx';
  RAISE NOTICE 'R11.2: % linha(s) medx em pacientes_externos (o deploy confere zero)', v_n;
  SELECT count(*) INTO v_n FROM compromissos_externos WHERE provedor = 'medx';
  RAISE NOTICE 'R11.2: % linha(s) medx em compromissos_externos (o deploy confere zero)', v_n;

  -- R11.3: toda integração ligada sem escolha (ou sem a autorização da conta
  -- atual) é DESLIGADA antes das CHECK, com o erro do catálogo e a trilha.
  PERFORM set_config('app.motivo', 'Escolha qual clínica do MedX é esta', true);
  UPDATE agendas_externas a SET ativa = false, atualizada_em = now()
    FROM integracoes_da_clinica i
   WHERE a.clinica_id = i.clinica_id AND a.provedor = 'medx' AND a.ativa
     AND i.agenda_ligada
     AND NOT coalesce(i.setor_id IS NOT NULL AND i.conta_do_medx_id IS NOT NULL
                      AND i.autorizacao_conta_do_medx_id = i.conta_do_medx_id, false);
  UPDATE integracoes_da_clinica i
     SET agenda_ligada = false, faturamento_ligado = false, meta_medida_por = 'fir',
         ultimo_erro = 'Escolha qual clínica do MedX é esta.', atualizada_em = now()
   WHERE (i.agenda_ligada AND NOT coalesce(i.setor_id IS NOT NULL AND i.conta_do_medx_id IS NOT NULL
                                             AND i.autorizacao_conta_do_medx_id = i.conta_do_medx_id, false))
      OR (i.faturamento_ligado AND NOT coalesce(i.unidade_externa_id IS NOT NULL AND i.conta_do_medx_id IS NOT NULL
                                                  AND i.autorizacao_conta_do_medx_id = i.conta_do_medx_id, false));
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RAISE NOTICE 'R11.3: % integração(ões) ligada(s) sem escolha foram desligadas', v_n;
  PERFORM set_config('app.motivo', '', true);
END $$;
-- <<< TRANSICAO R11

-- As CHECK de ligar (R5, R6, R7), substituindo a da 0092. `coalesce(…, false)`
-- porque uma CHECK que dá NULL PASSA: comparar com uma coluna nula não pode
-- virar permissão.
ALTER TABLE integracoes_da_clinica
  ADD CONSTRAINT agenda_ligada_exige_setor_e_autorizacao CHECK (
    NOT agenda_ligada
    OR coalesce(termo_assinado_em IS NOT NULL AND verificacao = 'ok' AND usuario_externo_id IS NOT NULL
                AND conta_do_medx_id IS NOT NULL AND setor_id IS NOT NULL
                AND autorizacao_conta_do_medx_id IS NOT NULL
                AND autorizacao_conta_do_medx_id = conta_do_medx_id, false)),
  ADD CONSTRAINT faturamento_ligado_exige_unidade_e_autorizacao CHECK (
    NOT faturamento_ligado
    OR coalesce(termo_assinado_em IS NOT NULL AND verificacao = 'ok' AND usuario_externo_id IS NOT NULL
                AND conta_do_medx_id IS NOT NULL AND unidade_externa_id IS NOT NULL
                AND autorizacao_conta_do_medx_id IS NOT NULL
                AND autorizacao_conta_do_medx_id = conta_do_medx_id, false));

-- ---------------------------------------------------------------------------
-- 9. A DENYLIST DA TRILHA: as impressões e os HMACs novos (SG-5, R-2; R5; R8).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION auditoria_sem_segredos(p jsonb) RETURNS jsonb
  LANGUAGE sql IMMUTABLE
  SET search_path = pg_catalog
  AS $$
    SELECT CASE WHEN p IS NULL THEN NULL ELSE coalesce(
      (SELECT jsonb_object_agg(
                k,
                CASE WHEN k = ANY (ARRAY['senha_hash', 'token_hash', 'url_secreta',
                                         'segredo_cifrado', 'hash', 'impressao_da_chave',
                                         'referencia_cifrada', 'email_hmac',
                                         -- O pendente ainda não foi provado: pode
                                         -- ser o endereço de um terceiro digitado
                                         -- errado, e a trilha guarda 5 anos.
                                         'email_pendente',
                                         -- MedX por grupo (0116).
                                         'impressao_da_unidade', 'impressao_da_chave_vigente',
                                         'agendamento_hmac', 'supressao_hmac'])
                     THEN '"[oculto]"'::jsonb
                     ELSE p -> k END)
         FROM jsonb_object_keys(p) k),
      p) END
  $$;

-- ---------------------------------------------------------------------------
-- 10. PRIVILÉGIOS: uma linha por decisão.
-- ---------------------------------------------------------------------------
-- O balcão: a escolha ativa (o faturamento lido conta só ela) e, para os
-- Indicadores, o nome da unidade e desde quando ela vale. Nada da conta,
-- da impressão nem da autorização.
GRANT SELECT (escolha_id, escolhida_em, unidade_nome) ON integracoes_da_clinica TO fir_app;

-- O Operador lê o estado novo (nunca a impressão da unidade: ele a copia do
-- instantâneo dentro do próprio UPDATE).
GRANT SELECT (usuario_externo_id, conta_do_medx_id, sem_conta_desde, escolha_id, escolhida_em,
              unidade_externa_id, unidade_nome, unidade_cidade, setor_id, setor_nome,
              faturamento_escolha_lida, autorizacao_titular_nome, autorizacao_assinada_por,
              autorizacao_em, autorizacao_versao, autorizacao_conta_do_medx_id)
  ON integracoes_da_clinica TO fir_painel;

-- O worker grava o resultado do teste com a conta (T2), propaga a chave da
-- conta (SG-10: as colunas do segredo, só com a impressão vigente — o gatilho
-- confere), apaga a escolha quando a chave nova cai fora dela (R1) e registra
-- com que escolha o faturamento foi lido.
GRANT UPDATE (usuario_externo_id, conta_do_medx_id,
              segredo_cifrado, segredo_versao, final_da_chave, impressao_da_chave,
              unidade_externa_id, unidade_nome, unidade_cidade, impressao_da_unidade, setor_id, setor_nome,
              faturamento_escolha_lida)
  ON integracoes_da_clinica TO fir_integracoes;

-- O instantâneo: o worker escreve; o painel lê e apaga (na escolha e quando
-- a chave sai); o balcão, nada.
GRANT SELECT, INSERT, DELETE ON catalogo_do_teste TO fir_integracoes;
GRANT SELECT, DELETE ON catalogo_do_teste TO fir_painel;

-- A posse: a conciliação da agenda (worker, `fir_app` no contexto da clínica)
-- toma e libera. Sem UPDATE: posse não muda de dono, é apagada e tomada.
GRANT SELECT, INSERT, DELETE ON posse_de_agendamento_externo TO fir_app;

-- A supressão: a API grava ao desativar a pedido e apaga ao reativar a
-- pedido; a conciliação da agenda consulta. Sem UPDATE.
GRANT SELECT, INSERT, DELETE ON supressoes_de_agenda_externa TO fir_app;

-- `escolhas_inativas_do_medx`: só as funções SECURITY DEFINER (nenhum GRANT).

DO $$ DECLARE f text; BEGIN
  FOREACH f IN ARRAY ARRAY[
    'travar_conta_do_medx(uuid)', 'clinicas_na_conta_do_medx(uuid)',
    'conjunto_admissivel_na_conta_do_medx(uuid[])', 'desligar_integracoes_fora_do_grupo(uuid[])',
    'reavaliar_contas_do_medx(uuid[])', 'integracao_do_medx_regras()', 'participacao_reavalia_conta_do_medx()',
    'grupo_reavalia_conta_do_medx()', 'paciente_externo_da_conta()', 'conta_do_medx_admissivel()',
    'unidades_tomadas_na_conta()', 'resolver_conta_do_medx(text[])', 'clinicas_da_conta()',
    'aplicar_retencao_do_medx()'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION conta_do_medx_admissivel() TO fir_painel, fir_integracoes;
GRANT EXECUTE ON FUNCTION unidades_tomadas_na_conta() TO fir_painel;
GRANT EXECUTE ON FUNCTION resolver_conta_do_medx(text[]) TO fir_integracoes;
GRANT EXECUTE ON FUNCTION clinicas_da_conta() TO fir_integracoes;
GRANT EXECUTE ON FUNCTION aplicar_retencao_do_medx() TO fir_integracoes;

-- ---------------------------------------------------------------------------
-- 11. GUARDA PÓS-MIGRATION (R3, SG final, recomendação do gate): o EXECUTE de
--     cada função é exatamente o declarado, e nenhum papel da aplicação toca
--     as duas tabelas da conta.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  v_papel text;
  v_f     text;
  v_t     text;
  v_tem   boolean;
  v_quer  text[];
BEGIN
  FOR v_papel IN SELECT rolname FROM pg_roles
                  WHERE NOT rolsuper AND rolname <> 'fir_migrate' AND rolname !~ '^pg_' LOOP
    FOREACH v_t IN ARRAY ARRAY['contas_do_medx', 'impressoes_da_conta_do_medx'] LOOP
      IF has_table_privilege(v_papel, v_t, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER') THEN
        RAISE EXCEPTION '0116: o papel % tem privilégio em %', v_papel, v_t;
      END IF;
    END LOOP;
    FOR v_f, v_quer IN SELECT * FROM (VALUES
        ('conta_do_medx_admissivel()', ARRAY['fir_painel', 'fir_integracoes']),
        ('unidades_tomadas_na_conta()', ARRAY['fir_painel']),
        ('resolver_conta_do_medx(text[])', ARRAY['fir_integracoes']),
        ('clinicas_da_conta()', ARRAY['fir_integracoes']),
        ('aplicar_retencao_do_medx()', ARRAY['fir_integracoes']),
        ('travar_conta_do_medx(uuid)', ARRAY[]::text[]),
        ('clinicas_na_conta_do_medx(uuid)', ARRAY[]::text[]),
        ('conjunto_admissivel_na_conta_do_medx(uuid[])', ARRAY[]::text[]),
        ('desligar_integracoes_fora_do_grupo(uuid[])', ARRAY[]::text[]),
        ('reavaliar_contas_do_medx(uuid[])', ARRAY[]::text[]),
        ('integracao_do_medx_regras()', ARRAY[]::text[]),
        ('participacao_reavalia_conta_do_medx()', ARRAY[]::text[]),
        ('grupo_reavalia_conta_do_medx()', ARRAY[]::text[]),
        ('paciente_externo_da_conta()', ARRAY[]::text[])) AS x(f, quer) LOOP
      v_tem := has_function_privilege(v_papel, v_f, 'EXECUTE');
      IF v_tem IS DISTINCT FROM (v_papel = ANY (v_quer)) THEN
        RAISE EXCEPTION '0116: EXECUTE de % para % é %, e deveria ser %', v_f, v_papel, v_tem, v_papel = ANY (v_quer);
      END IF;
    END LOOP;
  END LOOP;
  IF has_function_privilege('fir_app', 'conta_do_medx_admissivel()', 'EXECUTE')
     OR has_function_privilege('fir_app', 'resolver_conta_do_medx(text[])', 'EXECUTE') THEN
    RAISE EXCEPTION '0116: fir_app não executa as funções da conta do MedX';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid
              WHERE c.relname IN ('contas_do_medx', 'impressoes_da_conta_do_medx'))
     OR EXISTS (SELECT 1 FROM pg_class c
                 WHERE c.relname IN ('contas_do_medx', 'impressoes_da_conta_do_medx')
                   AND NOT (c.relrowsecurity AND c.relforcerowsecurity)) THEN
    RAISE EXCEPTION '0116: as tabelas da conta do MedX têm RLS forçada e nenhuma policy';
  END IF;
END $$;
