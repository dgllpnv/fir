import { INDICADOR_MANUAL, ehIndicador, ehUnidadeDaMetaManual, tipoDoIndicador } from '@fir/domain'
import type pg from 'pg'

/**
 * **O DINHEIRO DA TRILHA COM NOME DE DINHEIRO** (dívida D-I7, regra 17).
 *
 * A trilha guarda a linha crua da tabela (`de`/`para` em jsonb), e a redação
 * é por NOME de campo (`RedacaoInterceptor`, D5). Em `metas_de_pessoa` uma
 * coluna só, `alvo`, guarda o alvo na escala do indicador: centavos em
 * `orc_valor`, quantidade ou ponto percentual nos outros (migration 0019).
 * Pôr `alvo` em `CAMPOS_MONETARIOS` apagaria a meta de quantidade de quem não
 * tem `valores`. Não pô-lo deixava o alvo em reais em claro na trilha.
 *
 * Aqui não se decide permissão nenhuma. A meta em reais só passa a sair com
 * `alvo` renomeado para `metaEmDinheiro`, o nome que a tela de metas já usa e
 * que está na lista. A decisão de apagar continua no ponto único, o
 * interceptor.
 *
 * `realizado_lancado` entra desde a 0126: a meta `manual` passou a ter
 * unidade escolhida, e a manual em reais tem o resultado em centavos — sai
 * como `realizadoEmDinheiro`. A `observacao_da_meta` não precisa de nada
 * aqui: o nome da coluna já é `observacaoDaMeta`, que está na lista.
 *
 * `indicadoresDasMetas` acha o indicador das linhas de `UPDATE`, que não o
 * trazem: ele está na linha de `INSERT` (ou de `DELETE`) da mesma meta.
 *
 * O caminho mais limpo é a redação por unidade (D5), ou a trigger gravando a
 * unidade junto. Esta função é o conserto até lá.
 */
/**
 * O que a trilha sabe de uma meta além da própria linha: o indicador (que a
 * linha de `UPDATE` não traz) e se ela **já foi em reais** alguma vez.
 */
export type MetaNaTrilha = {
  readonly indicador: string
  /**
   * Alguma linha da trilha desta meta tem `unidade_manual = 'valor'` (0126).
   * Uma linha de `UPDATE` que não troca a unidade não a traz, e a unidade
   * pode ter mudado depois: na dúvida, a meta que um dia foi em reais tem o
   * alvo tratado como dinheiro.
   */
  readonly jaFoiEmReais: boolean
}

/** A meta desta linha está em reais? Na dúvida, sim. */
function linhaEmReais(l: Record<string, unknown>, meta: MetaNaTrilha | null): boolean {
  const indicador = l['indicador'] ?? meta?.indicador ?? null
  // Indicador desconhecido é tratado como dinheiro: na dúvida, apaga.
  if (typeof indicador !== 'string' || !ehIndicador(indicador)) return true
  if (indicador !== INDICADOR_MANUAL) return tipoDoIndicador(indicador) === 'valor'
  // A MANUAL (0126): a unidade da PRÓPRIA linha, quando ela a traz — cada lado
  // de um `UPDATE` que troca a unidade fala a sua. A linha inteira de antes da
  // 0126 não tem a chave e era quantidade. A linha parcial sem a chave
  // pergunta à história da meta.
  if ('unidade_manual' in l) return l['unidade_manual'] === 'valor' || !ehUnidadeDaMetaManual(l['unidade_manual'])
  if ('indicador' in l) return false
  return meta?.jaFoiEmReais ?? true
}

export function comDinheiroNomeado(entidade: string, linha: unknown, meta: MetaNaTrilha | null = null): unknown {
  if (entidade !== 'metas_de_pessoa' || typeof linha !== 'object' || linha === null || Array.isArray(linha)) {
    return linha
  }
  const l = linha as Record<string, unknown>
  if (!linhaEmReais(l, meta) || !('alvo' in l || 'realizado_lancado' in l)) return linha
  // A manual em reais tem o RESULTADO em centavos também (0126): os dois
  // saem sob os nomes que a tela de metas já usa e que estão na lista.
  const { alvo, realizado_lancado, ...resto } = l
  return {
    ...resto,
    ...('alvo' in l ? { metaEmDinheiro: alvo } : {}),
    ...('realizado_lancado' in l ? { realizadoEmDinheiro: realizado_lancado } : {}),
  }
}

/**
 * O indicador de cada meta, lido da própria trilha: a linha de criação (ou de
 * remoção) guarda a linha inteira. E se ela já foi em reais (0126). Uma
 * consulta por página, não por item.
 */
export async function indicadoresDasMetas(
  c: pg.PoolClient,
  clinicaId: string,
  ids: readonly string[],
): Promise<Map<string, MetaNaTrilha>> {
  if (ids.length === 0) return new Map()
  const r = await c.query<{ id: string; indicador: string | null; ja_foi_em_reais: boolean }>(
    `SELECT entidade_id AS id,
            (array_agg(coalesce(para ->> 'indicador', de ->> 'indicador') ORDER BY em DESC, id DESC)
               FILTER (WHERE coalesce(para ->> 'indicador', de ->> 'indicador') IS NOT NULL))[1] AS indicador,
            bool_or(para ->> 'unidade_manual' = 'valor' OR de ->> 'unidade_manual' = 'valor') IS TRUE
              AS ja_foi_em_reais
       FROM auditoria
      WHERE clinica_id = $1 AND entidade = 'metas_de_pessoa' AND entidade_id = ANY($2::text[])
      GROUP BY entidade_id`,
    [clinicaId, [...ids]],
  )
  return new Map(
    r.rows
      .filter((x): x is typeof x & { indicador: string } => x.indicador !== null)
      .map((x) => [x.id, { indicador: x.indicador, jaFoiEmReais: x.ja_foi_em_reais }]),
  )
}
