import { MotivoDeLinhaIgnorada, type LinhaIgnoradaDaCampanha } from '@fir/contracts'
import { describe, expect, it } from 'vitest'
import { contagemPorMotivo, textoDaLinhaIgnorada } from './linhas-ignoradas-da-campanha'

const linha = (
  n: number,
  nome: string,
  motivo: LinhaIgnoradaDaCampanha['motivo'],
  linhaDoPrimeiro: number | null = null,
): LinhaIgnoradaDaCampanha => ({ linha: n, nome, motivo, linhaDoPrimeiro })

describe('linhas ignoradas na importação da campanha — o texto para a usuária', () => {
  it('a repetida diz ONDE o nome apareceu primeiro', () => {
    expect(textoDaLinhaIgnorada(linha(14, 'Maria Souza', 'nome_repetido', 9))).toBe(
      'Linha 14 · Maria Souza — nome repetido na lista (já está na linha 9)',
    )
  })

  it('cada motivo tem a sua frase', () => {
    expect(textoDaLinhaIgnorada(linha(3, 'Bia Rocha', 'tarefa_ja_aberta'))).toBe(
      'Linha 3 · Bia Rocha — já tem tarefa aberta nesta campanha',
    )
    expect(textoDaLinhaIgnorada(linha(5, 'Clara Dias', 'paciente_desativado'))).toBe(
      'Linha 5 · Clara Dias — paciente desativado na clínica',
    )
    expect(textoDaLinhaIgnorada(linha(9, 'Rosa Lima', 'responsavel_inativo'))).toBe(
      'Linha 9 · Rosa Lima — responsável não é uma pessoa ativa',
    )
  })

  it('a linha sem nome não ganha um nome vazio pendurado', () => {
    expect(textoDaLinhaIgnorada(linha(6, '', 'sem_nome'))).toBe('Linha 6 — linha sem nome')
  })

  it('a contagem sai por motivo, só dos que apareceram, com singular e plural', () => {
    const r = contagemPorMotivo([
      linha(3, 'Bia Rocha', 'tarefa_ja_aberta'),
      linha(6, '', 'sem_nome'),
      linha(14, 'Maria Souza', 'nome_repetido', 9),
      linha(15, 'Maria Souza', 'nome_repetido', 9),
      linha(20, 'Ana Reis', 'tarefa_ja_aberta'),
      linha(21, 'Lia Paz', 'tarefa_ja_aberta'),
    ])
    expect(r.map((x) => x.texto)).toEqual([
      '2 com nome repetido na lista',
      '3 já tinham tarefa aberta nesta campanha',
      '1 sem nome',
    ])
    expect(r.every((x) => x.oQueFazer !== '')).toBe(true)
  })

  it('todo motivo do contrato tem frase e saída — nenhum fica mudo', () => {
    for (const motivo of MotivoDeLinhaIgnorada.options) {
      expect(textoDaLinhaIgnorada(linha(2, 'Ana', motivo)), motivo).toMatch(/^Linha 2 · Ana — \S/)
      expect(contagemPorMotivo([linha(2, 'Ana', motivo)])[0]!.oQueFazer, motivo).not.toBe('')
    }
  })
})
