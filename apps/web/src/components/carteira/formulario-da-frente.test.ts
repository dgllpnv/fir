import type { FormularioDaFrente } from '@fir/contracts'
import { describe, expect, it } from 'vitest'
import { acaoDoFormulario, situacaoEmTexto } from './formulario-da-frente'

/** W3 (ADR 2026-12-07): as palavras e o botão ao lado de cada frente. */
const base: FormularioDaFrente = {
  situacao: 'nao_respondido',
  respondidoEm: null,
  lidaEm: { dia: '2026-12-07', hora: '11:37' },
  parceiro: 'Eduarda',
  temWhatsapp: true,
  naoContatar: false,
  ultimoEnvioEm: null,
}

describe('situacaoEmTexto', () => {
  it('as três situações, em palavras de quem usa', () => {
    expect(situacaoEmTexto({ ...base, situacao: 'respondido', respondidoEm: { dia: '2026-12-07', hora: '09:12' } })).toBe(
      'Respondeu em 07/12 às 09:12',
    )
    expect(situacaoEmTexto(base)).toBe('Ainda não respondeu nesta semana')
    expect(situacaoEmTexto({ ...base, situacao: 'sem_planilha', lidaEm: null })).toBe(
      'Sem planilha cadastrada: não dá para saber se respondeu',
    )
    expect(situacaoEmTexto({ ...base, situacao: 'sem_aba' })).toBe(
      'A planilha não tem a aba desta frente: não dá para saber se respondeu',
    )
    expect(situacaoEmTexto({ ...base, situacao: 'sem_parceiro' })).toBe(
      'Sem parceiro com formulário cadastrado: não se aplica',
    )
  })
})

describe('acaoDoFormulario', () => {
  it('primeiro envio da tarefa: o formulário; depois de uma mensagem confirmada: a cobrança', () => {
    expect(acaoDoFormulario(base, false, null)).toMatchObject({ tipo: 'enviar', chave: 'formulario' })
    expect(acaoDoFormulario({ ...base, ultimoEnvioEm: { dia: '2026-12-04', hora: '10:00' } }, false, null)).toMatchObject({
      tipo: 'enviar',
      chave: 'cobranca',
    })
    expect(acaoDoFormulario(base, false, '2026-12-07')).toMatchObject({ chave: 'cobranca' })
  })

  it('sem planilha ainda dá para enviar e cobrar', () => {
    expect(acaoDoFormulario({ ...base, situacao: 'sem_planilha' }, false, null)).toMatchObject({ tipo: 'enviar' })
    expect(acaoDoFormulario({ ...base, situacao: 'sem_aba' }, false, null)).toMatchObject({ tipo: 'enviar' })
  })

  it('respondido, sem parceiro ou marcado à mão: nada a fazer', () => {
    expect(acaoDoFormulario({ ...base, situacao: 'respondido' }, false, null)).toEqual({ tipo: 'nada' })
    expect(acaoDoFormulario({ ...base, situacao: 'sem_parceiro' }, false, null)).toEqual({ tipo: 'nada' })
    expect(acaoDoFormulario(base, true, null)).toEqual({ tipo: 'nada' })
  })

  it('sem WhatsApp ou com pedido de não contatar: aviso, sem botão', () => {
    expect(acaoDoFormulario({ ...base, temWhatsapp: false }, false, null)).toEqual({
      tipo: 'aviso',
      texto: 'Sem WhatsApp do parceiro no cadastro',
    })
    expect(acaoDoFormulario({ ...base, naoContatar: true }, false, null)).toEqual({
      tipo: 'aviso',
      texto: 'Parceiro pediu para não receber mensagens',
    })
  })
})
