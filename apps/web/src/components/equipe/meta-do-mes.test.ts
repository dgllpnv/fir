import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { alvoDigitado, realizadoDigitado, rotuloDaEscala } from './meta-do-mes'

/**
 * **O ALVO E O RESULTADO DIGITADOS, NA ESCALA DA META** (0126: a "Outra meta"
 * agora é quantidade, reais ou percentual).
 *
 * Não há Testing Library nesta árvore (dívida registrada): o que se segura
 * aqui é a conversão pura — é nela que "2.000" vira R$ 2,00 em silêncio.
 */
describe('alvoDigitado', () => {
  it('reais pela leitura única de dinheiro digitado — "2.000" é dois mil reais', () => {
    expect(alvoDigitado('valor', '2.000')).toEqual({ metaEmDinheiro: '200000', metaEmNumero: null })
    expect(alvoDigitado('valor', '1.234,56')).toEqual({ metaEmDinheiro: '123456', metaEmNumero: null })
    expect(alvoDigitado('valor', '0')).toHaveProperty('erro')
    expect(alvoDigitado('valor', 'abc')).toHaveProperty('erro')
  })

  it('quantidade e percentual são inteiros maiores que zero; percentual até 100', () => {
    expect(alvoDigitado('qtd', ' 40 ')).toEqual({ metaEmDinheiro: null, metaEmNumero: 40 })
    expect(alvoDigitado('pct', '100')).toEqual({ metaEmDinheiro: null, metaEmNumero: 100 })
    expect(alvoDigitado('pct', '101')).toHaveProperty('erro')
    expect(alvoDigitado('qtd', '7,5')).toHaveProperty('erro')
    expect(alvoDigitado('qtd', '0')).toHaveProperty('erro')
  })
})

describe('realizadoDigitado', () => {
  it('vazio LIMPA, no campo da escala da meta', () => {
    expect(realizadoDigitado('valor', ' ')).toEqual({ realizadoEmDinheiro: null })
    expect(realizadoDigitado('qtd', '')).toEqual({ realizadoEmNumero: null })
  })

  it('reais em centavos; quantidade e percentual em inteiro; zero é zero', () => {
    expect(realizadoDigitado('valor', '900,50')).toEqual({ realizadoEmDinheiro: '90050' })
    expect(realizadoDigitado('pct', '60')).toEqual({ realizadoEmNumero: 60 })
    expect(realizadoDigitado('qtd', '0')).toEqual({ realizadoEmNumero: 0 })
    expect(realizadoDigitado('qtd', '-1')).toHaveProperty('erro')
  })

  it('o rótulo da escala', () => {
    expect(rotuloDaEscala('valor')).toBe('(R$)')
    expect(rotuloDaEscala('pct')).toBe('(%)')
    expect(rotuloDaEscala('qtd')).toBe('(quantidade)')
  })
})

describe('as duas telas não decidem dinheiro', () => {
  const AQUI = dirname(fileURLToPath(import.meta.url))
  // Sem comentários: eles CITAM o erro (`Number("2.000") * 100`) para explicá-lo.
  const fonte = (f: string) =>
    readFileSync(join(AQUI, f), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/.*$/gm, '')

  it('nenhum Number(...) * 100, parseFloat ou toFixed perto do alvo', () => {
    for (const f of ['meta-do-mes.tsx', 'aba-metas.tsx']) {
      expect(fonte(f), f).not.toMatch(/parseFloat|toFixed|\*\s*100\b/)
    }
  })

  it('a observação só é enviada com `valores` — ausente é "não mexer"', () => {
    for (const f of ['meta-do-mes.tsx', 'aba-metas.tsx']) {
      expect(fonte(f), f).toMatch(/podeValores[^\n]*observacaoDaMeta/)
    }
  })
})
