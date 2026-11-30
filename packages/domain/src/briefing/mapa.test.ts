import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import {
  blocosDoBriefing,
  ehIdDeResposta,
  faixaDoIndice,
  indiceDasNotas,
  indiceGeralDosPilares,
  mapaDeMaturidade,
  pendentesDoBriefing,
  progressoDoBriefing,
  textoDasPendenciasDaCliente,
  textoDoRelatorioDoMapa,
  textoDoResumoDoBriefing,
  type ConteudoDoBriefing,
} from './mapa'
import { PILARES_DO_MAPA, ROTEIRO, type Pergunta } from './roteiro'

const dosPilares = ROTEIRO.filter((b) => b.pilar !== undefined)
const niveis = (pilar: string): (Pergunta & { tipo: 'nivel' })[] =>
  dosPilares
    .filter((b) => b.pilar === pilar)
    .flatMap((b) => b.perguntas)
    .filter((p): p is Pergunta & { tipo: 'nivel' } => p.tipo === 'nivel')

/** Responde todas as perguntas de nível de um pilar com a mesma nota. */
const pilarCom = (pilar: string, nota: number): Record<string, string> =>
  Object.fromEntries(niveis(pilar).map((p) => [p.id, p.op[nota] ?? '']))

const vazio = (extra: Partial<ConteudoDoBriefing> = {}): ConteudoDoBriefing => ({
  tipo: 'inicial',
  programa: 'Gestão',
  respostas: {},
  situacoes: {},
  quem: {},
  ...extra,
})

describe('o índice de um pilar', () => {
  it('é o arredondamento (meio para cima) de soma / (n × 3) × 100, e fica entre 0 e 100', () => {
    fc.assert(
      fc.property(fc.array(fc.integer({ min: 0, max: 3 }), { minLength: 1, maxLength: 12 }), (notas) => {
        const i = indiceDasNotas(notas)
        const soma = notas.reduce((a, x) => a + x, 0)
        // A mesma conta em inteiros: (2·soma·100 + 3n) dividido por 6n, piso.
        expect(i).toBe(Math.floor((200 * soma + 3 * notas.length) / (6 * notas.length)))
        expect(i).toBeGreaterThanOrEqual(0)
        expect(i).toBeLessThanOrEqual(100)
      }),
    )
  })

  it('não cai quando uma nota sobe', () => {
    fc.assert(
      fc.property(fc.array(fc.integer({ min: 0, max: 3 }), { minLength: 1, maxLength: 12 }), fc.nat(), (notas, k) => {
        const j = k % notas.length
        const maior = notas.map((n, i) => (i === j ? Math.min(3, n + 1) : n))
        expect(indiceDasNotas(maior) ?? 0).toBeGreaterThanOrEqual(indiceDasNotas(notas) ?? 0)
      }),
    )
  })

  it('extremos e casos conferidos à mão', () => {
    expect(indiceDasNotas([])).toBeNull()
    expect(indiceDasNotas([0, 0, 0])).toBe(0)
    expect(indiceDasNotas([3, 3, 3, 3])).toBe(100)
    expect(indiceDasNotas([1])).toBe(33)
    expect(indiceDasNotas([2])).toBe(67)
    expect(indiceDasNotas([1, 2])).toBe(50)
    expect(indiceDasNotas([0, 1, 2, 1, 3])).toBe(47)
  })
})

describe('o índice geral', () => {
  it('é a média arredondada só dos pilares com resposta, entre o menor e o maior', () => {
    fc.assert(
      fc.property(fc.array(fc.option(fc.integer({ min: 0, max: 100 }), { nil: null }), { minLength: 1, maxLength: 5 }), (v) => {
        const com = v.filter((x): x is number => x !== null)
        const g = indiceGeralDosPilares(v)
        if (com.length === 0) {
          expect(g).toBeNull()
          return
        }
        expect(g).toBeGreaterThanOrEqual(Math.min(...com))
        expect(g).toBeLessThanOrEqual(Math.max(...com))
        expect(g).toBe(Math.floor((2 * com.reduce((a, x) => a + x, 0) + com.length) / (2 * com.length)))
      }),
    )
  })

  it('meio arredonda para cima', () => {
    expect(indiceGeralDosPilares([33, 34])).toBe(34)
    expect(indiceGeralDosPilares([null, 50, null])).toBe(50)
  })
})

describe('a faixa', () => {
  it('abaixo de 40 reativa; de 40 a 69 em construção; de 70 em diante estruturada', () => {
    expect(faixaDoIndice(null)).toBeNull()
    expect(faixaDoIndice(0)).toBe('critico')
    expect(faixaDoIndice(39)).toBe('critico')
    expect(faixaDoIndice(40)).toBe('atencao')
    expect(faixaDoIndice(69)).toBe('atencao')
    expect(faixaDoIndice(70)).toBe('bom')
    expect(faixaDoIndice(100)).toBe('bom')
  })
})

describe('o Mapa de Maturidade', () => {
  it('sem resposta de pilar não há índice', () => {
    const m = mapaDeMaturidade({ gestao_pra_voce: 'organizar' })
    expect(m.indice).toBeNull()
    expect(m.pilares.map((p) => p.indice)).toEqual([null, null, null, null, null])
    expect(m.prioridades).toEqual([])
  })

  it('cinco pilares na ordem do radar, os dois mais fracos como prioridade', () => {
    const respostas = {
      ...pilarCom('rumo', 3),
      ...pilarCom('rituais', 0),
      ...pilarCom('pessoas', 2),
      ...pilarCom('processos', 1),
      ...pilarCom('dados', 2),
    }
    const m = mapaDeMaturidade(respostas)
    expect(m.pilares.map((p) => p.id)).toEqual(PILARES_DO_MAPA.map((p) => p.id))
    expect(m.pilares.map((p) => p.indice)).toEqual([100, 0, 67, 33, 67])
    expect(m.indice).toBe(53)
    expect(m.faixa).toBe('atencao')
    expect(m.maisForte?.id).toBe('rumo')
    expect(m.maisFraco?.id).toBe('rituais')
    expect(m.pilares.filter((p) => p.prioridade).map((p) => p.id)).toEqual(['rituais', 'processos'])
    // Lacunas: só notas 0 e 1, as piores primeiro.
    expect(m.lacunas.length).toBe(niveis('rituais').length + niveis('processos').length)
    expect(m.lacunas[0]?.pilar).toBe('rituais')
    expect(m.lacunas.every((g) => g.nota <= 1)).toBe(true)
    // Três prioridades: uma de cada pilar fraco, depois a pior nota seguinte.
    expect(m.prioridades.length).toBe(3)
    expect(m.prioridades[0]?.pilar).toBe('rituais')
    expect(m.prioridades[1]?.pilar).toBe('processos')
    expect(new Set(m.prioridades.map((g) => g.perguntaId)).size).toBe(3)
  })

  it('a anotação do que foi dito acompanha a lacuna', () => {
    const p = niveis('rumo')[0]!
    const m = mapaDeMaturidade({ [p.id]: p.op[0], [`${p.id}__nota`]: ' não temos meta ' })
    expect(m.lacunas[0]).toMatchObject({ perguntaId: p.id, nota: 0, hoje: p.op[0], oQueFoiDito: 'não temos meta', acao: p.acao })
  })

  it('resposta que não é opção do roteiro não vira nota', () => {
    const p = niveis('rumo')[0]!
    expect(mapaDeMaturidade({ [p.id]: 'outra coisa' }).indice).toBeNull()
  })
})

describe('progresso, pendências e reaplicação', () => {
  it('a reaplicação pergunta só os cinco pilares', () => {
    const blocos = blocosDoBriefing('reaplicacao', 'Gestão')
    expect(blocos.length).toBe(5)
    expect(blocos.every((b) => b.pilar !== undefined)).toBe(true)
  })

  it('não se aplica conta como tratada; depois sem resposta é pendência', () => {
    const b = vazio({
      respostas: { responsavel_nome: 'Ana' },
      situacoes: { whats_dona: 'na', nascimento: 'depois', formacao: 'depois' },
      quem: { nascimento: 'cliente', formacao: 'firmare' },
    })
    expect(progressoDoBriefing(b).tratadas).toBe(2)
    expect(pendentesDoBriefing(b).map((p) => p.id)).toEqual(['nascimento', 'formacao'])
    const texto = textoDasPendenciasDaCliente(b)
    expect(texto).toContain('Data de nascimento')
    expect(texto).not.toContain('Formação')
    // Só perguntas: nenhuma resposta vai junto.
    expect(texto).not.toContain('Ana')
  })

  it('pergunta respondida deixa de ser pendência mesmo marcada para depois', () => {
    const b = vazio({ respostas: { nascimento: '1980-05-02' }, situacoes: { nascimento: 'depois' } })
    expect(pendentesDoBriefing(b)).toEqual([])
  })
})

describe('os textos para copiar', () => {
  it('o resumo nunca leva as impressões de quem conduziu', () => {
    const texto = textoDoResumoDoBriefing({
      ...vazio({ respostas: { responsavel_nome: 'Ana Lima', nascimento: '1980-05-02', impressoes: 'SEGREDO INTERNO' } }),
      nomeDoCliente: 'Clínica Exemplo',
      dia: '2026-11-30',
      versao: '2026.11a',
    })
    expect(texto).toContain('BRIEFING · Clínica Exemplo')
    expect(texto).toContain('30/11/2026')
    expect(texto).toContain('Nome completo: Ana Lima')
    expect(texto).toContain('Data de nascimento: 02/05/1980')
    expect(texto).not.toContain('SEGREDO INTERNO')
  })

  it('o relatório do Mapa traz índice, pilares, prioridades e as quatro semanas, sem impressões', () => {
    const texto = textoDoRelatorioDoMapa('Clínica Exemplo', {
      ...pilarCom('rumo', 1),
      ...pilarCom('dados', 3),
      controle_0_10: '4',
      impressoes: 'SEGREDO INTERNO',
    })
    expect(texto).toContain('MAPA DE MATURIDADE DE GESTÃO · Clínica Exemplo')
    expect(texto).toContain('Índice geral: 67/100 (Gestão em construção)')
    expect(texto).toContain('• Rumo e metas: 33')
    expect(texto).toContain('No controle da clínica: 4/10')
    expect(texto).toContain('PRIORIDADES DO MÊS')
    expect(texto).toContain('Semana 4 · Resultado e continuidade')
    expect(texto).not.toContain('SEGREDO INTERNO')
  })
})

describe('ids de resposta', () => {
  it('aceita pergunta do roteiro e a anotação das de nível; recusa o resto', () => {
    const nivel = niveis('rumo')[0]!
    expect(ehIdDeResposta('responsavel_nome')).toBe(true)
    expect(ehIdDeResposta(`${nivel.id}__nota`)).toBe(true)
    expect(ehIdDeResposta('responsavel_nome__nota')).toBe(false)
    expect(ehIdDeResposta('filhos')).toBe(false)
    expect(ehIdDeResposta('__proto__')).toBe(false)
  })
})
