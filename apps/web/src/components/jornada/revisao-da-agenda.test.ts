import type { CartoesEmRevisaoDaAgenda, ForaDoFiltroDaAgenda } from '@fir/contracts'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

/**
 * As duas listas da agenda do MedX no balcão (T6d), renderizadas de verdade
 * (`renderToStaticMarkup`), com `useDados` devolvendo o que a API devolveria.
 */
const respostas: { revisao: CartoesEmRevisaoDaAgenda | null; fora: ForaDoFiltroDaAgenda | null; erro: string | null } = {
  revisao: null,
  fora: null,
  erro: null,
}
vi.mock('@/lib/dados', () => ({
  useDados: (caminho: string | null) => ({
    dados: caminho === 'v1/agenda-externa/cartoes-em-revisao' ? respostas.revisao : respostas.fora,
    carregando: false,
    erro: respostas.erro,
    recarregar: () => {},
    trocar: () => {},
  }),
}))

const { RevisaoDaAgenda } = await import('./revisao-da-agenda')
const html = () => renderToStaticMarkup(createElement(RevisaoDaAgenda, { avisar: () => {} }))

const T1 = '11111111-1111-4111-8111-111111111111'
const T2 = '22222222-2222-4222-8222-222222222222'

describe('a revisão da agenda do MedX no balcão', () => {
  it('as duas listas vazias: nada na tela (é proposta, não tela)', () => {
    respostas.revisao = { cartoes: [] }
    respostas.fora = { consultas: [] }
    respostas.erro = null
    expect(html()).toBe('')
  })

  it('carregando: nada, para não piscar um bloco vazio', () => {
    respostas.revisao = null
    respostas.fora = null
    respostas.erro = null
    expect(html()).toBe('')
  })

  it('com consultas: os dois blocos, a contagem, as ações do glossário — e o cartão das duas listas uma vez só', () => {
    respostas.erro = null
    respostas.revisao = {
      cartoes: [
        { tarefaId: T1, descricao: 'Consulta agendada', pacienteNome: 'Maria', dia: '2026-12-02', hora: '14:30', entrouEm: '2026-11-25T12:00:00.000Z' },
      ],
    }
    respostas.fora = {
      consultas: [
        { tarefaId: T1, descricao: 'Consulta agendada', pacienteNome: 'Maria', dia: '2026-12-02', hora: '14:30', inicio: '2026-12-02T17:30:00.000Z' },
        { tarefaId: T2, descricao: 'Conferir esta consulta', pacienteNome: null, dia: '2026-12-03', hora: null, inicio: '2026-12-03T12:00:00.000Z' },
      ],
    }
    const h = html()
    expect(h).toContain('Saíram do filtro da agenda')
    expect(h).toContain('Cartões para revisar')
    expect(h).toContain('Manter sem agenda')
    expect(h).toMatch(/>Manter</)
    expect(h).toContain('Excluir')
    expect(h.match(/Maria/g)?.length).toBeGreaterThan(0)
    // Maria aparece só no bloco da revisão: um botão "Manter" e um "Excluir" para ela.
    expect(h.match(/aria-label="Excluir: Maria/g)).toHaveLength(1)
    expect(h).toContain('Conferir esta consulta')
    expect(h).toContain('02/12/2026 às 14:30')
    // Nada de setor nem id do MedX na tela da clínica.
    expect(h.toLowerCase()).not.toContain('setor')
  })

  it('erro: diz o que aconteceu e dá saída', () => {
    respostas.erro = 'Sem conexão.'
    const h = html()
    expect(h).toContain('Sem conexão.')
    expect(h).toContain('Tentar de novo')
  })
})
