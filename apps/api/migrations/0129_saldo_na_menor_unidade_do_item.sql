-- O SALDO DO ITEM NA MENOR UNIDADE DELE (ADR 2026-12-13).
--
-- Até aqui, todo movimento era gravado em milésimos da unidade de estoque
-- (`medida`). Num frasco de 60 mg, o menor passo era 0,001 frasco = 0,06 mg, e
-- a dose de 2,5 mg (1/24 de frasco) era recusada por "não dá um valor exato".
-- Daqui em diante, o item que declara unidade de uso grava em milésimos DELA:
-- 1 Frasco = 60.000 milésimos de mg, e toda dose com até três casas é exata.
--
-- Esta migration:
--   1. converte o que já foi gravado dos itens com unidade de uso: movimentos e
--      diferenças reconhecidas, multiplicados por `fator_uso / 1000`. Recusa a
--      migração inteira se algum valor não fechar exato: nada se arredonda;
--   2. impede, no banco, que a unidade de estoque, a de uso ou o fator de uso
--      mudem depois do primeiro movimento, porque isso reinterpretaria todo o
--      histórico gravado.
--
-- O rascunho da contagem (`contado_na_contagem`) fica em `medida`, como foi
-- digitado: a conversão acontece ao concluir, quando nascem os movimentos. O
-- mínimo do item também fica em `medida`: é cadastro, e a comparação converte.

SELECT set_config('app.pessoa_id', 'sistema', true);
SELECT set_config('app.motivo', 'ADR 2026-12-13: saldo na menor unidade do item', true);

-- ---------------------------------------------------------------------------
-- 1. A conversão, com a prova de exatidão antes de qualquer escrita.
-- ---------------------------------------------------------------------------
DO $$
DECLARE n bigint;
BEGIN
  SELECT count(*) INTO n
    FROM movimentos_de_estoque m
    JOIN itens_de_estoque i ON i.id = m.item_id
   WHERE i.unid_uso IS NOT NULL AND i.fator_uso <> 1000
     AND (m.milesimos * i.fator_uso) % 1000 <> 0;
  IF n > 0 THEN
    RAISE EXCEPTION '0129: % movimento(s) não convertem exatamente para a unidade de uso', n;
  END IF;

  SELECT count(*) INTO n
    FROM diferencas_reconhecidas d
    JOIN itens_de_estoque i ON i.id = d.item_id
   WHERE i.unid_uso IS NOT NULL AND i.fator_uso <> 1000
     AND (d.diferenca_milesimos * i.fator_uso) % 1000 <> 0;
  IF n > 0 THEN
    RAISE EXCEPTION '0129: % diferença(s) reconhecida(s) não convertem exatamente', n;
  END IF;
END $$;

-- As duas tabelas são append-only por gatilho; a conversão é a única escrita
-- que as edita, dentro desta transação, e os gatilhos voltam antes do COMMIT.
ALTER TABLE movimentos_de_estoque DISABLE TRIGGER movimentos_sem_update;
ALTER TABLE diferencas_reconhecidas DISABLE TRIGGER diferencas_reconhecidas_sem_update;

UPDATE movimentos_de_estoque m
   SET milesimos = m.milesimos * i.fator_uso / 1000
  FROM itens_de_estoque i
 WHERE i.id = m.item_id AND i.unid_uso IS NOT NULL AND i.fator_uso <> 1000;

UPDATE diferencas_reconhecidas d
   SET diferenca_milesimos = d.diferenca_milesimos * i.fator_uso / 1000
  FROM itens_de_estoque i
 WHERE i.id = d.item_id AND i.unid_uso IS NOT NULL AND i.fator_uso <> 1000;

ALTER TABLE movimentos_de_estoque ENABLE TRIGGER movimentos_sem_update;
ALTER TABLE diferencas_reconhecidas ENABLE TRIGGER diferencas_reconhecidas_sem_update;

-- ---------------------------------------------------------------------------
-- 2. As unidades do saldo não mudam depois do primeiro movimento.
--
-- Unidade e fator de COMPRA continuam livres: eles só valem na entrada, e o
-- que foi gravado não depende deles.
-- ---------------------------------------------------------------------------
CREATE FUNCTION unidades_do_saldo_intactas() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public
  AS $$
BEGIN
  IF (NEW.medida, NEW.unid_uso, NEW.fator_uso) IS NOT DISTINCT FROM (OLD.medida, OLD.unid_uso, OLD.fator_uso) THEN
    RETURN NEW;
  END IF;
  IF EXISTS (SELECT 1 FROM public.movimentos_de_estoque WHERE item_id = OLD.id) THEN
    RAISE EXCEPTION 'item % tem movimentos: unidade de estoque, unidade de uso e fator de uso não mudam', OLD.id
      USING HINT = 'O histórico está gravado na menor unidade do item (ADR 2026-12-13). Crie um item novo.';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER itens_unidades_do_saldo_intactas
  BEFORE UPDATE OF medida, unid_uso, fator_uso ON itens_de_estoque
  FOR EACH ROW EXECUTE FUNCTION unidades_do_saldo_intactas();

COMMENT ON COLUMN itens_de_estoque.medida IS
  'A unidade de estoque: a da contagem e a da tela. O saldo é guardado na menor '
  'unidade declarada (unid_uso quando há; ADR 2026-12-13). Não muda depois do primeiro movimento.';
COMMENT ON COLUMN movimentos_de_estoque.milesimos IS
  'Assinado, em milésimos da unidade do saldo do item: unid_uso quando o item a declara, '
  'medida quando não (ADR 2026-12-13).';
