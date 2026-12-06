import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { textoDoIndicadorLigado } from '../equipe/meta-do-mes'
import { AJUDA_DAS_ACOES, type AcaoDigitada, corpoDaAcao } from './acoes-da-equipe'

/**
 * **AÇÕES DA EQUIPE NO INDICADOR** (ADR 2026-12-06): o corpo de "Nova ação com
 * meta". Sem Testing Library nesta árvore (dívida registrada), segura-se a
 * montagem pura — é nela que "2.000" viraria R$ 2,00 e que a premiação
 * escaparia para quem não tem `valores`.
 */
const KPI = '11111111-1111-4111-8111-111111111111'
const FICHA = '22222222-2222-4222-8222-222222222222'
const base: AcaoDigitada = { fichaId: FICHA, nome: '  Oferecer o retorno  ', unidade: 'qtd', alvo: '20', observacao: '' }

describe('corpoDaAcao', () => {
  it('vira uma "Outra meta" ligada ao KPI, com a unidade escolhida', () => {
    expect(corpoDaAcao(base, KPI, false)).toEqual({
      corpo: {
        fichaId: FICHA,
        indicador: 'manual',
        nome: 'Oferecer o retorno',
        unidade: 'qtd',
        metaEmNumero: 20,
        metaEmDinheiro: null,
        kpiId: KPI,
      },
    })
  })

  it('reais pela leitura única de dinheiro digitado — "2.000" é dois mil reais', () => {
    const r = corpoDaAcao({ ...base, unidade: 'valor', alvo: '2.000' }, KPI, true)
    expect(r).toMatchObject({ corpo: { metaEmDinheiro: '200000', metaEmNumero: null } })
  })

  it('a premiação só vai com `valores`, e só preenchida', () => {
    const comPremio = { ...base, observacao: ' Folga no sábado ' }
    expect(corpoDaAcao(comPremio, KPI, true)).toMatchObject({ corpo: { observacaoDaMeta: 'Folga no sábado' } })
    const semValores = corpoDaAcao(comPremio, KPI, false)
    expect('corpo' in semValores && 'observacaoDaMeta' in semValores.corpo).toBe(false)
    const vazia = corpoDaAcao(base, KPI, true)
    expect('corpo' in vazia && 'observacaoDaMeta' in vazia.corpo).toBe(false)
  })

  it('recusa sem pessoa, sem ação, ação longa e alvo inválido — nomeando o campo', () => {
    expect(corpoDaAcao({ ...base, fichaId: '' }, KPI, true)).toMatchObject({ campo: 'pessoa' })
    expect(corpoDaAcao({ ...base, nome: '   ' }, KPI, true)).toMatchObject({ campo: 'nome' })
    expect(corpoDaAcao({ ...base, nome: 'x'.repeat(61) }, KPI, true)).toMatchObject({ campo: 'nome' })
    expect(corpoDaAcao({ ...base, unidade: 'pct', alvo: '101' }, KPI, true)).toMatchObject({ campo: 'alvo' })
    expect(corpoDaAcao({ ...base, alvo: '7,5' }, KPI, true)).toMatchObject({ campo: 'alvo' })
  })
})

describe('os textos', () => {
  it('a ajuda e a linha da meta ligada', () => {
    expect(AJUDA_DAS_ACOES).toBe('Cada pessoa com a sua ação e o seu alvo. A meta do indicador continua uma só.')
    expect(textoDoIndicadorLigado('Ticket médio')).toBe('Ligada ao indicador Ticket médio')
  })
})

describe('a tela não decide dinheiro', () => {
  const AQUI = dirname(fileURLToPath(import.meta.url))
  const fonte = readFileSync(join(AQUI, 'acoes-da-equipe.tsx'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/gm, '')

  it('nenhum Number(...) * 100, parseFloat, toFixed nem Intl', () => {
    expect(fonte).not.toMatch(/parseFloat|toFixed|\*\s*100\b|Intl\./)
  })

  it('a observação só entra no corpo com `valores`', () => {
    expect(fonte).toMatch(/podeValores[^\n]*observacaoDaMeta/)
  })

  // Em produção a seção mostrou "Use o mês no formato aaaa-mm.": a tela pedia
  // `?v=0` para recarregar, e a consulta do servidor é `.strict()` (só `mes`).
  it('a leitura da seção não manda parâmetro além de `mes`', () => {
    const leitura = fonte.match(/acoes-da-equipe[^`]*`/)?.[0] ?? ''
    expect(leitura).toContain('acoes-da-equipe')
    expect(leitura).not.toMatch(/[?&]v=/)
    expect(fonte).not.toMatch(/setVersao/)
  })
})
