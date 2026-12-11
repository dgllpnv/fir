import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import {
  type Cenario,
  desmontarCenario,
  HOJE,
  limparFinanceiro,
  limparTarefas,
  montarCenario,
  pegar,
  postar,
  remendar,
} from '../tarefas/__tests__/cenario'

/**
 * **CATEGORIAS DE DESPESA DA CLÍNICA** (pedido da diretoria, 11/12/2026; ADR
 * 2026-12-11; migration 0128). O que se prova:
 *
 *  - só `contas.gerir` inclui e (des)ativa; quem só tem `contas` lê a lista;
 *  - nome repetido (com outra caixa ou acento), ou igual a uma das dez, é 409;
 *  - a conta aceita a categoria ATIVA da clínica, recusa a desconhecida e a
 *    desativada — mas a conta que já a tem continua editável;
 *  - o tipo declarado chega à conta e à Visão do mês, e fixas + variáveis
 *    continua igual ao total pago;
 *  - nome e tipo não mudam no banco (só o estado), e a RLS separa clínicas.
 */
let c: Cenario

type Corpo = Record<string, unknown>

const incluir = (x: Corpo, quem = 'beatriz') => postar(c, '/v1/categorias-de-despesa', x, quem)
const listar = (quem = 'beatriz') => pegar(c, '/v1/categorias-de-despesa', {}, quem)
const mudarEstado = (id: string, ativa: boolean, quem = 'beatriz') =>
  remendar(c, `/v1/categorias-de-despesa/${id}`, { ativa }, quem)

const conta = (x: Corpo = {}): Corpo => ({
  descricao: 'Arrendamento do equipamento',
  categoria: 'Ocupação',
  valor: '120000',
  vencimento: HOJE,
  fornecedor: '',
  responsavelId: c.pessoas['beatriz'],
  mensal: false,
  ...x,
})

beforeAll(async () => {
  c = await montarCenario('categorias-de-despesa')
}, 60_000)

afterAll(async () => {
  await desmontarCenario(c)
})

beforeEach(async () => {
  await limparFinanceiro(c)
  await limparTarefas(c)
})

describe('incluir e listar', () => {
  it('quem tem contas.gerir inclui; a lista traz as dez e a nova no grupo do tipo', async () => {
    const r = await incluir({ nome: '  Arrendamento ', tipo: 'fixa' })
    expect(r.statusCode).toBe(201)
    expect(r.body).toMatchObject({ nome: 'Arrendamento', tipo: 'fixa', daClinica: true, ativa: true })

    const l = await listar()
    expect(l.statusCode).toBe(200)
    const nomes = l.body.itens.map((x: { nome: string }) => x.nome)
    expect(nomes).toHaveLength(11)
    // Depois das quatro fixas da tabela, antes da primeira variável.
    expect(nomes.slice(3, 6)).toEqual(['Serviços contratados', 'Arrendamento', 'Insumos e medicamentos'])
    expect(nomes.at(-1)).toBe('Outras despesas')
  })

  it('quem só tem `contas` lê a lista, mas não inclui nem desativa (403)', async () => {
    const a = await incluir({ nome: 'Arrendamento', tipo: 'fixa' })
    expect((await listar('sonia')).statusCode).toBe(200)
    expect((await incluir({ nome: 'Outra', tipo: 'fixa' }, 'sonia')).statusCode).toBe(403)
    expect((await mudarEstado(a.body.id, false, 'sonia')).statusCode).toBe(403)
  })

  it('quem não tem `contas` nem lê (403)', async () => {
    expect((await listar('juliana')).statusCode).toBe(403)
  })

  it('nome repetido — com outra caixa ou acento — é 409; igual a uma das dez também', async () => {
    await incluir({ nome: 'Tecnologia médica', tipo: 'variavel' })
    expect((await incluir({ nome: 'TECNOLOGIA MEDICA', tipo: 'fixa' })).statusCode).toBe(409)
    expect((await incluir({ nome: 'marketing', tipo: 'variavel' })).statusCode).toBe(409)
  })

  it('sem tipo, ou nome curto ou longo demais, é 400', async () => {
    expect((await incluir({ nome: 'Arrendamento' })).statusCode).toBe(400)
    expect((await incluir({ nome: 'A', tipo: 'fixa' })).statusCode).toBe(400)
    expect((await incluir({ nome: 'a'.repeat(41), tipo: 'fixa' })).statusCode).toBe(400)
  })
})

describe('a conta e a categoria da clínica', () => {
  it('aceita a ativa e devolve o tipo declarado; recusa a desconhecida', async () => {
    await incluir({ nome: 'Arrendamento', tipo: 'fixa' })
    const ok = await postar(c, '/v1/contas', conta({ categoria: 'Arrendamento' }), 'beatriz')
    expect(ok.statusCode).toBe(201)
    expect(ok.body).toMatchObject({ categoria: 'Arrendamento', tipo: 'fixa' })

    const nao = await postar(c, '/v1/contas', conta({ categoria: 'Cerveja' }), 'beatriz')
    expect(nao.statusCode).toBe(400)
  })

  it('a desativada não entra em conta nova, mas a conta que já a tem continua editável', async () => {
    const cat = await incluir({ nome: 'Arrendamento', tipo: 'fixa' })
    const a = await postar(c, '/v1/contas', conta({ categoria: 'Arrendamento' }), 'beatriz')
    expect((await mudarEstado(cat.body.id, false)).body.ativa).toBe(false)

    const nova = await postar(c, '/v1/contas', conta({ categoria: 'Arrendamento' }), 'beatriz')
    expect(nova.statusCode).toBe(400)

    const ed = await remendar(c, `/v1/contas/${a.body.id}`, conta({ categoria: 'Arrendamento', descricao: 'Arrendamento — dezembro' }), 'beatriz')
    expect(ed.statusCode).toBe(200)
    expect(ed.body).toMatchObject({ categoria: 'Arrendamento', tipo: 'fixa' })

    // Reativar volta a oferecer.
    expect((await mudarEstado(cat.body.id, true)).body.ativa).toBe(true)
    expect((await postar(c, '/v1/contas', conta({ categoria: 'Arrendamento' }), 'beatriz')).statusCode).toBe(201)
  })

  it('a Visão do mês mostra a linha própria no tipo declarado, e fixas + variáveis = pagas', async () => {
    await incluir({ nome: 'Arrendamento', tipo: 'fixa' })
    const a = await postar(c, '/v1/contas', conta({ categoria: 'Arrendamento' }), 'beatriz')
    const b = await postar(c, '/v1/contas', conta({ categoria: 'Marketing', valor: '30000' }), 'beatriz')
    for (const x of [a, b]) {
      const p = await postar(c, `/v1/contas/${x.body.id}/pagar`, { em: HOJE, valor: x.body.valor }, 'beatriz')
      expect(p.statusCode).toBe(201)
    }
    const v = await pegar(c, '/v1/visao-do-mes', { mes: HOJE.slice(0, 7) }, 'beatriz')
    expect(v.statusCode).toBe(200)
    const linha = v.body.porCategoria.find((x: { categoria: string }) => x.categoria === 'Arrendamento')
    expect(linha).toMatchObject({ tipo: 'fixa', valor: '120000' })
    expect(BigInt(v.body.fixas) + BigInt(v.body.variaveis)).toBe(BigInt(v.body.despesasPagas))
  })
})

describe('o banco', () => {
  it('nome e tipo não mudam (só o estado), e não há DELETE', async () => {
    const a = await incluir({ nome: 'Arrendamento', tipo: 'fixa' })
    await expect(
      c.migrate.query(`UPDATE categorias_de_despesa SET tipo = 'variavel' WHERE id = $1`, [a.body.id]),
    ).rejects.toThrow(/só muda de estado/)
    await expect(
      c.migrate.query(`UPDATE categorias_de_despesa SET nome = 'Outro' WHERE id = $1`, [a.body.id]),
    ).rejects.toThrow(/só muda de estado/)
    const g = await c.migrate.query<{ ok: boolean }>(
      `SELECT has_table_privilege('fir_app', 'categorias_de_despesa', 'DELETE') AS ok`,
    )
    expect(g.rows[0]!.ok).toBe(false)
  })

  it('RLS ligada e forçada, com trilha de auditoria', async () => {
    const r = await c.migrate.query<{ rls: boolean; forcada: boolean }>(
      `SELECT relrowsecurity AS rls, relforcerowsecurity AS forcada
         FROM pg_class WHERE relname = 'categorias_de_despesa'`,
    )
    expect(r.rows[0]).toEqual({ rls: true, forcada: true })
    const t = await c.migrate.query(
      `SELECT 1 FROM pg_trigger WHERE tgname = 'categorias_de_despesa_auditoria'`,
    )
    expect(t.rowCount).toBe(1)
  })
})
