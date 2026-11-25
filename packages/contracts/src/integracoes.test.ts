import { describe, expect, it } from 'vitest'
import { AutorizacaoDoTitularEntrada, EscolhaDoMedxEntrada, EscolhaErradaEntrada } from './integracoes'

/**
 * Os contratos do painel do MedX por grupo (spec `medx-o-que-e-desta-clinica`
 * R4, R7, LG-7; ticket T3): o que o cliente pode mandar, e nada além.
 */
describe('EscolhaDoMedxEntrada (R4)', () => {
  it('ids com sinal, em forma canônica: "007" e "-0" viram 7 e 0', () => {
    expect(EscolhaDoMedxEntrada.parse({ unidadeId: '007', setorId: '-12' })).toEqual({ unidadeId: '7', setorId: '-12' })
    expect(EscolhaDoMedxEntrada.parse({ unidadeId: '-0', setorId: null })).toEqual({ unidadeId: '0', setorId: null })
  })

  it('recusa nada escolhido, id que não é inteiro, id longo demais, e qualquer campo a mais (a impressão nunca vem do cliente)', () => {
    for (const corpo of [
      { unidadeId: null, setorId: null },
      { unidadeId: '1.5', setorId: null },
      { unidadeId: '1e3', setorId: null },
      { unidadeId: '1'.repeat(19), setorId: null },
      { unidadeId: 1, setorId: null },
      { unidadeId: '1', setorId: null, impressaoDaUnidade: 'a'.repeat(64) },
      { unidadeId: '1', setorId: null, nome: 'Outra' },
    ]) {
      expect(EscolhaDoMedxEntrada.safeParse(corpo).success).toBe(false)
    }
  })

  it('a confirmação do titular tem quem e o dia civil', () => {
    const ok = { unidadeId: '1', setorId: '2', confirmacaoDoTitular: { confirmadaPor: 'Dra. X', confirmadaEm: '2026-11-24' } }
    expect(EscolhaDoMedxEntrada.safeParse(ok).success).toBe(true)
    for (const confirmacaoDoTitular of [
      { confirmadaPor: '  ', confirmadaEm: '2026-11-24' },
      { confirmadaPor: 'Dra. X', confirmadaEm: '24/11/2026' },
      { confirmadaPor: 'Dra. X' },
    ]) {
      expect(EscolhaDoMedxEntrada.safeParse({ ...ok, confirmacaoDoTitular }).success).toBe(false)
    }
  })
})

describe('AutorizacaoDoTitularEntrada (R7, SG-11)', () => {
  const a = { titularNome: 'Dra. Titular', assinadaPor: 'Dra. Titular', assinadaEm: '2026-11-24', versao: 'v2' }
  it('a conta autorizada não vem do cliente', () => {
    expect(AutorizacaoDoTitularEntrada.safeParse(a).success).toBe(true)
    expect(AutorizacaoDoTitularEntrada.safeParse({ ...a, contaDoMedxId: '00000000-0000-0000-0000-000000000000' }).success).toBe(false)
    expect(AutorizacaoDoTitularEntrada.safeParse({ ...a, documento: '12345678000199' }).success).toBe(false)
  })
})

describe('EscolhaErradaEntrada (LG-7)', () => {
  it('exige o motivo, até 300', () => {
    expect(EscolhaErradaEntrada.safeParse({ motivo: 'Setor errado' }).success).toBe(true)
    expect(EscolhaErradaEntrada.safeParse({ motivo: ' ' }).success).toBe(false)
    expect(EscolhaErradaEntrada.safeParse({ motivo: 'x'.repeat(301) }).success).toBe(false)
  })
})
