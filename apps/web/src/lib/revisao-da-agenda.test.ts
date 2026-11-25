import { describe, expect, it } from 'vitest'
import {
  type CartaoEmRevisao,
  type ConsultaForaDoFiltro,
  caminhoDaDecisao,
  corpoDaDecisao,
  foraDoFiltroSemRepetir,
  quandoDoCartao,
  quemDoCartao,
  recadoDaDecisao,
} from './revisao-da-agenda'

const T1 = '11111111-1111-4111-8111-111111111111'
const T2 = '22222222-2222-4222-8222-222222222222'
const T3 = '33333333-3333-4333-8333-333333333333'

const emRevisao = (tarefaId: string): CartaoEmRevisao => ({
  tarefaId,
  descricao: 'Consulta agendada',
  pacienteNome: 'Maria',
  dia: '2026-12-02',
  hora: '14:30',
  entrouEm: '2026-11-25T12:00:00.000Z',
})
const fora = (tarefaId: string): ConsultaForaDoFiltro => ({
  tarefaId,
  descricao: 'Consulta agendada',
  pacienteNome: 'Ana',
  dia: '2026-12-03',
  hora: null,
  inicio: '2026-12-03T12:00:00.000Z',
})

describe('as duas listas no balcão', () => {
  it('o cartão que está nas duas aparece só na revisão; o resto, na ordem do servidor', () => {
    const r = foraDoFiltroSemRepetir([emRevisao(T2)], [fora(T3), fora(T2), fora(T1)])
    expect(r.map((c) => c.tarefaId)).toEqual([T3, T1])
  })

  it('sem revisão, a lista fora do filtro passa inteira', () => {
    expect(foraDoFiltroSemRepetir([], [fora(T1), fora(T2)])).toHaveLength(2)
  })

  it('quem: a paciente; sem paciente ("Conferir esta consulta"), a descrição', () => {
    expect(quemDoCartao(emRevisao(T1))).toBe('Maria')
    expect(quemDoCartao({ pacienteNome: null, descricao: 'Conferir esta consulta' })).toBe('Conferir esta consulta')
  })

  it('quando: o dia e a hora que o servidor mandou, sem passar por Date', () => {
    expect(quandoDoCartao(emRevisao(T1))).toBe('02/12/2026 às 14:30')
    expect(quandoDoCartao(fora(T1))).toBe('03/12/2026')
  })
})

describe('a decisão', () => {
  it('cada lista tem a sua rota', () => {
    expect(caminhoDaDecisao('revisao', T1)).toBe(`v1/agenda-externa/cartoes-em-revisao/${T1}`)
    expect(caminhoDaDecisao('fora-do-filtro', T1)).toBe(`v1/agenda-externa/fora-do-filtro/${T1}`)
  })

  it('o motivo só vai quando existe (o contrato é estrito: campo vazio seria 400)', () => {
    expect(corpoDaDecisao('manter')).toEqual({ decisao: 'manter' })
    expect(corpoDaDecisao('excluir', '')).toEqual({ decisao: 'excluir' })
    expect(corpoDaDecisao('excluir', 'Pedido da clínica por telefone')).toEqual({
      decisao: 'excluir',
      motivo: 'Pedido da clínica por telefone',
    })
  })

  it('o toast diz o que aconteceu, com o vocabulário do glossário', () => {
    expect(recadoDaDecisao('fora-do-filtro', 'manter', 'Ana')).toMatch(/mantido sem agenda/)
    expect(recadoDaDecisao('revisao', 'manter', 'Maria')).toBe('Cartão de Maria mantido.')
    expect(recadoDaDecisao('revisao', 'excluir', 'Maria')).toMatch(/excluído/)
    expect(recadoDaDecisao('fora-do-filtro', 'excluir', 'Ana')).toMatch(/excluído/)
  })
})
