-- 0120 — Faturamento do MedX por unidade (spec `medx-o-que-e-desta-clinica`
-- R6, NG-3, NG-8; ticket T5). Forward-only, só expande.
--
-- O balcão (`fir_app`) passa a ler COM QUE escolha o faturamento foi lido
-- pela última vez. É por ela que o leitor único do faturamento
-- (`faturamentoLidoDoMedx`) sabe que a releitura de uma troca de unidade ou
-- de conta ainda não terminou: até lá, o período fica "leitura incompleta" e
-- a meta medida pelo MedX fica `null`, nunca um percentual sobre o dinheiro
-- da unidade velha. É um uuid sem significado fora do FIR: nada da conta, da
-- impressão ou do MedX atravessa com ele.
GRANT SELECT (faturamento_escolha_lida) ON integracoes_da_clinica TO fir_app;

-- Guarda: o balcão continua sem ler a impressão da unidade, a conta e o segredo.
DO $$
DECLARE v_coluna text;
BEGIN
  FOREACH v_coluna IN ARRAY ARRAY['impressao_da_unidade', 'conta_do_medx_id', 'segredo_cifrado', 'impressao_da_chave'] LOOP
    IF has_column_privilege('fir_app', 'integracoes_da_clinica', v_coluna, 'SELECT') THEN
      RAISE EXCEPTION '0120: fir_app lê integracoes_da_clinica.%', v_coluna;
    END IF;
  END LOOP;
END $$;
