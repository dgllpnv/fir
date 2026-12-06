import { CAMPOS_MONETARIOS } from '@fir/domain'
import { describe, expect, it } from 'vitest'
import { comDinheiroNomeado } from './unidade-na-trilha'

describe('comDinheiroNomeado (D-I7)', () => {
  it('a meta em reais troca `alvo` por um nome que a redação conhece', () => {
    const r = comDinheiroNomeado('metas_de_pessoa', { indicador: 'orc_valor', alvo: 500000, mes: '2026-10' })
    expect(r).toEqual({ indicador: 'orc_valor', metaEmDinheiro: 500000, mes: '2026-10' })
    expect((CAMPOS_MONETARIOS as readonly string[]).includes('metaEmDinheiro')).toBe(true)
    expect((CAMPOS_MONETARIOS as readonly string[]).includes('alvo')).toBe(false)
  })

  it('quantidade e percentual ficam como estão', () => {
    for (const indicador of ['orc_qtd', 'tarefas_prazo', 'manual']) {
      const linha = { indicador, alvo: 12 }
      expect(comDinheiroNomeado('metas_de_pessoa', linha)).toBe(linha)
    }
  })

  it('indicador desconhecido ou ausente conta como dinheiro: na dúvida, apaga', () => {
    expect(comDinheiroNomeado('metas_de_pessoa', { indicador: 'novo', alvo: 1 })).toEqual({ indicador: 'novo', metaEmDinheiro: 1 })
    expect(comDinheiroNomeado('metas_de_pessoa', { alvo: 1 })).toEqual({ metaEmDinheiro: 1 })
  })

  it('outra entidade, null e não-objeto passam intactos', () => {
    const linha = { indicador: 'orc_valor', alvo: 1 }
    expect(comDinheiroNomeado('kpis', linha)).toBe(linha)
    expect(comDinheiroNomeado('metas_de_pessoa', null)).toBeNull()
    expect(comDinheiroNomeado('metas_de_pessoa', 'x')).toBe('x')
  })

  describe('a meta manual com unidade (0126)', () => {
    it('manual em reais: alvo E resultado saem com nome de dinheiro', () => {
      expect(
        comDinheiroNomeado('metas_de_pessoa', {
          indicador: 'manual',
          unidade_manual: 'valor',
          alvo: 500000,
          realizado_lancado: 120000,
        }),
      ).toEqual({ indicador: 'manual', unidade_manual: 'valor', metaEmDinheiro: 500000, realizadoEmDinheiro: 120000 })
      expect((CAMPOS_MONETARIOS as readonly string[]).includes('realizadoEmDinheiro')).toBe(true)
    })

    it('manual em quantidade ou percentual fica como está', () => {
      for (const unidade_manual of ['qtd', 'pct']) {
        const linha = { indicador: 'manual', unidade_manual, alvo: 12, realizado_lancado: 3 }
        expect(comDinheiroNomeado('metas_de_pessoa', linha)).toBe(linha)
      }
    })

    it('cada lado do UPDATE que troca a unidade fala a sua', () => {
      const de = { unidade_manual: 'valor', alvo: 500000 }
      const para = { unidade_manual: 'qtd', alvo: 10 }
      const meta = { indicador: 'manual', jaFoiEmReais: true }
      expect(comDinheiroNomeado('metas_de_pessoa', de, meta)).toEqual({ unidade_manual: 'valor', metaEmDinheiro: 500000 })
      expect(comDinheiroNomeado('metas_de_pessoa', para, meta)).toBe(para)
    })

    it('UPDATE parcial de manual: a história decide — um dia em reais, apaga', () => {
      const linha = { alvo: 700 }
      expect(comDinheiroNomeado('metas_de_pessoa', linha, { indicador: 'manual', jaFoiEmReais: true })).toEqual({
        metaEmDinheiro: 700,
      })
      expect(comDinheiroNomeado('metas_de_pessoa', linha, { indicador: 'manual', jaFoiEmReais: false })).toBe(linha)
    })

    it('a observação/premiação já sai com o nome que a redação conhece', () => {
      expect((CAMPOS_MONETARIOS as readonly string[]).includes('observacaoDaMeta')).toBe(true)
    })
  })
})
