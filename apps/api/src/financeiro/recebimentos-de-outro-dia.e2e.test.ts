import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import {
  AMANHA,
  apagar,
  type Cenario,
  desmontarCenario,
  HOJE,
  limparTarefas,
  montarCenario,
  ONTEM,
  pegar,
  postar,
} from '../tarefas/__tests__/cenario'

/**
 * **RECEBIMENTOS DE OUTRO DIA** (pedido da cliente, 2026-12-06 — ADR
 * `2026-12-06-recebimentos-de-outro-dia.md`).
 *
 * A tela passou a escolher o dia da lista. O que estes testes seguram é o
 * servidor: o dia é o dia CIVIL da clínica (um recebimento às 23:30 de lá é
 * daquele dia, embora em UTC já seja o seguinte), o futuro é 422 contra o
 * `hoje` do servidor, a janela `de`/`ate` tem teto de 31 dias, e a redação de
 * valores vale igual num dia passado.
 *
 * O relógio do cenário está em 25/10 02:00 UTC — 24/10 23:00 em
 * America/Bahia. `HOJE` é 24/10.
 */
let c: Cenario

const listar = (consulta: Record<string, string>, quem = 'beatriz') =>
  pegar(c, '/v1/recebimentos', consulta, quem)

/** Grava direto no banco, no instante UTC dado: é a borda do fuso que se testa. */
const gravarEm = async (instanteUtc: string, valor: string): Promise<string> => {
  const r = await c.migrate.query<{ id: string }>(
    `INSERT INTO recebimentos (clinica_id, paciente_id, tipo, valor, forma, recebido_em, registrado_por)
     VALUES ($1, $2, 'Pagamento de consulta', $3, 'Pix', $4, $5) RETURNING id`,
    [c.clinica, c.pacientes['ana'], valor, instanteUtc, c.pessoas['beatriz']],
  )
  return r.rows[0]!.id
}

const ids = (corpo: { itens: { id: string }[] }) => corpo.itens.map((i) => i.id).sort()

beforeAll(async () => {
  c = await montarCenario('receb-dia')
}, 60_000)

afterAll(async () => {
  await desmontarCenario(c)
})

beforeEach(async () => {
  await limparTarefas(c)
})

describe('a lista de outro dia', () => {
  it('`dia=ONTEM` traz só os de ontem — e 23:30 na clínica é ONTEM, mesmo já sendo hoje em UTC', async () => {
    // 23/10 23:30 em Bahia = 24/10 02:30 UTC: pertence a 23/10 (ONTEM).
    const tardeDaNoite = await gravarEm('2026-10-24T02:30:00Z', '11100')
    // 23/10 08:00 em Bahia.
    const manha = await gravarEm('2026-10-23T11:00:00Z', '22200')
    // 24/10 00:10 em Bahia = 24/10 03:10 UTC: já é HOJE.
    const madrugadaDeHoje = await gravarEm('2026-10-24T03:10:00Z', '33300')
    // 22/10 23:59 em Bahia: anteontem, fora.
    await gravarEm('2026-10-23T02:59:00Z', '44400')

    const ontem = await listar({ dia: ONTEM })
    expect(ontem.statusCode).toBe(200)
    expect(ids(ontem.body)).toEqual([tardeDaNoite, manha].sort())
    for (const item of ontem.body.itens as { em: string }[]) expect(item.em).toBe(ONTEM)

    const hoje = await listar({ dia: HOJE })
    expect(ids(hoje.body)).toEqual([madrugadaDeHoje])
  })

  it('o recebimento lançado com `em: ONTEM` aparece em ONTEM, e se estorna de lá', async () => {
    const r = await postar(
      c,
      '/v1/recebimentos',
      {
        requisicaoId: randomUUID(),
        pacienteId: c.pacientes['ana'],
        valor: '45000',
        forma: 'Pix',
        em: ONTEM,
        ref: 'consulta',
      },
      'beatriz',
    )
    expect(r.statusCode).toBe(201)
    expect(ids((await listar({ dia: ONTEM })).body)).toEqual([r.body.id])
    expect((await listar({ dia: HOJE })).body.itens).toHaveLength(0)

    // A regra de estorno não mudou: o de um dia passado se estorna igual.
    expect((await apagar(c, `/v1/recebimentos/${r.body.id as string}`, {}, 'beatriz')).statusCode).toBe(204)
    expect((await listar({ dia: ONTEM })).body.itens).toHaveLength(0)
  })

  it('sem `valores`, o dia passado também vem sem valor — a redação não depende do dia', async () => {
    await gravarEm('2026-10-23T15:00:00Z', '45000')
    const r = await listar({ dia: ONTEM }, 'rita')
    expect(r.statusCode).toBe(200)
    const item = (r.body.itens as Record<string, unknown>[])[0]!
    expect(item['em']).toBe(ONTEM)
    expect(item['valor']).toBeNull()
    expect(r.text).not.toContain('45000')
  })
})

describe('as recusas — contra o hoje do SERVIDOR', () => {
  it('`dia` no futuro é 422, com mensagem que diz o porquê', async () => {
    const r = await listar({ dia: AMANHA })
    expect(r.statusCode).toBe(422)
    expect(String(r.body.message)).toMatch(/ainda não chegou/)
  })

  it('`ate` antes de `de` é 422', async () => {
    const r = await listar({ de: HOJE, ate: ONTEM })
    expect(r.statusCode).toBe(422)
    expect(String(r.body.message)).toMatch(/anterior à inicial/)
  })

  it('janela acima de 31 dias é 422; exatamente 31 passa', async () => {
    // 24/09 a 24/10 são 31 dias, contando as duas pontas.
    expect((await listar({ de: '2026-09-24', ate: HOJE })).statusCode).toBe(200)
    const r = await listar({ de: '2026-09-23', ate: HOJE })
    expect(r.statusCode).toBe(422)
    expect(String(r.body.message)).toMatch(/31 dias/)
  })

  it('`ate` no futuro é 422', async () => {
    expect((await listar({ de: ONTEM, ate: AMANHA })).statusCode).toBe(422)
  })

  it('sem filtro e com `ultimosDias` continua como era', async () => {
    expect((await listar({})).statusCode).toBe(200)
    expect((await listar({ ultimosDias: '7' })).statusCode).toBe(200)
    expect((await listar({ dia: HOJE })).statusCode).toBe(200)
  })
})
