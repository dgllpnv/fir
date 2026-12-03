import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { ErroDoMedx } from './erros'
import { LeitorDoMedx, Pagina, avaliarEscopos } from './leitor-do-medx'
import type { Pedido, Transporte } from './transporte'

/**
 * O `LeitorDoMedx` (seam declarado): sessão com cache em memória, leitura
 * paginada tudo-ou-nada e a avaliação dos escopos. O transporte é falso.
 */
function falso(respostas: (p: Pedido, n: number) => unknown) {
  const pedidos: Pedido[] = []
  const t: Transporte = async (p) => {
    pedidos.push(p)
    const r = respostas(p, pedidos.length)
    if (r instanceof Error) throw r
    return typeof r === 'string' ? r : JSON.stringify(r)
  }
  return { t, pedidos }
}

const TOKEN_OK = { accessToken: 'jwt-1', tokenType: 'Bearer', expiresInSeconds: 900, scope: 'agenda:read contatos:details:read' }

describe('sessão (gate S-12)', () => {
  it('troca a chave por um JWT uma vez e o reaproveita até perto de expirar', async () => {
    let agora = 0
    const { t, pedidos } = falso((p) => (p.caminho === '/token' ? TOKEN_OK : {}))
    const leitor = new LeitorDoMedx(t, () => agora)
    const s1 = await leitor.sessao('c1', 'imp1', 'chave')
    const s2 = await leitor.sessao('c1', 'imp1', 'chave')
    expect(s1.jwt).toBe('jwt-1')
    expect(s2).toBe(s1)
    expect(s1.escopos).toEqual(['agenda:read', 'contatos:details:read'])
    expect(pedidos.filter((p) => p.caminho === '/token')).toHaveLength(1)
    expect(pedidos[0]).toMatchObject({ metodo: 'POST', corpo: { integrationToken: 'chave' } })
    agora = 900_000 - 30_000
    await leitor.sessao('c1', 'imp1', 'chave')
    expect(pedidos.filter((p) => p.caminho === '/token')).toHaveLength(2)
  })

  it('duas clínicas, ou a chave trocada, nunca usam o JWT uma da outra', async () => {
    let n = 0
    const { t } = falso((p) => (p.caminho === '/token' ? { ...TOKEN_OK, accessToken: `jwt-${++n}` } : {}))
    const leitor = new LeitorDoMedx(t, () => 0)
    const a = await leitor.sessao('c1', 'imp1', 'k1')
    const b = await leitor.sessao('c2', 'imp2', 'k2')
    const a2 = await leitor.sessao('c1', 'imp-nova', 'k3')
    expect(new Set([a.jwt, b.jwt, a2.jwt]).size).toBe(3)
  })

  it('token sem accessToken é contrato inválido', async () => {
    const { t } = falso(() => ({ accessToken: null, expiresInSeconds: 900, scope: '' }))
    await expect(new LeitorDoMedx(t, () => 0).sessao('c1', 'i', 'k')).rejects.toMatchObject({ codigo: 'contrato' })
  })
})

describe('leituras', () => {
  const comToken = (resto: (p: Pedido) => unknown) => falso((p) => (p.caminho === '/token' ? TOKEN_OK : resto(p)))

  it('usuário atual: só id e nome atravessam', async () => {
    const { t } = comToken(() => ({ id: -7, nome: 'Integração FIR', conselho: 'CRM 1/BA', profissionalDaAgenda: false }))
    const leitor = new LeitorDoMedx(t, () => 0)
    const u = await leitor.usuarioAtual(await leitor.sessao('c1', 'i', 'k'))
    expect(u).toEqual({ id: '-7', nome: 'Integração FIR' })
  })

  const imp = (id: string, doc: string | null) => `imp:${id}:${(doc ?? '').replace(/\D/g, '')}`
  const unidadesDe = async (leitor: LeitorDoMedx) => leitor.catalogoDeUnidades(await leitor.sessao('c1', 'i', 'k'), imp)

  it('unidades: segue o cursor até o fim, conta as empresas pelo documento e devolve a impressão, nunca o documento', async () => {
    const { t, pedidos } = comToken((p) =>
      p.query?.['Cursor'] === undefined
        ? { unidades: [{ id: 1, nome: 'A', documento: '01.266.782/354' }], page: { hasMore: true, nextCursor: 'c2' } }
        : { unidades: [{ id: 2, nome: 'B', documento: '01266782354' }, { id: 3, nome: 'Geral', documento: null }], page: { hasMore: false, nextCursor: null } },
    )
    const leitor = new LeitorDoMedx(t, () => 0)
    // A mesma empresa escrita com e sem pontuação, e uma unidade sem documento: uma empresa só.
    const r = await unidadesDe(leitor)
    expect(r.empresas).toBe(1)
    expect(r.unidades.map((u) => [u.id, u.nome, u.impressao])).toEqual([
      ['1', 'A', 'imp:1:01266782354'],
      ['2', 'B', 'imp:2:01266782354'],
      ['3', 'Geral', 'imp:3:'],
    ])
    expect(JSON.stringify(r)).not.toContain('documento')
    expect(pedidos.at(-1)?.bearer).toBe('jwt-1')
  })

  it('unidades: só a lista branca atravessa (R9); cnes, endereço, cep e telefone nunca', async () => {
    const { t } = comToken(() => ({
      unidades: [
        {
          id: -9,
          nome: ' Clínica‮ Norte ',
          municipio: 'Juazeiro',
          uf: 'ba',
          razaoSocial: 'Fulana de Tal ME',
          documento: '11.111.111/0001-11',
          cnes: '7654321',
          endereco: 'Rua A, 1',
          cep: '48900000',
          smsDdd: '74',
          smsTelefone: '999990000',
        },
        { id: 1, documento: '22.222.222/0001-22', uf: 'Bahia' },
        { id: 1, nome: 'Repetida' },
      ],
      page: { hasMore: false },
    }))
    const r = await unidadesDe(new LeitorDoMedx(t, () => 0))
    expect(r.unidades).toEqual([
      { id: '-9', nome: 'Clínica Norte', municipio: 'Juazeiro', uf: 'BA', razaoSocial: 'Fulana de Tal ME', impressao: 'imp:-9:11111111000111' },
      { id: '1', nome: 'Unidade 1', municipio: null, uf: null, razaoSocial: null, impressao: 'imp:1:22222222000122' },
    ])
    expect(r.empresas).toBe(2)
    for (const proibido of ['7654321', 'Rua A', '48900000', '999990000', '11.111.111']) {
      expect(JSON.stringify(r)).not.toContain(proibido)
    }
  })

  // O envelope paginado do OpenAPI (`AgendaSetorResponsePageResponse`): a
  // lista em `items`, mais `page` e `meta`. É a forma que o MedX real devolve.
  const paginaDeSetores = (items: unknown, page: Record<string, unknown> = {}) => ({
    items,
    page: { limit: 100, hasMore: false, nextCursor: null, total: null, ...page },
    meta: { requestId: 'req-1', generatedAt: '2026-11-30T10:00:00-03:00' },
  })
  const setoresDe = async (leitor: LeitorDoMedx) => leitor.catalogoDeSetores(await leitor.sessao('c1', 'i', 'k'))

  it('setores: lê a lista de `items`, no envelope do OpenAPI; id e nome limpos, sem repetição, sem telefone', async () => {
    const { t, pedidos } = comToken(() =>
      paginaDeSetores([
        { id: 3, nome: 'Clínica\tNorte', smsDdd: '74', smsTelefone: '999990000' },
        { id: 3, nome: 'De novo', smsDdd: null, smsTelefone: null },
        { id: 4, nome: null, smsDdd: null, smsTelefone: null },
        { id: 5 },
      ]),
    )
    const leitor = new LeitorDoMedx(t, () => 0)
    const r = await setoresDe(leitor)
    expect(r).toEqual([
      { id: '3', nome: 'Clínica Norte' },
      { id: '4', nome: 'Setor 4' },
      { id: '5', nome: 'Setor 5' },
    ])
    expect(JSON.stringify(r)).not.toContain('999990000')
    expect(pedidos.at(-1)).toMatchObject({ metodo: 'GET', caminho: '/agenda/setores', query: { Limit: '100' } })
  })

  it('setores: segue o `page.nextCursor` até o fim', async () => {
    const { t, pedidos } = comToken((p) =>
      p.query?.['Cursor'] === undefined
        ? paginaDeSetores([{ id: 1, nome: 'A' }], { hasMore: true, nextCursor: 'c2' })
        : paginaDeSetores([{ id: 2, nome: 'B' }]),
    )
    expect(await setoresDe(new LeitorDoMedx(t, () => 0))).toEqual([
      { id: '1', nome: 'A' },
      { id: '2', nome: 'B' },
    ])
    expect(pedidos.filter((p) => p.caminho === '/agenda/setores').map((p) => p.query?.['Cursor'])).toEqual([undefined, 'c2'])
  })

  it('setores: `items` nulo (o OpenAPI permite) é catálogo vazio; sem `page`, uma página só', async () => {
    const { t } = comToken(() => paginaDeSetores(null))
    expect(await setoresDe(new LeitorDoMedx(t, () => 0))).toEqual([])
    const { t: semPagina } = comToken(() => ({ items: [{ id: 9, nome: 'Único' }] }))
    expect(await setoresDe(new LeitorDoMedx(semPagina, () => 0))).toEqual([{ id: '9', nome: 'Único' }])
  })

  it('setores: a lista com outro nome (o palpite antigo, `setores`) ou sem lista é contrato inválido, nunca catálogo vazio', async () => {
    for (const ruim of [{ setores: [{ id: 3, nome: 'Norte' }], page: { hasMore: false } }, { page: { hasMore: false } }, {}]) {
      const { t } = comToken(() => ruim)
      await expect(setoresDe(new LeitorDoMedx(t, () => 0))).rejects.toMatchObject({ codigo: 'contrato' })
    }
  })

  it('tetos (R9): mais de 500 itens, ou páginas demais, abortam o catálogo inteiro', async () => {
    const muitos = Array.from({ length: 501 }, (_, i) => ({ id: i + 1, nome: `U${i}` }))
    const { t } = comToken((p) => (p.caminho === '/agenda/setores' ? paginaDeSetores(muitos) : { unidades: muitos, page: { hasMore: false } }))
    const leitor = new LeitorDoMedx(t, () => 0)
    await expect(unidadesDe(leitor)).rejects.toMatchObject({ codigo: 'catalogo_grande' })
    await expect(setoresDe(leitor)).rejects.toMatchObject({ codigo: 'catalogo_grande' })
    // Exatamente 500 cabe.
    const { t: t500 } = comToken(() => ({ unidades: muitos.slice(0, 500), page: { hasMore: false } }))
    expect((await unidadesDe(new LeitorDoMedx(t500, () => 0))).unidades).toHaveLength(500)

    let n = 0
    const { t: semFim, pedidos } = comToken(() => ({ unidades: [{ id: ++n }], page: { hasMore: true, nextCursor: `c${n}` } }))
    await expect(unidadesDe(new LeitorDoMedx(semFim, () => 0))).rejects.toMatchObject({ codigo: 'contrato' })
    expect(pedidos.filter((p) => p.caminho === '/financas/unidades')).toHaveLength(20)
  })

  it('cursor que se repete aborta (laço infinito)', async () => {
    const { t } = comToken(() => ({ unidades: [{ id: 1 }], page: { hasMore: true, nextCursor: 'mesmo' } }))
    const leitor = new LeitorDoMedx(t, () => 0)
    await expect(unidadesDe(leitor)).rejects.toMatchObject({ codigo: 'contrato' })
  })

  it('lista nula, JSON quebrado ou página falhando no meio: erro, nunca resultado parcial', async () => {
    for (const ruim of [
      () => ({ unidades: null, page: { hasMore: false } }),
      () => '{"unidades": [',
      (p: Pedido) =>
        p.query?.['Cursor'] === undefined
          ? { unidades: [{ id: 1 }], page: { hasMore: true, nextCursor: 'c2' } }
          : new ErroDoMedx('indisponivel'),
    ]) {
      const { t } = comToken(ruim)
      const leitor = new LeitorDoMedx(t, () => 0)
      await expect(unidadesDe(leitor)).rejects.toBeInstanceOf(ErroDoMedx)
    }
  })
})

describe('valores em texto (spec C.6, parecer N-B4)', () => {
  it('o número listado chega como o TEXTO do JSON, sem passar por float', async () => {
    const corpo = '{"items":[{"id":1,"valorOriginal":1.005,"saldo":33.3350,"outro":2.5}],"page":{"hasMore":false}}'
    const { t } = falso((p) => (p.caminho === '/token' ? TOKEN_OK : corpo))
    const leitor = new LeitorDoMedx(t, () => 0)
    const vistos: unknown[] = []
    const Esquema = z.object({ items: z.array(z.object({ id: z.number(), valorOriginal: z.string(), saldo: z.string(), outro: z.number() })), page: Pagina })
    await leitor.paginar(await leitor.sessao('c1', 'i', 'k'), '/x', {}, Esquema, (p) => vistos.push(...p.items), {
      decimais: ['valorOriginal', 'saldo'],
    })
    expect(vistos).toEqual([{ id: 1, valorOriginal: '1.005', saldo: '33.3350', outro: 2.5 }])
  })
})

describe('escopos (gate LGPD B5)', () => {
  it('só agenda: precisa de agenda, contatos e o catálogo de finanças', () => {
    expect(avaliarEscopos(['agenda:read', 'contatos:details:read', 'financas:read'], { faturamento: false })).toEqual({
      faltam: [],
      sobram: [],
    })
    expect(avaliarEscopos(['agenda:read'], { faturamento: false }).faltam).toEqual([
      'contatos:details:read',
      'financas:read',
    ])
  })

  it('escrita, prontuário ou lista de contatos sobram', () => {
    const r = avaliarEscopos(
      ['agenda:read', 'contatos:details:read', 'financas:read', 'agenda:write', 'prontuario:summary:read', 'contatos:read'],
      { faturamento: false },
    )
    expect(r.sobram).toEqual(['agenda:write', 'contatos:read', 'prontuario:summary:read'])
  })

  it('o escopo de lançamentos ou de faturas só é permitido com o faturamento', () => {
    const base = ['agenda:read', 'contatos:details:read', 'financas:read', 'lancamentos:read']
    expect(avaliarEscopos(base, { faturamento: false }).sobram).toEqual(['lancamentos:read'])
    expect(avaliarEscopos(base, { faturamento: true })).toEqual({ faltam: [], sobram: [] })
    expect(avaliarEscopos(base.slice(0, 3), { faturamento: true }).faltam).toEqual(['lancamentos:read ou faturas:read'])
  })
})

describe('só leitura (D5, gate S-19)', () => {
  it('nenhum arquivo da integração pede POST além do /token, nem PUT, PATCH ou DELETE', async () => {
    const { readdirSync, readFileSync } = await import('node:fs')
    const { join } = await import('node:path')
    const pasta = join(__dirname, '..')
    const arquivos = (readdirSync(pasta, { recursive: true }) as string[])
      .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts') && !f.includes('integracoes-no-painel'))
    expect(arquivos.length).toBeGreaterThan(3)
    for (const f of arquivos) {
      const fonte = readFileSync(join(pasta, f), 'utf8')
      expect(fonte, f).not.toMatch(/metodo:\s*'(PUT|PATCH|DELETE)'/)
      for (const m of fonte.matchAll(/metodo:\s*'POST'[^}]*/g)) expect(m[0], f).toMatch(/caminho:\s*'\/token'/)
    }
  })
})

describe('ritmo das chamadas (o 429 que derrubava a rodada, 02/12/2026)', () => {
  const RITMO = { intervaloMs: 1_000, tentativas: 3, esperaPadraoMs: 20_000, esperaMaximaMs: 60_000 }
  function comRelogio() {
    let agora = 0
    const esperas: number[] = []
    const esperar = async (ms: number) => {
      esperas.push(ms)
      agora += ms
    }
    return { agora: () => agora, esperas, esperar }
  }

  it('espera o intervalo entre duas chamadas seguidas', async () => {
    const r = comRelogio()
    const { t } = falso((p) => (p.caminho === '/token' ? TOKEN_OK : { id: 1, nome: 'x' }))
    const leitor = new LeitorDoMedx(t, r.agora, { ...RITMO, esperar: r.esperar })
    const s = await leitor.sessao('c1', 'i1', 'chave')
    await leitor.usuarioAtual(s)
    await leitor.usuarioAtual(s)
    expect(r.esperas).toEqual([1_000, 1_000])
  })

  it('no 429, espera o Retry-After e tenta de novo; passa na segunda', async () => {
    const r = comRelogio()
    const { t, pedidos } = falso((p, n) =>
      p.caminho === '/token' ? TOKEN_OK : n === 2 ? new ErroDoMedx('limite', 7_000) : { id: 1, nome: 'x' },
    )
    const leitor = new LeitorDoMedx(t, r.agora, { ...RITMO, intervaloMs: 0, esperar: r.esperar })
    const s = await leitor.sessao('c1', 'i1', 'chave')
    expect(await leitor.usuarioAtual(s)).toEqual({ id: '1', nome: 'x' })
    expect(pedidos).toHaveLength(3)
    expect(r.esperas).toEqual([7_000])
  })

  it('sem Retry-After, espera o padrão; e nunca mais que o teto', async () => {
    const r = comRelogio()
    let n429 = 0
    const { t } = falso((p) => {
      if (p.caminho === '/token') return TOKEN_OK
      n429++
      return n429 === 1 ? new ErroDoMedx('limite') : n429 === 2 ? new ErroDoMedx('limite', 3_600_000) : { id: 1, nome: 'x' }
    })
    const leitor = new LeitorDoMedx(t, r.agora, { ...RITMO, intervaloMs: 0, esperar: r.esperar })
    await leitor.usuarioAtual(await leitor.sessao('c1', 'i1', 'chave'))
    expect(r.esperas).toEqual([20_000, 60_000])
  })

  it('depois das tentativas, o limite sobe a quem chamou', async () => {
    const r = comRelogio()
    const { t, pedidos } = falso((p) => (p.caminho === '/token' ? TOKEN_OK : new ErroDoMedx('limite')))
    const leitor = new LeitorDoMedx(t, r.agora, { ...RITMO, intervaloMs: 0, esperar: r.esperar })
    const s = await leitor.sessao('c1', 'i1', 'chave')
    await expect(leitor.usuarioAtual(s)).rejects.toMatchObject({ codigo: 'limite' })
    expect(pedidos).toHaveLength(1 + 4) // o token, a chamada e as 3 tentativas
  })

  it('outro erro não é tentado de novo', async () => {
    const r = comRelogio()
    const { t, pedidos } = falso((p) => (p.caminho === '/token' ? TOKEN_OK : new ErroDoMedx('indisponivel')))
    const leitor = new LeitorDoMedx(t, r.agora, { ...RITMO, intervaloMs: 0, esperar: r.esperar })
    const s = await leitor.sessao('c1', 'i1', 'chave')
    await expect(leitor.usuarioAtual(s)).rejects.toMatchObject({ codigo: 'indisponivel' })
    expect(pedidos).toHaveLength(2)
    expect(r.esperas).toEqual([])
  })

  it('sem ritmo (o padrão), nada espera: o 429 sobe na hora', async () => {
    const { t, pedidos } = falso((p) => (p.caminho === '/token' ? TOKEN_OK : new ErroDoMedx('limite')))
    const leitor = new LeitorDoMedx(t)
    await expect(leitor.usuarioAtual(await leitor.sessao('c1', 'i1', 'chave'))).rejects.toMatchObject({ codigo: 'limite' })
    expect(pedidos).toHaveLength(2)
  })
})
