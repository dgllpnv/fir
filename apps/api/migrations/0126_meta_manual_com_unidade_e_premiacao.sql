-- ===========================================================================
-- A META MANUAL COM UNIDADE, E A OBSERVAÇÃO / PREMIAÇÃO (pedido da cliente,
-- 06/12/2026; ADR 2026-12-06-meta-manual-com-unidade-e-premiacao).
--
-- "Quando coloco uma meta por pessoa só consigo colocar em quantidade, não
-- consigo colocar valor nem percentual. Seria bom ter um campo de observações
-- pra colocar a premiação por meta atingida."
--
-- Duas colunas em `metas_de_pessoa`:
--
--  1. `unidade_manual` — 'qtd' | 'valor' | 'pct', SÓ na meta `manual`.
--     EMENDA a decisão 4 da 0019 ("o alvo é um inteiro, e a escala vem do
--     indicador") apenas para a manual: nela a escala vem da UNIDADE que a
--     gestora escolheu. As escalas são as mesmas três da 0019 — unidade,
--     CENTAVOS (regra 1) e ponto percentual (0–100) —, então `alvo` e
--     `realizado_lancado` continuam um inteiro só, na escala da linha.
--     As metas manuais existentes eram todas quantidade: recebem 'qtd'.
--
--  2. `observacao_da_meta` — texto livre, até 280, a "Observação / premiação".
--     Nome próprio, e não `observacao`: a redação (regra 17) casa NOME de
--     chave, e a trilha (`GET /v1/auditoria`) entrega NOME DE COLUNA. Com este
--     nome a coluna já sai como `observacaoDaMeta`, que está em
--     `CAMPOS_MONETARIOS` — premiação é remuneração, e não atravessa para quem
--     não tem `valores`, nem na tela nem na trilha.
-- ===========================================================================
SELECT set_config('app.pessoa_id', 'sistema', true);

ALTER TABLE metas_de_pessoa
  ADD COLUMN unidade_manual text
    CONSTRAINT unidade_manual_conhecida CHECK (unidade_manual IN ('qtd', 'valor', 'pct')),
  ADD COLUMN observacao_da_meta text
    -- Vazio não é observação: a API grava `NULL` para "sem observação", e um
    -- `''` gravado seria um segundo jeito de dizer a mesma coisa.
    CONSTRAINT observacao_da_meta_cabe CHECK (
      observacao_da_meta IS NULL
      OR (length(observacao_da_meta) <= 280 AND btrim(observacao_da_meta) <> ''));

-- As manuais de antes desta migration eram quantidade (era a única escala que
-- a tela oferecia). Inclusive as excluídas: o CHECK abaixo vale para toda
-- linha, e a meta restaurada da trilha precisa continuar legível.
UPDATE metas_de_pessoa SET unidade_manual = 'qtd' WHERE indicador = 'manual';

ALTER TABLE metas_de_pessoa
  -- UNIDADE OBRIGATÓRIA NA MANUAL, PROIBIDA NAS OUTRAS — o mesmo desenho de
  -- `nome_combina_com_indicador`. Numa automática a unidade é do indicador, e
  -- uma segunda fonte para ela seria "Agendamentos feitos" em reais.
  ADD CONSTRAINT unidade_manual_so_na_manual
    CHECK ((indicador = 'manual') = (unidade_manual IS NOT NULL)),
  -- O teto de `pct` da 0019 (`alvo_percentual_cabe_em_cem`) vale para a manual
  -- em percentual também: 150% é erro de digitação.
  ADD CONSTRAINT alvo_percentual_manual_cabe_em_cem
    CHECK (unidade_manual IS DISTINCT FROM 'pct' OR alvo <= 100);

COMMENT ON COLUMN metas_de_pessoa.unidade_manual IS
  'A escala da meta MANUAL, escolhida pela gestora: qtd (unidade), valor '
  '(CENTAVOS, regra 1) ou pct (ponto percentual 0-100). NULL nas automáticas, '
  'cuja escala é a do indicador (0019, decisão 4). Vale para alvo e para '
  'realizado_lancado. Muda só enquanto realizado_lancado é NULL (a API dá 409).';

COMMENT ON COLUMN metas_de_pessoa.observacao_da_meta IS
  'Observação / premiação da meta (até 280). Remuneração: redigida sem a '
  'permissão valores (CAMPOS_MONETARIOS: observacaoDaMeta), inclusive na trilha.';
