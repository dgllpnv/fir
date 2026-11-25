import { Dinheiro, diasEntre, somarMeses } from '@fir/domain'
import type pg from 'pg'
import type { ClinicaId } from '../banco/clinica-id'

/**
 * **O ÚNICO LEITOR DO FATURAMENTO DO MEDX NO BALCÃO** (spec integracao-medx
 * C.3 e C.8; T7).
 *
 * A Visão do mês, a rota `/meta` e o Painel chamam esta função; nenhum deles
 * escreve o nome da tabela (`teste/arquitetura-do-faturamento-externo.test.ts`).
 * O que sai daqui é o número do MedX, para ser mostrado AO LADO do da FIR,
 * nunca somado a ele.
 *
 * Não devolve a quantidade de pagamentos: ela não atravessa sem `valores`
 * (C.11), e o que não sai do banco não precisa ser redigido.
 */
export type DiaLidoDoMedx = {
  readonly faturamento: Dinheiro
  /** Em dezmilésimos de real: o total sem o arredondamento por pagamento (A9). */
  readonly exatoEmDezmilesimos: bigint
}

export type FaturamentoLido = {
  /** Só os dias lidos. Dia sem linha é dia não lido (N-B3), e não zero. */
  readonly porDia: ReadonlyMap<string, DiaLidoDoMedx>
  /** Todo dia de `[de, min(ate, hoje)]` tem linha. */
  readonly coberturaCompleta: boolean
  /**
   * O selo "lido do MedX às HH:MM": a última leitura que COBRIU o período. A
   * de toda hora cobre do dia 1º do mês anterior em diante; antes disso, só a
   * releitura de 13 meses (ADR 2026-11-16-faturamento-do-medx).
   */
  readonly lidoEm: Date | null
  /**
   * A escolha ativa ainda não foi lida inteira (spec `medx-o-que-e-desta-clinica`
   * R6, NG-3, NG-8): a unidade ou a conta trocou e a releitura completa não
   * terminou. Até lá nenhum dia conta como lido — "leitura incompleta", e a
   * meta medida pelo MedX fica `null`, nunca um percentual.
   */
  readonly releituraPendente: boolean
  /**
   * Os Indicadores mostram, junto do selo "lido do MedX", QUAL unidade e desde
   * quando ela vale (R6, NG-4): trocar a unidade recalcula todos os meses.
   */
  readonly unidade: UnidadeLidaDoMedx
}

export type UnidadeLidaDoMedx = {
  /** O nome da unidade do MedX como a escolha o gravou (`nomeSeguro`). */
  readonly nome: string | null
  /** Quando a escolha ativa foi gravada: desde então é ela que mede todos os meses. */
  readonly desde: Date
}

/**
 * O faturamento do MedX nos dias civis `[de, ate]` (inclusive os dois), só até
 * `hoje` — o futuro não foi lido e não é "incompleto".
 *
 * `null`: a clínica não tem o faturamento do MedX ligado.
 */
export async function faturamentoLidoDoMedx(
  c: pg.PoolClient,
  clinicaId: ClinicaId,
  de: string,
  ate: string,
  hoje: string,
): Promise<FaturamentoLido | null> {
  const i = await c.query<{
    ultimo: Date | null
    releitura: Date | null
    escolha: string | null
    lida: string | null
    nome: string | null
    desde: Date | null
  }>(
    `SELECT faturamento_ultimo_sucesso_em AS ultimo, faturamento_releitura_em AS releitura, escolha_id AS escolha,
            faturamento_escolha_lida AS lida, unidade_nome AS nome, escolhida_em AS desde
       FROM integracoes_da_clinica
      WHERE clinica_id = $1 AND provedor = 'medx' AND faturamento_ligado`,
    [clinicaId],
  )
  const ligada = i.rows[0]
  // Ligado sem escolha não existe (CHECK da 0116); se existisse, não há o que ler.
  if (ligada === undefined || ligada.escolha === null || ligada.desde === null) return null
  const unidade = { nome: ligada.nome, desde: ligada.desde }

  const fim = ate < hoje ? ate : hoje
  // A releitura da escolha ativa não terminou (NG-8): nada desta escolha foi
  // lido inteiro, e nada de outra conta como desta. O período não tem dia lido.
  if (ligada.lida !== ligada.escolha) {
    return { porDia: new Map(), coberturaCompleta: fim < de, lidoEm: null, releituraPendente: true, unidade }
  }
  const lidoEm = de >= somarMeses(`${hoje.slice(0, 7)}-01`, -1) ? ligada.ultimo : ligada.releitura
  if (fim < de) return { porDia: new Map(), coberturaCompleta: true, lidoEm, releituraPendente: false, unidade }

  const r = await c.query<{ dia: string; faturamento_lido: string; faturamento_exato: string }>(
    `SELECT dia::text AS dia, faturamento_lido::text AS faturamento_lido, faturamento_exato::text AS faturamento_exato
       FROM leituras_de_faturamento_externo
      WHERE clinica_id = $1 AND provedor = 'medx' AND dia BETWEEN $2::date AND $3::date
        -- Só a escolha ATIVA (spec medx-o-que-e-desta-clinica R6, NG-3): a
        -- linha de outra unidade, ou de antes do filtro (escolha NULL), não
        -- é faturamento desta clínica.
        AND escolha_id = $4`,
    [clinicaId, de, fim, ligada.escolha],
  )
  const porDia = new Map(
    r.rows.map((l) => [
      l.dia,
      { faturamento: Dinheiro.deCentavos(BigInt(l.faturamento_lido)), exatoEmDezmilesimos: BigInt(l.faturamento_exato) },
    ]),
  )
  return { porDia, coberturaCompleta: porDia.size === diasEntre(de, fim) + 1, lidoEm, releituraPendente: false, unidade }
}

/** A soma do período, só dos dias de `dias` (os que passaram pelo corte de caixa, no Painel). */
export function somaDoMedx(f: FaturamentoLido, dias?: Iterable<string>): { faturamento: Dinheiro; exatoEmDezmilesimos: bigint } {
  let faturamento = Dinheiro.zero()
  let exato = 0n
  const escolhidos = dias === undefined ? f.porDia.values() : [...dias].flatMap((d) => f.porDia.get(d) ?? [])
  for (const x of escolhidos) {
    faturamento = faturamento.mais(x.faturamento)
    exato += x.exatoEmDezmilesimos
  }
  return { faturamento, exatoEmDezmilesimos: exato }
}
