-- ===========================================================================
-- O BRIEFING GRAVADO E O MAPA DE MATURIDADE (protótipo da Firmare Gestão,
-- `diagnosticos`: `vDiag` L2231–2256, `vRelatorio` L2286–2318, `cDiagnostico`
-- L2410–2416). Forward-only, EXPAND: uma tabela nova, nada removido.
--
-- Decisão do dono em 2026-11-30: as respostas do briefing passam a ficar
-- gravadas na ficha do `Cliente Firmare` (`docs/decisoes.md`). Ficam fora a
-- transcrição e a IA.
--
-- O QUE A TABELA GUARDA
--  * `respostas`: `id da pergunta → texto` (ou lista de textos). O roteiro é
--    conteúdo versionado no código (`packages/domain/src/briefing/roteiro.ts`);
--    o servidor recusa id que não é dele. O roteiro já nasceu com os três
--    cortes do gate de LGPD (A57–A59): sem pergunta sobre filhos, sem
--    avaliação nominal de colaboradora, inadimplência em escolha fechada.
--  * `situacoes`: "Perguntar depois" e "Não se aplica", por pergunta.
--  * `quem`: quem responde o que ficou para depois (cliente ou Firmare).
--  * O Mapa de Maturidade NÃO é coluna: é derivado das respostas, numa conta
--    só (`mapa.ts`), a cada leitura.
--
-- UM BRIEFING INICIAL POR CLIENTE (índice único parcial): "Iniciar briefing"
-- repetido abre o mesmo, nunca cria dois (duplo clique, duas abas). As
-- reaplicações do Mapa são quantas forem, cada uma apontando para a base.
--
-- AUDITORIA. Esta tabela NÃO usa o trigger `registrar_auditoria_do_painel`:
-- ele copia a linha inteira em `de`/`para`, e o briefing é salvo a cada
-- resposta digitada — a trilha viraria dezenas de cópias das respostas, com
-- retenção própria. O serviço grava na trilha só o FATO (criou, concluiu,
-- reabriu, acessou), sem conteúdo.
-- ===========================================================================
SELECT set_config('app.pessoa_id', 'sistema', true);

CREATE TABLE briefings_carteira (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  cliente_carteira_id   uuid NOT NULL,
  grupo_id              uuid NOT NULL REFERENCES grupos(id),
  tipo                  text NOT NULL DEFAULT 'inicial' CHECK (tipo IN ('inicial', 'reaplicacao')),
  base_id               uuid REFERENCES briefings_carteira(id),
  programa              text NOT NULL CHECK (programa IN ('Comercial', 'Financeiro', 'Operações', 'Gestão')),
  -- O dia da conversa, no fuso da Firmare, dado pelo servidor (regra 24).
  dia                   date NOT NULL,
  status                text NOT NULL DEFAULT 'em_andamento' CHECK (status IN ('em_andamento', 'concluido')),
  concluido_em          timestamptz,
  versao_do_roteiro     text NOT NULL CHECK (length(versao_do_roteiro) BETWEEN 1 AND 20),
  respostas             jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(respostas) = 'object'),
  situacoes             jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(situacoes) = 'object'),
  quem                  jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(quem) = 'object'),
  por_usuario_gestao_id uuid NOT NULL REFERENCES usuarios_gestao(id),
  criado_em             timestamptz NOT NULL DEFAULT now(),
  atualizado_em         timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT briefings_carteira_cliente_do_grupo
    FOREIGN KEY (cliente_carteira_id, grupo_id) REFERENCES clientes_carteira (id, grupo_id)
    ON UPDATE CASCADE,
  -- A reaplicação tem base e é sempre do programa Gestão (só os cinco pilares).
  CONSTRAINT briefings_carteira_reaplicacao_tem_base
    CHECK ((tipo = 'reaplicacao') = (base_id IS NOT NULL)),
  CONSTRAINT briefings_carteira_reaplicacao_e_de_gestao
    CHECK (tipo = 'inicial' OR programa = 'Gestão'),
  CONSTRAINT briefings_carteira_concluido_tem_instante
    CHECK ((status = 'concluido') = (concluido_em IS NOT NULL)),
  -- Teto de tamanho: o roteiro tem perto de 150 perguntas de até 4.000
  -- caracteres; 400 kB é folga, e impede a coluna de virar depósito.
  CONSTRAINT briefings_carteira_respostas_cabem
    CHECK (pg_column_size(respostas) <= 400000)
);

COMMENT ON TABLE briefings_carteira IS
  'Briefing gravado de um Cliente Firmare: as respostas do roteiro por pergunta, '
  'o que ficou para depois e o status. O Mapa de Maturidade é derivado das '
  'respostas, nunca gravado. Dado pessoal da decisora da clínica; sem dado de '
  'paciente (a tela avisa em todo texto livre).';

CREATE UNIQUE INDEX briefings_carteira_um_inicial_por_cliente
  ON briefings_carteira (cliente_carteira_id) WHERE tipo = 'inicial';
CREATE INDEX briefings_carteira_por_cliente ON briefings_carteira (cliente_carteira_id, criado_em DESC);
CREATE INDEX briefings_carteira_por_base ON briefings_carteira (base_id) WHERE base_id IS NOT NULL;

ALTER TABLE briefings_carteira ENABLE ROW LEVEL SECURITY;
ALTER TABLE briefings_carteira FORCE  ROW LEVEL SECURITY;

CREATE POLICY briefings_carteira_por_grupo ON briefings_carteira
  TO fir_carteira
  USING (app_pode_ver_grupo(grupo_id))
  WITH CHECK (app_pode_ver_grupo(grupo_id));

REVOKE ALL ON briefings_carteira FROM fir_app;
-- Sem DELETE: briefing não se apaga pela aplicação.
GRANT SELECT, INSERT, UPDATE ON briefings_carteira TO fir_carteira;
