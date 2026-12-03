import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { normalizarNome } from './semelhanca'
import { motivoDaSugestao, sugerirSetor } from './sugestao-de-setor'

const setor = (id: string, nome: string) => ({ id, nome })

describe('sugerirSetor — o setor cujo nome contém o nome da unidade', () => {
  it('um candidato: sugere', () => {
    const setores = [setor('1', 'Recepção Litoral'), setor('2', 'Agenda Centro Médico'), setor('3', 'Telemedicina')]
    expect(sugerirSetor('Centro', setores)?.id).toBe('2')
  })

  it('acentos e maiúsculas não importam, nos dois lados', () => {
    expect(sugerirSetor('São João', [setor('1', 'UNIDADE SAO JOAO'), setor('2', 'Norte')])?.id).toBe('1')
    expect(sugerirSetor('SAO JOAO', [setor('1', 'Unidade São João'), setor('2', 'Norte')])?.id).toBe('1')
    expect(sugerirSetor('  feira   de santana ', [setor('7', 'Feira de Santana - Agenda')])?.id).toBe('7')
  })

  it('nenhum candidato: sem sugestão', () => {
    expect(sugerirSetor('Exemplo Praia', [setor('1', 'Unidade Centro'), setor('2', 'Telemedicina')])).toBeNull()
    expect(sugerirSetor('Centro', [])).toBeNull()
  })

  it('dois candidatos: sem sugestão, nunca o primeiro da lista', () => {
    const setores = [setor('1', 'Centro manhã'), setor('2', 'Centro tarde'), setor('3', 'Norte')]
    expect(sugerirSetor('Centro', setores)).toBeNull()
    // Dois setores com o mesmo nome também são dois candidatos.
    expect(sugerirSetor('Norte', [setor('1', 'Norte'), setor('2', 'norte')])).toBeNull()
  })

  it('nome de unidade vazio não casa com todos', () => {
    expect(sugerirSetor('   ', [setor('1', 'Centro')])).toBeNull()
  })

  it('contém, não o contrário: o setor mais curto que a unidade não é candidato', () => {
    expect(sugerirSetor('Clínica Centro', [setor('1', 'Centro')])).toBeNull()
  })
})

/** Texto com letras acentuadas, maiúsculas e espaços — o que o MedX devolve. */
const palavra = fc.stringOf(fc.constantFrom(...'aãáâeéêiíoóôõuúçAÃÉÇOÕ'.split('')), { minLength: 1, maxLength: 6 })
const nome = fc.array(palavra, { minLength: 1, maxLength: 3 }).map((ps) => ps.join(' '))
const setores = fc.array(nome, { maxLength: 8 }).map((ns) => ns.map((n, i) => setor(String(i), n)))

describe('sugerirSetor — propriedades', () => {
  it('a sugestão é da lista, e seu nome normalizado contém o da unidade', () => {
    fc.assert(
      fc.property(nome, setores, (u, ss) => {
        const s = sugerirSetor(u, ss)
        if (s === null) return
        expect(ss).toContain(s)
        expect(normalizarNome(s.nome).includes(normalizarNome(u))).toBe(true)
      }),
    )
  })

  it('sugere se e somente se há exatamente um candidato', () => {
    fc.assert(
      fc.property(nome, setores, (u, ss) => {
        const n = ss.filter((s) => normalizarNome(s.nome).includes(normalizarNome(u))).length
        expect(sugerirSetor(u, ss) !== null).toBe(n === 1)
      }),
    )
  })

  it('a ordem dos setores não muda a resposta', () => {
    fc.assert(
      fc.property(nome, setores, (u, ss) => {
        expect(sugerirSetor(u, [...ss].reverse())?.id ?? null).toBe(sugerirSetor(u, ss)?.id ?? null)
      }),
    )
  })

  it('trocar a caixa ou tirar o acento da unidade não muda a resposta', () => {
    fc.assert(
      fc.property(nome, setores, (u, ss) => {
        const variantes = [u.toUpperCase(), u.toLowerCase(), u.normalize('NFD').replace(/[̀-ͯ]/g, '')]
        for (const v of variantes) expect(sugerirSetor(v, ss)?.id ?? null).toBe(sugerirSetor(u, ss)?.id ?? null)
      }),
    )
  })

  it('duplicar o candidato único some com a sugestão', () => {
    fc.assert(
      fc.property(nome, setores, (u, ss) => {
        const s = sugerirSetor(u, ss)
        if (s === null) return
        expect(sugerirSetor(u, [...ss, setor('dup', s.nome.toUpperCase())])).toBeNull()
      }),
    )
  })
})

describe('sugerirSetor com a contagem do teste (03/12/2026)', () => {
  const s = (id: string, nome: string, consultasProximas: number | null) => ({ id, nome, consultasProximas })
  it('o nome certo num setor vazio não é sugerido; o único com consultas é (o caso do Dr. Alyson)', () => {
    const setores = [s('-501', 'FILIAL - SCC', 0), s('1', 'Clínica', 200)]
    expect(sugerirSetor('SCC', setores)?.id).toBe('1')
    expect(motivoDaSugestao('SCC', setores[1]!)).toBe('consultas')
  })
  it('pelo nome continua valendo quando o setor tem consultas, ou não foi contado', () => {
    expect(sugerirSetor('Centro', [s('1', 'Clínica', 200), s('2', 'Centro', 3)])?.id).toBe('2')
    expect(sugerirSetor('Centro', [s('1', 'Clínica', null), s('2', 'Centro', null)])?.id).toBe('2')
    expect(motivoDaSugestao('Centro', { nome: 'Centro' })).toBe('nome')
  })
  it('dois setores com consultas e nenhum pelo nome: não adivinha', () => {
    expect(sugerirSetor('Norte', [s('1', 'Clínica', 5), s('2', 'Estética', 9)])).toBeNull()
  })
  it('nome da unidade vazio: só a contagem decide', () => {
    expect(sugerirSetor('', [s('1', 'Clínica', 5), s('2', 'Estética', 0)])?.id).toBe('1')
  })
})
