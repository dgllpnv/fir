import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import {
  type ItemComUnidades,
  MEDIDA_INTEIRA,
  type MovimentoDeEstoque,
  baixaDoItem,
  doSaldoParaExibicao,
  doSaldoParaMedida,
  loteSugerido,
  lotesComSaldo,
  milesimosPorMedida,
  paraSaldo,
  saldoDerivado,
  sinalDoTipo,
  unidadeDoSaldo,
} from './estoque'
import { Quantidade } from './quantidade'
import { ehErro, ehOk, exigir } from './resultado'

/**
 * O estoque, na aritmética — **sem banco, sem HTTP**.
 *
 * Três coisas são provadas aqui, e cada uma é uma regra inegociável do
 * `CLAUDE.md`:
 *
 *  - **9.** As conversões vêm do CADASTRO. Nenhum número de conversão aparece
 *    neste arquivo fora de um `ItemComUnidades`, e nenhum aparece em
 *    `estoque.ts` — o que lá existe é `MEDIDA_INTEIRA`, que é a definição de
 *    "uma unidade de medida em milésimos", não um fator de item.
 *  - **10.** Unidade desconhecida **lança erro**, nunca converte em silêncio.
 *  - **11.** Saldo é DERIVADO: última contagem + entradas − saídas ± ajustes.
 *  - **15.** Lote por FIFO de validade, e item que não aproveita sobra gera
 *    DOIS movimentos somando a unidade inteira.
 */

/** 1 caixa = 4 ampolas · 1 ampola = 5 mg · não aproveita sobra. */
const FRASCO: ItemComUnidades = {
  medida: 'ampola',
  unidCompra: 'caixa',
  fatorCompra: 4_000n,
  unidUso: 'mg',
  fatorUso: 5_000n,
  aproveitaSobra: false,
}

/** Descartável: uma unidade só, sem compra em caixa nem dose. */
const SERINGA: ItemComUnidades = {
  medida: 'un.',
  unidCompra: null,
  fatorCompra: null,
  unidUso: null,
  fatorUso: null,
  aproveitaSobra: true,
}

/** O mesmo frasco, mas a clínica aproveita a sobra no próximo paciente. */
const FRASCO_APROVEITA: ItemComUnidades = { ...FRASCO, aproveitaSobra: true }

const mg = (m: bigint) => Quantidade.deMilesimos(m, 'mg')
const ampola = (m: bigint) => Quantidade.deMilesimos(m, 'ampola')
const caixa = (m: bigint) => Quantidade.deMilesimos(m, 'caixa')

/** O caso do vídeo de 11/12: conta em Frasco, aplica em mg, 1 Frasco = 60 mg, aproveita a sobra. */
const TIRZEPATIDA: ItemComUnidades = {
  medida: 'Frasco',
  unidCompra: null,
  fatorCompra: null,
  unidUso: 'mg',
  fatorUso: 60_000n,
  aproveitaSobra: true,
}
const frasco = (m: bigint) => Quantidade.deMilesimos(m, 'Frasco')

describe('a unidade do saldo é a MENOR do item (ADR 2026-12-13)', () => {
  it('com unidade de uso, o saldo é nela; sem, é a medida', () => {
    expect(unidadeDoSaldo(FRASCO)).toBe('mg')
    expect(milesimosPorMedida(FRASCO)).toBe(5_000n)
    expect(unidadeDoSaldo(SERINGA)).toBe('un.')
    expect(milesimosPorMedida(SERINGA)).toBe(MEDIDA_INTEIRA)
  })

  it('O CASO DO VÍDEO: 2,5 mg de um frasco de 60 mg entra exato (antes: "não dá um valor exato")', () => {
    for (const dose of [2_500n, 5_000n, 7_500n, 10_000n, 12_500n, 15_000n]) {
      const b = exigir(baixaDoItem(mg(dose), TIRZEPATIDA))
      expect(b.consumo.formatar()).toBe(mg(dose).formatar())
      expect(b.descarte).toBeNull()
    }
  })

  it('PROPRIEDADE: toda dose com até 3 casas, em qualquer fator, entra sem erro e sem arredondar', () => {
    fc.assert(
      fc.property(fc.bigInt({ min: 1n, max: 10_000_000n }), fc.bigInt({ min: 1n, max: 1_000_000n }), (dose, fator) => {
        const item: ItemComUnidades = { ...TIRZEPATIDA, fatorUso: fator }
        expect(exigir(paraSaldo(mg(dose), item)).milesimos).toBe(dose)
      }),
      { numRuns: 300 },
    )
  })
})

describe('paraSaldo — a conversão vem do CADASTRO', () => {
  it('a dose em mg já é a unidade do saldo: atravessa sem conversão', () => {
    expect(exigir(paraSaldo(mg(2_500n), FRASCO)).formatar()).toBe('2,5 mg')
  })

  it('caixa vira mg pelos dois fatores: 2 caixas = 8 ampolas = 40 mg', () => {
    expect(exigir(paraSaldo(caixa(2_000n), FRASCO)).formatar()).toBe('40 mg')
  })

  it('a contagem em medida vira mg: 1,5 ampola = 7,5 mg; 1 Frasco = 60 mg', () => {
    expect(exigir(paraSaldo(ampola(1_500n), FRASCO)).formatar()).toBe('7,5 mg')
    expect(exigir(paraSaldo(frasco(1_000n), TIRZEPATIDA)).formatar()).toBe('60 mg')
  })

  it('item sem unidade de uso: o saldo é a própria medida, como sempre foi', () => {
    expect(exigir(paraSaldo(Quantidade.deMilesimos(1_500n, 'un.'), SERINGA)).formatar()).toBe('1,5 un.')
  })

  it('UNIDADE DESCONHECIDA LANÇA ERRO — nunca converte em silêncio (regra 10)', () => {
    // `UI` é unidade de dose de outro item. Sem esta recusa, o número passaria
    // como se fosse mg, e a dose aplicada seria outra.
    const r = paraSaldo(Quantidade.deMilesimos(20_000n, 'UI'), FRASCO)
    expect(ehErro(r) && r.erro.codigo).toBe('UnidadeNaoDeclarada')
    expect(ehErro(r) && r.erro.mensagem).toContain('UI')
  })

  it('a unidade de USO de um item que não a declarou é recusada', () => {
    expect(ehErro(paraSaldo(mg(1_000n), SERINGA))).toBe(true)
  })

  it('conversão INEXATA continua recusada: 0,001 ampola de 2,5 mg seria 0,0025 mg', () => {
    const quebrado: ItemComUnidades = { ...FRASCO, fatorUso: 2_500n }
    const r = paraSaldo(ampola(1n), quebrado)
    expect(ehErro(r) && r.erro.codigo).toBe('ConversaoInexata')
  })
})

describe('doSaldoParaMedida e doSaldoParaExibicao — SÓ PARA EXIBIR', () => {
  it('57,5 mg de um frasco de 60 mg aparecem como 0,958 Frasco (arredondado no milésimo)', () => {
    expect(doSaldoParaMedida(mg(57_500n), TIRZEPATIDA).formatar()).toBe('0,958 Frasco')
    expect(doSaldoParaMedida(mg(60_000n), TIRZEPATIDA).formatar()).toBe('1 Frasco')
  })

  it('meio para longe do zero, nos dois sentidos (a diferença negativa também)', () => {
    // 0,03 mg = 0,0005 frasco: o meio exato.
    expect(doSaldoParaMedida(mg(30n), TIRZEPATIDA).milesimos).toBe(1n)
    expect(doSaldoParaMedida(mg(-30n), TIRZEPATIDA).milesimos).toBe(-1n)
  })

  it('IDA E VOLTA: medida → saldo → medida devolve exatamente o contado', () => {
    for (const f of [1_000n, 2_000n, 5_000n, 60_000n, 100_000n]) {
      const item: ItemComUnidades = { ...FRASCO, fatorUso: f }
      for (const ampolas of [1n, 499n, 500n, 999n, 1_000n, 1_001n, 7_500n]) {
        const noSaldo = exigir(paraSaldo(ampola(ampolas), item))
        expect(doSaldoParaMedida(noSaldo, item).milesimos, `fator ${f}, ${ampolas}`).toBe(ampolas)
      }
    }
  })

  it('a dose aparece em uso, e a caixa pelos dois fatores', () => {
    expect(exigir(doSaldoParaExibicao(mg(7_500n), FRASCO, 'uso')).formatar()).toBe('7,5 mg')
    expect(exigir(doSaldoParaExibicao(mg(40_000n), FRASCO, 'compra')).formatar()).toBe('2 caixa')
  })

  it('item que não declarou a unidade devolve ERRO, não um palpite', () => {
    expect(ehErro(doSaldoParaExibicao(Quantidade.deMilesimos(1_000n, 'un.'), SERINGA, 'uso'))).toBe(true)
    expect(ehErro(doSaldoParaExibicao(Quantidade.deMilesimos(1_000n, 'un.'), SERINGA, 'compra'))).toBe(true)
  })
})

describe('baixaDoItem — a sobra de frasco aberto (regra 15)', () => {
  it('dose de 0,5 ampola num item que NÃO aproveita gera DOIS movimentos', () => {
    const b = exigir(baixaDoItem(mg(2_500n), FRASCO))
    expect(b.consumo.formatar()).toBe('2,5 mg')
    expect(b.descarte?.formatar()).toBe('2,5 mg')
    // **O FRASCO INTEIRO saiu da prateleira.** Nunca um arredondamento.
    expect(b.consumo.milesimos + (b.descarte?.milesimos ?? 0n)).toBe(milesimosPorMedida(FRASCO))
  })

  it('dose EXATAMENTE igual a uma medida não gera descarte de zero', () => {
    const b = exigir(baixaDoItem(mg(5_000n), FRASCO))
    expect(b.consumo.formatar()).toBe('5 mg')
    expect(b.descarte).toBeNull()
  })

  it('dose de 1,5 ampola descarta 0,5 — sobe para a PRÓXIMA medida inteira', () => {
    const b = exigir(baixaDoItem(mg(7_500n), FRASCO))
    expect(b.consumo.formatar()).toBe('7,5 mg')
    expect(b.descarte?.formatar()).toBe('2,5 mg')
  })

  it('a dose lançada em MEDIDA também baixa, convertida para o saldo', () => {
    const b = exigir(baixaDoItem(ampola(500n), FRASCO))
    expect(b.consumo.formatar()).toBe('2,5 mg')
    expect(b.descarte?.formatar()).toBe('2,5 mg')
  })

  it('item que APROVEITA a sobra gera UM movimento, mesmo em dose fracionária', () => {
    const b = exigir(baixaDoItem(mg(2_500n), FRASCO_APROVEITA))
    expect(b.consumo.formatar()).toBe('2,5 mg')
    expect(b.descarte).toBeNull()
  })

  it('item SEM unidade de uso nunca gera descarte de sobra', () => {
    const meia: ItemComUnidades = { ...SERINGA, aproveitaSobra: false }
    const b = exigir(baixaDoItem(Quantidade.deMilesimos(500n, 'un.'), meia))
    expect(b.consumo.milesimos).toBe(500n)
    expect(b.descarte).toBeNull()
  })

  it('dose zero ou negativa é recusada', () => {
    expect(ehErro(baixaDoItem(mg(0n), FRASCO))).toBe(true)
    expect(ehErro(baixaDoItem(mg(-1_000n), FRASCO))).toBe(true)
  })

  /**
   * **A PROPRIEDADE, com o gerador ancorado nas fronteiras.** consumo +
   * descarte é sempre o MENOR múltiplo de uma medida inteira (na unidade do
   * saldo) que cobre a dose. O resto é sorteado DENTRO de uma medida, com 0 e
   * o último milésimo incluídos: é o zero que distingue "não cria descarte" de
   * "cria um descarte de zero".
   */
  it('PROPRIEDADE: consumo + descarte é o menor múltiplo de medida que cobre a dose', () => {
    const porMedida = milesimosPorMedida(FRASCO)
    fc.assert(
      fc.property(
        fc.bigInt({ min: 0n, max: 500n }),
        fc.bigInt({ min: 0n, max: porMedida - 1n }),
        (inteiras, resto) => {
          const dose = inteiras * porMedida + resto
          if (dose === 0n) return
          const b = exigir(baixaDoItem(mg(dose), FRASCO))
          const total = b.consumo.milesimos + (b.descarte?.milesimos ?? 0n)

          expect(b.consumo.milesimos).toBe(dose)
          expect(total % porMedida).toBe(0n)
          expect(total).toBeGreaterThanOrEqual(dose)
          expect(total - dose).toBeLessThan(porMedida)
          expect(b.descarte === null).toBe(resto === 0n)
        },
      ),
      { numRuns: 400 },
    )
  })
})

/* ======================================================================
 * SALDO DERIVADO (regra 11)
 * ====================================================================== */

let seq = 0
const mov = (
  tipo: MovimentoDeEstoque['tipo'],
  milesimos: bigint,
  dia: string,
  lote: string | null = null,
): MovimentoDeEstoque => ({
  id: `m${++seq}`,
  sequencia: BigInt(seq),
  tipo,
  milesimos,
  dia,
  em: `${dia}T12:00:00.000Z`,
  lote,
})

describe('saldoDerivado — DERIVADO, nunca um campo (regra 11)', () => {
  it('sem movimento nenhum, o saldo é zero e o item está SEM CONTAGEM', () => {
    const s = saldoDerivado([], 'ampola')
    expect(s.saldo.milesimos).toBe(0n)
    expect(s.semContagem).toBe(true)
  })

  it('a última CONTAGEM é o ponto de partida: o que veio antes dela é ignorado', () => {
    /**
     * É o que torna a contagem útil. Se as entradas anteriores continuassem
     * somando, a contagem física — que é a única medida real da prateleira —
     * viraria mais um palpite entre outros.
     */
    const s = saldoDerivado(
      [
        mov('entrada', 10_000n, '2026-01-05'),
        mov('contagem', 4_000n, '2026-02-01'),
        mov('entrada', 2_000n, '2026-02-10'),
        mov('consumo', -1_000n, '2026-02-12'),
      ],
      'ampola',
    )
    expect(s.saldo.milesimos).toBe(5_000n)
    expect(s.semContagem).toBe(false)
  })

  it('a ordem de chegada NÃO altera o resultado — o cálculo ordena', () => {
    const linhas = [
      mov('consumo', -1_000n, '2026-02-12'),
      mov('entrada', 10_000n, '2026-01-05'),
      mov('entrada', 2_000n, '2026-02-10'),
      mov('contagem', 4_000n, '2026-02-01'),
    ]
    expect(saldoDerivado(linhas, 'ampola').saldo.milesimos).toBe(5_000n)
    expect(saldoDerivado([...linhas].reverse(), 'ampola').saldo.milesimos).toBe(5_000n)
  })

  it('CONTAGEM e ENTRADA no MESMO instante: a `sequencia` decide, sempre igual', () => {
    /**
     * **Não é caso hipotético.** Em Postgres `now()` é o instante da
     * TRANSAÇÃO, então `salvarItemEstoque` — que grava o item e a contagem
     * inicial juntos — e qualquer entrada escrita na mesma transação carregam
     * `em` **idêntico**. Sem o desempate monotônico, a entrada contaria ou não
     * conforme a ordem em que o `sort` resolvesse o empate, e o saldo do mesmo
     * item mudaria entre duas leituras.
     *
     * A medição desta ordem foi encontrada **por mutação**: apagar o terceiro
     * critério de `ordem` deixava as 30 asserções deste arquivo verdes.
     */
    const INSTANTE = '2026-02-01T09:00:00.000Z'
    const contagem = { ...mov('contagem', 4_000n, '2026-02-01'), em: INSTANTE, sequencia: 10n }
    const entrada = { ...mov('entrada', 2_000n, '2026-02-01'), em: INSTANTE, sequencia: 11n }

    // A entrada foi gravada DEPOIS da contagem: ela conta.
    expect(saldoDerivado([contagem, entrada], 'ampola').saldo.milesimos).toBe(6_000n)
    // E a ordem em que as linhas chegam da consulta não muda nada.
    expect(saldoDerivado([entrada, contagem], 'ampola').saldo.milesimos).toBe(6_000n)

    // Invertida a sequência, a contagem é a última e a entrada é anterior a
    // ela — logo NÃO conta. É o mesmo dado, outra ordem de gravação.
    const antes = { ...entrada, sequencia: 9n }
    expect(saldoDerivado([contagem, antes], 'ampola').saldo.milesimos).toBe(4_000n)
    expect(saldoDerivado([antes, contagem], 'ampola').saldo.milesimos).toBe(4_000n)
  })

  it('DUAS contagens no mesmo dia: vale a de `em` mais recente', () => {
    const a = mov('contagem', 4_000n, '2026-02-01')
    const b = { ...mov('contagem', 9_000n, '2026-02-01'), em: '2026-02-01T18:00:00.000Z' }
    expect(saldoDerivado([a, b], 'ampola').saldo.milesimos).toBe(9_000n)
    expect(saldoDerivado([b, a], 'ampola').saldo.milesimos).toBe(9_000n)
  })

  it('o ajuste soma com o SINAL que está gravado — os dois sentidos', () => {
    expect(
      saldoDerivado([mov('contagem', 5_000n, '2026-02-01'), mov('ajuste', -500n, '2026-02-02')], 'ampola')
        .saldo.milesimos,
    ).toBe(4_500n)
    expect(
      saldoDerivado([mov('contagem', 5_000n, '2026-02-01'), mov('ajuste', 500n, '2026-02-02')], 'ampola')
        .saldo.milesimos,
    ).toBe(5_500n)
  })

  it('o saldo pode ficar NEGATIVO, e ele não é clampado', () => {
    /**
     * **O protótipo faz `Math.max(0, …)` aqui, e isso apaga a informação.**
     *
     * Saldo negativo significa que a clínica registrou mais saída do que tinha
     * — lançamento duplicado, contagem errada ou consumo sem entrada. Mostrar
     * zero esconde o incidente exatamente onde ele seria visto, e é o mesmo
     * erro que o clamp do `Saldo em aberto` cometia antes do crédito.
     */
    const s = saldoDerivado(
      [mov('contagem', 1_000n, '2026-02-01'), mov('consumo', -3_000n, '2026-02-02')],
      'ampola',
    )
    expect(s.saldo.milesimos).toBe(-2_000n)
    expect(s.saldo.ehNegativa()).toBe(true)
  })

  it('a COMPENSAÇÃO devolve o saldo ao ponto inicial, somando como qualquer linha', () => {
    const consumo = mov('consumo', -500n, '2026-02-02', '2027-03-31')
    const descarte = mov('descarte', -500n, '2026-02-02', '2027-03-31')
    const s = saldoDerivado(
      [
        mov('contagem', 4_000n, '2026-02-01', '2027-03-31'),
        consumo,
        descarte,
        { ...mov('consumo', 500n, '2026-02-03', '2027-03-31'), compensaId: consumo.id },
        { ...mov('descarte', 500n, '2026-02-03', '2027-03-31'), compensaId: descarte.id },
      ],
      'ampola',
    )
    expect(s.saldo.milesimos).toBe(4_000n)
  })
})

describe('lotesComSaldo e loteSugerido — FIFO de validade (regra 15)', () => {
  it('os lotes saem em ordem de validade, e os zerados não aparecem', () => {
    const lotes = lotesComSaldo(
      [
        mov('contagem', 0n, '2026-01-01'),
        mov('entrada', 2_000n, '2026-01-02', '2027-06-30'),
        mov('entrada', 3_000n, '2026-01-03', '2026-12-31'),
        mov('entrada', 1_000n, '2026-01-04', '2026-09-30'),
        mov('consumo', -1_000n, '2026-01-05', '2026-09-30'),
      ],
      'ampola',
    )
    expect(lotes.map((l) => l.lote)).toEqual(['2026-12-31', '2027-06-30'])
    expect(lotes.map((l) => l.saldo.milesimos)).toEqual([3_000n, 2_000n])
  })

  it('o lote SUGERIDO é o que vence primeiro com saldo — é o FIFO inteiro', () => {
    const movs = [
      mov('contagem', 0n, '2026-01-01'),
      mov('entrada', 1_000n, '2026-01-02', '2027-06-30'),
      mov('entrada', 1_000n, '2026-01-03', '2026-09-30'),
    ]
    expect(loteSugerido(movs, 'ampola')).toBe('2026-09-30')
  })

  it('lote esgotado deixa de ser sugerido — o seguinte assume', () => {
    const movs = [
      mov('contagem', 0n, '2026-01-01'),
      mov('entrada', 1_000n, '2026-01-02', '2027-06-30'),
      mov('entrada', 1_000n, '2026-01-03', '2026-09-30'),
      mov('consumo', -1_000n, '2026-01-04', '2026-09-30'),
    ]
    expect(loteSugerido(movs, 'ampola')).toBe('2027-06-30')
  })

  it('item sem lote nenhum não sugere nada — e isso não é um erro', () => {
    expect(loteSugerido([mov('contagem', 5_000n, '2026-01-01')], 'ampola')).toBeNull()
  })

  it('a CONTAGEM zera a história de lote: o que foi contado é o que existe', () => {
    /**
     * A contagem é um ponto de partida também por lote. Sem isto, um lote que
     * a equipe não encontrou na prateleira continuaria sendo sugerido para a
     * próxima dose — e a enfermagem procuraria um frasco que não está lá.
     */
    const lotes = lotesComSaldo(
      [
        mov('entrada', 5_000n, '2026-01-02', '2026-09-30'),
        mov('contagem', 2_000n, '2026-02-01', '2027-06-30'),
      ],
      'ampola',
    )
    expect(lotes.map((l) => l.lote)).toEqual(['2027-06-30'])
  })
})

describe('sinalDoTipo — o sinal é do TIPO, nunca um campo livre', () => {
  it('entrada soma; consumo, descarte e interno subtraem; contagem reinicia', () => {
    expect(sinalDoTipo('entrada')).toBe(1)
    expect(sinalDoTipo('consumo')).toBe(-1)
    expect(sinalDoTipo('descarte')).toBe(-1)
    expect(sinalDoTipo('interno')).toBe(-1)
    expect(sinalDoTipo('contagem')).toBe(0)
    // `ajuste` é o único dos dois sentidos, e por isso ele é `null`: quem o
    // grava carrega o sinal no próprio valor.
    expect(sinalDoTipo('ajuste')).toBeNull()
  })
})
