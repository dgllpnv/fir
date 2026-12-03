-- ===========================================================================
-- QUANTAS CONSULTAS CADA SETOR TEM (integração MedX, 03/12/2026).
--
-- O "Testar conexão" passa a CONTAR as consultas de cada setor da conta nos
-- próximos 14 dias, para a tela sugerir o setor que de fato tem agenda (o Dr.
-- Alyson ficou semanas no setor "FILIAL - SCC", vazio, com as consultas em
-- "Clínica"). Só o NÚMERO, com teto de 200: nenhum paciente, horário ou
-- status é guardado. Efêmero como o resto do instantâneo (24 h).
-- ADR `2026-12-03-contar-consultas-por-setor-no-teste`.
-- ===========================================================================
SELECT set_config('app.pessoa_id', 'sistema', true);

ALTER TABLE catalogo_do_teste
  ADD COLUMN consultas_proximas integer CHECK (consultas_proximas BETWEEN 0 AND 200),
  ADD CONSTRAINT catalogo_consultas_so_do_setor CHECK (tipo = 'setor' OR consultas_proximas IS NULL);

COMMENT ON COLUMN catalogo_do_teste.consultas_proximas IS
  'Quantas consultas o setor tem nos 14 dias seguintes ao teste, até 200 (200 = "200 ou mais"). '
  'NULL: não contado. Só o número; nunca paciente, horário ou status.';
