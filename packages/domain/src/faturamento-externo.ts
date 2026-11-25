import { type ErroDeDominio, erro, ok, type Result } from './resultado'

/**
 * O FATURAMENTO LIDO DE UM SISTEMA DE FORA (MedX), por dia.
 *
 * Não é recebimento, não é caixa e não entra em receita, LTV, saldo nem meta da
 * FIR (spec `integracao-medx.md` C.3, decisão D1). É um número ao lado do
 * número da FIR, nunca somado a ele.
 *
 * A regra que esta função carrega é a do parecer de números (N-B3): a leitura
 * de uma janela produz **uma linha para cada dia lido**, inclusive os de zero.
 * Linha existe ⇔ dia lido. Assim o dia cujo único pagamento foi estornado no
 * MedX volta a zero, em vez de guardar o total velho para sempre.
 */
export type PagamentoExterno = {
  readonly dia: string
  readonly centavos: bigint
  readonly exatoEmDezmilesimos: bigint
}

export type TotalDoDia = {
  readonly dia: string
  readonly centavos: bigint
  readonly exatoEmDezmilesimos: bigint
  readonly quantidade: number
}

/**
 * Os totais de cada dia de `dias`, a partir dos pagamentos lidos. Arredonda
 * por pagamento e soma centavos (A9): só assim a soma dos dias fecha
 * exatamente com o total do período. Pagamento de dia fora de `dias` (borda
 * não coberta inteira) não entra.
 */
export function totaisPorDia(pagamentos: readonly PagamentoExterno[], dias: readonly string[]): TotalDoDia[] {
  const porDia = new Map<string, { centavos: bigint; exatoEmDezmilesimos: bigint; quantidade: number }>()
  for (const d of dias) porDia.set(d, { centavos: 0n, exatoEmDezmilesimos: 0n, quantidade: 0 })
  for (const p of pagamentos) {
    const t = porDia.get(p.dia)
    if (t === undefined) continue
    t.centavos += p.centavos
    t.exatoEmDezmilesimos += p.exatoEmDezmilesimos
    t.quantidade += 1
  }
  return [...porDia.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([dia, t]) => ({ dia, ...t }))
}

/**
 * A unidade de um lançamento do MedX como ele a deu: o id (texto do inteiro
 * COM SINAL — negativo é unidade válida) ou `null`, que é "sem unidade"
 * (`unidade` nulo ou ausente, e só isso; spec `medx-o-que-e-desta-clinica` R6).
 */
export type ComUnidade = { readonly unidade: string | null }

export type ForaDaUnidade = ErroDeDominio & { readonly codigo: 'fora_da_unidade'; readonly fora: number }

/**
 * **A CONFERÊNCIA DO FILTRO POR UNIDADE** (R6, NG-2, SG-7). A leitura pede
 * `UnidadeId = unidade`; o que volta só vale se TODO item for dela. Um só sem
 * unidade, ou de outra, prova que o filtro não foi aplicado (ou que ele filtra
 * pela unidade da fatura, não do lançamento): a leitura inteira é recusada,
 * com a contagem dos de fora. Ignorar só esses itens contaria o resto da
 * conta como desta clínica.
 */
export function daUnidade<T extends ComUnidade>(itens: readonly T[], unidade: string): Result<readonly T[], ForaDaUnidade> {
  const fora = itens.filter((x) => x.unidade !== unidade).length
  if (fora > 0) {
    return erro({
      codigo: 'fora_da_unidade',
      mensagem: `${fora} lançamento(s) de fora da unidade pedida`,
      fora,
    })
  }
  return ok(itens)
}

/**
 * **A PARTIÇÃO DA CONTA POR UNIDADE** (C.0 passo 3, NG-6): cada item cai em
 * exatamente um grupo — o da unidade dele, ou "sem unidade". É a régua da
 * calibração ("fora de todas as clínicas") e das propriedades de partição.
 */
export function porUnidade<T extends ComUnidade>(
  itens: readonly T[],
): { readonly porUnidade: ReadonlyMap<string, readonly T[]>; readonly semUnidade: readonly T[] } {
  const grupos = new Map<string, T[]>()
  const sem: T[] = []
  for (const x of itens) {
    if (x.unidade === null) {
      sem.push(x)
      continue
    }
    const g = grupos.get(x.unidade)
    if (g === undefined) grupos.set(x.unidade, [x])
    else g.push(x)
  }
  return { porUnidade: grupos, semUnidade: sem }
}

/**
 * O RESÍDUO DE ARREDONDAMENTO de um total do MedX, em centavos: quanto o total
 * arredondado por pagamento (`centavos`) passa do total exato (A9). A
 * Conferência o mostra ("R$ 0,01 de arredondamento do MedX") para quem compara
 * com a tela do MedX não procurar a diferença.
 *
 * Arredonda ao centavo meio para longe do zero, como `deDecimalExterno`.
 */
export function residuoDeArredondamento(centavos: bigint, exatoEmDezmilesimos: bigint): bigint {
  const d = centavos * 100n - exatoEmDezmilesimos
  const abs = d < 0n ? -d : d
  const r = (abs + 50n) / 100n
  return d < 0n ? -r : r
}
