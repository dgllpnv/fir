-- ===========================================================================
-- AS AÇÕES DA EQUIPE NO INDICADOR (pedido da cliente, 06/12/2026; ADR
-- 2026-12-06-acoes-da-equipe-no-indicador).
--
-- "Pensando em gestão faz sentido um KPI ter uma meta única. Mas as ações do
-- time deveríamos criar tudo ali junto [...] pra alcançar esse indicador
-- teremos 3-4 ações diferentes pra pessoas diferentes do time."
--
-- O KPI continua com UMA meta (`uma_meta_viva_por_kpi_e_contexto` fica). A
-- ação de cada pessoa é uma META DE PESSOA do mês LIGADA ao KPI: a meta já tem
-- dona, alvo, unidade, realizado, percentual e premiação, e a redação dela já
-- é a do ponto único (regra 17). Uma tabela nova de "ações com alvo" seria a
-- segunda cópia de tudo isso, e as duas divergiriam no primeiro ajuste.
--
--  1. `kpi_id` NULLÁVEL: a meta sem indicador continua sendo o caso comum.
--  2. FK COMPOSTA `(clinica_id, kpi_id)` → `kpis (clinica_id, id)`, sobre o
--     `kpis_clinica_id_id_key` da 0098 (appsec C24): a meta de uma clínica não
--     aponta para o KPI de outra nem por engano do serviço.
--  3. ARQUIVAR O KPI NÃO DESFAZ O VÍNCULO. A meta é histórico da pessoa
--     ("em outubro a ação dela era X, ligada ao ticket médio"); quem filtra o
--     KPI arquivado é a leitura. Sem `ON DELETE`: KPI não se apaga, arquiva.
--
-- RLS e trilha não mudam: é a mesma tabela, com a policy e o trigger da 0019.
-- A coluna nova aparece na trilha como `kpiId`.
-- ===========================================================================
SELECT set_config('app.pessoa_id', 'sistema', true);

ALTER TABLE metas_de_pessoa
  ADD COLUMN kpi_id uuid,
  ADD CONSTRAINT meta_de_pessoa_kpi_da_clinica
    FOREIGN KEY (clinica_id, kpi_id) REFERENCES kpis (clinica_id, id);

-- A leitura "Ações da equipe" do detalhe do KPI: as metas vivas de UM KPI num
-- mês. Parcial nos dois sentidos — a imensa maioria das metas não tem KPI.
CREATE INDEX metas_de_pessoa_por_kpi
  ON metas_de_pessoa (clinica_id, kpi_id, mes)
  WHERE excluida_em IS NULL AND kpi_id IS NOT NULL;

COMMENT ON COLUMN metas_de_pessoa.kpi_id IS
  'O KPI a que esta meta serve como AÇÃO DA EQUIPE (ADR 2026-12-06). NULL = '
  'meta sem indicador. Arquivar o KPI não apaga o vínculo; a leitura só '
  'mostra KPI vivo. Copiar o mês leva o vínculo só se o KPI ainda estiver vivo.';
