import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { Dinheiro } from './dinheiro'
import { daUnidade, porUnidade, residuoDeArredondamento, totaisPorDia } from './faturamento-externo'
import { ehErro, exigir } from './resultado'

/**
 * As propriedades do parecer de números (`docs/specs/integracao-medx-gate-numeros.md`,
 * "Propriedades que o T5 tem de provar"), numeradas como lá.
 */

/** Texto JSON canônico de `d` dezmilésimos, com `casas` casas (0 a 4) e zeros à direita. */
function textoDe(d: bigint, casas: number): string {
  const negativo = d < 0n
  const a = negativo ? -d : d
  const inteiro = a / 10000n
  const fracao = (a % 10000n).toString().padStart(4, '0')
  const corpo = casas === 0 ? inteiro.toString() : `${inteiro}.${fracao.slice(0, casas)}`
  return `${negativo ? '-' : ''}${corpo}`
}

/** Dezmilésimos que cabem em `casas` casas: múltiplos de 10^(4−casas). */
const decimal = fc
  .tuple(fc.bigInt({ min: -10_000_000_000n, max: 10_000_000_000n }), fc.integer({ min: 0, max: 4 }))
  .map(([n, casas]) => {
    const passo = 10n ** BigInt(4 - casas)
    return { d: n * passo, casas }
  })

/** Valores colados em `.xx5`: o caso que o arredondamento erra. */
const meio = fc
  .tuple(fc.bigInt({ min: -1_000_000n, max: 1_000_000n }), fc.constantFrom(-1n, 0n, 1n))
  .map(([c, delta]) => c * 100n + 50n * (c < 0n ? -1n : 1n) + delta)

const ler = (s: string) => exigir(Dinheiro.deDecimalExterno(s))

describe('Dinheiro.deDecimalExterno — o número do MedX, em texto', () => {
  it('casos medidos no parecer', () => {
    expect(ler('1.250')).toEqual({ centavos: 125n, exatoEmDezmilesimos: 12500n, arredondado: false })
    expect(ler('33.3350')).toEqual({ centavos: 3334n, exatoEmDezmilesimos: 333350n, arredondado: true })
    expect(ler('-10.00')).toEqual({ centavos: -1000n, exatoEmDezmilesimos: -100000n, arredondado: false })
    expect(ler('1.005').centavos).toBe(101n)
    expect(ler('1.255').centavos).toBe(126n)
    expect(ler('-1.0050').centavos).toBe(-101n)
    expect(ler('0').centavos).toBe(0n)
  })

  it('1. texto exato: volta com os dezmilésimos que entraram, com qualquer zero à direita', () => {
    fc.assert(
      fc.property(decimal, ({ d, casas }) => {
        expect(ler(textoDe(d, casas)).exatoEmDezmilesimos).toBe(d)
      }),
    )
  })

  it('2. arredonda ao centavo mais próximo; no meio, para longe do zero', () => {
    fc.assert(
      fc.property(fc.oneof(decimal.map((x) => x.d), meio), (d) => {
        const r = ler(textoDe(d, 4))
        const desvio = r.centavos * 100n - d
        expect(desvio <= 50n && desvio >= -50n).toBe(true)
        if (desvio === 50n || desvio === -50n) expect(desvio > 0n).toBe(d > 0n)
      }),
    )
  })

  it('3. simetria: o pagamento e o estorno dele somam zero', () => {
    fc.assert(
      fc.property(fc.oneof(decimal.map((x) => x.d), meio), (d) => {
        expect(ler(textoDe(d, 4)).centavos + ler(textoDe(-d, 4)).centavos).toBe(0n)
      }),
    )
  })

  it('4. com até 2 casas, nada é arredondado', () => {
    fc.assert(
      fc.property(fc.bigInt({ min: -10_000_000_000n, max: 10_000_000_000n }), fc.integer({ min: 0, max: 2 }), (c, casas) => {
        const d = c * 100n
        const r = ler(textoDe(d, Math.max(casas, 2)))
        expect(r.centavos * 100n).toBe(d)
        expect(r.arredondado).toBe(false)
      }),
    )
  })

  it('5. o que não é a gramática fechada é erro, nunca um número', () => {
    for (const s of ['', ' ', '1e3', '1E3', '1.23456', 'NaN', 'Infinity', '1,50', '1.000,00', '1.000.000',
      '+1', '.5', '5.', '--1', '0x10', ' 1', '1 ', '١٢']) {
      expect(ehErro(Dinheiro.deDecimalExterno(s)), JSON.stringify(s)).toBe(true)
    }
    fc.assert(
      fc.property(fc.string(), (s) => {
        const r = Dinheiro.deDecimalExterno(s)
        if (!/^-?\d+(\.\d{1,4})?$/.test(s)) expect(ehErro(r)).toBe(true)
      }),
    )
  })
})

const dia = fc.integer({ min: 1, max: 28 }).map((n) => `2026-11-${String(n).padStart(2, '0')}`)
const pagamento = fc.record({ dia, d: decimal.map((x) => x.d) }).map(({ dia, d }) => {
  const r = ler(textoDe(d, 4))
  return { dia, centavos: r.centavos, exatoEmDezmilesimos: r.exatoEmDezmilesimos }
})
const TODOS = Array.from({ length: 28 }, (_, i) => `2026-11-${String(i + 1).padStart(2, '0')}`)

describe('totaisPorDia — a substituição por janela', () => {
  it('todo dia da janela tem linha, inclusive os de zero (linha existe ⇔ dia lido)', () => {
    const t = totaisPorDia([], ['2026-11-01', '2026-11-02'])
    expect(t).toEqual([
      { dia: '2026-11-01', centavos: 0n, exatoEmDezmilesimos: 0n, quantidade: 0 },
      { dia: '2026-11-02', centavos: 0n, exatoEmDezmilesimos: 0n, quantidade: 0 },
    ])
  })

  it('6. a soma dos dias é a soma dos pagamentos: nenhum em dois dias, nenhum perdido', () => {
    fc.assert(
      fc.property(fc.array(pagamento, { maxLength: 60 }), (ps) => {
        const t = totaisPorDia(ps, TODOS)
        expect(t.reduce((s, x) => s + x.centavos, 0n)).toBe(ps.reduce((s, p) => s + p.centavos, 0n))
        expect(t.reduce((s, x) => s + x.quantidade, 0)).toBe(ps.length)
      }),
    )
  })

  it('7. a ordem dos pagamentos (e das páginas) não muda nenhum total', () => {
    fc.assert(
      fc.property(fc.array(pagamento, { maxLength: 40 }).chain((ps) => fc.tuple(fc.constant(ps), fc.shuffledSubarray(ps, { minLength: ps.length }))), ([ps, embaralhado]) => {
        expect(totaisPorDia(embaralhado, TODOS)).toEqual(totaisPorDia(ps, TODOS))
      }),
    )
  })

  it('8. o período fecha: a soma de qualquer partição é a soma do todo', () => {
    fc.assert(
      fc.property(fc.array(pagamento, { maxLength: 40 }), fc.integer({ min: 1, max: 27 }), (ps, corte) => {
        const total = (dias: string[]) => totaisPorDia(ps, dias).reduce((s, x) => s + x.centavos, 0n)
        expect(total(TODOS.slice(0, corte)) + total(TODOS.slice(corte))).toBe(total(TODOS))
      }),
    )
  })

  it('9. o resíduo de arredondamento é no máximo meio centavo por pagamento', () => {
    fc.assert(
      fc.property(fc.array(pagamento, { maxLength: 40 }), (ps) => {
        const t = totaisPorDia(ps, TODOS)
        const residuo = t.reduce((s, x) => s + x.centavos * 100n - x.exatoEmDezmilesimos, 0n)
        const limite = 50n * BigInt(ps.length)
        expect(residuo <= limite && residuo >= -limite).toBe(true)
      }),
    )
  })

  it('pagamento de dia fora da janela não entra (dia de borda não coberto)', () => {
    const t = totaisPorDia([{ dia: '2026-10-31', centavos: 500n, exatoEmDezmilesimos: 50000n }], ['2026-11-01'])
    expect(t).toEqual([{ dia: '2026-11-01', centavos: 0n, exatoEmDezmilesimos: 0n, quantidade: 0 }])
  })
})

/**
 * A UNIDADE DO LANÇAMENTO (spec `medx-o-que-e-desta-clinica` R6; parecer de
 * números NG-2, NG-6, testes 1 e 2). Uma conta do MedX com unidades
 * `u1..u5` (ids com sinal: `-3` é unidade válida) e lançamentos sem unidade.
 */
const UNIDADES: readonly string[] = ['1', '2', '-3', '40', '5']
const lancamento = fc
  .record({
    id: fc.integer({ min: 1, max: 1_000_000 }),
    dia,
    // `.xx5` e valores comuns: o arredondamento por pagamento é o que fecha a partição.
    d: fc.oneof(decimal.map((x) => x.d), meio),
    unidade: fc.oneof(fc.constantFrom(...UNIDADES), fc.constant(null)),
  })
  .map(({ id, dia, d, unidade }) => {
    const r = ler(textoDe(d, 4))
    return { id, dia, unidade, centavos: r.centavos, exatoEmDezmilesimos: r.exatoEmDezmilesimos }
  })
type Lanc = { id: number; dia: string; unidade: string | null; centavos: bigint; exatoEmDezmilesimos: bigint }
/** Ids únicos: o mesmo lançamento não vem com duas unidades. */
const conta = fc.uniqueArray(lancamento, { selector: (l) => l.id, maxLength: 60 })

/** O total como a FIR grava: por dia, arredondado por pagamento (A9). */
const totalDe = (ls: readonly Lanc[]) => totaisPorDia(ls, TODOS).reduce((s, x) => s + x.centavos, 0n)
/** O que o MedX devolve com `UnidadeId = u`, se o filtro funciona: só os dela. */
const filtradoPeloMedx = (ls: readonly Lanc[], u: string) => ls.filter((l) => l.unidade === u)
/** O que a clínica que escolheu `u` grava: a leitura filtrada, conferida. */
const daClinica = (ls: readonly Lanc[], u: string) => exigir(daUnidade(filtradoPeloMedx(ls, u), u))

describe('daUnidade — a conferência do filtro por unidade (R6, NG-2)', () => {
  it('todos da unidade pedida: passa inteiro, na mesma ordem', () => {
    const ls = [{ unidade: '-3', v: 1 }, { unidade: '-3', v: 2 }]
    expect(daUnidade(ls, '-3')).toEqual({ tipo: 'ok', valor: ls })
  })

  it('um só sem unidade, ou de outra (inclusive negativa), recusa a leitura inteira, com a contagem', () => {
    for (const intruso of [null, '2', '-1', '-3']) {
      const r = daUnidade([{ unidade: '3' }, { unidade: intruso }, { unidade: '3' }], '3')
      expect(r, String(intruso)).toMatchObject({ tipo: 'erro', erro: { codigo: 'fora_da_unidade', fora: 1 } })
    }
  })

  it('MedX que ignora o UnidadeId (devolve a conta inteira): recusado sempre que há outra unidade ou sem unidade', () => {
    fc.assert(
      fc.property(conta, fc.constantFrom(...UNIDADES), (ls, u) => {
        const r = daUnidade(ls, u)
        const outros = ls.filter((l) => l.unidade !== u).length
        expect(ehErro(r)).toBe(outros > 0)
        if (ehErro(r)) expect(r.erro.fora).toBe(outros)
      }),
    )
  })
})

describe('porUnidade — a partição da conta (C.0, NG-6)', () => {
  it('cada lançamento cai em exatamente um grupo', () => {
    fc.assert(
      fc.property(conta, (ls) => {
        const p = porUnidade(ls)
        const grupos = [...p.porUnidade.values(), p.semUnidade]
        expect(grupos.reduce((n, g) => n + g.length, 0)).toBe(ls.length)
        for (const [u, g] of p.porUnidade) expect(g.every((l) => l.unidade === u)).toBe(true)
        expect(p.semUnidade.every((l) => l.unidade === null)).toBe(true)
      }),
    )
  })
})

describe('a partição em centavos (parecer de números, teste 1)', () => {
  it('o caso medido: 33.3350 (u1) + 66.6650 (u2) = 3334 + 6667 = 11001 − 1000 (10.00 sem unidade)', () => {
    const ls: Lanc[] = [
      { id: 1, dia: '2026-11-10', unidade: '1', ...ler('33.3350') },
      { id: 2, dia: '2026-11-10', unidade: '2', ...ler('66.6650') },
      { id: 3, dia: '2026-11-10', unidade: null, ...ler('10.00') },
    ].map(({ arredondado: _, ...l }) => l)
    const a = totalDe(daClinica(ls, '1'))
    const b = totalDe(daClinica(ls, '2'))
    expect([a, b]).toEqual([3334n, 6667n])
    expect(a + b).toBe(totalDe(ls) - totalDe(porUnidade(ls).semUnidade))
    expect(a + b).toBe(10001n)
    // O exato dos dois lados é R$ 100,00: o centavo é o arredondamento por
    // pagamento, nunca uma diferença a "corrigir" (NG-6).
    const exato = [...daClinica(ls, '1'), ...daClinica(ls, '2')].reduce((s, l) => s + l.exatoEmDezmilesimos, 0n)
    expect(exato).toBe(1_000_000n)
  })

  it('Σ escolhidas = conta − sem unidade − não escolhidas, para todo subconjunto escolhido, no período e por dia', () => {
    fc.assert(
      fc.property(conta, fc.subarray([...UNIDADES]), (ls, escolhidas) => {
        const { porUnidade: grupos, semUnidade } = porUnidade(ls)
        const naoEscolhidas = UNIDADES.filter((u) => !escolhidas.includes(u))
        const soma = (us: readonly string[]) => us.reduce((s, u) => s + totalDe(daClinica(ls, u)), 0n)
        expect(soma(escolhidas)).toBe(totalDe(ls) - totalDe(semUnidade) - soma(naoEscolhidas))
        // A mesma conta, dia a dia: a partição fecha em cada linha gravada.
        for (const d of TODOS) {
          const doDia = (x: readonly Lanc[]) => x.filter((l) => l.dia === d)
          const somaDoDia = (us: readonly string[]) => us.reduce((s, u) => s + totalDe(doDia(daClinica(ls, u))), 0n)
          expect(somaDoDia(escolhidas)).toBe(totalDe(doDia(ls)) - totalDe(doDia(semUnidade)) - somaDoDia(naoEscolhidas))
        }
        // E a leitura filtrada de cada unidade é exatamente o grupo dela (C.0 passo 2).
        for (const u of UNIDADES) expect(daClinica(ls, u)).toEqual(grupos.get(u) ?? [])
      }),
    )
  })

  it('exclusividade: com uma unidade por clínica, nenhum pagamento é contado por mais de uma clínica', () => {
    fc.assert(
      fc.property(conta, fc.shuffledSubarray([...UNIDADES], { minLength: 1 }), (ls, unidadeDeCadaClinica) => {
        // `unidadeDeCadaClinica[k]` é a escolha da clínica k: sem repetição,
        // como os índices UNIQUE da escolha ativa garantem no banco (R4).
        const contadoPor = new Map<number, number>()
        for (const u of unidadeDeCadaClinica) {
          for (const l of daClinica(ls, u)) contadoPor.set(l.id, (contadoPor.get(l.id) ?? 0) + 1)
        }
        for (const n of contadoPor.values()) expect(n).toBe(1)
        // Quem não é de nenhuma escolhida (sem unidade incluído) não entra em clínica nenhuma.
        for (const l of ls) {
          const deAlguma = l.unidade !== null && unidadeDeCadaClinica.includes(l.unidade)
          expect(contadoPor.has(l.id)).toBe(deAlguma)
        }
      }),
    )
  })
})

describe('residuoDeArredondamento', () => {
  it('3 × 33,3333: R$ 99,99 arredondado por pagamento, R$ 99,9999 exato — um centavo a menos', () => {
    expect(residuoDeArredondamento(9999n, 999999n)).toBe(-1n)
  })
  it('100 × 0,005: arredondados dão R$ 1,00 a mais que o exato', () => {
    expect(residuoDeArredondamento(100n, 5000n)).toBe(50n)
  })
  it('sem arredondamento, zero', () => {
    fc.assert(fc.property(fc.bigInt({ min: -10_000_000n, max: 10_000_000n }), (c) => {
      expect(residuoDeArredondamento(c, c * 100n)).toBe(0n)
    }))
  })
  it('o resíduo de pagamentos lidos fica dentro de meio centavo por pagamento, arredondado', () => {
    fc.assert(
      fc.property(fc.array(pagamento, { maxLength: 40 }), (ps) => {
        const c = ps.reduce((s, p) => s + p.centavos, 0n)
        const e = ps.reduce((s, p) => s + p.exatoEmDezmilesimos, 0n)
        const r = residuoDeArredondamento(c, e)
        const limite = (50n * BigInt(ps.length) + 50n) / 100n
        expect(r <= limite && r >= -limite).toBe(true)
      }),
    )
  })
})
