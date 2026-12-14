import { describe, expect, it } from 'vitest'
import { Quantidade } from './quantidade'
import { ehErro, exigir } from './resultado'

const q = (s: string, u = 'ampola') => exigir(Quantidade.deTexto(s, u))

describe('Quantidade — leitura', () => {
  it('guarda milésimos da medida', () => {
    expect(q('1').milesimos).toBe(1000n)
    expect(q('0,25').milesimos).toBe(250n)
    expect(q('2,5').milesimos).toBe(2500n)
    expect(q('').milesimos).toBe(0n)
  })

  it('recusa mais de três casas e valor negativo', () => {
    expect(ehErro(Quantidade.deTexto('1,2345', 'ampola'))).toBe(true)
    expect(ehErro(Quantidade.deTexto('-1', 'ampola'))).toBe(true)
  })

  it('formata sem zeros à direita', () => {
    expect(q('1').formatar()).toBe('1 ampola')
    expect(q('0,25').formatar()).toBe('0,25 ampola')
    expect(q('2,5').formatar()).toBe('2,5 ampola')
  })
})

describe('Quantidade — aritmética', () => {
  it('soma quantidades da mesma unidade', () => {
    expect(exigir(q('1').mais(q('0,5'))).milesimos).toBe(1500n)
  })

  it('somar unidades diferentes é erro, não conversão silenciosa', () => {
    const r = q('1', 'ampola').mais(q('1', 'mg'))
    expect(ehErro(r)).toBe(true)
    if (ehErro(r)) expect(r.erro.codigo).toBe('UnidadesIncompativeis')
  })
})
