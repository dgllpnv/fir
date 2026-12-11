-- ---------------------------------------------------------------------------
-- CATEGORIAS DE DESPESA DA CLÍNICA (pedido da diretoria, 11/12/2026; ADR
-- 2026-12-11-categorias-de-despesa-da-clinica).
--
-- As dez de `CATEGORIAS_DESP` (`packages/domain`) continuam fixas e iguais em
-- toda clínica. Esta tabela guarda as que a clínica INCLUI, cada uma fixa ou
-- variável (é o que a Visão do mês precisa para separar o resultado). Quem
-- inclui e (des)ativa é `contas.gerir`, como as categorias de entrada (0087).
--
-- `contas_a_pagar.categoria` continua `text` (0009 previu exatamente isto):
-- a conta guarda o NOME. Por isso a categoria não se renomeia — mudaria o
-- histórico das contas — e nunca se exclui: desativar é estado (regra 20).
--
-- Expand-only: uma tabela nova.
-- ---------------------------------------------------------------------------
SELECT set_config('app.pessoa_id', 'sistema', true);

CREATE TABLE categorias_de_despesa (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinica_id uuid NOT NULL REFERENCES clinicas(id),
  -- Até 40: é o limite de `contas_a_pagar.categoria` (0009).
  nome       text NOT NULL CHECK (length(nome) BETWEEN 2 AND 40 AND nome = btrim(nome)),
  -- Sem caixa nem acento: "Arrendamento" e "arrendamento" são a mesma.
  nome_chave text GENERATED ALWAYS AS (normalizar_nome(nome)) STORED,
  tipo       text NOT NULL CHECK (tipo IN ('fixa', 'variavel')),
  ativa      boolean NOT NULL DEFAULT true,
  criada_em  timestamptz NOT NULL DEFAULT now(),
  criada_por uuid,
  CONSTRAINT categoria_de_despesa_nome_unico UNIQUE (clinica_id, nome_chave),
  CONSTRAINT categoria_de_despesa_criada_por_e_da_clinica
    FOREIGN KEY (criada_por, clinica_id) REFERENCES pessoas (id, clinica_id)
);

COMMENT ON TABLE categorias_de_despesa IS
  'Categorias de conta a pagar incluídas pela clínica, além das dez fixas do domínio. '
  'A conta guarda o nome: sem renomear nem excluir; desativar é estado.';

-- Nome e tipo não mudam depois de criados: só o estado. Renomear mudaria o
-- histórico das contas; trocar o tipo mudaria o resultado de meses fechados.
CREATE FUNCTION categoria_de_despesa_so_ativa() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  -- `nome_chave` fica de fora: coluna GERADA ainda vem NULL no NEW de um
  -- gatilho BEFORE, e ela deriva de `nome`, que já é comparado.
  IF (to_jsonb(NEW) - 'ativa' - 'nome_chave') IS DISTINCT FROM (to_jsonb(OLD) - 'ativa' - 'nome_chave') THEN
    RAISE EXCEPTION 'categoria de despesa só muda de estado (ativa)';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER categorias_de_despesa_so_ativa
  BEFORE UPDATE ON categorias_de_despesa
  FOR EACH ROW EXECUTE FUNCTION categoria_de_despesa_so_ativa();

ALTER TABLE categorias_de_despesa ENABLE ROW LEVEL SECURITY;
ALTER TABLE categorias_de_despesa FORCE  ROW LEVEL SECURITY;
CREATE POLICY categorias_de_despesa_por_clinica ON categorias_de_despesa
  USING (clinica_id = app_clinica_id()) WITH CHECK (clinica_id = app_clinica_id());
CREATE TRIGGER categorias_de_despesa_auditoria
  AFTER INSERT OR UPDATE OR DELETE ON categorias_de_despesa
  FOR EACH ROW EXECUTE FUNCTION registrar_auditoria();
-- Sem DELETE: desativar é estado (regra 20).
GRANT SELECT, INSERT, UPDATE ON categorias_de_despesa TO fir_app;
REVOKE DELETE, TRUNCATE ON categorias_de_despesa FROM fir_app;
