import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { respostaDoFormulario, semanaDaTarefaDoFormulario } from './formularios-dos-parceiros'
import type { AbaInterpretada, LinhaDaFrente, PlanilhaInterpretada } from './planilhas-indicadores'
import { semanaDoEnvio } from './planilhas-indicadores'
import { somarDias } from './relogio'

const linha = (semana: string | null, carimbo: string | null): LinhaDaFrente => ({
  carimbo,
  semana,
  semanaInformada: null,
  mesConfere: null,
  preenchidas: 3,
  total: 3,
  valores: {},
})

const aba = (frente: AbaInterpretada['frente'], linhas: LinhaDaFrente[], titulo: string | null = 'Aba'): AbaInterpretada => ({
  frente,
  titulo,
  candidatas: titulo === null ? [] : [titulo],
  colunasFaltando: [],
  colunasDuplicadas: [],
  semCarimbo: false,
  linhas,
})

const planilha = (...abas: AbaInterpretada[]): PlanilhaInterpretada => ({ abas })

describe('semanaDaTarefaDoFormulario', () => {
  it('a tarefa de sexta 04/12 e a de segunda 07/12 falam da semana de 30/11', () => {
    expect(semanaDaTarefaDoFormulario('2026-12-04')).toBe('2026-11-30')
    expect(semanaDaTarefaDoFormulario('2026-12-07')).toBe('2026-11-30')
  })

  it('é a MESMA partição dos envios da planilha, para todo dia', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 20_000 }), (n) => {
        const dia = somarDias('2000-01-01', n)
        expect(semanaDaTarefaDoFormulario(dia)).toBe(semanaDoEnvio(dia))
      }),
    )
  })

  it('o parceiro que responde de sexta a segunda de manhã cai na semana da tarefa de sexta', () => {
    const semana = semanaDaTarefaDoFormulario('2026-12-04')
    for (const dia of ['2026-12-04', '2026-12-05', '2026-12-06', '2026-12-07']) {
      expect(semanaDoEnvio(dia)).toBe(semana)
    }
  })
})

describe('respostaDoFormulario', () => {
  const SEMANA = '2026-11-30'

  it('sem planilha (ou nunca lida): não dá para saber', () => {
    expect(respostaDoFormulario(null, 'financeiro', SEMANA)).toEqual({ situacao: 'sem_planilha', respondidoEm: null })
  })

  it('com envio da semana: respondido, com o carimbo do envio mais recente', () => {
    const p = planilha(
      aba('financeiro', [
        linha('2026-11-23', '2026-11-30T12:00:00.000Z'),
        linha(SEMANA, '2026-12-04T13:00:00.000Z'),
        linha(SEMANA, '2026-12-07T12:15:00.000Z'),
      ]),
    )
    expect(respostaDoFormulario(p, 'financeiro', SEMANA)).toEqual({
      situacao: 'respondido',
      respondidoEm: '2026-12-07T12:15:00.000Z',
    })
  })

  it('só envio de outra semana: não respondeu', () => {
    const p = planilha(aba('comercial', [linha('2026-11-23', '2026-11-30T12:00:00.000Z')]))
    expect(respostaDoFormulario(p, 'comercial', SEMANA)).toEqual({ situacao: 'nao_respondido', respondidoEm: null })
  })

  it('a planilha não tem a aba da frente: não dá para saber (nunca "não respondeu")', () => {
    const p = planilha(aba('financeiro', [linha(SEMANA, '2026-12-04T13:00:00.000Z')]))
    expect(respostaDoFormulario(p, 'marketing', SEMANA)).toEqual({ situacao: 'sem_aba', respondidoEm: null })
  })

  it('aba da frente não encontrada na planilha lida: não dá para saber', () => {
    const p = planilha(aba('trafego', [linha(SEMANA, '2026-12-04T13:00:00.000Z')], null))
    expect(respostaDoFormulario(p, 'trafego', SEMANA).situacao).toBe('sem_aba')
  })

  it('aba achada e vazia: não respondeu', () => {
    const p = planilha(aba('marketing', []))
    expect(respostaDoFormulario(p, 'marketing', SEMANA).situacao).toBe('nao_respondido')
  })
})
