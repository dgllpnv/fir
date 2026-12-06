import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { nasceNaJornada } from '@fir/contracts'
import { TIPOS } from '@fir/domain'
import { describe, expect, it } from 'vitest'
import { corpoDoOrcamentoDireto } from './orcamento-direto'

/**
 * "Orçamento enviado" pela Nova tarefa (ADR 2026-12-06-orcamento-pela-nova-tarefa).
 *
 * Sem Testing Library nesta árvore (ver `link-da-ficha.test.ts`): o corpo é
 * testado como função, e a ligação da tela, sobre a FONTE. A recusa da rota
 * genérica é provada no servidor (`orcamento-pela-nova-tarefa.e2e.test.ts`).
 */
const AQUI = dirname(fileURLToPath(import.meta.url))
const semComentarios = (texto: string): string =>
  texto.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\{\/\*[\s\S]*?\*\/\}/g, '').replace(/\/\/.*$/gm, '')
const ler = (arquivo: string) => semComentarios(readFileSync(join(AQUI, arquivo), 'utf8'))

describe('o corpo do orçamento direto', () => {
  it('tira a `acao` do formulário do cartão e põe a paciente — a rota é `.strict()`', () => {
    const corpo = corpoDoOrcamentoDireto('p-1', {
      acao: 'registrarOrcamento',
      chaveIdempotencia: 'k',
      valor: '360000',
      nota: 'reavaliação',
    })
    expect(corpo).toEqual({
      pacienteId: 'p-1',
      chaveIdempotencia: 'k',
      valor: '360000',
      nota: 'reavaliação',
    })
  })
})

describe('Nova tarefa com "Orçamento enviado"', () => {
  it('só "Orçamento enviado" desvia para a rota do orçamento; os outros tipos seguem como tarefa', () => {
    const desviam = TIPOS.filter((t) => nasceNaJornada(t.nome)).map((t) => t.nome)
    expect(desviam).toEqual(['Orçamento enviado'])
  })

  it('a tela usa o formulário do "Novo orçamento" e a porta única, nunca a rota genérica', () => {
    const fonte = ler('tela-nova-tarefa.tsx')
    expect(fonte).toContain('nasceNaJornada(tipo)')
    expect(fonte).toContain('<FormularioDeNovoOrcamento')
    expect(fonte).toContain('criarOrcamentoDireto(paciente.id')
    // O Enter num campo do orçamento não pode cair no POST genérico.
    expect(fonte).toMatch(/async function criar\(\) \{\s*setErro\(null\)\s*if \(orcamento\) return/)
  })

  it('a aba Orçamentos da ficha passa pela MESMA porta', () => {
    const fonte = ler('aba-de-orcamentos.tsx')
    expect(fonte).toContain('criarOrcamentoDireto(pacienteId, corpo)')
    expect(fonte).not.toContain("'v1/tarefas/orcamentos'")
  })
})
